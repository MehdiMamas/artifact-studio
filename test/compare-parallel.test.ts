import { availableParallelism } from "node:os";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { compare } from "../src/core/compare/compare.ts";
import type { SideFrame } from "../src/core/compare/compare.ts";

const N = Math.min(99, Math.max(8, 3 * availableParallelism())); // images have 100 pixels, frame i differs in i + 1 // more diffs than the worker pool (cores - 1) has workers, so jobs queue
const blank = () => sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } });
/** A 10x10 black image with `white` pixels set white (the first row). */
async function image(white: number): Promise<Buffer> {
  const raw = Buffer.alloc(10 * 10 * 3);
  for (let i = 0; i < white * 3; i++) raw[i] = 255;
  return sharp(raw, { raw: { width: 10, height: 10, channels: 3 } }).png().toBuffer();
}
const frame = (id: string, png: string): SideFrame => ({ id, title: id, src: `${id}.html`, x: 0, y: 0, w: 10, h: 10, status: "ok", png });

async function sides(p = "") {
  const store = new Map<string, Buffer>();
  const base: SideFrame[] = [];
  const head: SideFrame[] = [];
  const base0 = await blank().png().toBuffer();
  for (let i = 0; i < N; i++) {
    const id = `f${String(i).padStart(2, "0")}`;
    store.set(`${p}a${i}`, base0);
    store.set(`${p}b${i}`, await image(i + 1)); // frame i differs in i + 1 pixels
    base.push(frame(id, `${p}a${i}`));
    head.push(frame(id, `${p}b${i}`));
  }
  return { base, head, png: (h: string) => store.get(h) };
}

describe("compare with more diffs than run at once", () => {
  it("keeps the frame order and gives every frame its own pixel count", async () => {
    const { base, head, png } = await sides();
    const r = await compare(base, head, png);
    expect(r.frames.map((f) => f.id)).toEqual(head.map((f) => f.id));
    expect(r.summary.modified).toBe(N);
    r.frames.forEach((f, i) => expect(f.pixels?.changed, f.id).toBe(i + 1));
  });

  it("a diff that fails fails the whole compare, as it did when diffs ran one by one", async () => {
    const { base, head, png } = await sides("x"); // other hashes: the pair cache of the first test must not answer
    await expect(compare(base, head, (h) => (h === `xb${N - 1}` ? Buffer.from("not a png") : png(h)))).rejects.toThrow();
  });
});
