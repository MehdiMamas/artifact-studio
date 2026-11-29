import { statfsSync } from "node:fs";

/** ok under 80%; warn from 80% (the viewer says so, gc runs); low from 90% (background renders wait); full from 95% (new renders fail with store_full). */
export const diskState = (used: number): "ok" | "warn" | "low" | "full" => (used >= 0.95 ? "full" : used >= 0.9 ? "low" : used >= 0.8 ? "warn" : "ok");

/** Fraction of the disk under `path` that is used (0..1). */
export const diskUsed = (path: string): number => {
  const s = statfsSync(path);
  return s.blocks ? 1 - s.bavail / s.blocks : 0;
};
