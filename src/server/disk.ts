import { statfsSync } from "node:fs";

/** ok under 80%; warn from 80% (the viewer says so, gc runs); low from 90% (background renders wait); full from 95% (new renders fail with store_full). */
export const diskState = (used: number): "ok" | "warn" | "low" | "full" => (used >= 0.95 ? "full" : used >= 0.9 ? "low" : used >= 0.8 ? "warn" : "ok");

/** Free space that is never "low": 90% of a big disk can still leave tens of GB, plenty for renders. */
export const ROOMY_BYTES = 20 * 1024 ** 3;

/** Disk pressure under `path` (0..1): the fraction used, capped at 0.89 (warn, never low or full) while at least ROOMY_BYTES are free. */
export const pressure = (blocks: number, bavail: number, bsize: number): number => {
  const used = blocks ? 1 - bavail / blocks : 0;
  return bavail * bsize >= ROOMY_BYTES ? Math.min(used, 0.89) : used;
};

export const diskUsed = (path: string): number => {
  const s = statfsSync(path);
  return pressure(s.blocks, s.bavail, s.bsize);
};
