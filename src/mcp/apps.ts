// Apps (#100 phase 1): a multi-file site in a canvas repo at <canvas root>/apps/<app>/ (app.json plus any files). Every write is
// one git commit of that folder only; its version is the last commit that touched it. Writes take a lock file in the repo's .git
// folder, so two processes that edit the same app conflict instead of overwriting each other.
import { isUtf8 } from "node:buffer";
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { gitRoot } from "../core/compare/git.ts";
import type { AppRow } from "../server/types.ts";
import { git, inside, WriteError } from "./write.ts";

const ajv = new Ajv2020({ allErrors: true });
const checkApp = ajv.compile(JSON.parse(readFileSync(resolve(import.meta.dirname, "../../schema/app.v1.json"), "utf8")));

/** Same as SLUG but no double hyphen (the host is <app>--<canvas>) and no edge hyphen; the schema holds the same pattern. */
export const APP_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEG = /^[A-Za-z0-9_][A-Za-z0-9._@+-]{0,100}$/;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
// Limits: 5 MiB a file, 20 MiB and 500 files a call, 1000 files an app.
export const MAX_FILE = 5 * 1024 * 1024;
export const MAX_CALL = 20 * 1024 * 1024;
export const MAX_CALL_FILES = 500;
export const MAX_APP_FILES = 1000;
const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 30_000;

const bad = (m: string, hint?: string) => new WriteError("INVALID_ARGUMENT", m, hint);
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const posix = (p: string) => p.split(sep).join("/");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const appUrl = (app: string, canvas: string, port = "") => `http://${app}--${canvas}.apps.localhost${port ? `:${port}` : ""}/`;
export const appDir = (root: string, app: string) => join(root, "apps", app);

/** A relative path inside an app: parts of letters, digits and . _ @ + - ; no "..", no leading dot, no empty part; never an artifact.json (it would make the folder a second artifact). */
export function cleanPath(p: unknown): string {
  if (typeof p !== "string" || p.length > 200 || !p.split("/").every((s) => SEG.test(s))) throw bad(`Bad path ${JSON.stringify(p)}.`, "Use a relative path of letters, digits and . _ @ + - ; no .., no part starting with a dot.");
  if (p === "artifact.json" || p.endsWith("/artifact.json")) throw bad("An app file cannot be named artifact.json.");
  return p;
}

const regular = (p: string) => {
  const s = lstatSync(p, { throwIfNoEntry: false });
  return s?.isFile() ? s : undefined;
};

/** app.json as a valid manifest, or undefined. */
export function readManifest(dir: string): Record<string, any> | undefined {
  try {
    const m = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
    return checkApp(m) ? (m as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}
export const entryOf = (m: Record<string, any>): string => m.entry ?? "index.html";

/** The bytes of one app file (a real file inside the app, no links), or undefined; a bad path throws. */
export function readAppFile(root: string, app: string, rel: string): Buffer | undefined {
  const dir = appDir(root, app);
  const abs = join(dir, ...cleanPath(rel).split("/"));
  const st = regular(abs);
  if (!st || st.size > MAX_FILE || !inside(root, dir) || !inside(dir, abs)) return undefined;
  return readFileSync(abs);
}

function walkFiles(dir: string, prefix = "", out: { path: string; size: number }[] = []) {
  for (const e of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    if (!SEG.test(e.name)) continue;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) walkFiles(dir, rel, out);
    else if (e.isFile()) out.push({ path: rel, size: statSync(join(dir, rel)).size });
  }
  return out;
}
const filesOf = (dir: string) => (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ? walkFiles(dir).sort((a, b) => (a.path < b.path ? -1 : 1)) : []);

/** The last commit that touched the app's folder ("" when none). */
export async function versionOf(g: string, root: string, app: string): Promise<string> {
  try {
    return await git(g, ["log", "-1", "--format=%H", "--", posix(join(relative(g, root), "apps", app))]);
  } catch {
    return ""; // a repository with no commit yet
  }
}

export async function listApps(canvases: { id: string; root: string }[], port = ""): Promise<AppRow[]> {
  const rows = await Promise.all(canvases.map(async (c) => {
    let names: string[];
    try {
      names = readdirSync(join(c.root, "apps"));
    } catch {
      return [];
    }
    const g = await gitRoot(c.root);
    return Promise.all(names.filter((n) => APP_ID.test(n)).flatMap((n) => {
      const m = readManifest(appDir(c.root, n));
      return m && m.id === n ? [(async () => ({ canvas: c.id, id: n, title: m.title as string, icon: (m.icon as string | undefined) ?? "", version: g ? await versionOf(g, c.root, n) : "", url: appUrl(n, c.id, port) }))()] : [];
    }));
  }));
  return rows.flat().sort((a, b) => (a.canvas + a.id < b.canvas + b.id ? -1 : 1));
}

// --- writing ---

/** Runs fn holding a lock file in the repository's .git folder (created with flag wx; a lock older than 30 s is taken over). shortcut: two processes that both find a stale lock may both take it; the 30 s makes that a crash-recovery case only. */
async function locked<T>(root: string, fn: (g: string, gd: string) => Promise<T>): Promise<T> {
  const g = await gitRoot(root);
  if (!g) throw new WriteError("REF_NOT_FOUND", "This folder is not inside a git repository.", "Run git init, or use studio new.");
  const gd = await git(g, ["rev-parse", "--absolute-git-dir"]);
  const lock = join(gd, "studio-apps.lock");
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) unlinkSync(lock);
      } catch { /* released meanwhile */ }
      if (Date.now() > until) throw new WriteError("CONFLICT", "Another publish or edit is still running on this canvas.", "Try again in a moment.");
      await sleep(40);
    }
  }
  try {
    return await fn(g, gd);
  } finally {
    try { unlinkSync(lock); } catch { /* gone */ }
  }
}

