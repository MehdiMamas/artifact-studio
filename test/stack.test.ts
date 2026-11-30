import { describe, expect, it } from "vitest";
import type { FrameRow, SnapshotResponse } from "../src/server/types.ts";
import { BAND_H, GAP, allId, combine, splitId, stackPages } from "../src/web/stack.ts";

const fr = (id: string, y: number, h: number): FrameRow => ({ id, title: id, kind: "html", src: `${id}.html`, x: 0, y, w: 100, h, render: { status: "ok" } }) as FrameRow;
const pg = (id: string, frames: FrameRow[]): SnapshotResponse =>
  ({ repo: { id: 1, fullName: "a/b" }, artifact: { id: "x", root: "x", title: "X", pages: [] }, commit: { sha: "s", short: "s", date: "", message: "" }, page: { id, title: id.toUpperCase(), sections: [] }, frames, findings: [] }) as SnapshotResponse;

describe("stackPages", () => {
  const pages = [pg("a", [fr("f", 0, 50), fr("g", 0, 80)]), pg("empty", []), pg("c", [fr("f", 10, 40)])];
  const { frames, bands } = stackPages(pages);

  it("offsets are the sum of the heights above plus bands and gaps; an empty page is only its band", () => {
    expect(bands.map((b) => b.y)).toEqual([0, BAND_H + GAP / 2 + 80 + GAP, 2 * BAND_H + GAP / 2 + 80 + 2 * GAP]);
    expect(bands.map((b) => b.count)).toEqual([2, 0, 1]);
    expect(frames.find((f) => f.id === "a/g")!.y).toBe(BAND_H + GAP / 2);
    expect(frames.find((f) => f.id === "c/f")!.y).toBe(bands[2]!.y + BAND_H + GAP / 2 + 10);
  });

  it("keeps the same frame id on two pages apart", () => {
    expect(frames.filter((f) => f.id.endsWith("/f")).map((f) => f.id)).toEqual(["a/f", "c/f"]);
    expect(splitId(allId("c", "f"))).toEqual(["c", "f"]);
  });

  it("combine makes each page a rail section", () => {
    const { snap } = combine(pages);
    expect(snap.page.id).toBe("all");
    expect(snap.page.sections.map((s) => s.id)).toEqual(["a", "empty", "c"]);
    expect(snap.frames.find((f) => f.id === "a/f")!.section).toBe("a");
  });
});
