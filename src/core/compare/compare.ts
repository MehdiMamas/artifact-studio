// Compare two sides of one page: classify every frame, and count the changed pixels of the modified ones.
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import pixelmatch from "pixelmatch";
/** sharp loads on first use, not when the server starts (#74). */
const loadSharp = async () => (await import("sharp")).default;

export type Class = "added" | "removed" | "modified" | "resized" | "moved" | "source-only" | "failed" | "unchanged" | "pending";

/** One frame as one side has it. `png` is the hash without "sha256:"; `key` is the render key (source and dependency blobs). */
export interface SideFrame {
  id: string;
  title: string;
  section?: string;
  state?: string;
  note?: string;
  src: string;
  x: number;
  y: number;
  w: number;
  h: number;
  status: "ok" | "failed" | "queued";
  png?: string;
  /** Animation variants ("t=300", "motion=reduce", later "state=hover:.btn"): key -> PNG hash without "sha256:". */
  variants?: Record<string, string>;
  key?: string;
  reason?: string;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Pixels {
  changed: number;
  ratio: number;
  regions: Box[];
}
export interface FrameResult {
  id: string;
  title: string;
  class: Class;
  moved: boolean;
  a?: Box & { png?: string };
  b?: Box & { png?: string };
  pixels?: Pixels;
  /** Variants that differ between the sides (or exist on one side only), with their changed pixels when both have one. */
  variants?: Record<string, { a?: string; b?: string; pixels?: Pixels }>;
}

const box = (f: SideFrame) => ({ x: f.x, y: f.y, w: f.w, h: f.h, png: f.png });
/** Variant keys whose hash differs between two sides (a key on one side only counts). */
const variantDiff = (a?: SideFrame, b?: SideFrame) => [...new Set([...Object.keys(a?.variants ?? {}), ...Object.keys(b?.variants ?? {})])].filter((k) => a?.variants?.[k] !== b?.variants?.[k]);
const same = (a: SideFrame, b: SideFrame) => a.title === b.title && a.section === b.section && a.state === b.state && a.note === b.note;

/** The first matching class wins: failed, added, removed, resized, modified, moved, source-only, unchanged. A frame is pending while a side it needs is not rendered. */
export function classify(a: SideFrame | undefined, b: SideFrame | undefined): Class {
  if (a?.status === "failed" || b?.status === "failed") return "failed";
  if (!a) return "added";
  if (!b) return "removed";
  if (a.w !== b.w || a.h !== b.h) return "resized";
  if (a.status === "queued" || b.status === "queued") return "pending";
  if (a.png !== b.png || variantDiff(a, b).length) return "modified"; // equality is by hash, never by a tolerance: a different PNG is a change even when no pixel differs
  if (a.x !== b.x || a.y !== b.y) return "moved";
  return a.key !== b.key || !same(a, b) ? "source-only" : "unchanged";
}

export const needsPixels = (a?: SideFrame, b?: SideFrame) => !!a && !!b && a.status === "ok" && b.status === "ok" && a.w === b.w && a.h === b.h && !!a.png && !!b.png && (a.png !== b.png || variantDiff(a, b).length > 0);

const GAP = 16;
const MAX_REGIONS = 20;

/** Pixels that differ at threshold 0 (anti-aliased ones count), and where: merged boxes in frame pixels. */
export async function pixelStats(pngA: Buffer, pngB: Buffer, w: number, h: number): Promise<Pixels> {
  const sharp = await loadSharp();
  const [ia, ib] = await Promise.all([pngA, pngB].map((p) => sharp(p).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
  if (ia!.info.width !== ib!.info.width || ia!.info.height !== ib!.info.height) return { changed: w * h, ratio: 1, regions: [{ x: 0, y: 0, w, h }] }; // decoded sizes differ: the whole frame counts as changed
  const { width, height } = ia!.info;
  const mask = Buffer.alloc(width * height * 4);
  const changed = pixelmatch(ia!.data, ib!.data, mask, width, height, { threshold: 0, includeAA: true, diffMask: true });
  if (!changed) return { changed: 0, ratio: 0, regions: [] };
  const s = width / w;
  // shortcut: regions come from a grid of 16-frame-pixel cells joined when they touch (so about, not exactly, a 16 px gap); the grid doubles until 20 or fewer remain. Exact gap merging if a design check needs it.
  let cell = GAP * s;
  for (;;) {
    const regions = regionsOf(mask, width, height, cell, s);
    if (regions.length <= MAX_REGIONS || cell > Math.max(width, height)) return { changed, ratio: changed / (width * height), regions: regions.slice(0, MAX_REGIONS) };
    cell *= 2;
  }
}

function regionsOf(mask: Buffer, width: number, height: number, cell: number, s: number): Box[] {
  const cols = Math.ceil(width / cell);
  const tight = new Map<number, [number, number, number, number]>();
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (mask[(y * width + x) * 4 + 3] === 0) continue; // the mask draws only differing pixels
      const k = Math.floor(y / cell) * cols + Math.floor(x / cell);
      const t = tight.get(k);
      if (t) [t[0], t[1], t[2], t[3]] = [Math.min(t[0], x), Math.min(t[1], y), Math.max(t[2], x), Math.max(t[3], y)];
      else tight.set(k, [x, y, x, y]);
    }
  // 8-connected cells make one region.
  const out: Box[] = [];
  const seen = new Set<number>();
  for (const start of tight.keys()) {
    if (seen.has(start)) continue;
    const todo = [start];
    seen.add(start);
    let [x0, y0, x1, y1] = tight.get(start)!;
    while (todo.length) {
      const k = todo.pop()!;
      const t = tight.get(k)!;
      [x0, y0, x1, y1] = [Math.min(x0, t[0]), Math.min(y0, t[1]), Math.max(x1, t[2]), Math.max(y1, t[3])];
      const cx = k % cols;
      for (const dy of [-1, 0, 1])
        for (const dx of [-1, 0, 1]) {
          const nx = cx + dx;
          const n = k + dy * cols + dx;
          if (nx < 0 || nx >= cols || seen.has(n) || !tight.has(n)) continue;
          seen.add(n);
          todo.push(n);
        }
    }
    out.push({ x: Math.floor(x0 / s), y: Math.floor(y0 / s), w: Math.ceil((x1 + 1) / s) - Math.floor(x0 / s), h: Math.ceil((y1 + 1) / s) - Math.floor(y0 / s) });
  }
  return out;
}

// Pixel stats per pair of PNG hashes, so a poll only computes pairs it has not seen. shortcut: 500 pairs kept, oldest dropped first; a disk cache if pages get very large.
const statsCache = new Map<string, Pixels>();

// Pixel diffs run in a pool of worker threads (decode + pixelmatch are CPU-bound); a job is handed to the first idle worker, the rest wait in a queue.
interface Job {
  a: Buffer;
  b: Buffer;
  w: number;
  h: number;
  resolve: (p: Pixels) => void;
  reject: (e: Error) => void;
}
const poolSize = () => Math.max(1, Math.min(8, availableParallelism() - 1)); // shortcut: 8 workers at most (each holds two decoded frames); raise if a bigger machine shows a gain
const workerUrl = new URL(import.meta.url.endsWith(".ts") ? "./diff-worker.ts" : "./diff-worker.js", import.meta.url);
const idle: Worker[] = [];
const busy = new Map<Worker, Job>();
const queue: Job[] = [];

function dispatch(): void {
  while (queue.length) {
    let w = idle.pop();
    if (!w && busy.size < poolSize()) {
      try {
        w = new Worker(workerUrl);
      } catch (e) {
        queue.shift()!.reject(e as Error); // a worker that cannot start fails the job it was for, not the pool
        continue;
      }
      const worker = w;
      const gone = () => { const i = idle.indexOf(worker); if (i >= 0) idle.splice(i, 1); }; // a dead idle worker must not get the next job
      const done = (fail?: Error, px?: Pixels) => {
        const job = busy.get(worker)!;
        busy.delete(worker);
        if (fail) {
          void worker.terminate(); // a crashed worker is replaced by a fresh one on the next job
          job.reject(fail);
        } else {
          worker.unref(); // an idle pool never keeps the process alive
          idle.push(worker);
          job.resolve(px!);
        }
        dispatch();
      };
      worker.on("message", (m: { px?: Pixels; error?: string }) => (m.error === undefined ? done(undefined, m.px) : done(new Error(m.error))));
      worker.on("error", (e: Error) => { gone(); if (busy.has(worker)) done(e); });
      worker.on("exit", () => { gone(); if (busy.has(worker)) done(new Error("diff worker exited")); });
    }
    if (!w) return;
    const job = queue.shift()!;
    busy.set(w, job);
    w.ref(); // a pending diff keeps the process alive
    w.postMessage({ a: job.a, b: job.b, w: job.w, h: job.h });
  }
}

/** Stops every worker (the server calls this when it closes); a job still waiting or running is rejected, and the next diff starts a fresh pool. */
// The pool is process-global: one app per process is assumed (closing one app would stop the pool of another).
export async function closePool(): Promise<void> {
  for (const j of queue.splice(0)) j.reject(new Error("diff pool closed"));
  await Promise.all([...idle.splice(0), ...busy.keys()].map((w) => w.terminate())); // a busy worker's exit handler rejects its job
}

const pixelStatsInPool = (a: Buffer, b: Buffer, w: number, h: number) => new Promise<Pixels>((resolve, reject) => (queue.push({ a, b, w, h, resolve, reject }), dispatch()));

async function statsOf(ha: string, hb: string, pa: Buffer, pb: Buffer, w: number, h: number): Promise<Pixels> {
  const k = `${ha}:${hb}:${w}x${h}`;
  const hit = statsCache.get(k);
  if (hit) return hit;
  const px = await pixelStatsInPool(pa, pb, w, h);
  if (statsCache.size >= 500) statsCache.delete(statsCache.keys().next().value!);
  statsCache.set(k, px);
  return px;
}

/** Classifies every frame of the page: removed frames first (side A order), then side B order. `png` reads a stored image; An empty base means everything is added. */
export async function compare(base: SideFrame[], head: SideFrame[], png: (hash: string) => Buffer | undefined): Promise<{ summary: Record<string, number>; frames: FrameResult[] }> {
  const as = new Map(base.map((f) => [f.id, f]));
  const bs = new Map(head.map((f) => [f.id, f]));
  const ids = [...as.keys()].filter((id) => !bs.has(id)).concat([...bs.keys()]);
  const frames: FrameResult[] = [];
  // Pixel diffs go to the worker pool; results are read back in frame order.
  const diffs = new Map<string, Pixels>();
  const vdiffs = new Map<string, NonNullable<FrameResult["variants"]>>();
  const todo = ids.filter((id) => needsPixels(as.get(id), bs.get(id)));
  await Promise.all(
    Array.from({ length: Math.min(2 * poolSize(), todo.length) }, async () => { // twice the pool, so a worker never waits for the next pair's PNGs to be read
      for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
        const [a, b] = [as.get(id)!, bs.get(id)!];
        if (a.png !== b.png) {
          const [pa, pb] = [png(a.png!), png(b.png!)];
          if (pa && pb) diffs.set(id, await statsOf(a.png!, b.png!, pa, pb, a.w, a.h));
        }
        const v: NonNullable<FrameResult["variants"]> = {};
        for (const k of variantDiff(a, b)) {
          const [ha, hb] = [a.variants?.[k], b.variants?.[k]];
          const [pa, pb] = [ha && png(ha), hb && png(hb)];
          v[k] = { ...(ha ? { a: ha } : {}), ...(hb ? { b: hb } : {}), ...(pa && pb ? { pixels: await statsOf(ha!, hb!, pa, pb, a.w, a.h) } : {}) };
        }
        if (Object.keys(v).length) vdiffs.set(id, v);
      }
    }),
  );
  for (const id of ids) {
    const a = as.get(id);
    const b = bs.get(id);
    const pixels = diffs.get(id);
    const cls = classify(a, b);
    frames.push({ id, title: (b ?? a)!.title, class: cls, moved: !!a && !!b && (a.x !== b.x || a.y !== b.y), a: a && box(a), b: b && box(b), ...(cls === "modified" && pixels ? { pixels } : {}), ...(cls === "modified" && vdiffs.has(id) ? { variants: vdiffs.get(id) } : {}) });
  }
  const summary: Record<string, number> = { added: 0, removed: 0, modified: 0, resized: 0, moved: 0, sourceOnly: 0, failed: 0, unchanged: 0 };
  for (const f of frames) if (f.class !== "pending") summary[f.class === "source-only" ? "sourceOnly" : f.class]!++;
  return { summary, frames };
}
