// D001-D016 (D017 fonts, D018 anim times, D019 states) computed in Node from a snapshot (and the PNG for D012). Objective = wrong whatever the intent; heuristic = "check".
import type { SnapNode, Snapshot } from "./snapshot.ts";

export type Kind = "objective" | "heuristic";
export interface Diagnostic {
  code: string;
  kind: Kind;
  frameId: string;
  node?: number;
  box?: [number, number, number, number];
  file?: string;
  line?: number;
  message: string;
  /** D007 only: false when the text sits over an image or gradient, so contrast was not measured. */
  measured?: boolean;
}

export const KIND: Record<string, Kind> = {
  D001: "objective", D002: "objective", D003: "objective", D004: "heuristic", D005: "objective", D006: "objective",
  D007: "objective", D008: "objective", D009: "heuristic", D010: "heuristic", D011: "heuristic", D012: "heuristic",
  D013: "objective", D014: "objective", D015: "heuristic", D016: "objective", D017: "objective", D018: "objective", D019: "objective", D020: "objective",
};

export function diag(code: string, frameId: string, message: string, n?: SnapNode, file?: string): Diagnostic {
  return {
    code, kind: KIND[code]!, frameId, message,
    ...(n ? { node: n.i, box: n.box, file: n.src.file, ...(n.src.line ? { line: n.src.line } : {}) } : file ? { file } : {}),
  };
}

