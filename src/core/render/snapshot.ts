// DOM snapshot v1: boxes, styles, text, links, fonts, joined to source lines.
// The collector runs through Playwright's utility world (CDP Runtime.evaluate), which works with page JavaScript off.
import { parse } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";

export const MAX_NODES = 5000;

export interface SnapNode {
  i: number;
  parent: number | null;
  tag: string;
  path: string;
  box: [number, number, number, number];
  text: string;
  src: { file: string; line?: number };
  style: {
    fontFamily: string;
    fontSize: number;
    fontWeight: number;
    lineHeight: string;
    color: string;
    /** Effective colour behind the element, or "image" when a gradient or image is in the way (contrast not measured). */
    background: string;
    padding: number[];
    margin: number[];
    border: number[];
    radius: string;
    display: string;
    gap: string;
    opacity: number;
    overflow: string;
  };
  a11y: { role: string; name: string };
  lines: number;
  clipped: boolean;
  /** Collector-only facts the diagnostics need; kept so D-codes can be recomputed from a stored snapshot. */
  facts: {
    id?: string;
    alt?: string | null;
    href?: string;
    natural?: [number, number];
    control?: boolean;
    labelled?: boolean;
    visible: boolean;
    srcLine?: number;
    ancestorBlend: boolean;
  };
}

export interface Snapshot {
  v: 1;
  frame: { w: number; h: number; scrollW: number; scrollH: number };
  lang: string;
  nodes: SnapNode[];
  links: { node: number; href: string; frame?: string; box: [number, number, number, number] }[];
  requests: { path: string; blob: string; status: "ok" | "missing" | "blocked" | "too-large" }[];
  fonts: { family: string; weight: string; status: string }[];
  truncated: boolean;
}

