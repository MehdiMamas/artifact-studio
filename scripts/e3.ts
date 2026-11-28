// E3: dragging the compare divider over two 2880x1800 images (a 1440x900 frame at 2x). Serves a two-commit repo, opens the real
// divider at 1440x900 and 2x device pixels, drags it back and forth for 10 s while Chromium records a trace, and checks that the
// drag caused no Layout event and no animation frame that missed its 16.7 ms slot. Headless CI evidence on a shared runner, not a laptop profile.
// Run `npm run build` first.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { buildApp } from "../src/server/app.ts";

const tmp = mkdtempSync(join(tmpdir(), "e3-"));
const repo = join(tmp, "repo");
mkdirSync(join(repo, "pages/p/frames"), { recursive: true });
const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: repo, encoding: "utf8" }).trim();
const html = (c: string) => `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:${c};font:80px sans-serif}div{padding:40px}</style><body><div>Divider ${c}</div><div style="background:linear-gradient(90deg,#f00,#00f);height:400px"></div>`;
writeFileSync(join(repo, "artifact.json"), JSON.stringify({ schemaVersion: 1, id: "e3", title: "E3", pages: ["p"] }));
writeFileSync(join(repo, "pages/p/page.json"), JSON.stringify({ id: "p", title: "P", frames: [{ id: "big", title: "Big", src: "frames/big.html", x: 0, y: 0, w: 1440, h: 900 }] }));
g("init", "-q");
writeFileSync(join(repo, "pages/p/frames/big.html"), html("#eef"));
g("add", "-A");
g("commit", "-qm", "a");
writeFileSync(join(repo, "pages/p/frames/big.html"), html("#fee"));
g("commit", "-qam", "b");
const [a, b] = [g("rev-parse", "HEAD~1"), g("rev-parse", "HEAD")];

const { app, close } = await buildApp({ dir: repo, data: join(tmp, "data"), webDir: join(import.meta.dirname, "../dist/web") });
await app.listen({ host: "127.0.0.1", port: 0 });
const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/?compare=1&a=${a}&b=${b}&frame=big`;

const browser = await chromium.launch();
let failed = false;
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })).newPage();
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(url);
  await page.waitForSelector(".stage img", { timeout: 120_000 });
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".stage img")].every((i) => i.complete && i.naturalWidth > 0));
  const size = await page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>(".stage img")].map((i) => `${i.naturalWidth}x${i.naturalHeight}`));
  console.log("images", size.join(" "));
  if (size.some((s) => s !== "2880x1800")) { console.error("FAIL images are not 2880x1800"); failed = true; }
  const box = (await page.locator(".stage").boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.evaluate(() => {
    const w = window as unknown as { __dt: number[]; __stop: boolean };
    w.__dt = [];
    let last = performance.now();
    const tick = (t: number) => { w.__dt.push(t - last); last = t; if (!w.__stop) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await browser.startTracing(page, { categories: ["devtools.timeline", "disabled-by-default-devtools.timeline"] });
  const t0 = Date.now();
  let n = 0;
  while (Date.now() - t0 < 10_000) {
    // A triangle wave between 5% and 95% of the stage, one move per animation frame.
    const ph = ((Date.now() - t0) / 2500) % 2;
    await page.mouse.move(box.x + box.width * (0.05 + 0.9 * (ph < 1 ? ph : 2 - ph)), y);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    n++;
  }
  const trace = JSON.parse((await browser.stopTracing()).toString()) as { traceEvents: { name: string; ph: string }[] };
  await page.mouse.up();
  const dt = await page.evaluate(() => { (window as unknown as { __stop: boolean }).__stop = true; return (window as unknown as { __dt: number[] }).__dt.slice(1); });
  const layouts = trace.traceEvents.filter((e) => e.name === "Layout" && e.ph === "X").length;
  const sorted = [...dt].sort((x, y2) => x - y2);
  const p = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!.toFixed(1);
  const over = dt.filter((x) => x > 17.5).length; // one 60 Hz frame is 16.7 ms, so 17.5 is a frame that missed its slot
  console.log(`moves ${n}, frames ${dt.length}, median ${p(0.5)} ms, p95 ${p(0.95)} ms, max ${p(1)} ms, frames over 17.5 ms ${over}, Layout events ${layouts}`);
  // shortcut: the 16 ms bar is read from animation-frame gaps (vsync-locked at 60 Hz, so 16.7 ms plus jitter); a GPU-side profile is a laptop check.
  if (layouts > 0) { console.error("FAIL layout during the drag"); failed = true; }
  if (over > 0) { console.error(`FAIL ${over} frames missed their 60 Hz slot`); failed = true; }
} finally {
  await browser.close();
  await close();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
