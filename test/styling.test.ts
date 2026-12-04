import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { parseStates } from "../src/core/render/keys.ts";
import { Renderer } from "../src/core/render/render.ts";
import type { FrameJob } from "../src/core/render/render.ts";

const GALLERY = join(import.meta.dirname, "fixtures", "styling-gallery");
const GOLDEN = join(GALLERY, "golden");
const r = new Renderer({ concurrency: 2 });
const tmps: string[] = [];
afterAll(async () => {
  await r.close();
  tmps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});

const frames = (JSON.parse(readFileSync(join(GALLERY, "pages/gallery/page.json"), "utf8")) as { frames: FrameJob["frame"][] }).frames;
const gallery = (id: string) => r.renderFrame({ root: GALLERY, pageId: "gallery", frame: frames.find((f) => f.id === id)! });

// The swatch is the 40x40 square at the top left; its pixel at 2x tells whether the feature applied.
async function px(png: Buffer, x = 10, y = 10) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const o = (y * 2 * info.width + x * 2) * info.channels;
  return [...data.subarray(o, o + 3)].join(",");
}
const GREEN = "0,170,0";
const RED = "204,0,0";
const STATE_FRAMES = ["states", "color-scheme"];

describe("styling gallery", () => {
  it.each(frames.filter((f) => !STATE_FRAMES.includes(f.id)).map((f) => f.id))("%s applies (green swatch) and has no variants", async (id) => {
    const x = await gallery(id);
    expect(await px(x.png)).toBe(GREEN);
    expect(x.variants).toBeUndefined();
    expect(x.result.diagnostics.map((d) => d.code)).not.toContain("D019");
  });

  it("forces hover and focus-visible without page JavaScript, and the variants are stable across runs", async () => {
    const [a, b] = [await gallery("states"), await gallery("states")];
    expect(Object.keys(a.variants!)).toEqual(["state=hover:.btn", "state=focus-visible:#email"]);
    expect(await px(a.png, 20, 20)).toBe(RED);
    expect(await px(a.png, 70, 20)).toBe(RED);
    expect(await px(a.variants!["state=hover:.btn"]!, 20, 20)).toBe(GREEN);
    expect(await px(a.variants!["state=focus-visible:#email"]!, 70, 20)).toBe(GREEN);
    expect(a.variants!["state=hover:.btn"]!.equals(a.png)).toBe(false);
    for (const k of Object.keys(a.variants!)) expect(a.variants![k]!.equals(b.variants![k]!)).toBe(true);
  });

  it("switches the colour scheme for scheme:dark only in that variant", async () => {
    const x = await gallery("color-scheme");
    expect(await px(x.png)).toBe(RED);
    expect(await px(x.variants!["state=scheme:dark"]!)).toBe(GREEN);
  });

  // Pixel-exact only on the pinned engine (CI's image); anywhere else the swatch checks above are what counts.
  const engine = existsSync(join(GOLDEN, "engine.txt")) ? readFileSync(join(GOLDEN, "engine.txt"), "utf8").trim() : "";
  it.skipIf(!engine && !process.env.UPDATE_GOLDEN)("matches the committed PNGs on the pinned engine", async (ctx) => {
    const now = await r.engineId();
    if (process.env.UPDATE_GOLDEN) {
      mkdirSync(GOLDEN, { recursive: true });
      writeFileSync(join(GOLDEN, "engine.txt"), `${now}\n`);
      for (const f of frames) writeFileSync(join(GOLDEN, `${f.id}.png`), (await gallery(f.id)).png);
      return;
    }
    if (now !== engine) return ctx.skip();
    for (const f of frames) expect((await gallery(f.id)).png.equals(readFileSync(join(GOLDEN, `${f.id}.png`))), f.id).toBe(true);
  });
});

describe("data-states", () => {
  const html = (attr: string) => `<!doctype html><html lang="en" data-states="${attr}"><head><meta charset="utf-8"><title>t</title><style>a{display:block;width:40px;height:40px;background:#c00}a:hover{background:#0a0}</style></head><body style="margin:0"><a href="#x" aria-label="x"></a></body></html>`;
  const render = (attr: string) => {
    const t = mkdtempSync(join(tmpdir(), "studio-states-"));
    tmps.push(t);
    mkdirSync(dirname(join(t, "pages/p/f.html")), { recursive: true });
    writeFileSync(join(t, "pages/p/f.html"), html(attr));
    return r.renderFrame({ root: t, pageId: "p", frame: { id: "f", title: "f", src: "f.html", x: 0, y: 0, w: 120, h: 60 } });
  };

  it.each(["hover", "hover:", "wiggle:a", "scheme:blue", "hover:a,focus:a,active:a,visited:a,focus-within:a,focus-visible:a,scheme:dark,scheme:light,hover:b"])(
    "rejects %s with D019 and renders without states", async (bad) => {
      const x = await render(bad);
      expect(x.variants).toBeUndefined();
      expect(x.result.diagnostics.map((d) => d.code)).toContain("D019");
    });

  it("reports a selector that matches nothing and keeps the other states", async () => {
    const x = await render("hover:a,hover:.nope");
    expect(Object.keys(x.variants!)).toEqual(["state=hover:a"]);
    expect(x.result.diagnostics.filter((d) => d.code === "D019")).toHaveLength(1);
  });

  it("parses the spec", () => {
    expect(parseStates("hover:.btn, scheme:dark, hover:.btn")).toMatchObject([{ key: "state=hover:.btn", pseudo: "hover", selector: ".btn" }, { key: "state=scheme:dark", scheme: "dark" }]);
  });
});
