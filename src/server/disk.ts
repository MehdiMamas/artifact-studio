import { statfsSync } from "node:fs";

/** Fraction of the disk under `path` that is used (0..1). */
export const diskUsed = (path: string): number => {
  const s = statfsSync(path);
  return s.blocks ? 1 - s.bavail / s.blocks : 0;
};
