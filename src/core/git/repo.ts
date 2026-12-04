// Canvas repositories (#59): every canvas is its own GitHub repository, MehdiMamas/<name>-canvas with the topic studio-canvas, cloned to <hub>/<name>.
// These calls run git and gh as the person (their credential helper, their gh sign-in), unlike core/compare/git.ts, which blocks user config on purpose.
// Studio never installs or signs in for the person: a failed check names the exact command to run instead.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "../child-env.ts";
import { redact } from "./mirror.ts";

const exec = promisify(execFile);
export const TOPIC = "studio-canvas";
export const SUFFIX = "-canvas";

/** Runs git or gh; tests give their own. */
export type Run = (cmd: "git" | "gh", args: string[], cwd?: string) => Promise<string>;

// The person's own git config and credential helper, but never a prompt: a missing sign-in fails and the first-run checks say how to fix it.
const ENV = () => childEnv({ GIT_TERMINAL_PROMPT: "0", ...(process.env.GH_CONFIG_DIR ? { GH_CONFIG_DIR: process.env.GH_CONFIG_DIR } : {}) });
export const run: Run = async (cmd, args, cwd) => {
  try {
    return (await exec(cmd, args, { cwd, env: ENV(), maxBuffer: 64 * 1024 * 1024, encoding: "utf8", timeout: 10 * 60_000 })).stdout;
  } catch (e) {
    const err = e as Error & { stderr?: string };
    err.message = redact(`${err.message}\n${err.stderr ?? ""}`);
    throw err;
  }
};

/** Why a git command failed, in a form the screens can branch on. */
export function classify(message: string): "offline" | "not-fast-forward" | "refused" {
  // GitHub answering 401/403 is a refusal even though git words it "unable to access".
  if (/error: 40[13]\b|HTTP 40[13]|Permission denied|Authentication failed|could not read Username|denied to/i.test(message)) return "refused";
  if (/Could not resolve host|unable to access|Connection (timed out|refused|reset)|Failed to connect|early EOF|Network is unreachable|Temporary failure in name resolution|TLS connection|SSL_ERROR|dial tcp/i.test(message)) return "offline";
  if (/non-fast-forward|fetch first|\(non-fast-forward\)|tip of your current branch is behind|Updates were rejected because/i.test(message)) return "not-fast-forward";
  return "refused";
}

/** `<name>` as a canvas name: lowercase letters, digits and single dashes. */
export const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const nameOk = (name: string) => name.length <= 60 && NAME.test(name);

// ---- first-run checks ----

export interface Check {
  id: "git" | "gh" | "auth" | "helper" | "identity";
  ok: boolean;
  /** What was found, e.g. "git 2.51.0". */
  found?: string;
  /** Exact commands for the person to run, never run by Studio. */
  fix: string[];
}

const win = () => process.platform === "win32";
/** git 2.25 is the floor for `clone --filter=blob:none`. */
export const GIT_MIN: [number, number] = [2, 25];
export const gitOk = (v: string) => {
  const m = /(\d+)\.(\d+)/.exec(v);
  return !!m && (Number(m[1]) > GIT_MIN[0] || (Number(m[1]) === GIT_MIN[0] && Number(m[2]) >= GIT_MIN[1]));
};

/** The four things a laptop needs before Studio can open a canvas; each has its own screen and command. Node is a README step: Studio is already running. */
export async function checks(r: Run = run): Promise<Check[]> {
  const out: Check[] = [];
  const gitFix = [win() ? "winget install --id Git.Git --scope user" : "brew install git"];
  const ghFix = [win() ? "winget install --id GitHub.cli --scope user" : "brew install gh"];
  const v = await r("git", ["--version"]).then((s) => s.trim(), () => undefined);
  out.push({ id: "git", ok: !!v && gitOk(v), ...(v ? { found: v } : {}), fix: gitFix });
  const gh = await r("gh", ["--version"]).then((s) => s.split("\n")[0]!.trim(), () => undefined);
  out.push({ id: "gh", ok: !!gh, ...(gh ? { found: gh } : {}), fix: ghFix });
  // A classic token lists its scopes and needs repo; a fine-grained token lists none, so its repo access is tried instead.
  const auth = gh ? await r("gh", ["auth", "status"]).then((s) => s, (e: Error) => `ERR ${e.message}`) : undefined;
  const signed = !!auth && !auth.startsWith("ERR") && /Logged in/i.test(auth);
  const scopes = /Token scopes:(.*)/i.exec(auth ?? "")?.[1];
  const scope = signed && (scopes ? /'repo'/.test(scopes) : await r("gh", ["api", "user/repos?per_page=1", "--jq", "length"]).then(() => true, () => false));
  out.push({ id: "auth", ok: scope, ...(signed ? { found: scope ? "signed in, repo access" : "signed in, no repo access" } : {}), fix: signed ? ["gh auth refresh -s repo"] : ["gh auth login"] });
  const helper = await r("git", ["config", "--get-regexp", "^credential\\..*helper$"]).then((s) => s, () => "");
  out.push({ id: "helper", ok: /gh auth git-credential/.test(helper), fix: ["gh auth setup-git"] });
  // A new canvas makes a commit, which needs a name and an email.
  const who = await r("git", ["config", "user.name"]).then((n) => n.trim(), () => "");
  const mail = await r("git", ["config", "user.email"]).then((n) => n.trim(), () => "");
  out.push({ id: "identity", ok: !!who && !!mail, fix: ['git config --global user.name "Your Name"', 'git config --global user.email "you@example.com"'] });
  return out;
}

