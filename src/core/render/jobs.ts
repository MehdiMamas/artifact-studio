// Turns a folder into render jobs: validate first, so frames with errors fail with their findings instead of rendering.
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { validate, walk } from "../format/validate.ts";
import type { Artifact, Finding, Page } from "../format/types.ts";
import type { FrameJob, RenderResult } from "./render.ts";

export interface Plan {
  jobs: FrameJob[];
  /** Frames the validator stopped, already as failed results. */
  blocked: RenderResult[];
  findings: Finding[];
  artifacts: number;
  /** Every artifact whose manifest parsed, with its pages; `valid` is false when an error stops the whole artifact. For the viewer. */
  manifests: { root: string; art: Artifact; pages: Page[]; valid: boolean }[];
}

const json = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8").replace(/^﻿/, "")) as T;
const fwd = (p: string) => p.split(sep).join("/");

/** A recursive listing throws ENOENT when an agent creates or renames a folder mid-walk (it took the hub down once); try again. */
const scan = (top: string): string[] => {
  for (let i = 0; ; i++) {
    try {
      return walk(top).map((f) => relative(top, f));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" || i >= 4 || (e as NodeJS.ErrnoException).path === top) throw e;
    }
  }
};

/** `noScripts` (hosted mode): a frame's `scripts` opt-in is ignored, so author JavaScript never runs on the server and the frame renders as it did before the opt-in. */
export function planRender(dir: string, o: { noScripts?: boolean } = {}): Plan {
  const top = resolve(dir);
  const { findings, artifacts } = validate(top);
  const errors = findings.filter((f) => f.severity === "error");
  const files = scan(top)
    .filter((f) => (f === "artifact.json" || f.endsWith(`${sep}artifact.json`)) && !/(^|[\\/])(node_modules|\.git)[\\/]/.test(f))
    .map((f) => join(top, f))
    .sort();
  const jobs: FrameJob[] = [];
  const blocked: RenderResult[] = [];
  const manifests: Plan["manifests"] = [];
  for (const manifest of files) {
    const root = dirname(manifest);
    const rel = fwd(relative(top, root));
    const under = (f: Finding) => rel === "" || f.file === rel || f.file.startsWith(`${rel}/`);
    const mine = errors.filter(under);
    // An error with no page (bad manifest, nested root) means nothing in this artifact can be trusted. A V022 in shared CSS has no page either, but it only mis-sets a font: it must not stop the artifact.
    const valid = !mine.some((f) => !f.page && f.code !== "V022");
    let art: Artifact;
    try {
      art = json<Artifact>(manifest);
    } catch {
      continue;
    }
    const pages: Page[] = [];
    for (const pid of art.pages ?? []) {
      try {
        pages.push(json<Page>(join(root, "pages", pid, "page.json")));
      } catch {
        /* the validator already reported it */
      }
    }
    manifests.push({ root, art, pages, valid });
    if (!valid) continue;
    const frameIndex = new Map<string, string>();
    for (const p of pages) for (const f of p.frames ?? []) frameIndex.set(fwd(relative(root, resolve(root, "pages", p.id, f.src))), `${p.id}/${f.id}`);
    for (const p of pages)
      for (const f of p.frames ?? []) {
        const stop = mine.filter((x) => x.page === p.id && (x.frameId === f.id || !x.frameId));
        if (stop.length)
          blocked.push({ artifact: art.id, page: p.id, frameId: f.id, status: "failed", engine: "", width: f.w, height: f.h, diagnostics: [], findings: stop, cached: false, ms: 0 });
        else jobs.push({ root, artifact: art.id, pageId: p.id, frame: o.noScripts ? (f.scripts || f.network ? { ...f, scripts: undefined, network: undefined } : f) : (f.scripts ?? art.scripts) ? { ...f, scripts: true } : f, frameIndex, ...(art.fonts ? { fonts: art.fonts } : {}) }); // a frame without the opt-in stays the very object it was
      }
  }
  return { jobs, blocked, findings, artifacts, manifests };
}

const RENDER_CODES = ["D006", "D013", "D016", "D017"];
/** The errors one render result adds to `validate --render`: font and crash diagnostics, and RENDER_FAILED for a frame that did not render with none of those reported. */
export function renderErrors(x: RenderResult): Finding[] {
  const file = `${x.page}/${x.frameId}`;
  const out: Finding[] = x.diagnostics.filter((d) => RENDER_CODES.includes(d.code)).map((d) => ({ code: d.code, severity: "error", file, ...(d.line ? { line: d.line } : {}), frameId: x.frameId, message: d.message }));
  if (x.status !== "ok" && !out.length) out.push({ code: "RENDER_FAILED", severity: "error", file, frameId: x.frameId, message: `Frame ${x.frameId} did not render.` });
  return out;
}
