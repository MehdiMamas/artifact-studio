import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { classify, compare } from "../src/core/compare/compare.ts";
import type { SideFrame } from "../src/core/compare/compare.ts";
import { blobSha, parseAnimTimes, renderKey, sha256 } from "../src/core/render/keys.ts";
import { Renderer } from "../src/core/render/render.ts";
import type { FrameJob } from "../src/core/render/render.ts";

const r = new Renderer({ concurrency: 2 });
const tmps: string[] = [];
afterAll(async () => {
  await r.close();
  tmps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});

const STYLE = `<style>@keyframes slide{from{left:0}to{left:200px}}.b{width:100px;height:100px;background:#c00;position:relative;animation:slide 1s linear forwards}@media (prefers-reduced-motion:reduce){.b{animation:none}}</style>`;
export const animPage = (attr: string) =>
  `<!doctype html><html lang="en"${attr}><head><meta charset="utf-8"><title>t</title>${STYLE}</head><body style="margin:0"><div class="b"></div></body></html>`;

function art(html: string) {
  const t = mkdtempSync(join(tmpdir(), "studio-anim-"));
  tmps.push(t);
  const root = join(t, "art");
  mkdirSync(dirname(join(root, "pages/p/f.html")), { recursive: true });
  writeFileSync(join(root, "pages/p/f.html"), html);
  return root;
}
const job = (root: string): FrameJob => ({ root, pageId: "p", frame: { id: "f", title: "f", src: "f.html", x: 0, y: 0, w: 400, h: 200 } });
const render = (attr: string) => r.renderFrame(job(art(animPage(attr))));
const codes = (x: Awaited<ReturnType<typeof render>>) => x.result.diagnostics.map((d) => d.code);

describe("animation snapshots (data-anim-times)", () => {
  it("renders one image per time, identical across runs and different between times", async () => {
    const attr = ` data-anim-times="0,500,1000"`;
    const [a, b] = [await render(attr), await render(attr)];
    expect(Object.keys(a.variants!)).toEqual(["motion=reduce", "t=0", "t=500", "t=1000"]);
    for (const k of Object.keys(a.variants!)) expect(a.variants![k]!.equals(b.variants![k]!)).toBe(true);
    const [t0, t500, t1000] = ["t=0", "t=500", "t=1000"].map((k) => a.variants![k]!);
    expect(t0!.equals(t500!)).toBe(false);
    expect(t500!.equals(t1000!)).toBe(false);
    expect(a.png.equals(t0!)).toBe(true); // the first time is the main image
    expect(a.variants!["motion=reduce"]!.equals(t1000!)).toBe(false);
  });

  it("a frame without the attribute has no variants and no D018", async () => {
    const x = await render("");
    expect(x.variants).toBeUndefined();
    expect(codes(x)).not.toContain("D018");
  });

  it("sorts the times ascending, so the first time is the earliest", () => {
    expect(parseAnimTimes("1000, 0,500,500")).toEqual([0, 500, 1000]);
  });

  it("a frame without the attribute renders and keys exactly as before the feature", async () => {
    const html = animPage("");
    const x = await r.renderFrame(job(art(html)));
    const bad = await render(` data-anim-times="x"`); // takes the static path too
    expect(x.png.equals(bad.png)).toBe(true);
    expect(x.result.renderKey).toBe(renderKey(x.result.engine, 400, 200, blobSha(Buffer.from(html)), x.deps ?? []));
  });

  it("reads Inspect and diagnostics at the first time, also with no reduced-motion rule", async () => {
    // No @media rule: the old "disabled" state would have jumped to the end (left: 200px) before the snapshot was read.
    const html = `<!doctype html><html lang="en" data-anim-times="500,0"><head><meta charset="utf-8"><title>t</title><style>@keyframes s{from{left:0}to{left:200px}}.b{width:100px;height:100px;background:#c00;position:relative;animation:s 1s linear forwards}</style></head><body style="margin:0"><div class="b"></div></body></html>`;
    const x = await r.renderFrame(job(art(html)));
    expect(Object.keys(x.variants!)).toEqual(["motion=reduce", "t=0", "t=500"]);
    expect(x.snap!.nodes.find((n) => n.path.includes("div"))!.box[0]).toBe(0);
    expect(x.png.equals(x.variants!["t=0"]!)).toBe(true);
  });

  it.each(["1,x", "-1", "60001", "0,1,2,3,4,5,6,7,8"])("rejects data-anim-times=%s with D018 and renders statically", async (bad) => {
    const x = await render(` data-anim-times="${bad}"`);
    expect(x.variants).toBeUndefined();
    expect(codes(x)).toContain("D018");
  });
});

describe("variants in compare", () => {
  const side = (variants?: Record<string, string>): SideFrame => ({ id: "f", title: "f", src: "f.html", x: 0, y: 0, w: 400, h: 200, status: "ok", png: "same", variants });

  it("a frame is modified when a variant differs even if the main image is the same", () => {
    expect(classify(side({ "t=0": "a" }), side({ "t=0": "a" }))).toBe("unchanged");
    expect(classify(side({ "t=0": "a" }), side({ "t=0": "b" }))).toBe("modified");
    expect(classify(side({ "t=0": "a" }), side({ "t=0": "a", "t=5": "c" }))).toBe("modified");
    expect(classify(side(), side())).toBe("unchanged");
  });

  it("counts the changed pixels of each differing variant", async () => {
    const a = await render(` data-anim-times="0,1000"`);
    const b = await r.renderFrame(job(art(animPage(` data-anim-times="0,500"`))));
    const store = new Map<string, Buffer>();
    const hashes = (x: typeof a) => Object.fromEntries(Object.entries(x.variants!).map(([k, buf]) => [k, (store.set(sha256(buf), buf), sha256(buf))]));
    const [va, vb] = [hashes(a), hashes(b)];
    const out = await compare([side(va)], [side(vb)], (h) => store.get(h));
    const f = out.frames[0]!;
    expect(f.class).toBe("modified");
    expect(f.variants!["t=0"]).toBeUndefined(); // identical on both sides
    expect(f.variants!["t=1000"]).toEqual({ a: va["t=1000"] }); // only on side A
    expect(f.variants!["t=500"]).toEqual({ b: vb["t=500"] });
  });
});