let seq = 0;
/** Temp file in .git (never inside the app, so a crash leaves nothing to commit), then rename: a link at the target is replaced, not followed. */
function put(gd: string, abs: string, data: Buffer | string) {
  const tmp = join(gd, `studio-apps-${process.pid}-${seq++}.tmp`);
  writeFileSync(tmp, data);
  try {
    renameSync(tmp, abs);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* gone */ }
    throw e;
  }
}
/** A file-system clash (a folder where a file goes, or the reverse) is the caller's mistake. */
const fsBad = (e: unknown) => {
  if (e instanceof WriteError) return e;
  const c = (e as { code?: string }).code;
  return c && ["ENOTDIR", "EISDIR", "EEXIST", "ENOTEMPTY"].includes(c) ? bad("A path clashes with an existing file or folder in the app.", "A file and a folder cannot share a name.") : e;
};

async function commit(g: string, paths: string[], message: string) {
  if (await git(g, ["diff", "--cached", "--name-only", "--", ...paths])) throw new WriteError("CONFLICT", "Something is already staged under this app.", "Commit or unstage it (git restore --staged), then retry.");
  await git(g, ["add", "-A", "--", ...paths]);
  if (!(await git(g, ["status", "--porcelain", "--", ...paths]))) return; // nothing changed
  await git(g, ["commit", "-q", "-m", message, "--", ...paths]);
}
const conflict = (live: string) => new WriteError("CONFLICT", `The app changed: its live version is ${live || "none (not published yet)"}.`, "Read it again (list_files, read_file), then retry with that version as base_version.");
const fresh = (app: string, canvas: string) => {
  if (!APP_ID.test(app) || app.length > 40 || `${app}--${canvas}`.length > 63) throw bad(`Bad app id ${JSON.stringify(app)}.`, "Lowercase letters, digits and single hyphens, and <app>--<canvas> at most 63 characters.");
};
const exists = (root: string, app: string) => {
  const dir = appDir(root, app);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || !inside(root, dir)) throw new WriteError("NOT_FOUND", `No such app: ${app}.`, "list_apps lists them.");
  return dir;
};

export interface PublishArgs {
  app: string;
  title?: string;
  icon?: string;
  files: { path: string; content: string; encoding?: "utf8" | "base64" }[];
  remove?: string[];
  mode?: "patch" | "replace";
  base_version?: string;
  label?: string;
}

