// Export one page: PDF (one PDF page per frame, frame size kept), PNG zip, or .pptx (one slide per frame, the frame's PNG full-bleed).
// docx, xlsx and md come with the Docs and Sheets types.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { PDFDocument } from "@cantoo/pdf-lib";
import { zipSync } from "fflate";
import PptxGenJSModule from "pptxgenjs";
import { realInside } from "../format/scan.ts";
import { lookup } from "../render/cache.ts";
import { blobSha, scriptSuffix } from "../render/keys.ts";
import type { FrameJob, Renderer } from "../render/render.ts";
import type { ContentStore } from "../store/store.ts";

export type { Format } from "./run.ts";
import { MAX_BYTES, MAX_FRAMES } from "./run.ts";
import type { Format } from "./run.ts";

export interface ExportOptions {
  /** The page's frames, in page order. */
  jobs: FrameJob[];
  format: Format;
  renderer: Renderer;
  /** With a data folder's database and store, frames already rendered there are not rendered again. */
  cache?: { db: DatabaseSync; cs: ContentStore };
  /** Told about a request the sandbox blocked (an external image, a font from a CDN): the frame exported without it. */
  onWarn?: (message: string) => void;
}

/** Throws once the parts collected so far are over MAX_BYTES, so a huge page stops before it fills memory. */
function budget() {
  let n = 0;
  return <T extends { length: number }>(b: T): T => {
    n += b.length;
    if (n > MAX_BYTES) throw new Error(`The export is over ${MAX_BYTES / 1024 / 1024} MB; export fewer frames.`);
    return b;
  };
}

/** The frame's 2x PNG: from the content store when its render is cached, else rendered now. */
async function pngOf(job: FrameJob, o: ExportOptions): Promise<Buffer> {
  const src = resolve(job.root, "pages", job.pageId, job.frame.src);
  if (o.cache && realInside(job.root, src)) {
    const hit = lookup(o.cache.db, job, (await o.renderer.engineId()) + scriptSuffix(job.frame), blobSha(readFileSync(src)));
    if (hit && o.cache.cs.has(hit.png)) return readFileSync(o.cache.cs.path(hit.png));
  }
  const r = await o.renderer.renderFrame(job);
  if (!r.png) throw new Error(`frame ${job.frame.id} did not render: ${[...r.result.findings, ...r.result.diagnostics].map((d) => d.message).join("; ") || "no detail"}`);
  return r.png;
}

export async function exportPage(o: ExportOptions): Promise<Buffer> {
  if (!o.jobs.length) throw new Error("the page has no frames to export");
  if (o.jobs.length > MAX_FRAMES) throw new Error(`This page has ${o.jobs.length} frames; an export takes at most ${MAX_FRAMES}.`);
  const fit = budget();
  if (o.format === "pdf") {
    // One PDF per frame, merged: measured at about 22 kB a frame for text pages (fonts are subset per frame), so one document is not worth the sandbox it would cost.
    const out = await PDFDocument.create();
    for (const job of o.jobs) {
      const { pdf, blocked } = await o.renderer.pdfFrame(job);
      for (const b of blocked) o.onWarn?.(`${job.frame.id}: blocked ${b}`);
      const one = await PDFDocument.load(fit(pdf));
      out.addPage((await out.copyPages(one, [0]))[0]!);
    }
    return Buffer.from(await out.save());
  }
  const pngs: Buffer[] = [];
  for (const job of o.jobs) pngs.push(fit(await pngOf(job, o)));
  if (o.format === "zip") {
    const files: Record<string, Uint8Array> = {};
    o.jobs.forEach((j, i) => (files[`${String(i + 1).padStart(2, "0")}-${j.frame.id.replace(/[^\w.-]/g, "_")}.png`] = pngs[i]!));
    return Buffer.from(zipSync(files, { level: 0 })); // PNG is already compressed
  }
  // One slide size for the deck: the first frame's, at 96 px per inch; a frame of another size is fitted inside and centred.
  const { w: W, h: H } = o.jobs[0]!.frame;
  // shortcut: pptxgenjs ships CJS-style types for an ESM build, so the default import is typed as the namespace; cast until upstream fixes its types.
  const PptxGenJS = PptxGenJSModule as unknown as typeof PptxGenJSModule.default;
  const deck = new PptxGenJS();
  deck.defineLayout({ name: "FRAME", width: W / 96, height: H / 96 });
  deck.layout = "FRAME";
  o.jobs.forEach((j, i) => {
    const k = Math.min(W / j.frame.w, H / j.frame.h);
    const [w, h] = [(j.frame.w * k) / 96, (j.frame.h * k) / 96];
    const slide = deck.addSlide();
    slide.addNotes(j.frame.title);
    slide.addImage({ data: `image/png;base64,${pngs[i]!.toString("base64")}`, x: (W / 96 - w) / 2, y: (H / 96 - h) / 2, w, h, altText: j.frame.title });
  });
  return Buffer.from((await deck.write({ outputType: "nodebuffer" })) as Buffer);
}
