import { describe, expect, it } from "vitest";
import type { SnapNode } from "../src/core/render/snapshot.ts";
import { a11yTree, contrast, hitNode, marks } from "../src/web/inspect-lib.ts";

const node = (i: number, parent: number | null, box: [number, number, number, number], role = "", name = ""): SnapNode =>
  ({ i, parent, tag: "div", path: `div:${i}`, box, text: "", src: { file: "a.html" }, style: {} as SnapNode["style"], a11y: { role, name } }) as SnapNode;

describe("inspect helpers", () => {
  const nodes = [node(0, null, [0, 0, 100, 100], "main"), node(1, 0, [10, 10, 50, 50], "button", "Save"), node(2, 0, [10, 10, 50, 50]), node(3, 1, [0, 0, 0, 0])];

  it("hitNode picks the smallest box, the later one on a tie, and skips empty boxes", () => {
    expect(hitNode(nodes, 20, 20)?.i).toBe(2);
    expect(hitNode(nodes, 80, 80)?.i).toBe(0);
    expect(hitNode(nodes, 200, 5)).toBeUndefined();
    expect(hitNode(nodes, 0, 0)?.i).toBe(0);
  });

  it("contrast grades WCAG ratios and refuses non-solid backgrounds", () => {
    expect(contrast("rgb(0, 0, 0)", "rgb(255, 255, 255)", 14, 400)).toBe("21.0:1 AAA");
    expect(contrast("rgb(118, 118, 118)", "rgb(255, 255, 255)", 14, 400)).toBe("4.5:1 AA");
    expect(contrast("rgb(150, 150, 150)", "rgb(255, 255, 255)", 14, 400)).toMatch(/fails AA$/);
    expect(contrast("rgb(150, 150, 150)", "rgb(255, 255, 255)", 24, 400)).toMatch(/AA$/);
    expect(contrast("rgb(0, 0, 0)", "rgba(0, 0, 0, 0)", 14, 400)).toBeNull();
    expect(contrast("#000", "#FFFFFF", 14, 400)).toBe("21.0:1 AAA");
    expect(contrast("#000000", "#ffffff00", 14, 400)).toBeNull();
    expect(contrast("red", "rgb(255, 255, 255)", 14, 400)).toBeNull();
    // Half-transparent black on white blends to grey before measuring.
    expect(contrast("rgba(0, 0, 0, 0.5)", "rgb(255, 255, 255)", 14, 400)).toBe("3.9:1 fails AA");
  });

  it("marks splits text on every query word, case-insensitively", () => {
    expect(marks("Sign in page", "SIGN page")).toEqual([
      { t: "Sign", hit: true },
      { t: " in ", hit: false },
      { t: "page", hit: true },
    ]);
    expect(marks("abc", "")).toEqual([{ t: "abc", hit: false }]);
  });

  it("a11yTree nests roles under the nearest ancestor with one", () => {
    expect(a11yTree(nodes)).toBe('main\n  button "Save"');
    expect(a11yTree([node(0, null, [0, 0, 1, 1], "generic")])).toBe("No roles in this frame");
  });
});
