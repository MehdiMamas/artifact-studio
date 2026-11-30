// E4: the viewer at 5,000 frames. Serves a generated 5,000-frame folder, drives the real viewer in Chromium through a scripted
// pan and zoom path, and checks at most 300 elements in the page and a median of at least 30 frames per second.
// The renders are stubbed (scripts/stub.ts): the 5,000 frames are marked rendered, each with its own three images, so image requests and
// decoding are real, but the renderer is not measured. After the timed path an untimed check zooms to frames and requires each to show its own distinct PNG. Elements are counted across the whole page (header, rail, canvas, panel).
// This is headless-Chromium CI evidence on a shared runner, not the mid-range laptop profile of the spec (docs/blueprint/project/v1-Poc.dc.html); that one still has to be taken by hand.
// Run `npm run build` first.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { writeFixture } from "../src/core/fixture/generate.ts";
import { buildApp } from "../src/server/app.ts";
import { seedStub } from "./stub.ts";

const FRAMES = Number(process.env.E4_FRAMES ?? 5000);
const tmp = mkdtempSync(join(tmpdir(), "e4-"));
const dir = join(tmp, "big");
const data = join(tmp, "data");
writeFixture(dir, FRAMES);
const stubbed = await seedStub(dir, data);
const { app, close } = await buildApp({ dir, data, webDir: join(import.meta.dirname, "../dist/web") });
await app.listen({ host: "127.0.0.1", port: 0 });
const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/`;

const browser = await chromium.launch();
let failed = false;
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(url);
  await page.waitForSelector("[data-testid=canvas]");
  await page.waitForFunction((n) => document.querySelector(".count")?.textContent === `${n} frames`, FRAMES);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const w = window as unknown as { __m: { dt: number[]; maxEls: number }; __stop: boolean };
    w.__m = { dt: [], maxEls: 0 };
    let last = performance.now();
    let n = 0;
    const tick = (t: number) => {
      w.__m.dt.push(t - last);
      last = t;
      if (++n % 4 === 0) w.__m.maxEls = Math.max(w.__m.maxEls, document.body.querySelectorAll("*").length);
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  // The grid is 10 frames wide and 500 tall, so pans are mostly vertical. One wheel event per animation frame, like a trackpad. The canvas spans x 264..1440, y 48..900.
  const nextFrame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const say = async (what: string) => {
    // E4_DEBUG=<folder> saves a screenshot after each phase.
    if (!process.env.E4_DEBUG) return;
    await page.screenshot({ path: join(process.env.E4_DEBUG, what + ".png") });
    console.log(what, await page.textContent(".zoom button:nth-child(2)"), await page.evaluate(() => document.body.querySelectorAll("*").length));
  };
  const cx = 852, cy = 474;
  await page.mouse.move(cx, cy);
  const zoom = async (n: number, dir: 1 | -1) => {
    await page.keyboard.down("Control");
    for (let i = 0; i < n; i++) {
      await page.mouse.wheel(0, -30 * dir);
      await nextFrame();
    }
    await page.keyboard.up("Control");
  };
  const pan = async (n: number, dx: number, dy: number) => {
    for (let i = 0; i < n; i++) {
      await page.mouse.wheel(dx, dy);
      await nextFrame();
    }
  };
  await say("1-fit");
  await zoom(12, 1); // from fit (about 0.1%) to rectangles about 5%
  await say("2-zoomed");
  await pan(30, 2, 60);
  await zoom(4, 1); // frames start to be elements
  await say("3-elements");
  await pan(40, 3, 40);
  await zoom(4, 1);
  await pan(30, -3, 50);
  await zoom(3, 1);
  await say("4-close");
  await pan(20, 4, 40);
  await zoom(10, -1);
  await pan(20, -3, -60);
  await zoom(12, -1);

  const m = await page.evaluate(() => (window as unknown as { __m: { dt: number[]; maxEls: number } }).__m);
  const dt = m.dt.slice(1).sort((a, b) => a - b);
  const median = dt[Math.floor(dt.length / 2)]!;
  const p95 = dt[Math.floor(dt.length * 0.95)]!;
  const fps = 1000 / median;
  console.log(`E4 frames=${FRAMES} stubbed=${stubbed} samples=${dt.length} median=${median.toFixed(1)}ms (${fps.toFixed(0)} fps) p95=${p95.toFixed(1)}ms max-elements=${m.maxEls}`);
  if (m.maxEls > 300) (failed = true), console.error(`FAIL: ${m.maxEls} elements in the page (limit 300)`);
  const minFps = 30 / Number(process.env.STUDIO_PERF_SLACK ?? 1); // shortcut: slack for the shared CI runner
  if (fps < minFps) (failed = true), console.error(`FAIL: median ${fps.toFixed(0)} fps (limit ${minFps.toFixed(0)})`);

  // Untimed: the frames in view each show their own image.
  await zoom(16, 1);
  await page.waitForFunction(
    () => {
      const fr = document.querySelectorAll("[data-testid=layer] .fr");
      return fr.length > 0 && [...fr].every((e) => !e.classList.contains("wait"));
    },
    undefined,
    { timeout: 30_000 },
  );
  const urls = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-testid=layer] .fr")].map((e) => /url\("?([^")]+)"?\)/.exec(e.style.backgroundImage)?.[1] ?? ""));
  const bad = await page.evaluate(async (us) => {
    const out: string[] = [];
    for (const u of us) {
      const r = u ? await fetch(u) : null;
      if (!r || !r.ok || r.headers.get("content-type") !== "image/png") out.push(u || "(none)");
    }
    return out;
  }, urls);
  const dup = urls.length - new Set(urls).size;
  console.log(`E4 images in view=${urls.length} duplicates=${dup} bad=${bad.length}`);
  if (!urls.length || dup || bad.length) (failed = true), console.error(`FAIL: ${urls.length} frame images in view, ${dup} duplicated, bad: ${bad.slice(0, 3).join(", ")}`);
} finally {
  await browser.close();
  await close();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
