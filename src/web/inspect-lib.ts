// Pure helpers for the inspector, search and Play (no React, so they are unit tested).
import type { SnapNode } from "../core/render/snapshot.ts";

/** The smallest element whose box holds the point (frame CSS px); later in document order wins a tie. */
export function hitNode(nodes: SnapNode[], x: number, y: number): SnapNode | undefined {
  let best: SnapNode | undefined;
  let area = Infinity;
  for (const n of nodes) {
    const [bx, by, bw, bh] = n.box;
    if (bw <= 0 || bh <= 0 || x < bx || y < by || x > bx + bw || y > by + bh) continue;
    if (bw * bh <= area) {
      area = bw * bh;
      best = n;
    }
  }
  return best;
}

const rgb = (c: string) => {
  const h = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(c.trim())?.[1];
  if (h) {
    const x = h.length <= 4 ? [...h].map((d) => d + d).join("") : h;
    const n = (i: number) => Number.parseInt(x.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: x.length === 8 ? n(6) / 255 : 1 };
  }
  const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)/.exec(c);
  if (!m) return;
  const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number.parseFloat(m[4]) / 100 : Number(m[4]);
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
};
const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

/** WCAG contrast of text colour on its effective background, e.g. "7.1:1 AA"; null when either is not a solid colour. */
export function contrast(color: string, background: string, fontSize: number, fontWeight: number): string | null {
  const fg = rgb(color), bg = rgb(background);
  if (!fg || !bg || bg.a < 1) return null;
  // A see-through text colour blends over the background first.
  const mix = { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a) };
  const [hi, lo] = [lum(mix), lum(bg)].sort((a, b) => b - a) as [number, number];
  const ratio = (hi + 0.05) / (lo + 0.05);
  const large = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
  const grade = ratio >= (large ? 4.5 : 7) ? "AAA" : ratio >= (large ? 3 : 4.5) ? "AA" : "fails AA";
  return `${(Math.floor(ratio * 10) / 10).toFixed(1)}:1 ${grade}`;
}

/** Splits text into plain and matched parts for every query word (case-insensitive), so the caller can wrap matches in <mark>. */
export function marks(text: string, q: string): { t: string; hit: boolean }[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || !text) return [{ t: text, hit: false }];
  const lower = text.toLowerCase();
  const on = new Uint8Array(text.length);
  for (const w of words) for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + 1)) on.fill(1, i, i + w.length);
  const out: { t: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; ) {
    let j = i;
    while (j < text.length && on[j] === on[i]) j++;
    out.push({ t: text.slice(i, j), hit: on[i] === 1 });
    i = j;
  }
  return out;
}

/** The accessibility tree as indented text: elements that have a role, nested under their nearest ancestor with one. */
export function a11yTree(nodes: SnapNode[], max = 400): string {
  const byI = new Map(nodes.map((n) => [n.i, n]));
  const shown = (n: SnapNode) => n.a11y.role && n.a11y.role !== "generic" && n.a11y.role !== "none" && n.a11y.role !== "presentation";
  const lines: string[] = [];
  for (const n of nodes) {
    if (!shown(n)) continue;
    let d = 0;
    for (let p = n.parent === null ? undefined : byI.get(n.parent); p; p = p.parent === null ? undefined : byI.get(p.parent)) if (shown(p)) d++;
    lines.push(`${"  ".repeat(d)}${n.a11y.role}${n.a11y.name ? ` "${n.a11y.name.slice(0, 80)}"` : ""}`);
    if (lines.length >= max) {
      lines.push("…");
      break;
    }
  }
  return lines.join("\n") || "No roles in this frame";
}