/** Creates the app (a title is needed then) or writes a new version of it. In replace mode every file not listed is removed. Returns the new version. */
export async function publish(root: string, canvas: string, a: PublishArgs): Promise<{ version: string }> {
  fresh(a.app, canvas);
  if (a.files.length > MAX_CALL_FILES) throw bad(`At most ${MAX_CALL_FILES} files a call.`);
  const incoming = new Map<string, Buffer>();
  let total = 0;
  for (const f of a.files) {
    const p = cleanPath(f.path);
    if (incoming.has(p)) throw bad(`${p} is listed twice.`);
    if (f.encoding === "base64" && (f.content.length % 4 || !B64.test(f.content))) throw bad(`${p}: content is not valid base64.`);
    const b = Buffer.from(f.content, f.encoding === "base64" ? "base64" : "utf8");
    if (b.length > MAX_FILE) throw bad(`${p} is over ${MAX_FILE / 1024 / 1024} MiB.`);
    if ((total += b.length) > MAX_CALL) throw bad(`A call carries at most ${MAX_CALL / 1024 / 1024} MiB.`, "Publish in several calls (patch mode).");
    incoming.set(p, b);
  }
  const drop = (a.remove ?? []).map(cleanPath);
  if (drop.includes("app.json")) throw bad("app.json cannot be removed.");
  const clash = drop.find((p) => incoming.has(p));
  if (clash) throw bad(`${clash} is both written and removed.`);

  return locked(root, async (g, gd) => {
    const dir = appDir(root, a.app);
    const live = await versionOf(g, root, a.app);
    if (a.base_version !== undefined && a.base_version !== live) throw conflict(live);
    const had = lstatSync(dir, { throwIfNoEntry: false });
    if (had && !had.isDirectory()) throw bad(`apps/${a.app} is not a folder.`);
    let base: unknown;
    if (had) try { base = JSON.parse(readFileSync(join(dir, "app.json"), "utf8")); } catch { /* a new app.json comes with this call, or the manifest check below says so */ }
    const given = incoming.get("app.json");
    incoming.delete("app.json");
    if (given) try { base = JSON.parse(given.toString("utf8")); } catch { throw new WriteError("MANIFEST_INVALID", "app.json is not valid JSON."); }
    const manifest = { ...(isObj(base) ? base : {}), id: a.app, ...(a.title !== undefined ? { title: a.title } : {}), ...(a.icon !== undefined ? { icon: a.icon } : {}) };
    if (manifest.title === undefined) throw bad("title is required to create an app.");
    if (!checkApp(manifest)) throw new WriteError("MANIFEST_INVALID", `app.json: ${ajv.errorsText(checkApp.errors)}.`, "Fields: id, title, icon, entry, network.");

    const have = new Set(filesOf(dir).map((f) => f.path));
    const gone = a.mode === "replace" ? [...have].filter((p) => p !== "app.json" && !incoming.has(p)) : drop.filter((p) => have.has(p));
    const after = new Set([...have, ...incoming.keys(), "app.json"]);
    for (const p of gone) after.delete(p);
    if (!after.has(entryOf(manifest))) throw bad(`The entry file ${entryOf(manifest)} would not exist.`, "Publish it, or set entry in app.json.");
    if (after.size > MAX_APP_FILES) throw bad(`An app holds at most ${MAX_APP_FILES} files.`);

    // shortcut: a file-system clash found while writing leaves the files written so far in place (uncommitted); git restore cleans it.
    try {
      mkdirSync(dir, { recursive: true });
      if (!inside(root, dir)) throw bad("apps/ leads outside the canvas.");
      for (const [p, b] of incoming) {
        const abs = join(dir, ...p.split("/"));
        mkdirSync(dirname(abs), { recursive: true });
        if (!inside(dir, abs)) throw bad(`${p} leads outside the app.`);
        put(gd, abs, b);
      }
      for (const p of gone) {
        const abs = join(dir, ...p.split("/"));
        unlinkSync(abs);
        for (let d = dirname(abs); d !== dir; d = dirname(d)) try { rmdirSync(d); } catch { break; }
      }
      put(gd, join(dir, "app.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    } catch (e) {
      throw fsBad(e);
    }
    await commit(g, [posix(join(relative(g, root), "apps", a.app))], `app ${a.app}: publish${a.label ? `: ${a.label}` : ""}`);
    return { version: await versionOf(g, root, a.app) };
  });
}

/** Replaces text in one file: each old_text must occur exactly once (applied in order); all or nothing. Returns the new version. */
export async function edit(root: string, a: { app: string; base_version: string; path?: string; edits: { old_text: string; new_text: string }[] }): Promise<{ version: string }> {
  return locked(root, async (g, gd) => {
    const live = await versionOf(g, root, a.app);
    if (a.base_version !== live) throw conflict(live);
    const dir = exists(root, a.app);
    const manifest = readManifest(dir);
    if (!manifest) throw new WriteError("MANIFEST_INVALID", "app.json is missing or invalid.");
    const rel = cleanPath(a.path ?? entryOf(manifest));
    const buf = readAppFile(root, a.app, rel);
    if (!buf) throw new WriteError("NOT_FOUND", `No file ${rel} in ${a.app}.`, "list_files lists them.");
    if (buf.includes(0) || !isUtf8(buf)) throw bad(`${rel} is not a text file.`);
    let text = buf.toString("utf8");
    a.edits.forEach((e, i) => {
      if (!e.old_text) throw bad(`edit ${i + 1}: old_text is empty; nothing was written.`);
      const n = text.split(e.old_text).length - 1;
      if (n !== 1) throw bad(`edit ${i + 1}: old_text ${n ? `occurs ${n} times` : "was not found"}; nothing was written.`, n ? "Add surrounding text so it matches once." : "Copy it exactly from read_file.");
      text = text.replace(e.old_text, () => e.new_text);
    });
    if (Buffer.byteLength(text) > MAX_FILE) throw bad(`${rel} would be over ${MAX_FILE / 1024 / 1024} MiB.`);
    if (rel === "app.json") {
      let m: unknown;
      try { m = JSON.parse(text); } catch { throw new WriteError("MANIFEST_INVALID", "app.json would not be valid JSON; nothing was written."); }
      if (!checkApp(m) || (m as { id: string }).id !== a.app) throw new WriteError("MANIFEST_INVALID", `app.json would be invalid: ${checkApp.errors ? ajv.errorsText(checkApp.errors) : "id changed"}; nothing was written.`);
    }
    put(gd, join(dir, ...rel.split("/")), text);
    await commit(g, [posix(join(relative(g, root), "apps", a.app))], `app ${a.app}: edit ${rel}`);
    return { version: await versionOf(g, root, a.app) };
  });
}

export function listFiles(root: string, app: string) {
  return filesOf(exists(root, app));
}

/** Text is cut by characters, a binary file by bytes (returned as base64). */
export function readFile(root: string, app: string, path: string, offset = 0, limit = 200_000) {
  exists(root, app);
  const buf = readAppFile(root, app, path);
  if (!buf) throw new WriteError("NOT_FOUND", `No file ${path} in ${app}.`, "list_files lists them.");
  if (!buf.includes(0) && isUtf8(buf)) {
    const s = buf.toString("utf8");
    return { path, size: buf.length, encoding: "utf8" as const, offset, content: s.slice(offset, offset + limit), next: offset + limit < s.length ? offset + limit : null };
  }
  return { path, size: buf.length, encoding: "base64" as const, offset, content: buf.subarray(offset, offset + Math.min(limit, 400_000)).toString("base64"), next: offset + Math.min(limit, 400_000) < buf.length ? offset + Math.min(limit, 400_000) : null };
}

/** Archives the app: its folder moves to apps/.archive/<app>-<UTC time> in one commit. Git keeps all its history; nothing is hard-deleted. */
export async function deleteApp(root: string, a: { app: string }): Promise<{ version: string; archived: string }> {
  return locked(root, async (g) => {
    const dir = exists(root, a.app);
    const archived = `apps/.archive/${a.app}-${new Date().toISOString().replace(/[-:.]/g, "")}`;
    mkdirSync(join(root, "apps", ".archive"), { recursive: true });
    renameSync(dir, join(root, archived));
    const top = relative(g, root);
    const from = posix(join(top, "apps", a.app));
    const tracked = await git(g, ["ls-files", "--", from]);
    await commit(g, [...(tracked ? [from] : []), posix(join(top, archived))], `app ${a.app}: delete (archived)`);
    return { version: await versionOf(g, root, a.app), archived };
  });
}