const lum = (hex: string) => {
  const c = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

const hasContent = (n: SnapNode) => (n.text !== "" || n.tag === "img" || n.tag === "svg") && n.facts.visible && n.box[2] > 0 && n.box[3] > 0;
const inside = (nodes: SnapNode[], child: SnapNode, anc: SnapNode) => {
  for (let p = child.parent; p !== null; p = nodes[p]!.parent) if (p === anc.i) return true;
  return false;
};
const GENERIC = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded", "emoji", "math", "fangsong"]);
// OS font names and web-safe names that fontconfig or the OS maps to another font. A stack that lists one is a system stack: what it shows depends on the machine by design, so it is never a finding.
const SYSTEM = new Set(["system-ui", "-apple-system", "blinkmacsystemfont", "segoe ui", "helvetica neue", "helvetica", "arial", "times new roman", "times", "courier new", "courier", "lucida console", "menlo", "monaco", "consolas", "sf pro text", "sf pro display", "georgia", "verdana", "tahoma", "trebuchet ms", "palatino", "palatino linotype", "calibri"]);
const isSystem = (k: string) => SYSTEM.has(k) || k.startsWith("ui-");
const firstFamily = (ff: string) => ff.split(",")[0]!.trim().replace(/^["']|["']$/g, "");

export interface DiagnoseInput {
  frameId: string;
  snapshot: Snapshot;
  /** True when every pixel of the PNG has the same colour (D012). */
  blank: boolean;
  /** Families the browser actually used, keyed by requested first family (from CSS.getPlatformFontsForNode). */
  platformFonts: Map<string, string[]>;
}

export function diagnose({ frameId, snapshot: s, blank, platformFonts }: DiagnoseInput): Diagnostic[] {
  const out: Diagnostic[] = [];
  const { w, h, scrollW, scrollH } = s.frame;
  const nodes = s.nodes;
  const d = (code: string, msg: string, n?: SnapNode) => out.push(diag(code, frameId, msg, n));

  if (scrollW > w || scrollH > h)
    d("D001", `Content overflows the ${w}×${h} frame by ${[scrollW > w ? `${scrollW - w} px wide` : "", scrollH > h ? `${scrollH - h} px tall` : ""].filter(Boolean).join(" and ")}; shrink it or enlarge the frame.`);

  for (const n of nodes) {
    const [x, y, bw, bh] = n.box;
    const content = hasContent(n);
    if (content && n.tag !== "html" && n.tag !== "body" && (x < 0 || y < 0 || x + bw > w || y + bh > h))
      d("D002", `<${n.tag}> is partly outside the frame (box ${x},${y} ${bw}×${bh}).`, n);
    if (n.clipped) d("D003", `Text in <${n.tag}> is cut off by its box; give it room or wrap it.`, n);
    if (n.tag === "img" && n.facts.natural && n.facts.natural[0] === 0) d("D005", `Image did not load; check its src.`, n);
    if (n.text && n.facts.visible && !n.facts.ancestorBlend && n.style.background === "image")
      out.push({ ...diag("D007", frameId, `Contrast not measured: text in <${n.tag}> is over an image or gradient.`, n), measured: false });
    else if (n.text && n.facts.visible && !n.facts.ancestorBlend) {
      const ratio = contrast(n.style.color, n.style.background);
      const large = n.style.fontSize >= 24 || (n.style.fontSize >= 19 && n.style.fontWeight >= 700);
      const need = large ? 3 : 4.5;
      if (ratio < need) d("D007", `Contrast ${ratio.toFixed(2)}:1 (${n.style.color} on ${n.style.background}) is below ${need}:1.`, n);
    }
    if (n.tag === "img" && n.facts.alt === null) d("D008", `Image has no alt; add alt text, or alt="" if it is decoration.`, n);
    if ((n.a11y.role === "link" || n.a11y.role === "button") && !n.a11y.name) d("D008", `${n.a11y.role} has no accessible name; add text or aria-label.`, n);
    if (n.facts.control && !n.facts.labelled) d("D008", `Form control <${n.tag}> has no label; add a <label> or aria-label.`, n);
    if (w <= 480 && (n.a11y.role === "link" || n.a11y.role === "button") && (bw < 24 || bh < 24))
      d("D010", `${n.a11y.role} is ${bw}×${bh} px, under the 24×24 touch target.`, n);
  }
  const root = nodes[0];
  if (!s.lang) d("D008", `<html> has no lang; add lang="en" (or the page's language).`, root);
  const ids = new Map<string, SnapNode>();
  for (const n of nodes)
    if (n.facts.id) {
      if (ids.has(n.facts.id)) d("D008", `id "${n.facts.id}" is used twice; ids must be unique.`, n);
      else ids.set(n.facts.id, n);
    }

  for (const r of s.requests)
    if (r.status !== "ok") d("D005", `Asset ${r.path} was ${r.status === "blocked" ? "blocked (outside the artifact or not http://frame.invalid)" : r.status === "too-large" ? "over a limit (10 MB per asset, 200 assets)" : "not found"}.`);

  // D006: a web font that failed to load. D017: a named family with no web font that the browser replaced with another.
  const faces = new Map(s.fonts.map((f) => [f.family.toLowerCase(), f.status]));
  const reported = new Set<string>();
  for (const n of nodes) {
    if (!n.text) continue;
    const fam = firstFamily(n.style.fontFamily);
    const key = fam.toLowerCase();
    if (reported.has(key)) continue;
    const face = faces.get(key);
    const used = platformFonts.get(fam);
    // A failed @font-face is reported whatever the name (even Arial).
    if (face === "error") {
      reported.add(key);
      d("D006", `Font "${fam}" did not load; text uses ${used?.join(", ") || "a fallback"}.`, n);
      continue;
    }
    // No glyphs drawn (empty used) means nothing was substituted, so no finding.
    if (face !== undefined || GENERIC.has(key) || !used?.length) continue;
    // A system name first (-apple-system, Arial...) resolves differently per OS, so it is never a finding; a named web font ahead of one (Inter, Arial, sans-serif) still is.
    if (isSystem(key)) continue;
    if (!used.some((u) => u.toLowerCase() === key)) {
      reported.add(key);
      d("D017", `Unresolved font at ${n.path}: declared ${fam}, used ${used.join(", ")}. Add an @font-face for it (or the artifact "fonts" kit), or fix the name.`, n);
    }
  }

  // D004: content boxes that overlap by more than 4 px in both axes, neither inside the other.
  const content = nodes.filter((n) => hasContent(n) && n.tag !== "html" && n.tag !== "body");
  for (let a = 0; a < content.length; a++)
    for (let b = a + 1; b < content.length; b++) {
      const p = content[a]!, q = content[b]!;
      const ox = Math.min(p.box[0] + p.box[2], q.box[0] + q.box[2]) - Math.max(p.box[0], q.box[0]);
      const oy = Math.min(p.box[1] + p.box[3], q.box[1] + q.box[3]) - Math.max(p.box[1], q.box[1]);
      if (ox > 4 && oy > 4 && !inside(nodes, q, p) && !inside(nodes, p, q))
        d("D004", `<${q.tag}> overlaps <${p.tag}> by ${ox}×${oy} px; check it is meant to.`, q);
    }

  // D011: block siblings whose left or top edges are 1-3 px apart.
  const kids = new Map<number, SnapNode[]>();
  for (const n of nodes) if (n.parent !== null && !n.style.display.startsWith("inline") && n.box[2] > 0) kids.set(n.parent, [...(kids.get(n.parent) ?? []), n]);
  for (const sibs of kids.values())
    for (let a = 0; a < sibs.length; a++)
      for (let b = a + 1; b < sibs.length; b++) {
        const p = sibs[a]!, q = sibs[b]!;
        const dx = Math.abs(p.box[0] - q.box[0]), dy = Math.abs(p.box[1] - q.box[1]);
        if ((dx >= 1 && dx <= 3) || (dy >= 1 && dy <= 3)) {
          d("D011", `<${q.tag}> is ${dx >= 1 && dx <= 3 ? `${dx} px off the left edge` : `${dy} px off the top edge`} of a sibling <${p.tag}>; align them if they should line up.`, q);
          break;
        }
      }

  if (blank) d("D012", `The render is one solid colour; check the frame has content.`);
  if (s.truncated) d("D015", `Over 5,000 elements; the snapshot keeps the first 5,000.`);
  return out;
}

/** D009 (comparison only): same node path and text, more lines than in the base render. */
export function compareLines(frameId: string, base: Snapshot, head: Snapshot): Diagnostic[] {
  const before = new Map(base.nodes.map((n) => [`${n.path}\n${n.text}`, n.lines]));
  const out: Diagnostic[] = [];
  for (const n of head.nodes) {
    const was = before.get(`${n.path}\n${n.text}`);
    if (n.text && was !== undefined && n.lines > was) out.push(diag("D009", frameId, `Text now wraps to ${n.lines} lines (was ${was}).`, n));
  }
  return out;
}