/** Runs in the page. Plain JS, no closures over Node values. */
export const COLLECT = `(() => {
  const MAX = ${MAX_NODES};
  const r2 = (v) => Math.round(v * 2) / 2;
  const rgb = (c) => {
    const m = /rgba?\\(([^)]+)\\)/.exec(c || "");
    if (!m) return null;
    const p = m[1].split(/[\\s,/]+/).filter(Boolean).map(Number);
    return { hex: "#" + p.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase(), a: p.length > 3 ? p[3] : 1 };
  };
  const px = (s) => parseFloat(s) || 0;
  // Semi-transparent text: the colour seen is the text blended over the background.
  const blendOver = (c, bg) => {
    if (c.a >= 0.99 || bg === "image") return c.hex;
    const ch = (h, k) => parseInt(h.slice(k, k + 2), 16);
    return "#" + [1, 3, 5].map((k) => Math.round(ch(c.hex, k) * c.a + ch(bg, k) * (1 - c.a)).toString(16).padStart(2, "0")).join("").toUpperCase();
  };
  const SKIP = new Set(["head", "script", "style", "meta", "link", "title", "template", "noscript", "base"]);
  const roleOf = (el) => {
    const r = el.getAttribute("role");
    if (r) return r;
    const t = el.localName;
    if (t === "a" && (el.hasAttribute("href") || el.hasAttribute("data-href"))) return "link";
    if (t === "button") return "button";
    if (t === "img") return el.getAttribute("alt") === "" ? "presentation" : "img";
    if (/^h[1-6]$/.test(t)) return "heading";
    if (t === "input") return ["button", "submit", "reset"].includes(el.type) ? "button" : el.type === "checkbox" ? "checkbox" : "textbox";
    if (t === "select") return "combobox";
    if (t === "textarea") return "textbox";
    return "";
  };
  // shortcut: accessible name is the common cases (aria-label, labelledby, alt, label, title, text), not the full accname spec; upgrade to CDP Accessibility.getFullAXTree if D008 misses real cases.
  const nameOf = (el) => {
    const a = el.getAttribute("aria-label");
    if (a && a.trim()) return a.trim();
    const lb = el.getAttribute("aria-labelledby");
    if (lb) {
      const t = lb.split(/\\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ").trim();
      if (t) return t;
    }
    if (el.localName === "img") return (el.getAttribute("alt") || "").trim();
    if (el.labels && el.labels.length) return [...el.labels].map((l) => l.textContent).join(" ").trim();
    const txt = (el.textContent || "").replace(/\\s+/g, " ").trim();
    if (txt) return txt.slice(0, 200);
    const img = el.querySelector && el.querySelector("img[alt]");
    if (img && img.getAttribute("alt").trim()) return img.getAttribute("alt").trim();
    if (el.localName === "input" && el.value && ["button", "submit", "reset"].includes(el.type)) return el.value;
    return (el.getAttribute("title") || "").trim();
  };
  const nodes = [];
  let truncated = false;
  const de = document.documentElement;
  const stack = [[de, null, "html", false]];
  while (stack.length) {
    const [el, parent, path, blend] = stack.pop();
    if (SKIP.has(el.localName)) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none") continue;
    if (nodes.length >= MAX) { truncated = true; break; }
    const b = el.getBoundingClientRect();
    const i = nodes.length;
    // Direct text only, so a parent does not repeat its children's words.
    let text = "";
    const tn = [];
    for (const c of el.childNodes) if (c.nodeType === 3 && c.data.trim()) { text += c.data; tn.push(c); }
    text = text.replace(/\\s+/g, " ").trim().slice(0, 500);
    let lines = 0;
    if (tn.length) {
      const tops = new Set();
      for (const t of tn) {
        const rg = document.createRange();
        rg.selectNodeContents(t);
        for (const q of rg.getClientRects()) if (q.width > 0) tops.add(Math.round(q.top));
      }
      lines = tops.size;
    }
    // Effective background: first opaque colour up the tree; an image or gradient on the way stops measuring.
    let bg = null;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const s = e === el ? cs : getComputedStyle(e);
      if (s.backgroundImage && s.backgroundImage !== "none") { bg = "image"; break; }
      const c = rgb(s.backgroundColor);
      if (c && c.a >= 0.99) { bg = c.hex; break; }
      if (c && c.a > 0) { bg = "image"; break; }
    }
    const ox = cs.overflowX, oy = cs.overflowY;
    const hides = (o) => o === "hidden" || o === "clip";
    const clipped = !!text && ((hides(ox) || cs.textOverflow === "ellipsis") && el.scrollWidth > el.clientWidth + 1 || hides(oy) && el.scrollHeight > el.clientHeight + 1);
    const role = roleOf(el);
    const t = el.localName;
    const control = (t === "input" && !["hidden", "button", "submit", "reset", "image"].includes(el.type)) || t === "select" || t === "textarea";
    const sl = el.getAttribute("data-src-line");
    nodes.push({
      i, parent, tag: t, path,
      box: [r2(b.x), r2(b.y), r2(b.width), r2(b.height)],
      text,
      style: {
        fontFamily: cs.fontFamily, fontSize: px(cs.fontSize), fontWeight: Number(cs.fontWeight) || 400, lineHeight: cs.lineHeight,
        color: blendOver(rgb(cs.color) || { hex: "#000000", a: 1 }, bg || "#FFFFFF"), background: bg || "#FFFFFF",
        padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(px),
        margin: [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft].map(px),
        border: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(px),
        radius: cs.borderRadius, display: cs.display, gap: cs.gap, opacity: Number(cs.opacity), overflow: ox === oy ? ox : ox + " " + oy,
      },
      a11y: { role, name: role === "link" || role === "button" || role === "img" || control || /^h[1-6]$/.test(t) ? nameOf(el) : "" },
      lines, clipped,
      facts: {
        id: el.id || undefined,
        alt: t === "img" ? el.getAttribute("alt") : undefined,
        href: t === "a" ? el.getAttribute("href") ?? el.getAttribute("data-href") ?? undefined : undefined,
        natural: t === "img" ? [el.naturalWidth, el.naturalHeight] : undefined,
        control: control || undefined,
        labelled: control ? !!nameOf(el) : undefined,
        visible: cs.visibility === "visible" && Number(cs.opacity) > 0,
        srcLine: sl ? Number(sl) : undefined,
        ancestorBlend: blend || cs.mixBlendMode !== "normal" || cs.filter !== "none" || Number(cs.opacity) < 1,
      },
    });
    const kids = [...el.children];
    const childBlend = nodes[i].facts.ancestorBlend;
    for (let k = kids.length - 1; k >= 0; k--) stack.push([kids[k], i, path + " > " + kids[k].localName + ":nth-child(" + (k + 1) + ")", childBlend]);
  }
  const body = document.body;
  return {
    frame: { scrollW: Math.max(de.scrollWidth, body ? body.scrollWidth : 0), scrollH: Math.max(de.scrollHeight, body ? body.scrollHeight : 0) },
    lang: de.getAttribute("lang") || "",
    nodes, truncated,
    fonts: [...document.fonts].map((f) => ({ family: f.family.replace(/^["']|["']$/g, ""), weight: String(f.weight), status: f.status })),
  };
})()`;

type PNode = DefaultTreeAdapterMap["node"];
type PElement = DefaultTreeAdapterMap["element"];

/** Element path -> start line, computed the same way the collector builds paths. */
export function htmlLines(html: string): Map<string, number> {
  const out = new Map<string, number>();
  const doc = parse(html, { sourceCodeLocationInfo: true });
  const root = doc.childNodes.find((n): n is PElement => "tagName" in n && n.tagName === "html");
  if (!root) return out;
  const stack: [PElement, string][] = [[root, "html"]];
  while (stack.length) {
    const [el, path] = stack.pop()!;
    const line = el.sourceCodeLocation?.startLine;
    if (line !== undefined) out.set(path, line);
    const kids = el.childNodes.filter((n: PNode): n is PElement => "tagName" in n);
    kids.forEach((k, idx) => stack.push([k, `${path} > ${k.tagName}:nth-child(${idx + 1})`]));
  }
  return out;
}
