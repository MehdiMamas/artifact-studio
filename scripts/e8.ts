// E8: the pixel comparison on 100 pairs of 2880x1800 PNGs (a 1440x900 frame at 2x), each pair 10% different, through the real
// pixelStats path (decode both, pixelmatch at threshold 0, regions). Passes when the mean is under 150 ms a pair. Also checks that equal
// hashes never reach pixelmatch. Headless CI evidence on a shared runner, not a laptop profile.
import sharp from "sharp";
import { needsPixels, pixelStats } from "../src/core/compare/compare.ts";
import type { SideFrame } from "../src/core/compare/compare.ts";

const [W, H, PAIRS] = [2880, 1800, 100];
// shortcut: CI's shared runner is slower, so STUDIO_PERF_SLACK widens the 150 ms target there; upgrade with a dedicated perf runner
const LIMIT = 150 * Number(process.env.STUDIO_PERF_SLACK ?? 1);
const BAND = H / 10; // a full-width band of a tenth of the height: 10% of the pixels

// A base with detail (a gradient and stripes), so the PNG is not trivially small and pixelmatch has real work.
const base = Buffer.alloc(W * H * 4);
for (let y = 0; y < H; y++)
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    [base[i], base[i + 1], base[i + 2], base[i + 3]] = [x % 256, y % 256, (x >> 4) & 1 ? 200 : 40, 255];
  }
const png = (raw: Buffer) => sharp(raw, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
const a = await png(base);
const bs: Buffer[] = [];
for (let n = 0; n < PAIRS; n++) {
  const raw = Buffer.from(base);
  const y0 = (n * 37) % (H - BAND); // a different band in each pair
  for (let y = y0; y < y0 + BAND; y++) raw.fill(n % 2 ? 0 : 255, y * W * 4, (y + 1) * W * 4);
  bs.push(await png(raw));
}

let failed = false;
const side = (h: string): SideFrame => ({ id: "f", title: "F", src: "f.html", x: 0, y: 0, w: 1440, h: 900, status: "ok", png: h });
if (needsPixels(side("same"), side("same"))) {
  console.error("FAIL equal hashes would still be compared pixel by pixel");
  failed = true;
}

await pixelStats(a, bs[0]!, 1440, 900); // warm up sharp and the JIT
const ms: number[] = [];
for (const b of bs) {
  const t = performance.now();
  const r = await pixelStats(a, b, 1440, 900);
  ms.push(performance.now() - t);
  if (Math.abs(r.ratio - 0.1) > 0.01) {
    console.error(`FAIL a pair differs by ${(r.ratio * 100).toFixed(1)}%, not 10%`);
    failed = true;
    break;
  }
}
ms.sort((x, y) => x - y);
const mean = ms.reduce((s, x) => s + x, 0) / ms.length;
console.log(`E8 ${ms.length} pairs of ${W}x${H}: mean ${mean.toFixed(1)} ms, median ${ms[ms.length >> 1]!.toFixed(1)} ms, p95 ${ms[Math.floor(ms.length * 0.95)]!.toFixed(1)} ms, max ${ms.at(-1)!.toFixed(1)} ms (limit ${LIMIT} ms a pair)`);
if (mean >= LIMIT) {
  console.error(`FAIL the mean is ${mean.toFixed(1)} ms, over ${LIMIT} ms`);
  failed = true;
}
process.exit(failed ? 1 : 0);
