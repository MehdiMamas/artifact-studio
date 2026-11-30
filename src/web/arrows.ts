// Link arrows (#57): geometry only, so it is testable without a canvas. Everything is in world px except where a name says screen.
import type { LinkRow } from "../core/render/links.ts";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Edge {
  from: string;
  to: string;
  /** Page of the target; `${page}/${to}` is what follow() takes. */
  page: string;
  kind: LinkRow["kind"];
  /** Links between the same two frames fold into one arrow with this count. */
  n: number;
}

/** Below this zoom only the arrows of the hovered or selected frame are drawn: hundreds of hairlines are noise. */
export const ARROW_MIN_Z = 0.25;

/** One edge per (from, to, kind): external hrefs and a frame linking to itself draw nothing. */
export function groupEdges(rows: LinkRow[]): Edge[] {
  const m = new Map<string, Edge>();
  for (const r of rows) {
    if (r.kind === "external" || (r.from === r.to && r.kind === "frame")) continue;
    const k = `${r.from}>${r.page}/${r.to}>${r.kind}`;
    const e = m.get(k);
    if (e) e.n++;
    else m.set(k, { from: r.from, to: r.to, page: r.page, kind: r.kind, n: 1 });
  }
  return [...m.values()];
}

export interface Pt {
  x: number;
  y: number;
}
export interface Curve {
  p0: Pt;
  c0: Pt;
  c1: Pt;
  p1: Pt;
}

/** A curve between the facing edges' midpoints of two rects: sideways when they are further apart across than down, else downwards or upwards. */
export function curveBetween(a: Rect, b: Rect): Curve {
  const dx = b.x + b.w / 2 - (a.x + a.w / 2), dy = b.y + b.h / 2 - (a.y + a.h / 2);
  if (Math.abs(dx) * a.h >= Math.abs(dy) * a.w) {
    const p0 = { x: dx >= 0 ? a.x + a.w : a.x, y: a.y + a.h / 2 }, p1 = { x: dx >= 0 ? b.x : b.x + b.w, y: b.y + b.h / 2 };
    const k = Math.max(Math.abs(p1.x - p0.x) / 2, 24);
    const s = dx >= 0 ? 1 : -1;
    return { p0, p1, c0: { x: p0.x + s * k, y: p0.y }, c1: { x: p1.x - s * k, y: p1.y } };
  }
  const p0 = { x: a.x + a.w / 2, y: dy >= 0 ? a.y + a.h : a.y }, p1 = { x: b.x + b.w / 2, y: dy >= 0 ? b.y : b.y + b.h };
  const k = Math.max(Math.abs(p1.y - p0.y) / 2, 24);
  const s = dy >= 0 ? 1 : -1;
  return { p0, p1, c0: { x: p0.x, y: p0.y + s * k }, c1: { x: p1.x, y: p1.y - s * k } };
}

export function pointAt(c: Curve, t: number): Pt {
  const u = 1 - t;
  const f = (a: number, b: number, c_: number, d: number) => u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c_ + t * t * t * d;
  return { x: f(c.p0.x, c.c0.x, c.c1.x, c.p1.x), y: f(c.p0.y, c.c0.y, c.c1.y, c.p1.y) };
}

/** Direction (radians) the curve arrives at its end, for the arrow head. */
export const endAngle = (c: Curve) => Math.atan2(c.p1.y - c.c1.y, c.p1.x - c.c1.x);

/** A stub leaves the right edge of the source for a target not on this page (or missing): a short line that ends in a pill.
 *  Stubs go one under the other; on a frame too short for them the next ones start a second column further out, so pills never stack. */
export function stub(a: Rect, slot: number): Curve {
  const rows = Math.max(1, Math.floor((a.h - 16) / 22) + 1);
  const y = a.y + Math.min(a.h - 8, 16 + (slot % rows) * 22);
  const len = 48 + Math.floor(slot / rows) * 120;
  const p0 = { x: a.x + a.w, y }, p1 = { x: a.x + a.w + len, y };
  return { p0, p1, c0: p0, c1: p1 };
}

export interface Hit extends Rect {
  target: string;
}
/** The pill under a screen point, if any (later ones are drawn on top, so they win). */
export const hitPill = (hits: Hit[], x: number, y: number) => hits.findLast((p) => x >= p.x && y >= p.y && x <= p.x + p.w && y <= p.y + p.h);
