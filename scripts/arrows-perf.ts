// #57 link arrows: frame time while panning and zooming 40 frames with 400 links (arrows on). The links route is answered by the script
// (the stubbed renders have no snapshots to read links from), so what is measured is the drawing. Passes at a p95 frame time of 20 ms.
// Run `npm run build` first, then `node scripts/arrows-perf.ts`.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { writeFixture } from "../src/core/fixture/generate.ts";
import { buildApp } from "../src/server/app.ts";
import { seedStub } from "./stub.ts";

const FRAMES = 40, LINKS = 400;
const tmp = mkdtempSync(join(tmpdir(), "arrows-"));
const dir = join(tmp, "big");
writeFixture(dir, FRAMES);
await seedStub(dir, join(tmp, "data"));
const { app, close } = await buildApp({ dir, data: join(tmp, "data"), webDir: join(import.meta.dirname, "../dist/web") });
await app.listen({ host: "127.0.0.1", port: 0 });
const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/`;
const id = (i: number) => `f${String(i + 1).padStart(2, "0")}`;
const links = Array.from({ length: LINKS }, (_, k) => ({ from: id(k % FRAMES), to: id((k * 7 + 3) % FRAMES), page: "p1", kind: "frame", href: "x.html", box: [0, 0, 10, 10] }));

const browser = await chromium.launch();
let failed = false;
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.route("**/pages/p1/links", (r) => r.fulfill({ json: { links } }));
  await page.goto(url);
  await page.waitForSelector("[data-testid=canvas]");
  await page.waitForFunction((n) => document.querySelector(".count")?.textContent === `${n} frames`, FRAMES);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const w = window as unknown as { __dt: number[] };
    w.__dt = [];
    let last = performance.now();
    const tick = (t: number) => {
      w.__dt.push(t - last);
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const nextFrame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  await page.mouse.move(852, 474);
  for (let round = 0; round < 3; round++) {
    await page.keyboard.down("Control");
    for (let i = 0; i < 12; i++) (await page.mouse.wheel(0, -30), await nextFrame());
    await page.keyboard.up("Control");
    for (let i = 0; i < 40; i++) (await page.mouse.wheel(3, 40), await nextFrame());
    await page.keyboard.down("Control");
    for (let i = 0; i < 12; i++) (await page.mouse.wheel(0, 30), await nextFrame());
    await page.keyboard.up("Control");
  }
  const dt = (await page.evaluate(() => (window as unknown as { __dt: number[] }).__dt)).slice(1).sort((a, b) => a - b);
  const p95 = dt[Math.floor(dt.length * 0.95)]!, median = dt[Math.floor(dt.length / 2)]!;
  console.log(`ARROWS frames=${FRAMES} links=${LINKS} samples=${dt.length} median=${median.toFixed(1)}ms p95=${p95.toFixed(1)}ms`);
  if (p95 > 20) (failed = true), console.error(`FAIL: p95 ${p95.toFixed(1)} ms (limit 20)`);
} finally {
  await browser.close();
  await close();
}
process.exit(failed ? 1 : 0);
