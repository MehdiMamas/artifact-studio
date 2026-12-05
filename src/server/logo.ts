// The logo and status of a canvas card on the home. The logo is found by a fixed order (first hit wins) and served by /api/canvases/:folder/logo;
// the page never probes. Everything here reads the canvas folder only and never leaves it.
import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { TYPES } from "../core/render/keys.ts";
import { inside } from "../mcp/write.ts";
import { readManifest } from "../mcp/apps.ts";

export const MAX_LOGO = 512 * 1024;
const EXTS = [".svg", ".png", ".webp", ".ico"];
const BASES = ["logo", "shared/img/logo", "assets/logo", "favicon", "shared/img/favicon"];
export const LOGO_TYPES: Record<string, string> = { ...TYPES, ".ico": "image/x-icon" };

export interface Logo { kind: "emoji" | "file" | "none"; value: string }
export interface Status { state: "wip" | "checked"; version: string }

/** A file of the canvas that may be a logo: a real file (no link) inside the folder, an image type, at most MAX_LOGO bytes. */
export const usable = (dir: string, rel: string) => {
  if (!EXTS.includes(extname(rel).toLowerCase())) return false;
  const abs = resolve(dir, rel);
  if (!inside(dir, abs)) return false;
  const st = lstatSync(abs, { throwIfNoEntry: false });
  return !!st?.isFile() && st.size <= MAX_LOGO;
};

const json = (p: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return undefined;
  }
};

/** 1 `icon` in artifact.json, 2 a logo file, 3 the first app's icon or favicon.svg, else none (the page draws a monogram). */
export function logoOf(dir: string): Logo {
  const st = statSync(join(dir, "artifact.json"), { throwIfNoEntry: false });
  if (!st) { memo.delete(dir); return lookup(dir); } // a canvas that lost its artifact.json is not cached
  const sig = st.mtimeMs; // shortcut: a logo file added or removed shows within 2 minutes, not at once
  const hit = memo.get(dir);
  if (hit && hit.sig === sig && Date.now() - hit.at < TTL) return hit.logo;
  const logo = lookup(dir);
  memo.set(dir, { at: Date.now(), sig, logo });
  return logo;
}

const TTL = 120_000;
const memo = new Map<string, { at: number; sig: number; logo: Logo }>();

function lookup(dir: string): Logo {
  const icon = json(join(dir, "artifact.json"))?.icon;
  if (typeof icon === "string" && icon) {
    if (/[./]/.test(icon) || EXTS.includes(extname(icon).toLowerCase())) { // a path; one that is bad falls to the next step
      if (usable(dir, icon)) return { kind: "file", value: icon };
    } else {
      return { kind: "emoji", value: [...new Intl.Segmenter().segment(icon)][0]!.segment };
    }
  }
  for (const b of BASES) for (const e of EXTS) if (usable(dir, b + e)) return { kind: "file", value: b + e };
  let apps: string[] = [];
  try {
    apps = readdirSync(join(dir, "apps")).sort();
  } catch { /* no apps */ }
  for (const a of apps) {
    const m = readManifest(join(dir, "apps", a));
    if (!m || m.id !== a) continue;
    if (typeof m.icon === "string" && /\p{Extended_Pictographic}/u.test(m.icon)) return { kind: "emoji", value: [...new Intl.Segmenter().segment(m.icon)][0]!.segment };
    if (usable(dir, `apps/${a}/favicon.svg`)) return { kind: "file", value: `apps/${a}/favicon.svg` };
  }
  return { kind: "none", value: "" };
}

/** From the convention `<project> vN wip: ...` then `<project> vN: ...` plus tag `<project>/vN`: a tag at HEAD is checked; a wip subject is in progress; else nothing. `refs` is git's %D. */
export function statusOf(subject: string, refs: string): Status | undefined {
  for (const r of refs.split(", ")) {
    const v = /^tag: .*\/(v\d+(?:\.\d+)?)$/.exec(r.trim())?.[1];
    if (v) return { state: "checked", version: v };
  }
  const w = / (v\d+(?:\.\d+)?) wip:/.exec(subject)?.[1];
  return w ? { state: "wip", version: w } : undefined;
}
