// Git access for comparing: every call is execFile with an argument list (no shell), and refs are checked before they reach git.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "../child-env.ts";
import { redact } from "../git/mirror.ts";

const run = promisify(execFile);
export const WORKTREE = "WORKTREE";
/** A ref name or SHA; the first character is a letter or digit so it can never be read as an option. */
export const REF = /^[A-Za-z0-9][A-Za-z0-9._/@^~-]{0,99}$/;

/** True when git itself accepts the name as a ref (so "+" and "#" in a branch name pass, "..", spaces and control characters do not). */
export async function validRef(ref: string): Promise<boolean> {
  if (!ref || ref.length > 250 || ref.includes("\0")) return false;
  try {
    await git(tmpdir(), ["check-ref-format", ref]);
    return true;
  } catch {
    return false;
  }
}

export interface Commit {
  sha: string;
  short: string;
  date: string;
  subject: string;
  author: string;
  parents: string[];
}

// No user or system config: autocrlf or a pager must not change what a checkout or a diff contains.
const ENV = childEnv({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0" });
const git = async (cwd: string, args: string[], env: NodeJS.ProcessEnv = ENV) => {
  try {
    return (await run("git", args, { cwd, env, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" })).stdout;
  } catch (e) {
    (e as Error).message = redact((e as Error).message); // the command line carries the installation token
    throw e;
  }
};

/** The top of the repository that holds dir, or undefined when dir is not in one. Spelled as the caller's path when one of dir's parents is the top (git itself resolves symlinks: /var -> /private/var), else as git spells it. */
export async function gitRoot(dir: string): Promise<string | undefined> {
  try {
    const top = (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
    if (!top) return undefined;
    for (let p = resolve(dir), up = dirname(p); ; p = up, up = dirname(p)) {
      try {
        if (realpathSync(p) === resolve(top)) return p; // git prints C:/x on Windows; resolve gives the native C:\x that realpathSync returns
      } catch {
        break;
      }
      if (up === p) break;
    }
    return top;
  } catch {
    return undefined;
  }
}

/** p relative to a git top; both sides are realpath'd, since git resolves symlinks (/var -> /private/var) and the caller's path may not. */
export const relTo = (top: string, p: string): string => {
  const real = (x: string) => { try { return realpathSync(x); } catch { return resolve(x); } };
  return relative(real(top), real(p));
};

const FORMAT = "%H%x00%cI%x00%P%x00%an%x00%s";
const parse = (line: string): Commit => {
  const [sha = "", date = "", parents = "", author = "", subject = ""] = line.split("\0");
  return { sha, short: sha.slice(0, 7), date, subject, author, parents: parents ? parents.split(" ") : [] };
};

/** The commit a ref names, or undefined when it names nothing (or is not a plain ref). */
export async function resolveCommit(root: string, ref: string): Promise<Commit | undefined> {
  if (!REF.test(ref)) return undefined;
  try {
    if (ref.includes("..")) return undefined; // a range is not a ref
    const c = parse((await git(root, ["log", "-1", `--format=${FORMAT}`, `${ref}^{commit}`, "--"])).trim()); // one process: log fails for a ref that names no commit
    return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(c.sha) ? c : undefined; // a range or an empty answer is no commit
  } catch {
    return undefined;
  }
}

/** Commits that touched the artifact folder (rel, "" for the whole repository), newest first, along the first parent of ref; with all, every commit reachable from ref. */
export async function commitsFor(root: string, rel: string, limit: number, ref = "HEAD", all = false): Promise<Commit[]> {
  if (!REF.test(ref) || ref.includes("..")) return []; // a range is not a ref
  try {
    const out = await git(root, ["log", ...(all ? [] : ["--first-parent"]), `-n${limit}`, `--format=${FORMAT}`, ref, "--", rel || "."]);
    return out.split("\n").filter(Boolean).map(parse);
  } catch {
    return []; // a repository with no commit yet, or a ref that names nothing
  }
}

/** The tags `<id>/topic/...` with the commit each names and its date, all from one for-each-ref (an annotated tag is followed to its commit; a lightweight one already is one). A tag of a tag, a tag on a non-commit, and a name past the ref limit (100) are skipped; with `merged`, only tags whose commit is reachable from that ref. */
export async function tagsOf(root: string, id: string, merged?: string, under = "topic/"): Promise<{ name: string; sha: string; date: string }[]> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id)) return [];
  if (merged !== undefined && (!REF.test(merged) || merged.includes(".."))) return [];
  const fmt = "%(refname:short)%00%(objectname)%00%(*objectname)%00%(*objecttype)%00%(creatordate:iso-strict)%00%(*committerdate:iso-strict)";
  const out = await git(root, ["for-each-ref", `--format=${fmt}`, ...(merged ? [`--merged=${merged}`] : []), `refs/tags/${id}/${under}`]).catch(() => "");
  const rows: { name: string; sha: string; date: string }[] = [];
  for (const l of out.split("\n").filter(Boolean)) {
    const [name = "", sha = "", peeled = "", type = "", created = "", committed = ""] = l.split("\0");
    if (name.length > 100 || (type && type !== "commit" && type !== "tag")) continue;
    // Older git peels one level: a tag of a tag is followed to its commit here, so every git gives the same answer.
    const c = type === "tag" ? (await git(root, ["rev-parse", "--verify", "-q", `refs/tags/${name}^{commit}`]).catch(() => "")).trim() : peeled || sha;
    if (!c) continue;
    const date = type === "tag" ? ((await resolveCommit(root, c))?.date ?? "") : committed || created;
    rows.push({ name, sha: c, date });
  }
  return rows;
}

/** Whether the commit itself changed `rel` (not just an older one). */
export async function touches(root: string, rel: string, sha: string): Promise<boolean> {
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha)) return false;
  return (await git(root, ["log", "-1", "--format=%H", sha, "--", rel || "."]).catch(() => "")).trim() === sha;
}

/** Commits of `rel` from `from` (included) up to `to`, by ancestry, not by date. */
export async function membersOf(root: string, rel: string, from: string, to: string): Promise<string[]> {
  if (![from, to].every((x) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(x) || x === "HEAD")) return [];
  const out = await git(root, ["rev-list", to, "--not", `${from}^@`, "--", rel || "."]).catch(() => "");
  return out.split("\n").filter(Boolean);
}

/** Whether `a` is an ancestor of (or is) `b`. */
export async function isAncestor(root: string, a: string, b: string): Promise<boolean> {
  return git(root, ["merge-base", "--is-ancestor", a, b]).then(() => true, () => false);
}

export interface Branch {
  name: string;
  sha: string;
}

/** Local branches and the one checked out (undefined on a detached HEAD). */
export async function branches(root: string): Promise<{ current?: string; list: Branch[] }> {
  const out = await git(root, ["for-each-ref", "--format=%(refname:short)%00%(objectname)", "refs/heads"]);
  const list = out.split("\n").filter(Boolean).map((l) => {
    const [name = "", sha = ""] = l.split("\0");
    return { name, sha };
  });
  const current = (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")).trim() || undefined;
  return { current, list };
}

/** How many commits each side has that the other does not. */
export async function aheadBehind(root: string, a: string, b: string): Promise<{ aOnly: number; bOnly: number }> {
  const [x = "0", y = "0"] = (await git(root, ["rev-list", "--left-right", "--count", `${a}...${b}`])).trim().split(/\s+/);
  return { aOnly: Number(x), bOnly: Number(y) };
}

/** Every commit on the first-parent line of `tip` (a branch's own commits; commits merged in from other branches are not on it). */
export async function firstParentLine(root: string, tip: string): Promise<Set<string>> {
  return new Set((await git(root, ["rev-list", "--first-parent", tip])).split("\n").filter(Boolean));
}

/** The best common ancestor of two commits, or undefined when their histories never meet. */
export async function mergeBase(root: string, a: string, b: string): Promise<string | undefined> {
  return (await git(root, ["merge-base", a, b]).catch(() => "")).trim() || undefined;
}

/** True when some local or remote branch contains the commit; false for one a force-push left behind. */
export async function onBranch(root: string, sha: string): Promise<boolean> {
  return (await git(root, ["for-each-ref", "--count=1", "--format=%(refname)", "--contains", sha, "refs/heads", "refs/remotes"])).trim() !== "";
}

/** The branch each commit is best known by ("feature/cart", "main~2"), or "" when no branch names it. */
export async function branchNames(root: string, shas: string[]): Promise<string[]> {
  if (!shas.length) return [];
  const out = await git(root, ["name-rev", "--name-only", "--refs=refs/heads/*", ...shas]).catch(() => "");
  const names = out.split("\n");
  return shas.map((_, i) => (names[i] && names[i] !== "undefined" ? names[i]! : ""));
}

/** True when the working tree differs from HEAD under rel. */
export async function dirty(root: string, rel: string): Promise<boolean> {
  try {
    return (await git(root, ["status", "--porcelain", "--", rel || "."])).trim() !== "";
  } catch {
    return false;
  }
}

/** The tree SHA of the artifact folder at a commit, or undefined when the folder is not there. */
export async function treeAt(root: string, sha: string, rel: string): Promise<string | undefined> {
  try {
    return (await git(root, ["rev-parse", "--verify", "--quiet", rel ? `${sha}:${rel}` : `${sha}^{tree}`])).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Writes a tree into <dir>/<tree> once; the same tree is the same folder for every commit that has it. Returns the folder.
 * `extraEnv` carries the token (GIT_CONFIG_* variables) so a blob-less mirror can fetch the blobs it lacks. */
export async function checkout(root: string, tree: string, dir: string, extraEnv: NodeJS.ProcessEnv = {}): Promise<string> {
  if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new Error("not a tree SHA");
  const dest = join(dir, tree);
  if (existsSync(dest)) return dest;
  mkdirSync(dir, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "studio-idx-"));
  const out = `${dest}.${tmp.slice(-6)}.tmp`; // unique per call: two requests for the same tree at once must not share a folder
  try {
    // A scratch index keeps the user's own index and working tree untouched.
    const env = { ...ENV, GIT_INDEX_FILE: join(tmp, "index"), GIT_WORK_TREE: tmp, ...extraEnv }; // checkout-index refuses a bare repo without a work tree
    await git(root, ["read-tree", tree], env);
    await git(root, ["-c", "core.autocrlf=false", "checkout-index", "-a", `--prefix=${out.replaceAll("\\", "/")}/`], env);
    mkdirSync(out, { recursive: true }); // a tree with no files still gets a folder
    renameSync(out, dest);
  } catch (e) {
    rmSync(out, { recursive: true, force: true });
    if (!existsSync(dest)) throw e;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return dest;
}

/** Unified diff of some paths (relative to the repository top) between a commit and another commit or the working tree. */
export async function diff(root: string, base: string, head: string, paths: string[]): Promise<string> {
  const tracked = await git(root, ["-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--no-renames", base, ...(head === WORKTREE ? [] : [head]), "--", ...paths]);
  if (head !== WORKTREE) return tracked;
  // git diff skips untracked files: show each as a new file (--no-index exits 1 when the files differ, with the diff on stdout).
  const fresh = (await git(root, ["ls-files", "-z", "--others", "--exclude-standard", "--", ...paths])).split("\0").filter(Boolean);
  let out = tracked;
  for (const f of fresh) {
    try {
      await git(root, ["diff", "--no-index", "--no-color", "--", "/dev/null", f]);
    } catch (e) {
      out += (e as { stdout?: string }).stdout ?? "";
    }
  }
  return out;
}

/** A file's text at a commit, or undefined when it is not there. */
export async function show(root: string, sha: string, path: string): Promise<string | undefined> {
  try {
    return await git(root, ["show", `${sha}:${path}`]);
  } catch {
    return undefined;
  }
}
