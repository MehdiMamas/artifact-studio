// E13: keep the last good image (#97). Seed a canvas with finished renders, change every frame's source so each one needs a new render
// (a renderer that never finishes keeps them queued), reload the viewer and require that no frame with an earlier render is grey:
// each shows its old image with the "updating" marker. Run `npm run build` first.
import { appendFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { writeFixture } from "../src/core/fixture/generate.ts";
import type { Renderer } from "../src/core/render/render.ts";
import { buildApp } from "../src/server/app.ts";
import { seedStub } from "./stub.ts";

const FRAMES = 12;
const tmp = mkdtempSync(join(tmpdir(), "e13-"));
const dir = join(tmp, "canvas");
const data = join(tmp, "data");
writeFixture(dir, FRAMES);
await seedStub(dir, data);
// Every frame's source changes, so its render key no longer matches: queued, with the old render as its earlier one.
for (const f of readdirSync(join(dir, "pages/p1/frames"))) appendFileSync(join(dir, "pages/p1/frames", f), "\n<!-- changed -->\n");
const hang = { engineId: async () => "x", renderFrame: () => new Promise(() => {}), close: async () => {} } as unknown as Renderer;
const { app, close } = await buildApp({ dir, data, renderer: hang, webDir: join(import.meta.dirname, "../dist/web") });
await app.listen({ host: "127.0.0.1", port: 0 });
const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/`;

const browser = await chromium.launch();
let failed = false;
try {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(url);
  await page.waitForFunction((n) => document.querySelector(".count")?.textContent === `${n} frames`, FRAMES);
  await page.mouse.move(195, 420);
  await page.keyboard.down("Control");
  for (let i = 0; i < 6; i++) (await page.mouse.wheel(0, -30)), await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  await page.keyboard.up("Control");
  await page.waitForTimeout(1500);
  const frames = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-testid=layer] .fr")].map((e) => ({ img: e.style.backgroundImage !== "", mark: e.getAttribute("data-stale") })),
  );
  const grey = frames.filter((f) => !f.img).length;
  const marked = frames.filter((f) => f.img && f.mark === "updating").length;
  console.log(`E13 frames drawn=${frames.length} grey=${grey} with old image and marker=${marked}`);
  if (!frames.length) (failed = true), console.error("FAIL: no frame element is drawn, the test measures nothing");
  if (grey) (failed = true), console.error(`FAIL: ${grey} frames with an earlier render are grey`);
  if (frames.length && !marked) (failed = true), console.error("FAIL: no frame shows its old image with the updating marker");
  if (process.env.E13_SHOT) await page.screenshot({ path: process.env.E13_SHOT });
} finally {
  await browser.close();
  void close; // shortcut: close() waits for the renders, which never finish here; the process exits below
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
