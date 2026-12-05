// Apps (#100 phase 1): a multi-file site in a canvas repo at <canvas root>/apps/<app>/ (app.json plus any files). Every write is
// one git commit of that folder only; its version is the last commit that touched it. Writes take a lock file in the repo's .git
// folder, so two processes that edit the same app conflict instead of overwriting each other.
import { isUtf8 } from "node:buffer";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import lockfile from "proper-lockfile";
import { gitRoot } from "../core/compare/git.ts";
import type { AppRow } from "../server/types.ts";
import { git, inside, WriteError } from "./write.ts";

const ajv = new Ajv2020({ allErrors: true });
const checkApp = ajv.compile(JSON.parse(readFileSync(resolve(import.meta.dirname, "../../schema/app.v1.json"), "utf8")));

/** Same as SLUG but no double hyphen (the host is <app>--<canvas>) and no edge hyphen; the schema holds the same pattern. */
export const APP_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEG = /^[A-Za-z0-9_][A-Za-z0-9._@+-]{0,100}$/;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
// Limits: 5 MiB a file, 20 MiB and 500 files a call, 1000 files and 200 MiB an app.
export const MAX_FILE = 5 * 1024 * 1024;
export const MAX_CALL = 20 * 1024 * 1024;
export const MAX_CALL_FILES = 500;
export const MAX_APP_FILES = 1000;
export const MAX_APP_BYTES = 200 * 1024 * 1024;
const LOCK_WAIT_MS = 10_000;

const bad = (m: string, hint?: string) => new WriteError("INVALID_ARGUMENT", m, hint);
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const posix = (p: string) => p.split(sep).join("/");

export const appUrl = (app: string, canvas: string, port = "") => `http://${app}--${canvas}.apps.localhost${port ? `:${port}` : ""}/`;
export const appDir = (root: string, app: string) => join(root, "apps", app);

