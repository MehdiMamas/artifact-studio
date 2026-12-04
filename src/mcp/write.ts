// The MCP write tools' file and git work (create_frame, update_frame, commit_version). Every path is checked to stay inside the artifact root.
import { execFile } from "node:child_process";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "../core/child-env.ts";
import { gitRoot, relTo } from "../core/compare/git.ts";
import { realInside } from "../core/format/scan.ts";
import { scanFrame } from "../core/format/scan.ts";
import { validate, walk } from "../core/format/validate.ts";

const run = promisify(execFile);

export type WriteCode = "INVALID_ARGUMENT" | "FRAME_NOT_FOUND" | "PAGE_NOT_FOUND" | "MANIFEST_INVALID" | "CONFLICT" | "REF_NOT_FOUND" | "NOT_FOUND";
export class WriteError extends Error {
  code: WriteCode;
  hint?: string;
  constructor(code: WriteCode, message: string, hint?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

export const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.(html|md|svg|puml)$/;
export const MAX_SOURCE = 2 * 1024 * 1024;

/** `p` stays inside `root`: lexically, and (links resolved) at its nearest existing parent. */
export function inside(root: string, p: string): boolean {
  const abs = resolve(p);
  const rel = relative(resolve(root), abs);
  if (rel === ".." || rel.startsWith(`..${sep}`) || resolve(rel) === rel) return false;
  let at = abs;
  while (!existsSync(at)) at = dirname(at);
  return realInside(root, at);
}

const readJson = (p: string): any => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    throw new WriteError("MANIFEST_INVALID", `${p} is missing or not valid JSON.`, "validate_artifact lists the findings.");
  }
};
// Temp file + rename, so a crash never leaves a half-written page.json or artifact.json.
const writeJson = (p: string, v: unknown) => {
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(v, null, 2)}\n`);
  renameSync(tmp, p);
};
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (what: string) => new WriteError("MANIFEST_INVALID", `${what} has the wrong shape.`, "validate_artifact lists the findings.");
/** A page.json whose frames is an array of objects with numeric x and w (the placement math needs them). */
const shapePage = (p: unknown, file: string): { frames: any[] } => {
  if (!isObj(p) || !Array.isArray(p.frames) || p.frames.some((f) => !isObj(f) || !Number.isFinite(f.x) || !Number.isFinite(f.w))) throw bad(file);
  return p as { frames: any[] };
};
/** A frame's src is `frames/<file>` with an allowed extension, nothing else. */
export const FRAME_SRC = (s: unknown): s is string => typeof s === "string" && s.startsWith("frames/") && FILE.test(s.slice(7));
const guard = (root: string, p: string) => {
  if (!inside(root, p)) throw new WriteError("INVALID_ARGUMENT", "That path is outside the artifact.", "Frame files live under pages/<page>/frames/.");
  return p;
};
const check = (root: string) => validate(root).findings.map((f) => ({ code: f.code, severity: f.severity, file: f.file, line: f.line ?? null, frameId: f.frameId ?? null, message: f.message }));

export interface FrameFields {
  title?: string; x?: number; y?: number; w?: number; h?: number; section?: string; state?: string; note?: string;
}

/** The entry at `p` (a link is not followed), or undefined. */
const entry = (p: string) => {
  try {
    return lstatSync(p);
  } catch {
    return undefined;
  }
};

/** Runs the frame checks on the source in a throwaway file beside the target (the same extension), so a source with errors is refused before the real file exists; the frames folder is made here and removed again when the source is refused. */
function precheck(root: string, target: string, source: string) {
  const made: string[] = [];
  for (let d = dirname(target); !existsSync(d); d = dirname(d)) made.push(d);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = join(dirname(target), `.check-${process.pid}-${basename(target)}`);
  try {
    guard(root, dirname(target)); // re-check once the folder exists: a link there would lead out
    writeFileSync(tmp, source, { flag: "wx" });
    try {
      const hits = scanFrame({ root, file: tmp, frameFiles: new Set([...walk(join(root, "pages")), target]) });
      if (hits.length) throw new WriteError("INVALID_ARGUMENT", `The source has ${hits.length} error(s); nothing was written.`, `First: ${hits[0]!.code}${hits[0]!.line ? ` line ${hits[0]!.line}` : ""} ${hits[0]!.message}`);
    } finally {
      unlinkSync(tmp);
    }
  } catch (e) {
    for (const d of made) try { rmdirSync(d); } catch { /* not empty: leave it */ }
    throw e;
  }
}

/** Writes `source` to a temp file in the frames folder, then puts it at `target`: rename replaces a link instead of following it; a new file uses link, which fails when anything (even a dangling link) is there. */
function putFile(target: string, source: string, create: boolean) {
  const tmp = join(dirname(target), `.tmp-${process.pid}-${basename(target)}`);
  writeFileSync(tmp, source, { flag: "wx" });
  try {
    if (create) linkSync(tmp, target);
    else renameSync(tmp, target);
  } catch (e) {
    if ((e as { code?: string }).code === "EEXIST") throw new WriteError("CONFLICT", `${basename(target)} already exists on disk.`, "Pass another file, or update_frame the frame that owns it.");
    throw e;
  } finally {
    if (create || existsSync(tmp)) try { unlinkSync(tmp); } catch { /* already gone */ }
  }
}

/** Writes a new frame file and its page.json row; a page not yet in the manifest is created. Returns the validator's findings. */
export function createFrame(root: string, a: FrameFields & { page: string; id: string; source: string; file?: string }) {
  if (Buffer.byteLength(a.source) > MAX_SOURCE) throw new WriteError("INVALID_ARGUMENT", "The frame source is over 2 MB.");
  const file = a.file ?? `${a.id}.html`;
  if (!FILE.test(file)) throw new WriteError("INVALID_ARGUMENT", "file is a plain name ending in .html, .md, .svg or .puml.");
  const man = join(root, "artifact.json");
  const manifest = readJson(man);
  if (!isObj(manifest) || !Array.isArray(manifest.pages) || manifest.pages.some((x) => typeof x !== "string")) throw bad("artifact.json");
  const pageDir = guard(root, join(root, "pages", a.page));
  const pj = join(pageDir, "page.json");
  const page: { frames: any[]; [k: string]: unknown } = existsSync(pj) ? shapePage(readJson(pj), `pages/${a.page}/page.json`) : { id: a.page, title: a.page, frames: [] };
  if (page.frames.some((f) => f.id === a.id)) throw new WriteError("CONFLICT", `Frame ${a.id} already exists on page ${a.page}.`, "Use update_frame.");
  const src = `frames/${file}`;
  if (page.frames.some((f) => f.src === src)) throw new WriteError("CONFLICT", `${src} is already used by another frame.`, "Pass another file.");
  const row: Record<string, unknown> = {
    id: a.id, title: a.title ?? a.id, src,
    x: a.x ?? (page.frames.length ? Math.max(...page.frames.map((f) => f.x + f.w)) + 80 : 0), y: a.y ?? 0, w: a.w ?? 1280, h: a.h ?? 720,
    ...(a.section ? { section: a.section } : {}), ...(a.state ? { state: a.state } : {}), ...(a.note ? { note: a.note } : {}),
  };
  const target = guard(root, join(pageDir, src));
  if (entry(target)) throw new WriteError("CONFLICT", `${src} already exists on disk.`, "Pass another file, or update_frame the frame that owns it.");
  precheck(root, target, a.source);
  putFile(target, a.source, true);
  page.frames.push(row);
  writeJson(pj, page);
  if (!manifest.pages.includes(a.page)) writeJson(man, { ...manifest, pages: [...manifest.pages, a.page] });
  return { page: a.page, frame: a.id, file: relative(root, target).split(sep).join("/"), row, findings: check(root) };
}

/** Changes a frame's source and/or its page.json row. */
export function updateFrame(root: string, a: FrameFields & { page: string; frame: string; source?: string }) {
  const pj = join(root, "pages", a.page, "page.json");
  guard(root, pj);
  if (!existsSync(pj)) throw new WriteError("PAGE_NOT_FOUND", `No such page: ${a.page}.`);
  const page = shapePage(readJson(pj), `pages/${a.page}/page.json`);
  const row = page.frames.find((f: any) => f.id === a.frame);
  if (!row) throw new WriteError("FRAME_NOT_FOUND", `No frame ${a.frame} on page ${a.page}.`, `Frames: ${page.frames.map((f: any) => f.id).join(", ")}.`);
  const { page: _p, frame: _f, source, ...fields } = a;
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) row[k] = v;
  if (source !== undefined) {
    if (!FRAME_SRC(row.src)) throw new WriteError("INVALID_ARGUMENT", `Frame ${a.frame} has src ${JSON.stringify(row.src)}, which is not frames/<file>; nothing was written.`, "Fix src in page.json first.");
    if (Buffer.byteLength(source) > MAX_SOURCE) throw new WriteError("INVALID_ARGUMENT", "The frame source is over 2 MB.");
    const target = guard(root, join(root, "pages", a.page, row.src));
    if (entry(target)?.isSymbolicLink()) throw new WriteError("INVALID_ARGUMENT", `${row.src} is a link; nothing was written.`, "Replace the link with a real file.");
    precheck(root, target, source);
    putFile(target, source, false);
  }
  writeJson(pj, page);
  return { page: a.page, frame: a.frame, row, findings: check(root) };
}

export const git = async (cwd: string, args: string[]) => {
  try {
    return (await run("git", args, { cwd, env: childEnv({ GIT_TERMINAL_PROMPT: "0" }), encoding: "utf8" })).stdout.trim();
  } catch (e) {
    throw new WriteError("CONFLICT", `git ${args[0]} failed: ${String((e as { stderr?: string }).stderr ?? e).trim().slice(0, 300)}`);
  }
};

/** Commits the artifact folder as `<id> vN wip: ...` or `<id> vN: ...`; a final (not wip) commit is tagged `<id>/vN` and refused while the validator reports errors. */
export async function commitVersion(root: string, id: string, a: { version: number; wip: boolean; summary: string }) {
  const g = await gitRoot(root);
  if (!g) throw new WriteError("REF_NOT_FOUND", "This folder is not inside a git repository.", "Run git init, or use studio new.");
  const tag = `${id}/v${a.version}`;
  if (!a.wip) {
    const bad = check(root).filter((f) => f.severity === "error");
    if (bad.length) throw new WriteError("MANIFEST_INVALID", `${bad.length} validator error(s); fix them before the final commit.`, `First: ${bad[0]!.code} ${bad[0]!.message}`);
    if (await git(g, ["tag", "--list", tag])) throw new WriteError("CONFLICT", `Tag ${tag} already exists.`, "Use the next version number.");
  }
  // Stage only what the write tools make: artifact.json, page.json and frame files. Anything else under root stays out of the commit.
  const top = relTo(g, root).split(sep).join("/");
  const at = top ? `${top}/` : "";
  if (await git(g, ["diff", "--cached", "--name-only", "--", root])) throw new WriteError("CONFLICT", "Something is already staged under the artifact folder.", "Commit or unstage it (git restore --staged), then retry.");
  const mine = /^(artifact\.json|pages\/[^/]+\/(page\.json|frames\/[A-Za-z0-9][A-Za-z0-9._-]*\.(html|md|svg|puml)))$/;
  const files = [...new Set((await git(g, ["ls-files", "-z", "-m", "-o", "-d", "--exclude-standard", "--", root])).split("\0").filter((f) => f.startsWith(at) && mine.test(f.slice(at.length))))];
  if (!files.length) {
    // A final commit right after a wip with no edits: the wip commit already holds the work, so tag it.
    if (a.wip || !(await git(g, ["log", "-1", "--format=%H", "--", root]))) throw new WriteError("CONFLICT", "Nothing to commit in the artifact folder.");
    await git(g, ["tag", tag]);
    return { sha: await git(g, ["rev-parse", "HEAD"]), message: await git(g, ["log", "-1", "--format=%s"]), tag };
  }
  await git(g, ["add", "-A", "--", ...files]);
  const message = `${id} v${a.version}${a.wip ? " wip" : ""}: ${a.summary}`;
  await git(g, ["commit", "-q", "-m", message, "--", ...files]);
  if (!a.wip) await git(g, ["tag", tag]);
  return { sha: await git(g, ["rev-parse", "HEAD"]), message, tag: a.wip ? null : tag };
}
