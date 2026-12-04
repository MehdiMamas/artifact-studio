// The MCP write tools' file and git work (create_frame, update_frame, commit_version). Every path is checked to stay inside the artifact root.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "../core/child-env.ts";
import { gitRoot } from "../core/compare/git.ts";
import { realInside } from "../core/format/scan.ts";
import { validate } from "../core/format/validate.ts";

const run = promisify(execFile);

export type WriteCode = "INVALID_ARGUMENT" | "FRAME_NOT_FOUND" | "PAGE_NOT_FOUND" | "MANIFEST_INVALID" | "CONFLICT" | "REF_NOT_FOUND";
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
const writeJson = (p: string, v: unknown) => writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`);
const guard = (root: string, p: string) => {
  if (!inside(root, p)) throw new WriteError("INVALID_ARGUMENT", "That path is outside the artifact.", "Frame files live under pages/<page>/frames/.");
  return p;
};
const check = (root: string) => validate(root).findings.map((f) => ({ code: f.code, severity: f.severity, file: f.file, line: f.line ?? null, frameId: f.frameId ?? null, message: f.message }));

export interface FrameFields {
  title?: string; x?: number; y?: number; w?: number; h?: number; section?: string; state?: string; note?: string;
}

/** Writes a new frame file and its page.json row; a page not yet in the manifest is created. Returns the validator's findings. */
export function createFrame(root: string, a: FrameFields & { page: string; id: string; source: string; file?: string }) {
  if (Buffer.byteLength(a.source) > MAX_SOURCE) throw new WriteError("INVALID_ARGUMENT", "The frame source is over 2 MB.");
  const file = a.file ?? `${a.id}.html`;
  if (!FILE.test(file)) throw new WriteError("INVALID_ARGUMENT", "file is a plain name ending in .html, .md, .svg or .puml.");
  const man = join(root, "artifact.json");
  const manifest = readJson(man);
  const pageDir = guard(root, join(root, "pages", a.page));
  const pj = join(pageDir, "page.json");
  let page: { id: string; title: string; frames: any[] };
  if (existsSync(pj)) page = readJson(pj);
  else page = { id: a.page, title: a.page, frames: [] };
  if (page.frames.some((f) => f.id === a.id)) throw new WriteError("CONFLICT", `Frame ${a.id} already exists on page ${a.page}.`, "Use update_frame.");
  const src = `frames/${file}`;
  if (page.frames.some((f) => f.src === src)) throw new WriteError("CONFLICT", `${src} is already used by another frame.`, "Pass another file.");
  const row: Record<string, unknown> = {
    id: a.id, title: a.title ?? a.id, src,
    x: a.x ?? (page.frames.length ? Math.max(...page.frames.map((f) => f.x + f.w)) + 80 : 0), y: a.y ?? 0, w: a.w ?? 1280, h: a.h ?? 720,
    ...(a.section ? { section: a.section } : {}), ...(a.state ? { state: a.state } : {}), ...(a.note ? { note: a.note } : {}),
  };
  const target = guard(root, join(pageDir, src));
  mkdirSync(dirname(target), { recursive: true });
  guard(root, dirname(target)); // re-check once the folder exists: a link there would lead out
  writeFileSync(target, a.source);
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
  const page = readJson(pj);
  const row = page.frames.find((f: any) => f.id === a.frame);
  if (!row) throw new WriteError("FRAME_NOT_FOUND", `No frame ${a.frame} on page ${a.page}.`, `Frames: ${page.frames.map((f: any) => f.id).join(", ")}.`);
  const { page: _p, frame: _f, source, ...fields } = a;
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) row[k] = v;
  if (source !== undefined) {
    if (Buffer.byteLength(source) > MAX_SOURCE) throw new WriteError("INVALID_ARGUMENT", "The frame source is over 2 MB.");
    writeFileSync(guard(root, join(root, "pages", a.page, row.src)), source);
  }
  writeJson(pj, page);
  return { page: a.page, frame: a.frame, row, findings: check(root) };
}

const git = async (cwd: string, args: string[]) => {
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
  await git(g, ["add", "-A", "--", root]);
  if (!(await git(g, ["status", "--porcelain", "--", root]))) throw new WriteError("CONFLICT", "Nothing to commit in the artifact folder.");
  const message = `${id} v${a.version}${a.wip ? " wip" : ""}: ${a.summary}`;
  await git(g, ["commit", "-q", "-m", message, "--", root]);
  if (!a.wip) await git(g, ["tag", tag]);
  return { sha: await git(g, ["rev-parse", "HEAD"]), message, tag: a.wip ? null : tag };
}
