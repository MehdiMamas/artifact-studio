// The card's stand-in logo and the home's sort: pure, so a test can hold them.
/** Token names a monogram may sit on, each with white (--on-accent) text at 4.5:1 or better; test/logo.test.ts checks it against tokens.css. */
export const MONO_TOKENS = ["accent", "ok", "warn", "error", "muted", "ink"] as const;

/** One or two initials of the title, and a colour picked from a hash of the canvas id, so a project keeps its colour. */
export function monogram(title: string, id: string): { text: string; token: (typeof MONO_TOKENS)[number] } {
  const words = title.replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
  const text = (words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? "?").slice(0, 2)).toUpperCase();
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return { text, token: MONO_TOKENS[h % MONO_TOKENS.length]! };
}

export type Sort = "recent" | "name";
/** Recent: newest commit first; name: A to Z. A canvas with no time goes last; pinned canvases are not moved (the tabs and search already narrow the list). */
export function sorted<T extends { lastCommit: string; name: string; repo: string }>(rows: T[], by: Sort): T[] {
  const label = (c: T) => (c.repo || c.name).toLowerCase();
  return [...rows].sort((a, b) => (by === "name" ? label(a).localeCompare(label(b)) : (Date.parse(b.lastCommit) || 0) - (Date.parse(a.lastCommit) || 0) || label(a).localeCompare(label(b))));
}
