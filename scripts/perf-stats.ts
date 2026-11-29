// Small helpers shared by scripts/perf.ts (kept apart so a test can import them without starting a browser).
/** The p-th percentile (0..1) by nearest rank. */
export const percentile = (xs: number[], p: number): number => {
  if (!xs.length) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
};

export interface Row {
  /** Spec limit per size (10, 100, 500, 1000, 5000 frames); `min` rows pass at or above it. */
  limits: number[];
  min?: boolean;
}
export const SIZES = [10, 100, 500, 1000, 5000];

/** "pass", "MISS", or "-" when the size was not measured. */
export const verdict = (row: Row, size: number, value: number | undefined): string => {
  const lim = row.limits[SIZES.indexOf(size)];
  if (value === undefined || lim === undefined) return "-";
  return (row.min ? value >= lim : value <= lim) ? "pass" : "MISS";
};
