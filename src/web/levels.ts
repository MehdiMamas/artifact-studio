// The stored image levels of a frame and the queue that loads them. The canvas never asks for a pixel width: it picks a level
// (made once at render time), keeps showing what it has until the better one is loaded and decoded, and loads through here.
import { imgUrl } from "./api.ts";

export type Size = "thumb" | "0.25x" | "0.5x" | "1x" | "2x";

/** The levels of a frame `frameW` CSS px wide, smallest first, with their pixel widths. The 0.25x exists only for frames over 1600 px. */
export const levelsOf = (frameW: number): { size: Size; px: number }[] => [
  { size: "thumb", px: 256 },
  ...(frameW > 1600 ? [{ size: "0.25x" as const, px: frameW / 4 }] : []),
  { size: "0.5x", px: frameW / 2 },
  { size: "1x", px: frameW },
  { size: "2x", px: frameW * 2 },
];

/** The smallest level at least `px` device pixels wide (the largest when none is). A render made before a level existed answers with the next larger one on the server. */
export const pickLevel = (frameW: number, px: number): Size => {
  const ls = levelsOf(frameW);
  return (ls.find((l) => l.px >= px) ?? ls[ls.length - 1]!).size;
};

export const levelUrl = (repoId: number, hash: string, size: Size) => imgUrl(repoId, hash, size);

interface Deps {
  /** Fetches the bytes of one URL; rejects (AbortError) when `signal` aborts. */
  fetchBlob: (url: string, signal: AbortSignal) => Promise<Blob>;
  /** Resolves once the browser has decoded the image at this (object) URL. */
  decode: (objectUrl: string) => Promise<void>;
}

const browser: Deps = {
  fetchBlob: async (url, signal) => {
    const r = await fetch(url, { signal });
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return r.blob();
  },
  decode: async (u) => {
    const img = new Image();
    img.src = u;
    await img.decode();
  },
};

/**
 * At most `max` image loads at a time. `want` says which URLs are wanted now and how urgent (smaller number first): queued loads for
 * anything no longer wanted are dropped and in-flight ones aborted. A loaded image is kept as an object URL (revoked when evicted,
 * never while it is wanted or shown) and `ready(url)` returns it only after it has decoded, so a swap never paints an unfinished image.
 */
export class ImageLoader {
  private done = new Map<string, string>(); // url -> object URL, least recently used first
  private flight = new Map<string, AbortController>();
  private queue = new Map<string, number>();
  private failed = new Map<string, number>();
  private keep = new Set<string>();
  constructor(private onChange: () => void, private max = 4, private cap = 400, private deps: Deps = browser) {}

  ready(url: string): string | undefined {
    const o = this.done.get(url);
    if (o) {
      this.done.delete(url);
      this.done.set(url, o);
    }
    return o;
  }

  /** `wanted`: url -> priority. `shown`: URLs on screen right now, which eviction must not revoke. */
  want(wanted: Map<string, number>, shown: Iterable<string> = []) {
    this.keep = new Set([...wanted.keys(), ...shown]);
    for (const u of this.queue.keys()) if (!wanted.has(u)) this.queue.delete(u);
    for (const [u, c] of this.flight) {
      if (wanted.has(u)) continue;
      c.abort();
      this.flight.delete(u);
    }
    const t = Date.now();
    for (const [u, p] of wanted) if (!this.done.has(u) && !this.flight.has(u) && (this.failed.get(u) ?? 0) <= t) this.queue.set(u, p);
    this.pump();
  }

  private pump() {
    while (this.flight.size < this.max && this.queue.size) {
      let best = "";
      let bp = Infinity;
      for (const [u, p] of this.queue) if (p < bp) [best, bp] = [u, p];
      this.queue.delete(best);
      const c = new AbortController();
      this.flight.set(best, c);
      void this.load(best, c);
    }
  }

  private async load(url: string, c: AbortController) {
    let obj: string | undefined;
    try {
      obj = URL.createObjectURL(await this.deps.fetchBlob(url, c.signal));
      await this.deps.decode(obj);
      if (c.signal.aborted) throw new Error("aborted");
      this.done.set(url, obj);
      this.evict();
    } catch {
      if (obj) URL.revokeObjectURL(obj);
      if (!c.signal.aborted) this.failed.set(url, Date.now() + 5000); // not retried for 5 s
    }
    if (this.flight.get(url) === c) this.flight.delete(url);
    this.pump();
    this.onChange();
  }

  private evict() {
    for (const [u, o] of this.done) {
      if (this.done.size <= this.cap) break;
      if (this.keep.has(u)) continue;
      URL.revokeObjectURL(o);
      this.done.delete(u);
    }
  }
}
