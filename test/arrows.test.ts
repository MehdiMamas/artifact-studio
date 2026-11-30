import { describe, expect, it } from "vitest";
import { curveBetween, groupEdges, hitPill, pointAt, stub } from "../src/web/arrows.ts";
import type { LinkRow } from "../src/core/render/links.ts";

const row = (from: string, to: string, kind: LinkRow["kind"] = "frame", page = "p"): LinkRow => ({ from, to, page, kind, href: to, box: [0, 0, 1, 1] });

describe("link arrows", () => {
  it("folds links between the same frames and skips external and self links", () => {
    const e = groupEdges([row("a", "b"), row("a", "b"), row("a", "a"), row("a", "https://x", "external"), row("a", "b", "page", "q"), row("a", "gone", "missing")]);
    expect(e.map((x) => [x.from, x.to, x.kind, x.n])).toEqual([["a", "b", "frame", 2], ["a", "b", "page", 1], ["a", "gone", "missing", 1]]);
  });
  it("leaves a frame by the side that faces its target", () => {
    const a = { x: 0, y: 0, w: 100, h: 100 };
    expect(curveBetween(a, { x: 300, y: 0, w: 100, h: 100 }).p0).toEqual({ x: 100, y: 50 });
    expect(curveBetween(a, { x: -300, y: 0, w: 100, h: 100 }).p0).toEqual({ x: 0, y: 50 });
    const down = curveBetween(a, { x: 0, y: 400, w: 100, h: 100 });
    expect([down.p0, down.p1]).toEqual([{ x: 50, y: 100 }, { x: 50, y: 400 }]);
  });
  it("runs from start to end and puts a stub on the source's right edge", () => {
    const c = curveBetween({ x: 0, y: 0, w: 10, h: 10 }, { x: 100, y: 0, w: 10, h: 10 });
    expect(pointAt(c, 0)).toEqual(c.p0);
    expect(pointAt(c, 1)).toEqual(c.p1);
    expect(stub({ x: 0, y: 0, w: 100, h: 200 }, 1).p0).toEqual({ x: 100, y: 38 });
  });
  it("starts a second column of stubs on a frame too short for them", () => {
    const short = { x: 0, y: 0, w: 100, h: 40 }; // room for 2 rows
    const ends = [0, 1, 2, 3].map((s) => stub(short, s)).map((c) => [c.p1.x, c.p0.y]);
    expect(new Set(ends.map(String)).size).toBe(4);
    expect(ends[2]![0]).toBeGreaterThan(ends[0]![0]!);
  });
  it("finds the pill under a point, the topmost one", () => {
    const hits = [{ x: 10, y: 10, w: 50, h: 18, target: "p/a" }, { x: 40, y: 10, w: 50, h: 18, target: "p/b" }];
    expect(hitPill(hits, 20, 15)?.target).toBe("p/a");
    expect(hitPill(hits, 50, 15)?.target).toBe("p/b");
    expect(hitPill(hits, 200, 15)).toBeUndefined();
  });
});
