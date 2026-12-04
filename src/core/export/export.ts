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
import { blobSha } from "../render/keys.ts";
import type { FrameJob, Renderer } from "../render/render.ts";
import type { ContentStore } from "../store/store.ts";

export type { Format } from "./run.ts";
import type { Format } from "./run.ts";

export interface ExportOptions {
  /** The page's frames, in page order. */
  jobs: FrameJob[];
  format: Format;
  renderer: Renderer;
  /** With a data folder's database and store, frames already rendered there are not rendered again. */
  cache?: { db: DatabaseSync; cs: ContentStore };
}

/** The frame's 2x PNG: from the content store when its render is cached, else rendered now. */
async function pngOf(job: FrameJob, o: ExportOptions): Promise<Buffer> {
  const src = resolve(job.root, "pages", job.pageId, job.frame.src);
  if (o.cache && realInside(job.root, src)) {
    const hit = lookup(o.cache.db, job, await o.renderer.engineId(), blobSha(readFileSync(src)));
    if (hit && o.cache.cs.has(hit.png)) return readFileSync(o.cache.cs.path(hit.png));
  }
  const r = await o.renderer.renderFrame(job);
  if (!r.png) throw new Error(`frame ${job.frame.id} did not render: ${[...r.result.findings, ...r.result.diagnostics].map((d) => d.message).join("; ") || "no detail"}`);
  return r.png;
}

export async function exportPage(o: ExportOptions): Promise<Buffer> {
  if (!o.jobs.length) throw new Error("the page has no frames to export");
  if (o.format === "pdf") {
    const out = await PDFDocument.create();
    for (const job of o.jobs) {
      const one = await PDFDocument.load(await o.renderer.pdfFrame(job));
      out.addPage((await out.copyPages(one, [0]))[0]!);
    }
    return Buffer.from(await out.save());
  }
  const pngs: Buffer[] = [];
  for (const job of o.jobs) pngs.push(await pngOf(job, o));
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
