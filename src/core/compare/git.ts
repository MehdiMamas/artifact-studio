// Git access for comparing: every call is execFile with an argument list (no shell), and refs are checked before they reach git.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
export const WORKTREE = "WORKTREE";
/** A ref name or SHA; the first character is a letter or digit so it can never be read as an option. */
export const REF = /^[A-Za-z0-9][A-Za-z0-9._/@^~-]{0,99}$/;

export interface Commit {
  sha: string;
  short: string;
  date: string;
  subject: string;
  parents: string[];
}

// No user or system config: autocrlf or a pager must not change what a checkout or a diff contains.
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0" };
const git = async (cwd: string, args: string[], env: NodeJS.ProcessEnv = ENV) => (await run("git", args, { cwd, env, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" })).stdout;

/** The top of the repository that holds dir, or undefined when dir is not in one. */
export async function gitRoot(dir: string): Promise<string | undefined> {
  try {
    return (await git(dir, ["rev-parse", "--show-toplevel"])).trim() || undefined;
  } catch {
    return undefined;
  }
}

const FORMAT = "%H%x00%cI%x00%P%x00%s";
const parse = (line: string): Commit => {
  const [sha = "", date = "", parents = "", subject = ""] = line.split("\0");
  return { sha, short: sha.slice(0, 7), date, subject, parents: parents ? parents.split(" ") : [] };
};

/** The commit a ref names, or undefined when it names nothing (or is not a plain ref). */
export async function resolveCommit(root: string, ref: string): Promise<Commit | undefined> {
  if (!REF.test(ref)) return undefined;
  try {
    const sha = (await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim();
    return parse((await git(root, ["log", "-1", `--format=${FORMAT}`, sha])).trim());
  } catch {
    return undefined;
  }
}

/** Commits that touched the artifact folder (rel, "" for the whole repository), newest first, along the first parent. */
export async function commitsFor(root: string, rel: string, limit: number): Promise<Commit[]> {
  try {
    const out = await git(root, ["log", "--first-parent", `-n${limit}`, `--format=${FORMAT}`, "HEAD", "--", rel || "."]);
    return out.split("\n").filter(Boolean).map(parse);
  } catch {
    return []; // a repository with no commit yet
  }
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

/** Writes a tree into <dir>/<tree> once; the same tree is the same folder for every commit that has it. Returns the folder. */
export async function checkout(root: string, tree: string, dir: string): Promise<string> {
  if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new Error("not a tree SHA");
  const dest = join(dir, tree);
  if (existsSync(dest)) return dest;
  mkdirSync(dir, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "studio-idx-"));
  const out = `${dest}.${process.pid}.tmp`;
  try {
    // A scratch index keeps the user's own index and working tree untouched.
    const env = { ...ENV, GIT_INDEX_FILE: join(tmp, "index") };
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
  return git(root, ["diff", "--no-color", "--no-ext-diff", "--no-renames", base, ...(head === WORKTREE ? [] : [head]), "--", ...paths]);
}

/** A file's text at a commit, or undefined when it is not there. */
export async function show(root: string, sha: string, path: string): Promise<string | undefined> {
  try {
    return await git(root, ["show", `${sha}:${path}`]);
  } catch {
    return undefined;
  }
}
