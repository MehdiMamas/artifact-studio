// Render keys and blob ids: cheap to import, so the server (main thread) does not load Playwright, sharp or the
// Markdown renderer just to compute a key (#74). render.ts re-exports all of it.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { realInside } from "../format/scan.ts";
import type { Snapshot } from "./snapshot.ts";

export const ASSET_MAX = 10 * 1024 * 1024;

/** Bump when anything that changes pixels or snapshots changes (flags, collector, pre-compile). */
export const ENGINE_VERSION = "3";

export const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

/** Git blob id, so keys match `git hash-object` and the stored history in #15. */
export const blobSha = (b: Uint8Array) => createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex");

export type ReqStatus = Snapshot["requests"][number]["status"];

/** One thing a render read besides its source. `local` deps are artifact paths whose blob can be read again; the rest (outside URLs, blocked navigations) follow from the source alone. */
export interface Dep {
  path: string;
  blob: string;
  local: boolean;
}

/** Render key: engine, size, source blob and dependency blobs. Built from blob ids, so a frame whose inputs did not change keeps its key across commits. */
export const renderKey = (engine: string, w: number, h: number, srcBlob: string, deps: Pick<Dep, "path" | "blob">[]) =>
  sha256(`engine:${engine}\nsize:${w}x${h}@2\nsrc:${srcBlob}\n` + [...new Set(deps.map((r) => `${r.path}:${r.blob}`))].sort().join("\n")); // a set: an asset asked for twice is one dependency

/** Reads an artifact-relative path the way the frame server answers it. */
export function readDep(root: string, rel: string): { status: ReqStatus; body?: Buffer } {
  const abs = resolve(root, ...rel.split("/"));
  // A link inside the root is judged by its target without saying whether an outside target exists.
  if (!lstatSync(abs, { throwIfNoEntry: false })) return { status: "missing" };
  if (!existsSync(abs) || !realInside(root, abs)) return { status: "blocked" };
  const st = statSync(abs);
  if (!st.isFile()) return { status: "missing" };
  if (st.size > ASSET_MAX) return { status: "too-large" };
  return { status: "ok", body: readFileSync(abs) };
}

/** The blob a local dep has in this checkout now ("" when it would not be served). */
export const depBlob = (root: string, rel: string) => {
  const d = readDep(root, rel);
  return d.body ? blobSha(d.body) : "";
};

/** The artifact's font kit is linked into HTML and Markdown frames only. */
export const usesKit = (src: string) => /\.(html|md)$/i.test(src);

/** A marker dep: the key includes which kit (and blob) a frame was rendered with, so adding, changing and removing the kit all change the key. */
export const KIT_DEP = "\0fonts-kit:";

/** The deps a stored render would have if rendered now: local blobs re-read, the kit marker rebuilt from the job (`blobOf` reads a path's blob). */
export function liveDeps(job: { frame: { src: string }; fonts?: string }, stored: Dep[], blobOf: (rel: string) => string): Pick<Dep, "path" | "blob">[] {
  const now = stored.filter((d) => !d.path.startsWith(KIT_DEP)).map((d) => (d.local ? { path: d.path, blob: blobOf(d.path) } : d));
  if (job.fonts && usesKit(job.frame.src)) now.push({ path: KIT_DEP + job.fonts, blob: blobOf(job.fonts) });
  return now;
}