/** A relative path inside an app: parts of letters, digits and . _ @ + - ; no "..", no leading dot, no empty part; never an artifact.json (it would make the folder a second artifact). */
export function cleanPath(p: unknown): string {
  if (typeof p !== "string" || p.length > 200 || !p.split("/").every((s) => SEG.test(s)) || p.split("/")[0] === "_studio") throw bad(`Bad path ${JSON.stringify(p)}.`, "Use a relative path of letters, digits and . _ @ + - ; no .., no part starting with a dot, no top folder _studio (the bridge lives there).");
  const low = p.toLowerCase();
  if (low === "artifact.json" || low.endsWith("/artifact.json")) throw bad("An app file cannot be named artifact.json (in any letter case).");
  if (low === "app.json" && p !== "app.json") throw bad("The manifest is app.json, in lower case.");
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
  if (!st || !inside(root, dir) || !inside(dir, abs)) return undefined;
  if (st.size > MAX_FILE) throw bad(`${rel} is too large (${st.size} bytes; the cap is ${MAX_FILE / 1024 / 1024} MiB).`);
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

/** Runs fn holding a proper-lockfile lock (heartbeat, stale detection) on a path in the repository's .git folder. Only the holder releases it; fn gets alive(), which throws once the lock was lost. */
async function locked<T>(root: string, fn: (g: string, gd: string, alive: () => void) => Promise<T>): Promise<T> {
  const g = await gitRoot(root);
  if (!g) throw new WriteError("REF_NOT_FOUND", "This folder is not inside a git repository.", "Run git init, or use studio new.");
  const gd = await git(g, ["rev-parse", "--absolute-git-dir"]);
  let lost: Error | undefined;
  let release: () => Promise<void>;
  try {
    release = await lockfile.lock(join(gd, "studio-apps"), { realpath: false, stale: 10_000, update: 2_000, retries: { retries: LOCK_WAIT_MS / 40, minTimeout: 40, maxTimeout: 40 }, onCompromised: (e) => { lost = e; } });
  } catch (e) {
    if ((e as { code?: string }).code === "ELOCKED") throw new WriteError("CONFLICT", "Another publish or edit is still running on this canvas.", "Try again in a moment.");
    throw e;
  }
  try {
    return await fn(g, gd, () => { if (lost) throw new WriteError("CONFLICT", "The write lock was lost; nothing was committed.", "Retry."); });
  } finally {
    try { await release(); } catch { /* it was compromised: the library already knows */ }
  }
}

let seq = 0;
/** Temp file in .git (never inside the app, so a crash leaves nothing to commit), then rename: a link at the target is replaced, not followed. An existing file keeps its mode. */
function put(gd: string, abs: string, data: Buffer | string) {
  const tmp = join(gd, `studio-apps-${process.pid}-${seq++}.tmp`);
  const old = lstatSync(abs, { throwIfNoEntry: false });
  writeFileSync(tmp, data);
  try {
    if (old?.isFile()) chmodSync(tmp, old.mode & 0o777);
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

const apath = (g: string, root: string, app: string) => posix(join(relative(g, root), "apps", app));

/** Refuses (CONFLICT, naming the paths) when anything under the path is modified, deleted, untracked or staged (stagedOnly: staged only, for delete, which archives the folder as it is): a write must start from a clean app, so a rollback cannot lose someone's work. */
async function requireClean(g: string, path: string, stagedOnly = false) {
  const out = await Promise.all([stagedOnly ? "" : git(g, ["ls-files", "-m", "-d", "-o", "--exclude-standard", "--", path]), git(g, ["diff", "--cached", "--name-only", "--", path])]);
  const names = [...new Set(out.join("\n").split("\n").filter(Boolean))];
  if (names.length) throw new WriteError("CONFLICT", `${path} has uncommitted changes: ${names.slice(0, 10).join(", ")}${names.length > 10 ? ", ..." : ""}.`, "Commit or discard them (git restore, git clean), then retry.");
}
/** Undo a failed write: unstage, restore tracked files, delete what the call created (the app was clean when it began). */
async function rollback(g: string, path: string, tracked: boolean) {
  for (const args of [["reset", "-q", "--", path], ...(tracked ? [["checkout", "--", path]] : []), ["clean", "-fdq", "--", path]]) try { await git(g, args); } catch { /* best effort */ }
}

async function commit(g: string, paths: string[], message: string) {
  await git(g, ["add", "-A", "--", ...paths]);
  if (!(await git(g, ["diff", "--cached", "--name-only", "--", ...paths]))) return; // nothing changed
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

  return locked(root, async (g, gd, alive) => {
    const dir = appDir(root, a.app);
    const path = apath(g, root, a.app);
    const live = await versionOf(g, root, a.app);
    const had = lstatSync(dir, { throwIfNoEntry: false });
    if (had && !had.isDirectory()) throw bad(`apps/${a.app} is not a folder.`);
    // Without base_version a publish creates; an app that exists needs the version it was read at.
    if (a.base_version !== undefined ? a.base_version !== live : had || live) throw conflict(live);
    await requireClean(g, path);
    let base: unknown;
    if (had) try { base = JSON.parse(readFileSync(join(dir, "app.json"), "utf8")); } catch { /* a new app.json comes with this call, or the manifest check below says so */ }
    const given = incoming.get("app.json");
    incoming.delete("app.json");
    if (given) try { base = JSON.parse(given.toString("utf8")); } catch { throw new WriteError("MANIFEST_INVALID", "app.json is not valid JSON."); }
    const manifest = { ...(isObj(base) ? base : {}), id: a.app, ...(a.title !== undefined ? { title: a.title } : {}), ...(a.icon !== undefined ? { icon: a.icon } : {}) };
    if (manifest.title === undefined) throw bad("title is required to create an app.");
    if (!checkApp(manifest)) throw new WriteError("MANIFEST_INVALID", `app.json: ${ajv.errorsText(checkApp.errors)}.`, "Fields: id, title, icon, entry, network, studioLink (false when a page writes </body> inside a script).");

    const have = new Map(filesOf(dir).map((f) => [f.path, f.size]));
    const gone = a.mode === "replace" ? [...have.keys()].filter((p) => p !== "app.json" && !incoming.has(p)) : drop.filter((p) => have.has(p));
    const keep = new Map([...have].filter(([p]) => !gone.includes(p)));
    // Case-insensitive file systems: two names that differ only by case are one file there.
    const lower = new Map<string, string>([...keep.keys()].map((p) => [p.toLowerCase(), p]));
    for (const p of incoming.keys()) {
      const other = lower.get(p.toLowerCase());
      if (other !== undefined && other !== p) throw bad(`${p} differs only by letter case from ${other}.`, "Use one spelling.");
      lower.set(p.toLowerCase(), p);
    }
    // A file where a folder is needed, or a folder where a file goes: found now, before anything is written.
    const all = new Set([...keep.keys(), ...incoming.keys(), "app.json"]);
    for (const q of incoming.keys()) {
      const parts = q.split("/");
      for (let i = 1; i < parts.length; i++) if (all.has(parts.slice(0, i).join("/"))) throw bad(`${q} needs ${parts.slice(0, i).join("/")} to be a folder, but it is a file.`, "A file and a folder cannot share a name.");
      for (const x of all) if (x.startsWith(`${q}/`)) throw bad(`${q} would be a file, but ${x} is inside a folder of that name.`, "A file and a folder cannot share a name.");
    }
    if (!all.has(entryOf(manifest))) throw bad(`The entry file ${entryOf(manifest)} would not exist.`, "Publish it, or set entry in app.json.");
    if (all.size > MAX_APP_FILES) throw bad(`An app holds at most ${MAX_APP_FILES} files.`);
    let bytes = 0;
    for (const [p, n] of keep) if (!incoming.has(p)) bytes += n;
    for (const b of incoming.values()) bytes += b.length;
    if (bytes > MAX_APP_BYTES) throw bad(`An app holds at most ${MAX_APP_BYTES / 1024 / 1024} MiB.`);

    // From the first write on, any failure rolls the folder back to the live version (or to nothing for a new app).
    try {
      if (!inside(root, dir)) throw bad("apps/ leads outside the canvas.");
      for (const p of incoming.keys()) if (!inside(had ? dir : root, join(dir, ...p.split("/")))) throw bad(`${p} leads outside the app.`);
      mkdirSync(dir, { recursive: true });
      for (const p of gone) {
        const abs = join(dir, ...p.split("/"));
        unlinkSync(abs);
        for (let d = dirname(abs); d !== dir; d = dirname(d)) try { rmdirSync(d); } catch { break; }
      }
      for (const [p, b] of incoming) {
        const abs = join(dir, ...p.split("/"));
        mkdirSync(dirname(abs), { recursive: true });
        put(gd, abs, b);
      }
      put(gd, join(dir, "app.json"), `${JSON.stringify(manifest, null, 2)}\n`);
      alive();
      await commit(g, [path], `app ${a.app}: publish${a.label ? `: ${a.label}` : ""}`);
    } catch (e) {
      await rollback(g, path, !!live);
      throw fsBad(e);
    }
    return { version: await versionOf(g, root, a.app) };
  });
}

/** Replaces text in one file: each old_text must occur exactly once (applied in order); all or nothing. Returns the new version. */
export async function edit(root: string, a: { app: string; base_version: string; path?: string; edits: { old_text: string; new_text: string }[] }): Promise<{ version: string }> {
  return locked(root, async (g, gd, alive) => {
    const live = await versionOf(g, root, a.app);
    if (a.base_version !== live) throw conflict(live);
    const dir = exists(root, a.app);
    const path = apath(g, root, a.app);
    await requireClean(g, path);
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
      const entry = entryOf(m as Record<string, any>);
      if (!filesOf(dir).some((f) => f.path === entry)) throw bad(`The entry file ${entry} does not exist; nothing was written.`, "Publish it first, or set entry to a file of the app.");
    }
    try {
      put(gd, join(dir, ...rel.split("/")), text);
      alive();
      await commit(g, [path], `app ${a.app}: edit ${rel}`);
    } catch (e) {
      await rollback(g, path, true);
      throw fsBad(e);
    }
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

/** Archives the app: its folder moves to apps/.archive/<app>-<UTC time> in one commit. Git keeps all its history; nothing is hard-deleted. With base_version, refused (CONFLICT) when the app changed since. */
export async function deleteApp(root: string, a: { app: string; base_version?: string }): Promise<{ version: string; archived: string }> {
  return locked(root, async (g, _gd, alive) => {
    const dir = exists(root, a.app);
    const from = apath(g, root, a.app);
    const live = await versionOf(g, root, a.app);
    if (a.base_version !== undefined && a.base_version !== live) throw conflict(live);
    await requireClean(g, from, true);
    const archived = `apps/.archive/${a.app}-${new Date().toISOString().replace(/[-:.]/g, "")}`;
    const to = join(root, archived);
    const top = relative(g, root);
    const tracked = !!(await git(g, ["ls-files", "--", from]));
    mkdirSync(join(root, "apps", ".archive"), { recursive: true });
    renameSync(dir, to);
    try {
      alive();
      await commit(g, [...(tracked ? [from] : []), posix(join(top, archived))], `app ${a.app}: delete (archived)`);
    } catch (e) {
      try { await git(g, ["reset", "-q", "--", from, posix(join(top, archived))]); } catch { /* best effort */ }
      renameSync(to, dir);
      throw e;
    }
    return { version: await versionOf(g, root, a.app), archived };
  });
}
