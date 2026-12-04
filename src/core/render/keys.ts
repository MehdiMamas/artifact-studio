// Render keys and blob ids: cheap to import, so the server (main thread) does not load Playwright, sharp or the
// Markdown renderer just to compute a key (#74). render.ts re-exports all of it.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { realInside } from "../format/scan.ts";
import type { Snapshot } from "./snapshot.ts";

export const ASSET_MAX = 10 * 1024 * 1024;

type ScriptFrame = { scripts?: boolean; network?: string[] };

/** CSP for a frame that opted in to scripts: its own files and inline scripts run; fetch only to declared origins (none: blocked). */
export const scriptCsp = (f: ScriptFrame) =>
  `script-src 'self' 'unsafe-inline'; connect-src ${f.network?.length ? [...new Set(f.network)].sort().join(" ") : "'none'"}; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'`;

/** Appended to the engine id of a script frame only, so its renderKey and cache rows never meet those of a frame without the opt-in (whose keys stay as they were). */
export const scriptSuffix = (f: ScriptFrame) => (f.scripts ? `+js[${[...new Set(f.network ?? [])].sort().join(",")}]` : "");

/** True when a stored render's engine id was made for this frame's script setting. */
export const engineFits = (engine: string, f: ScriptFrame) => (f.scripts ? engine.endsWith(scriptSuffix(f)) : !engine.includes("+js["));

export const CSP = "script-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'";

export const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".json": "application/json",
};

/** Where a script frame is served (the renderer, the frames origin): JavaScript is typed as such there and nowhere else, so the app origin never serves an artifact's .js as a script. */
export const SCRIPT_TYPES: Record<string, string> = { ...TYPES, ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8" };

/** `data-anim-times="0,300,1200"`: at most 8 whole milliseconds, each 0 to 60000. Returns the list, or a message saying what is wrong. */
export function parseAnimTimes(attr: string): number[] | string {
  const parts = attr.split(",").map((x) => x.trim());
  if (parts.length > 8) return `data-anim-times has ${parts.length} values; the most is 8.`;
  const bad = parts.find((x) => !/^\d{1,5}$/.test(x) || Number(x) > 60000);
  if (bad !== undefined) return `data-anim-times value "${bad}" is not a whole number of milliseconds from 0 to 60000.`;
  return [...new Set(parts.map(Number))].sort((a, b) => a - b);
}

export const FORCEABLE = ["hover", "focus", "focus-visible", "focus-within", "active", "visited"];
export interface StateSpec { key: string; pseudo?: string; selector?: string; scheme?: "dark" | "light" }

/** `data-states="hover:.btn,focus:#email,scheme:dark"`: at most 8 states, each a forced pseudo-class on a selector or a colour scheme. Returns the list, or a message saying what is wrong. */
export function parseStates(attr: string): StateSpec[] | string {
  const parts = attr.split(",").map((x) => x.trim());
  if (parts.length > 8) return `data-states has ${parts.length} states; the most is 8.`;
  const out: StateSpec[] = [];
  for (const part of parts) {
    const i = part.indexOf(":");
    const [name, arg] = [part.slice(0, i), part.slice(i + 1).trim()];
    if (i < 0 || !arg) return `data-states value "${part}" is not <state>:<selector>.`;
    if (name === "scheme") {
      if (arg !== "dark" && arg !== "light") return `data-states value "${part}": scheme is "dark" or "light".`;
      out.push({ key: `state=${part}`, scheme: arg });
    } else if (FORCEABLE.includes(name!)) out.push({ key: `state=${part}`, pseudo: name, selector: arg });
    else return `data-states value "${part}": the state is one of ${FORCEABLE.join(", ")} or scheme.`;
  }
  return out.filter((s, k) => out.findIndex((o) => o.key === s.key) === k);
}

/** A render's variants as stored: key ("t=500", "motion=reduce", "state=hover:.btn") -> its images. */
export type Variants = Record<string, { png: string; png1x: string; thumb: string }>;

/** Variant key -> PNG hash without the "sha256:" prefix, from the renders.variants column. */
export const variantHashes = (json: string | null | undefined): Record<string, string> | undefined =>
  json ? Object.fromEntries(Object.entries(JSON.parse(json) as Variants).map(([k, v]) => [k, v.png.replace(/^sha256:/, "")])) : undefined;

/** Bump when anything that changes pixels or snapshots changes (flags, collector, pre-compile). */
export const ENGINE_VERSION = "4";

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
