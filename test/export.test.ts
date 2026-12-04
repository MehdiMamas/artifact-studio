import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "@cantoo/pdf-lib";
import { unzipSync } from "fflate";
import { afterAll, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/core/db/db.ts";
import { acquireExport, recover, releaseExport } from "../src/core/db/jobs.ts";
import { exportPage } from "../src/core/export/export.ts";
import { ExportAborted, ExportBusy, ExportHung, ExportTooLarge, MAX_FRAMES, runExport, timeoutFor } from "../src/core/export/run.ts";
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

describe("PDF keeps the render sandbox", () => {
  it("a frame's script does not run and its network request is reported blocked", async () => {
    const root = join(tmp(), "art");
    mkdirSync(join(root, "pages", "p"), { recursive: true });
    writeFileSync(join(root, "pages", "p", "s.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><h1 id="h">static</h1><script>document.getElementById("h").textContent="RAN"</script><img src="https://example.invalid/x.png" alt=""></body></html>`);
    const job: FrameJob = { root, pageId: "p", frame: { id: "s", title: "S", src: "s.html", x: 0, y: 0, w: 300, h: 200 } };
    const { pdf, blocked } = await r.pdfFrame(job);
    expect(pdf.length).toBeGreaterThan(100);
    expect(blocked.join(" ")).toContain("example.invalid");
    expect(Buffer.from(pdf).toString("latin1")).not.toContain("RAN");
  }, 60_000);
});

describe("export slots share the render cap", () => {
  it("acquireExport stops at the cap, releaseExport frees a slot, recover drops stale ones", () => {
    const db = openDb(join(tmp(), "s.db"));
    const a = acquireExport(db, 2);
    const b = acquireExport(db, 2);
    expect([typeof a, typeof b]).toEqual(["number", "number"]);
    expect(acquireExport(db, 2)).toBeUndefined();
    releaseExport(db, a!);
    expect(acquireExport(db, 2)).toBeTypeOf("number");
    recover(db);
    expect(db.prepare("SELECT count(*) AS n FROM jobs WHERE key LIKE 'export:%'").get()).toEqual({ n: 0 });
  });
});

describe("runExport (the child process the server and MCP use)", () => {
  const base = (dir: string, over: Record<string, unknown> = {}) => ({ folder: dir, artifact: "fixture-3", page: "p1", format: "zip" as const, data: tmp(), frames: 3, viewer: `v-${Math.random()}`, db: openDb(join(tmp(), "j.db")), maxRenders: 2, ...over });

  it("exports a page of a fixture artifact through `studio export`, and done() removes the temp folder", async () => {
    const dir = join(tmp(), "fx");
    writeFixture(dir, 3);
    const run = await runExport(base(dir));
    expect(Object.keys(unzipSync(new Uint8Array(readFileSync(run.file))))).toHaveLength(3);
    expect(run.bytes).toBeGreaterThan(0);
    run.done();
    expect(existsSync(run.file)).toBe(false);
  }, 120_000);

  it("refuses a page over the frame cap, a second export by the same viewer, and a full server", async () => {
    const dir = join(tmp(), "fx");
    writeFixture(dir, 1);
    await expect(runExport(base(dir, { frames: MAX_FRAMES + 1 }))).rejects.toBeInstanceOf(ExportTooLarge);
    const first = runExport(base(dir, { artifact: "fixture-1", frames: 1, viewer: "same" }));
    await expect(runExport(base(dir, { artifact: "fixture-1", frames: 1, viewer: "same" }))).rejects.toBeInstanceOf(ExportBusy);
    (await first).done();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const db = openDb(join(tmp(), "full.db"));
      expect(acquireExport(db, 1)).toBeTypeOf("number");
      const p = runExport(base(dir, { db, maxRenders: 1 })).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(0);
      vi.setSystemTime(Date.now() + 31_000);
      expect(await p).toBeInstanceOf(ExportBusy);
    } finally {
      vi.useRealTimers();
    }
  }, 120_000);

  it("a result over the byte cap is refused and its file removed", async () => {
    const dir = join(tmp(), "fx");
    writeFixture(dir, 1);
    const out = tmp();
    await expect(runExport(base(dir, { artifact: "fixture-1", frames: 1, maxBytes: 1, dir: out, name: "big.zip" }))).rejects.toBeInstanceOf(ExportTooLarge);
    expect(existsSync(join(out, "big.zip"))).toBe(false);
  }, 120_000);

  it("a hung child is killed (ExportHung) and its slot and viewer lock are freed", async () => {
    const dir = join(tmp(), "fx");
    writeFixture(dir, 1);
    const db = openDb(join(tmp(), "h.db"));
    const o = { artifact: "fixture-1", frames: 1, viewer: "hang", db };
    await expect(runExport(base(dir, { ...o, timeoutMs: 1 }))).rejects.toBeInstanceOf(ExportHung);
    expect(db.prepare("SELECT count(*) AS n FROM jobs WHERE key LIKE 'export:%'").get()).toEqual({ n: 0 });
    (await runExport(base(dir, o))).done(); // the same viewer can export again
  }, 120_000);

  it("a client abort kills the child and frees the slot and the viewer lock", async () => {
    const dir = join(tmp(), "fx");
    writeFixture(dir, 1);
    const db = openDb(join(tmp(), "a.db"));
    const o = { artifact: "fixture-1", frames: 1, viewer: "gone", db };
    const ctl = new AbortController();
    const p = runExport(base(dir, { ...o, signal: ctl.signal }));
    setTimeout(() => ctl.abort(), 200);
    await expect(p).rejects.toBeInstanceOf(ExportAborted);
    expect(db.prepare("SELECT count(*) AS n FROM jobs WHERE key LIKE 'export:%'").get()).toEqual({ n: 0 });
    (await runExport(base(dir, o))).done();
  }, 120_000);

  it("scales the timeout with the frame count", () => {
    expect(timeoutFor(100)).toBeGreaterThan(timeoutFor(1));
  });
});
