// Screenshots of the real viewer at 1440x900 (canvas, frame selected, loading) next to the matching v1 blueprint frames, into docs/screens/.
// The blueprint frames are cut out of their .dc.html files (the `.app` div and the <style>) and drawn as they are.
// Renders are stubbed (scripts/stub.ts) so the shots are the same on every machine; "loading" is a server whose renderer never finishes.
// Run `npm run build` first.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { writeFixture } from "../src/core/fixture/generate.ts";
import type { Renderer } from "../src/core/render/render.ts";
import { buildApp } from "../src/server/app.ts";
import { seedStub } from "./stub.ts";

const root = join(import.meta.dirname, "..");
const out = join(root, "docs/screens");
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "screens-"));
const view = { width: 1440, height: 900 };
const browser = await chromium.launch();

// The blueprint frame: its <style> plus the .app div, without the support script.
const frameHtml = (name: string) => {
  const src = readFileSync(join(root, "docs/blueprint/project", `v1-${name}.dc.html`), "utf8");
  const style = /<style>([\s\S]*?)<\/style>/.exec(src)![1]!;
  const app = src.slice(src.indexOf('<div data-page="v1"'), src.lastIndexOf("</x-dc>"));
  return `<!doctype html><meta charset="utf-8"><style>${style}</style>${app}`;
};

async function serve(name: string, frames: number, only: (i: number) => boolean, renderer?: Renderer) {
  const dir = join(tmp, name);
  const data = join(tmp, `${name}-data`);
  writeFixture(dir, frames);
  await seedStub(dir, data, only);
  const s = await buildApp({ dir, data, webDir: join(root, "dist/web"), renderer });
  await s.app.listen({ host: "127.0.0.1", port: 0 });
  return { ...s, url: `http://127.0.0.1:${(s.app.server.address() as { port: number }).port}/` };
}

try {
  const ctx = await browser.newContext({ viewport: view });
  const shot = async (page: import("playwright").Page, file: string) => page.screenshot({ path: join(out, file) });

  for (const [name, file] of [["ScreenCanvas", "canvas"], ["ScreenFrameSelected", "frame-selected"], ["ScreenCanvasLoading", "loading"]] as const) {
    const p = await ctx.newPage();
    await p.setContent(frameHtml(name), { waitUntil: "load" });
    await p.evaluate(() => document.fonts.ready);
    await shot(p, `${file}.frame.png`);
    await p.close();
  }

  const full = await serve("shop", 112, () => true);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => console.error("page error:", e.message));
  await p.goto(full.url);
  await p.waitForFunction(() => document.querySelector(".count")?.textContent === "112 frames");
  await p.waitForTimeout(800);
  await shot(p, "canvas.viewer.png");
  await p.locator(".rail .li").first().click();
  await p.waitForSelector(".panel");
  await p.waitForTimeout(800);
  await shot(p, "frame-selected.viewer.png");
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(500);
  await shot(p, "phone.viewer.png");
  await p.close();
  await full.close();

  // Loading: 38 frames are rendered, the other 74 are asked for and never finish.
  const hang = { engineId: async () => "stub", renderFrame: () => new Promise(() => {}), store: async () => ({}), close: async () => {} } as unknown as Renderer;
  const part = await serve("loading", 112, (i) => i % 3 === 0, hang);
  const q = await ctx.newPage();
  await q.goto(part.url);
  await q.waitForSelector("[role=status].chip");
  await q.waitForTimeout(800);
  await shot(q, "loading.viewer.png");
  console.log("screens: wrote", out);
} finally {
  await browser.close();
}
process.exit(0); // the hanging renderer keeps the loading server's worker busy
