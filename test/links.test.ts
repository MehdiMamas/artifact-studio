import { describe, expect, it } from "vitest";
import { linksOf } from "../src/core/render/links.ts";

const box: [number, number, number, number] = [0, 0, 10, 10];

describe("linksOf", () => {
  it("tells a frame, another page's frame, a missing frame and an external href apart", () => {
    const rows = linksOf("cart", "v2", [
      { node: 1, href: "cart-empty.html", frame: "v2/cart-empty", box },
      { node: 2, href: "../../v1/frames/x.html", frame: "v1/x", box },
      { node: 3, href: "gone.html", box },
      { node: 4, href: "https://example.com", box },
      { node: 5, href: "#top", box },
    ]);
    expect(rows.map((r) => [r.kind, r.page, r.to])).toEqual([
      ["frame", "v2", "cart-empty"],
      ["page", "v1", "x"],
      ["missing", "v2", "gone.html"],
      ["external", "v2", "https://example.com"],
      ["external", "v2", "#top"],
    ]);
  });
});
