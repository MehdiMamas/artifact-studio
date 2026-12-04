import { describe, expect, it } from "vitest";
import { diskState, pressure } from "../src/server/disk.ts";

const GB = 1024 ** 3;
const disk = (sizeGb: number, freeGb: number) => pressure(sizeGb * GB / 4096, freeGb * GB / 4096, 4096);

describe("disk pressure", () => {
  it("a big disk at 93% with 29 GB free is warn, not low", () => expect(diskState(disk(460, 29))).toBe("warn"));
  it("under 20 GB free the real fraction counts", () => {
    expect(diskState(disk(460, 14))).toBe("full");
    expect(diskState(disk(100, 8))).toBe("low");
  });
  it("a roomy disk keeps its real fraction below the cap", () => expect(disk(460, 230)).toBeCloseTo(0.5));
});