// ---- the canvas list ----

export interface CanvasRepo {
  /** owner/<name>-canvas */
  repo: string;
  owner: string;
  /** The canvas name without the -canvas suffix. */
  name: string;
  private: boolean;
  pushedAt: string;
  mine: boolean;
}

interface GhRepo {
  name: string;
  owner: { login: string } | string;
  isPrivate?: boolean;
  private?: boolean;
  pushedAt?: string;
  pushed_at?: string;
  topics?: string[];
}

const toRepo = (x: GhRepo, me: string): CanvasRepo | undefined => {
  const owner = typeof x.owner === "string" ? x.owner : x.owner.login;
  if (!x.name.endsWith(SUFFIX)) return undefined;
  return { repo: `${owner}/${x.name}`, owner, name: x.name.slice(0, -SUFFIX.length), private: x.isPrivate ?? x.private ?? true, pushedAt: x.pushedAt ?? x.pushed_at ?? "", mine: owner === me };
};

/** The signed-in login. */
export const whoami = async (r: Run = run) => (await r("gh", ["api", "user", "--jq", ".login"])).trim();

/** Own canvases by topic, then the ones shared with the person (collaborator or organisation member), filtered by topic. */
export async function listCanvases(me: string, r: Run = run): Promise<CanvasRepo[]> {
  const own = JSON.parse(await r("gh", ["repo", "list", me, "--topic", TOPIC, "-L", "200", "--json", "name,owner,isPrivate,pushedAt"])) as GhRepo[];
  const shared = (await r("gh", ["api", "user/repos?affiliation=collaborator,organization_member&per_page=100", "--paginate", "--jq", `.[] | select(.topics | index("${TOPIC}")) | {name, owner: .owner.login, private, pushed_at}`])).split("\n").filter(Boolean).map((l) => JSON.parse(l) as GhRepo);
  const seen = new Set<string>();
  const out: CanvasRepo[] = [];
  for (const x of [...own, ...shared]) {
    const c = toRepo(x, me);
    if (c && !seen.has(c.repo)) {
      seen.add(c.repo);
      out.push(c);
    }
  }
  return out.sort((a, b) => b.pushedAt.localeCompare(a.pushedAt));
}

/** A folder name that stays inside the hub: never "..", never a leading dash. */
export const folderOk = (f: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f) && !f.includes("..");

/** The folder a canvas gets in the hub: its name, or <owner>-<name> when another owner already uses the name. */
export function folderFor(c: Pick<CanvasRepo, "owner" | "name">, all: Pick<CanvasRepo, "owner" | "name">[], me: string): string {
  const clash = all.some((o) => o.name === c.name && o.owner !== c.owner);
  return clash && c.owner !== me ? `${c.owner}-${c.name}` : c.name;
}

// ---- the local copy ----

/** The origin URL of a folder's repository, or undefined when it has none (or is no repository). */
export async function originOf(dir: string, r: Run = run): Promise<string | undefined> {
  if (!existsSync(join(dir, ".git"))) return undefined;
  return (await r("git", ["remote", "get-url", "origin"], dir).then((s) => s.trim(), () => "")) || undefined;
}

/** Sync check for the plan filter: does this repository's config name an origin? (A worktree's .git is a file; its origin lives in the main repo, so a file counts as linked.) */
export function hasOrigin(dir: string): boolean {
  try {
    return !statSync(join(dir, ".git")).isDirectory() || /\[remote "origin"\]/.test(readFileSync(join(dir, ".git", "config"), "utf8"));
  } catch {
    return false;
  }
}

