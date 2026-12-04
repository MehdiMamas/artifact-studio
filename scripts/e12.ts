// E12: smooth zoom (#95). Fast zoom in and out for about 2 s on a seeded canvas of many frames, in the real viewer in Chromium.
// Requires zero `?w=` image requests (the canvas picks stored levels, the server never resizes for it) and that no frame which
// showed an image goes blank for more than 150 ms. Prints the image request count. Run `npm run build` first.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { writeFixture } from "../src/core/fixture/generate.ts";
import { buildApp } from "../src/server/app.ts";
import { seedStub } from "./stub.ts";

const FRAMES = Number(process.env.E12_FRAMES ?? 723);
const tmp = mkdtempSync(join(tmpdir(), "e12-"));
const dir = join(tmp, "big");
const data = join(tmp, "data");
writeFixture(dir, FRAMES);
await seedStub(dir, data);
const { app, close } = await buildApp({ dir, data, webDir: join(import.meta.dirname, "../dist/web") });
await app.listen({ host: "127.0.0.1", port: 0 });
const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/`;

const browser = await chromium.launch();
let failed = false;
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  let imgs = 0;
  let resized = 0;
  page.on("request", (r) => {
    if (!r.url().includes("/img/")) return;
    imgs++;
    if (/[?&]w=/.test(r.url())) resized++;
  });
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(url);
  await page.waitForFunction((n) => document.querySelector(".count")?.textContent === `${n} frames`, FRAMES);
  await page.mouse.move(852, 474);
  const nextFrame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const zoom = async (n: number, dir: 1 | -1) => {
    await page.keyboard.down("Control");
    for (let i = 0; i < n; i++) {
      await page.mouse.wheel(0, -30 * dir);
      await nextFrame();
    }
    await page.keyboard.up("Control");
  };
  await zoom(17, 1); // get to where frames are elements with images
  await page.waitForTimeout(1500);
  // From here on, watch every frame element: one that showed an image must not stay without one for more than 150 ms.
  await page.evaluate(() => {
    const w = window as unknown as { __blank: number; __stop: boolean };
    w.__blank = 0;
    const had = new Map<Element, number>(); // element -> time it lost its image (0 = has one)
    const tick = (t: number) => {
      for (const e of document.querySelectorAll<HTMLElement>("[data-testid=layer] .fr")) {
        const has = e.style.backgroundImage !== "";
        if (has) had.set(e, 0);
        else if (had.has(e)) {
          if (had.get(e) === 0) had.set(e, t);
          else if (t - had.get(e)! > 150) w.__blank++;
        }
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const shown = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-testid=layer] .fr")].filter((e) => e.style.backgroundImage !== "").length);
  console.log(`E12 warm-up: ${imgs} image requests, ${shown} frames showing an image`);
  if (!shown) (failed = true), console.error("FAIL: no frame shows an image, the test measures nothing");
  imgs = resized = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 2000) {
    await zoom(8, -1);
    for (let i = 0; i < 12; i++) (await page.mouse.wheel(0, 150)), await nextFrame(); // new frames scroll in at each zoom
    await zoom(8, 1);
  }
  await page.waitForTimeout(500);
  const blank = await page.evaluate(() => (window as unknown as { __blank: number }).__blank);
  console.log(`E12 frames=${FRAMES} image requests=${imgs} resized (?w=)=${resized} blank>150ms=${blank}`);
  if (resized) (failed = true), console.error(`FAIL: ${resized} ?w= requests`);
  if (blank) (failed = true), console.error(`FAIL: ${blank} frame-samples blank for over 150 ms`);
} finally {
  await browser.close();
  await close();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
