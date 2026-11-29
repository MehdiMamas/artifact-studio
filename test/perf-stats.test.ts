import { describe, expect, it } from "vitest";
import { percentile, verdict } from "../scripts/perf-stats.ts";

describe("perf stats", () => {
  it("takes the nearest-rank percentile", () => {
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile(Array.from({ length: 20 }, (_, i) => i + 1), 0.95)).toBe(19);
    expect(percentile([7], 0.95)).toBe(7);
    expect(percentile([], 0.5)).toBeNaN();
  });
  it("judges a value against the limit for its size", () => {
    expect(verdict({ limits: [1, 2, 3, 4, 5] }, 100, 2)).toBe("pass");
    expect(verdict({ limits: [1, 2, 3, 4, 5] }, 100, 2.1)).toBe("MISS");
    expect(verdict({ limits: [60, 60, 55, 50, 30], min: true }, 500, 54)).toBe("MISS");
    expect(verdict({ limits: [1, 2, 3, 4, 5] }, 500, undefined)).toBe("-");
    expect(verdict({ limits: [1, 2, 3, 4, 5] }, 77, 1)).toBe("-");
  });
});
