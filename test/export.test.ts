import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "@cantoo/pdf-lib";
import { unzipSync } from "fflate";
import { afterAll, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/core/db/db.ts";
import { exportPage } from "../src/core/export/export.ts";
import { ExportBusy, runExport } from "../src/core/export/run.ts";
import { writeFixture } from "../src/core/fixture/generate.ts";
import { renderCached } from "../src/core/render/cache.ts";
import type { FrameJob } from "../src/core/render/render.ts";
import { Renderer } from "../src/core/render/render.ts";
import { ContentStore } from "../src/core/store/store.ts";

const tmps: string[] = [];
const r = new Renderer({ concurrency: 2 });
afterAll(async () => {
  await r.close();
  tmps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});
const tmp = () => {
  const t = mkdtempSync(join(tmpdir(), "studio-export-test-"));
  tmps.push(t);
  return t;
};

// Three frames, one of another size, so "frame size kept" is checked.
const SIZES = [[400, 300], [320, 480], [400, 300]] as const;
function jobs(): FrameJob[] {
  const root = join(tmp(), "art");
  mkdirSync(join(root, "pages", "p"), { recursive: true });
  return SIZES.map(([w, h], i) => {
    writeFileSync(join(root, "pages", "p", `f${i}.html`), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body style="margin:0;background:#def"><h1>Frame ${i}</h1></body></html>`);
    return { root, pageId: "p", frame: { id: `f${i}`, title: `Frame ${i}`, src: `f${i}.html`, x: 0, y: 0, w, h } };
  });
}
const J = jobs();

describe("export a page", () => {
  it("pdf: one page per frame, each the frame's size", async () => {
    const pdf = await PDFDocument.load(await exportPage({ jobs: J, format: "pdf", renderer: r }));
    expect(pdf.getPageCount()).toBe(3);
    pdf.getPages().forEach((p, i) => {
      const { width, height } = p.getSize(); // points: 1 px = 0.75 pt
      expect(width).toBeCloseTo(SIZES[i]![0] * 0.75, 0);
      expect(height).toBeCloseTo(SIZES[i]![1] * 0.75, 0);
    });
  }, 60_000);

  it("zip: one PNG per frame, in page order", async () => {
    const files = unzipSync(await exportPage({ jobs: J, format: "zip", renderer: r }));
    expect(Object.keys(files)).toEqual(["01-f0.png", "02-f1.png", "03-f2.png"]);
    for (const png of Object.values(files)) expect(Buffer.from(png).subarray(1, 4).toString()).toBe("PNG");
  }, 60_000);

  it("pptx: one slide per frame with the frame's picture", async () => {
    const files = unzipSync(await exportPage({ jobs: J, format: "pptx", renderer: r }));
    const slides = Object.keys(files).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k));
    expect(slides).toHaveLength(3);
    expect(Object.keys(files).filter((k) => /^ppt\/media\/.+\.png$/.test(k)).length).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it("zip uses a frame already rendered into the content store instead of rendering it again", async () => {
    const data = tmp();
    const db = openDb(join(data, "studio.db"));
    db.prepare("INSERT INTO repos (id, owner, name, defaultBranch, private, state) VALUES (1, 'o', 'r', 'main', 0, 'ready')").run();
    const cs = new ContentStore(join(data, "store"));
    const one = [J[0]!];
    await renderCached(db, cs, r, one[0]!, { repoId: 1, treeSha: "t" });
    const spy = vi.spyOn(r, "renderFrame");
    const files = unzipSync(await exportPage({ jobs: one, format: "zip", renderer: r, cache: { db, cs } }));
    expect(Object.keys(files)).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }, 60_000);

  it("a page without frames is refused", async () => {
    await expect(exportPage({ jobs: [], format: "pdf", renderer: r })).rejects.toThrow(/no frames/);
  });
});

describe("runExport (the child process the server and MCP use)", () => {
  it("exports a page of a fixture artifact through `studio export`", async () => {
    const dir = join(tmp(), "fx");
    writeFixture(dir, 3);
    const zip = await runExport({ folder: dir, artifact: "fixture-3", page: "p1", format: "zip", data: tmp() }).catch((e: unknown) => e);
    if (zip instanceof Error) throw zip;
    expect(Object.keys(unzipSync(zip))).toHaveLength(3);
  }, 120_000);

  it("refuses a third export at once", async () => {
    const dir = join(tmp(), "fx");
    writeFixture(dir, 1);
    const run = () => runExport({ folder: dir, artifact: "fixture-1", page: "p1", format: "zip", data: tmp() });
    const all = await Promise.allSettled([run(), run(), run()]);
    expect(all.filter((x) => x.status === "rejected" && x.reason instanceof ExportBusy)).toHaveLength(1);
  }, 120_000);
});