/** owner/repo of a GitHub URL (https or ssh), or undefined. */
export const repoOfUrl = (url: string) => /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url)?.[1];

/**
 * Clones a canvas into <hub>/<folder>: a blobless clone (history and trees now, file contents when a frame needs them) into a temporary folder that is renamed when it is whole,
 * so an interrupted clone leaves no folder behind.
 */
export async function cloneCanvas(hub: string, repo: string, folder: string, r: Run = run, url = `https://github.com/${repo}.git`): Promise<string> {
  const dest = join(hub, folder);
  if (existsSync(dest)) throw new Error(`${dest} already exists.`);
  mkdirSync(hub, { recursive: true });
  const tmp = mkdtempSync(join(hub, `.cloning-${folder}-`));
  try {
    await r("git", ["clone", "--filter=blob:none", url, tmp]);
    renameSync(tmp, dest);
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
  return dest;
}

/** What the first commit of a new canvas holds: one page with one frame, so the viewer has something to open. */
export function seedCanvas(dir: string, name: string): void {
  const put = (rel: string, text: string) => {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  const title = name.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
  put("artifact.json", `${JSON.stringify({ schemaVersion: 1, id: name, title, pages: ["cover"] }, null, 2)}\n`);
  put("pages/cover/page.json", `${JSON.stringify({ id: "cover", title: "Cover", frames: [{ id: "cover", title, src: "frames/cover.html", x: 0, y: 0, w: 1100, h: 700 }] }, null, 2)}\n`);
  put("pages/cover/frames/cover.html", `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${title}</title>\n</head>\n<body>\n<h1>${title}</h1>\n</body>\n</html>\n`);
}

/** A new canvas: check the name against the repo list, create the private repo with the topic, clone, first commit, push. Returns the folder. */
export async function createCanvas(hub: string, me: string, name: string, existing: CanvasRepo[], r: Run = run): Promise<string> {
  if (!nameOk(name)) throw new Error("A canvas name is lowercase letters, digits and dashes.");
  if (existing.some((c) => c.owner === me && c.name === name)) throw new Error(`${me}/${name}${SUFFIX} already exists. Open it from My canvases.`);
  const full = `${me}/${name}${SUFFIX}`;
  // A folder left by a failed earlier try (its origin is this repository) is finished instead of refused.
  const left = existsSync(join(hub, name)) && repoOfUrl((await originOf(join(hub, name), r)) ?? "")?.toLowerCase() === full.toLowerCase();
  if (existsSync(join(hub, name)) && !left) throw new Error(`${join(hub, name)} already exists.`);
  await r("gh", ["repo", "create", full, "--private"]).catch(async (e: Error) => {
    // A retry after a failed step reuses the repository it made, but only while it is still empty; it is never deleted.
    const empty = await r("gh", ["api", `repos/${full}/commits?per_page=1`]).then(() => false, () => true);
    const exists = await r("gh", ["repo", "view", full, "--json", "name"]).then(() => true, () => false);
    if (!(exists && empty)) throw e;
  });
  await r("gh", ["repo", "edit", full, "--add-topic", TOPIC]);
  const dest = left ? join(hub, name) : await cloneCanvas(hub, full, name, r);
  if (!existsSync(join(dest, "artifact.json"))) seedCanvas(dest, name);
  await r("git", ["add", "-A"], dest);
  if ((await r("git", ["status", "--porcelain"], dest)).trim()) await r("git", ["commit", "-m", `${name} v1 wip: new canvas`], dest);
  await r("git", ["push", "-u", "origin", "HEAD"], dest);
  return dest;
}

// ---- push (the push watcher) ----

export type PushState = { state: "pushed" } | { state: "detached" } | { state: "queued"; error: string } | { state: "rejected"; error: string; notFastForward: boolean };

/** Commits (and lightweight tags) the branch has that its upstream lacks: what a push would send. Local only, so it works offline. */
export async function unpushed(root: string, r: Run = run): Promise<{ commits: string[]; tags: string[] }> {
  const commits = (await r("git", ["rev-list", "@{u}..HEAD"], root).catch(() => "")).split("\n").filter(Boolean);
  if (!commits.length) return { commits, tags: [] };
  const set = new Set(commits);
  const refs = (await r("git", ["for-each-ref", "refs/tags", "--format=%(refname:strip=2)%00%(objectname)%00%(*objectname)"], root)).split("\n").filter(Boolean);
  const tags = refs.map((l) => l.split("\0") as [string, string, string]).filter(([, o, peeled]) => set.has(peeled || o)).map(([t]) => t);
  return { commits, tags };
}

/**
 * Pushes the branch and the tags on the commits it sends in one atomic push: all hub tags are lightweight, so --follow-tags would skip them.
 * Network trouble is "queued" (retried later); anything else GitHub says is "rejected" and is never retried.
 */
export async function push(root: string, r: Run = run): Promise<PushState> {
  const branch = (await r("git", ["symbolic-ref", "--short", "HEAD"], root).catch(() => "")).trim();
  if (!branch) return { state: "detached" }; // not on a branch: nothing to send, and never an error that stops the server
  const { tags } = await unpushed(root, r);
  try {
    await r("git", ["push", "--atomic", "origin", branch, ...tags.map((t) => `refs/tags/${t}`)], root);
    return { state: "pushed" };
  } catch (e) {
    const message = (e as Error).message;
    const kind = classify(message);
    return kind === "offline" ? { state: "queued", error: message } : { state: "rejected", error: message, notFastForward: kind === "not-fast-forward" };
  }
}

/** Files the operating system makes by itself (Finder, Explorer): they never count as work, so they must not stop an offload. A fixed list: add a name here only for such a file. */
const NOISE = /^(!!|\?\?) (.*\/)?(\.DS_Store|Thumbs\.db|desktop\.ini)$/;

/** The checks that need no network, on a folder that may be taking writes: why removing it would lose something, or undefined. Run again on the renamed folder just before it is deleted. */
export async function localReason(root: string, r: Run = run): Promise<string | undefined> {
  if (!(await originOf(root, r))) return "it has no GitHub repo";
  if ((await r("git", ["status", "--porcelain", "--ignored", "-uall"], root)).split("\n").some((l) => l.trim() && !NOISE.test(l))) return "it has local changes, ignored files or a nested repository"; // a nested repo shows as an untracked folder
  if ((await r("git", ["submodule", "status"], root)).trim()) return "it has submodules";
  if ((await r("git", ["stash", "list"], root)).trim()) return "it has a stash";
  const refs = (await r("git", ["for-each-ref", "--format=%(refname)"], root)).split("\n").filter(Boolean);
  if (refs.some((n) => !/^refs\/(heads|tags|remotes)\//.test(n))) return "it has refs other than branches and tags (notes, replace, ...)";
  if ((await r("git", ["rev-list", "--branches", "--tags", "HEAD", "--not", "--remotes"], root)).trim()) return "it has commits GitHub does not have";
  return undefined;
}

/** Why a canvas must stay on this laptop, or undefined when removing the clone loses nothing: the local checks pass, and GitHub itself (not what the last fetch left) has every branch head and every tag with the same SHA. */
export async function keepReason(root: string, r: Run = run): Promise<string | undefined> {
  const local = await localReason(root, r);
  if (local) return local;
  let remote: string;
  try {
    await r("git", ["fetch", "--quiet", "--prune", "--no-tags", "origin"], root); // the remote-tracking refs then say what GitHub has now: a branch it lost no longer counts as pushed
    remote = await r("git", ["ls-remote", "origin"], root);
  } catch {
    return "GitHub did not answer";
  }
  const there = new Map(remote.split("\n").filter(Boolean).map((l) => { const [sha, ref] = l.split("\t"); return [ref, sha] as const; }));
  const mine = (await r("git", ["for-each-ref", "--format=%(objectname) %(refname)", "refs/tags"], root)).split("\n").filter(Boolean);
  if (mine.some((l) => there.get(l.slice(41)) !== l.slice(0, 40))) return "it has tags GitHub does not have";
  // The fetch above may have moved remote-tracking refs, so the commits are counted again.
  return (await r("git", ["rev-list", "--branches", "--tags", "HEAD", "--not", "--remotes"], root)).trim() ? "it has commits GitHub does not have" : undefined;
}

/** Whether a commit is on origin: "none" when the repository has no origin at all (a local-only folder). Used before a permanent link is given out. */
export async function onOrigin(root: string, sha: string, r: Run = run): Promise<"yes" | "no" | "none"> {
  if (!(await r("git", ["remote", "get-url", "origin"], root).then(() => true, () => false))) return "none";
  const out = await r("git", ["branch", "-r", "--contains", sha], root).catch(() => "");
  return out.trim() ? "yes" : "no";
}

// ---- sync (the fetch poller and the Sync action) ----

/** Fetches origin so ahead/behind are current. Never touches the working tree. Offline and refused are told apart from success. */
export async function fetchCanvas(root: string, r: Run = run): Promise<"ok" | "offline" | "refused"> {
  try {
    await r("git", ["fetch", "--quiet", "origin"], root);
    return "ok";
  } catch (e) {
    return classify((e as Error).message) === "offline" ? "offline" : "refused";
  }
}

/** Commits the upstream has that this branch lacks. Local only (uses what the last fetch brought). */
export async function behind(root: string, r: Run = run): Promise<number> {
  return Number((await r("git", ["rev-list", "--count", "HEAD..@{u}"], root).catch(() => "0")).trim()) || 0;
}

export type SyncResult =
  | { result: "up-to-date" | "fast-forwarded" | "detached" }
  | { result: "rebased"; message?: string } // a message: the commits are rebased but their tags could not follow
  | { result: "waiting" | "conflict" | "failed" | "offline" | "refused"; message: string };

const paths = (z: string) => z.split("\0").filter(Boolean);
/** Files with local edits (tracked or not), renames included. */
async function dirtyFiles(root: string, r: Run): Promise<Set<string>> {
  const out = new Set<string>();
  const e = paths(await r("git", ["status", "--porcelain", "-z", "-uall"], root));
  for (let i = 0; i < e.length; i++) {
    const x = e[i]!;
    out.add(x.slice(3));
    if (/^[RC]/.test(x)) out.add(e[++i] ?? ""); // a rename lists its old path as the next entry
  }
  return out;
}

/**
 * Brings the branch level with origin, never with --force and never losing local work:
 * only behind: fast-forward (a dirty tree too, when the edited files are not among the incoming ones, otherwise it waits);
 * diverged: rebase onto origin, and on any failure abort so the folder is exactly as it was.
 */
export async function syncCanvas(root: string, r: Run = run): Promise<SyncResult> {
  const branch = (await r("git", ["symbolic-ref", "--short", "HEAD"], root).catch(() => "")).trim();
  if (!branch) return { result: "detached" };
  const f = await fetchCanvas(root, r);
  if (f !== "ok") return { result: f, message: f === "offline" ? "No network." : "GitHub refused the fetch." };
  const n = await behind(root, r);
  if (!n) return { result: "up-to-date" };
  const dirty = await dirtyFiles(root, r);
  const mine = (await unpushed(root, r)).commits;
  if (!mine.length) {
    const incoming = new Set(paths(await r("git", ["diff", "--name-only", "-z", "HEAD", "@{u}"], root)));
    if ([...dirty].some((p) => incoming.has(p))) return { result: "waiting", message: "Files edited here are also changed on GitHub. Commit or discard them, then sync again." };
    try {
      await r("git", ["merge", "--ff-only", "@{u}"], root);
      return { result: "fast-forwarded" };
    } catch {
      return { result: "waiting", message: "Git would not fast-forward over the edits in this folder. Commit or discard them, then sync again." };
    }
  }
  if (dirty.size) return { result: "waiting", message: "This folder has uncommitted edits, which a rebase cannot carry. Commit or discard them, then sync again." };
  // Tags are lightweight and sit on the commits about to be rewritten: remember them to move them to their rebased twins.
  const tagRows = (await r("git", ["for-each-ref", "refs/tags", "--format=%(refname:strip=2)%00%(objectname)%00%(*objectname)"], root)).split("\n").filter(Boolean).map((l) => l.split("\0") as [string, string, string]);
  try {
    await r("git", ["rebase", "@{u}"], root);
  } catch (e) {
    const m = (e as Error).message;
    await r("git", ["rebase", "--abort"], root).catch(() => {});
    if (/CONFLICT|could not apply|Resolve all conflicts/i.test(m)) return { result: "conflict", message: "The rebase hit a conflict, so Studio stopped and left this folder as it was. Nothing changed on GitHub; resolve it by hand." };
    return { result: "failed", message: `The rebase failed, so Studio left this folder as it was: ${m.split("\n").find((l) => l.trim()) ?? "git gave no reason"}` };
  }
  // shortcut: tags follow by position, and only when no commit was dropped as already upstream; upgrade if rebases that drop commits matter.
  const after = (await unpushed(root, r)).commits;
  const moving = tagRows.filter(([, o, peeled]) => !peeled && mine.includes(o));
  if (after.length !== mine.length) return moving.length ? { result: "rebased", message: `Rebased, but ${moving.length} tag${moving.length === 1 ? "" : "s"} (${moving.map(([t]) => t).join(", ")}) stayed on the old commits because the commit count changed. Move them by hand.` } : { result: "rebased" };
  for (const [t, o] of moving) await r("git", ["tag", "-f", t, after[mine.indexOf(o)]!], root);
  return { result: "rebased" };
}
