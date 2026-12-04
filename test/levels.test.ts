// The viewer's level picker and its load queue (smooth zoom, #95).
import { describe, expect, it } from "vitest";
import { ImageLoader, levelsOf, pickLevel } from "../src/web/levels.ts";

describe("pickLevel", () => {
  it("takes the smallest stored level at least as wide as the device pixels", () => {
    expect(pickLevel(1000, 100)).toBe("thumb");
    expect(pickLevel(1000, 256)).toBe("thumb");
    expect(pickLevel(1000, 257)).toBe("0.5x"); // 500 px
    expect(pickLevel(1000, 500)).toBe("0.5x");
    expect(pickLevel(1000, 501)).toBe("1x");
    expect(pickLevel(1000, 1001)).toBe("2x");
    expect(pickLevel(1000, 99999)).toBe("2x");
  });
  it("has a 0.25x only for frames wider than 1600 px", () => {
    expect(levelsOf(1600).map((l) => l.size)).toEqual(["thumb", "0.5x", "1x", "2x"]);
    expect(levelsOf(2000).map((l) => l.size)).toEqual(["thumb", "0.25x", "0.5x", "1x", "2x"]);
    expect(pickLevel(2000, 400)).toBe("0.25x"); // 500 px
    expect(pickLevel(2000, 501)).toBe("0.5x");
  });
  it("stays on one level across a small zoom change (no request)", () => {
    const at = (z: number) => pickLevel(1280, 1280 * z * 2);
    expect(new Set([0.14, 0.15, 0.16, 0.17].map(at)).size).toBe(1);
  });
});

/** A fake network: each fetch waits for `finish(url)`, and records aborts. */
function fake() {
  const started: string[] = [];
  const aborted: string[] = [];
  const open = new Map<string, () => void>();
  let changes = 0;
  const deps = {
    fetchBlob: (url: string, signal: AbortSignal) =>
      new Promise<Blob>((res, rej) => {
        started.push(url);
        signal.addEventListener("abort", () => {
          aborted.push(url);
          rej(new Error("aborted"));
        });
        open.set(url, () => res(new Blob([url])));
      }),
    decode: async () => {},
  };
  const loader = new ImageLoader(() => changes++, 4, 3, deps);
  const finish = async (url: string) => {
    open.get(url)!();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { loader, started, aborted, finish, changes: () => changes };
}
const want = (...u: [string, number][]) => new Map(u);

describe("ImageLoader", () => {
  it("runs at most 4 loads at a time, most urgent first", async () => {
    const f = fake();
    f.loader.want(want(["a", 5], ["b", 4], ["c", 3], ["d", 2], ["e", 1], ["f", 0]));
    expect(f.started).toEqual(["f", "e", "d", "c"]);
    await f.finish("f");
    expect(f.started).toEqual(["f", "e", "d", "c", "b"]); // the next most urgent takes the freed slot
    expect(f.changes()).toBe(1);
  });

  it("drops queued loads and aborts in-flight ones that are no longer wanted", async () => {
    const f = fake();
    f.loader.want(want(["a", 1], ["b", 2], ["c", 3], ["d", 4], ["e", 5]));
    f.loader.want(want(["a", 1], ["z", 0]));
    expect(f.aborted.sort()).toEqual(["b", "c", "d"]);
    await f.finish("a");
    expect(f.started).not.toContain("e"); // dropped from the queue before it ever started
    expect(f.started).toContain("z");
  });

  it("gives an image only after it has loaded and decoded, and keeps it", async () => {
    const f = fake();
    f.loader.want(want(["a", 1]));
    expect(f.loader.ready("a")).toBeUndefined();
    await f.finish("a");
    expect(f.loader.ready("a")).toMatch(/^blob:/);
    f.loader.want(want(["a", 1]));
    expect(f.started).toEqual(["a"]); // not fetched again
  });

  it("evicts the least recently used images over the cap, never one that is wanted or shown", async () => {
    const f = fake();
    for (const u of ["a", "b", "c"]) {
      f.loader.want(want([u, 1]));
      await f.finish(u);
    }
    f.loader.want(want(["d", 1]), ["a"]); // a is on screen
    await f.finish("d");
    expect(f.loader.ready("a")).toBeDefined();
    expect(f.loader.ready("b")).toBeUndefined(); // oldest unshown: gone
    expect(f.loader.ready("d")).toBeDefined();
  });

  it("does not retry a failed load for a while", async () => {
    const started: string[] = [];
    const loader = new ImageLoader(() => {}, 4, 10, {
      fetchBlob: async (u) => {
        started.push(u);
        throw new Error("404");
      },
      decode: async () => {},
    });
    loader.want(want(["a", 1]));
    await new Promise((r) => setTimeout(r, 0));
    loader.want(want(["a", 1]));
    expect(started).toEqual(["a"]);
  });
});
