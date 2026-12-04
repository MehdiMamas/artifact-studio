// The canvas (Decision 3): one CSS-transformed layer of absolutely positioned frames. Only frames near the viewport and big enough
// to read are in the DOM (one element each, at most MAX_DOM); every other visible frame is a coloured rectangle on one 2D canvas.
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as RPointerEvent } from "react";
import type { Snapshot, SnapNode } from "../core/render/snapshot.ts";
import type { FrameRow, RenderInfo } from "../server/types.ts";
import { imgUrl } from "./api.ts";
import { ImageLoader, levelsOf, levelUrl, pickLevel } from "./levels.ts";
import { hitNode } from "./inspect-lib.ts";
import type { Band } from "./stack.ts";
import type { LinkRow } from "../core/render/links.ts";
import { curveBetween, endAngle, groupEdges, hitPill, pointAt, stub } from "./arrows.ts";
import type { Curve, Hit } from "./arrows.ts";

interface View {
  x: number;
  y: number;
  z: number;
}
interface Props {
  frames: FrameRow[];
  /** All pages: a splitter band per page; a click on one opens that page on its own. Not a frame: no id, no selection. */
  bands?: Band[];
  onBand?: (page: string) => void;
  renders: Map<string, RenderInfo>;
  repoId: number;
  selected: string | null;
  focus: { id: string; n: number } | null;
  onSelect: (id: string | null) => void;
  /** Compare mode: a class per frame id, drawn as an outline colour through `.mk-<class>`. */
  marks?: Map<string, string>;
  /** The frames in view, nearest the centre first (at most 400), when that set changes. */
  onVisible: (ids: string[]) => void;
  /** False while an overlay (Preview, a dialog) owns the keyboard. */
  keys?: boolean;
  /** Review pins: markers for existing comments, and a click on the `pinning` frame places a new one (frame-relative point) instead of selecting. */
  /** The selected frame is live in place (#42 item 3): hover outlines elements, a click inspects one, a link click follows it. */
  live?: { snap: Snapshot; el: number | null; onEl: (i: number | null) => void; onLink: (target: string) => void };
  /** Link arrows (#57): every link on the canvas (`from` is a canvas frame id), `id` names a target frame's canvas id (undefined: not on this canvas),
   *  and `onFollow` is what a pill or its keyboard twin does ("pageId/frameId"). */
  arrows?: { rows: LinkRow[]; id: (page: string, frame: string) => string | undefined; onFollow: (target: string) => void };
  pins?: { marks: { id: number; frame: string; x: number; y: number; open: boolean }[]; pinning: string | null; at: { frame: string; x: number; y: number } | null; onPlace: (frame: string, x: number, y: number) => void };
}

const MAX_DOM = 160;
const MIN_DOM_PX = 120;
const MAX_ZOOM = 8;
const PAD = 48;
const BAND_MIN_W = 1200;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const pct = (z: number) => `${z < 0.01 ? (z * 100).toFixed(1) : Math.round(z * 100)}%`;

export function Canvas({ frames, bands, onBand, renders, repoId, selected, focus, onSelect, onVisible, marks, keys = true, pins, live, arrows }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const rects = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  // Frame under the pointer, and the clickable badges and pills of the last draw (screen px).
  const hoverFrame = useRef<string | null>(null);
  const hits = useRef<Hit[]>([]);
  const labelW = useRef(new Map<string, number>());
  const edges = useMemo(() => (arrows ? groupEdges(arrows.rows) : []), [arrows?.rows]);
  const mini = useRef<HTMLCanvasElement>(null);
  const view = useRef<View>({ x: 0, y: 0, z: 1 });
  const size = useRef({ w: 0, h: 0 });
  const raf = useRef(0);
  const sig = useRef({ dom: "", vis: "" });
  const colors = useRef({ muted: "#5C6066", line: "#DDDEDA", error: "#B3261E", accent: "#2F4BD8", border: "#898C92" });
  const markColors = useRef<Record<string, string>>({});
  // Thumbnails drawn on the 2D canvas for frames too small for an element; each loads once and redraws when ready.
  const thumbs = useRef(new Map<string, HTMLImageElement>());
  const [dom, setDom] = useState<{ i: number; url?: string; old?: boolean }[]>([]);
  // Per frame, the level URL on screen; a better level replaces it only once it has loaded and decoded, so a frame never blanks while it sharpens.
  const shown = useRef(new Map<string, string>());
  const loader = useRef<ImageLoader | undefined>(undefined);
  const zoomLabel = useRef<HTMLButtonElement>(null);
  const [sized, setSized] = useState(false);
  const [drag, setDrag] = useState(false);
  const [hover, setHover] = useState<{ node?: SnapNode; link: boolean }>({ link: false });
  const drawIn = useRef({ frames, renders, selected, onVisible, marks, arrows, edges });
  drawIn.current = { frames, renders, selected, onVisible, marks, arrows, edges };

  const byId = useMemo(() => new Map(frames.map((f, i) => [f.id, i])), [frames]);
  const bounds = useMemo(() => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const f of frames) {
      x0 = Math.min(x0, f.x);
      y0 = Math.min(y0, f.y);
      x1 = Math.max(x1, f.x + f.w);
      y1 = Math.max(y1, f.y + f.h);
    }
    // A band spans the stack's width (at least a screenful of frames wide) and counts toward the fit.
    const bs = bands ?? [];
    if (bs.length) {
      x0 = Number.isFinite(x0) ? x0 : 0;
      x1 = Math.max(x1, x0 + BAND_MIN_W);
      y0 = Math.min(y0, ...bs.map((b) => b.y));
      y1 = Math.max(y1, ...bs.map((b) => b.y + b.h));
    }
    return frames.length || bs.length ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 1, h: 1 };
  }, [frames, bands]);
  const fitView = (): View => {
    const { w, h } = size.current;
    const z = clamp(Math.min(w / (bounds.w + PAD * 2), h / (bounds.h + PAD * 2), 1), 1e-4, 1);
    return { z, x: (w - bounds.w * z) / 2 - bounds.x * z, y: (h - bounds.h * z) / 2 - bounds.y * z };
  };
  const minZ = () => Math.min(0.001, fitView().z / 2);

  const apply = () => {
    raf.current = 0;
    const { w, h } = size.current;
    const l = layer.current;
    if (!w || !l) return;
    const { x, y, z } = view.current;
    const { frames, renders, selected, onVisible, marks } = drawIn.current;
    l.style.transform = `translate(${x}px,${y}px) scale(${z})`;
    l.style.setProperty("--z", String(z));
    if (zoomLabel.current) zoomLabel.current.textContent = pct(z); // a ref, not state: pan frames must not re-render the canvas
    const dpr = window.devicePixelRatio || 1;
    const mx = w / 2, my = h / 2;
    const seen: number[] = [], cand: number[] = [], flat: number[] = [];
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]!;
      const sx = f.x * z + x, sy = f.y * z + y, sw = f.w * z, sh = f.h * z;
      if (sx > w + mx || sy > h + my || sx + sw < -mx || sy + sh < -my) continue;
      const vis = !(sx > w || sy > h || sx + sw < 0 || sy + sh < 0);
      if (vis) seen.push(i);
      if (sw >= MIN_DOM_PX) cand.push(i);
      else if (vis) flat.push(i);
    }
    const dist = (i: number) => {
      const f = frames[i]!;
      return Math.hypot(f.x * z + x + (f.w * z) / 2 - w / 2, f.y * z + y + (f.h * z) / 2 - h / 2);
    };
    // The nearest frames get an element each; the rest that are on screen fall back to a rectangle.
    let near = cand;
    if (cand.length > MAX_DOM) {
      cand.sort((a, b) => dist(a) - dist(b));
      near = cand.slice(0, MAX_DOM);
      for (const i of cand.slice(MAX_DOM)) {
        const f = frames[i]!;
        const sx = f.x * z + x, sy = f.y * z + y;
        if (!(sx > w || sy > h || sx + f.w * z < 0 || sy + f.h * z < 0)) flat.push(i);
      }
    }
    // A frame shows the smallest stored level at least as wide as it is on screen (no resize on the server, so zooming between two
    // levels asks for nothing). It keeps what it shows until the wanted level has loaded and decoded; a frame that just entered starts
    // from the closest level already loaded, or its thumbnail. Loads go through one queue: 4 at a time, nearest the centre first.
    const ld = (loader.current ??= new ImageLoader(() => scheduleRef.current()));
    const wanted = new Map<string, number>();
    const used: string[] = [];
    const list = near.map((i) => {
      const f = frames[i]!;
      const r = renders.get(f.id);
      // A queued or failed frame with an earlier good render draws that one (marked), through the same levels and queue.
      const png = r?.status === "ok" ? r.png : r?.prev?.png;
      if (!png) return { i };
      const old = r?.status !== "ok";
      const px = f.w * z * dpr;
      const want = levelUrl(repoId, png, pickLevel(f.w, px));
      let src = want;
      let url = ld.ready(want);
      if (!url) {
        wanted.set(want, dist(i));
        const was = shown.current.get(f.id);
        src = was ?? "";
        url = was ? ld.ready(was) : undefined;
        if (!url) {
          const closest = levelsOf(f.w).filter((l) => ld.ready(levelUrl(repoId, png, l.size))).sort((p, q) => Math.abs(p.px - px) - Math.abs(q.px - px))[0];
          if (closest) {
            src = levelUrl(repoId, png, closest.size);
            url = ld.ready(src);
          } else {
            src = levelUrl(repoId, png, "thumb");
            wanted.set(src, dist(i) - 1e6); // nothing to show yet: the small one first
          }
        }
      }
      if (url) {
        shown.current.set(f.id, src);
        used.push(src);
      }
      return { i, url, old };
    });
    ld.want(wanted, used);
    const domSig = list.map((d) => `${d.i}:${d.url}:${d.old ? 1 : 0}`).join(",");
    if (domSig !== sig.current.dom) {
      sig.current.dom = domSig;
      setDom(list);
    }
    // shortcut: this sorts every visible frame at far zoom on each animation frame; fine for 5,000, index the frames spatially beyond that.
    if (seen.length > 400) seen.sort((a, b) => dist(a) - dist(b));
    const ids = seen.slice(0, 400).map((i) => frames[i]!.id);
    const visSig = ids.join(",");
    if (visSig !== sig.current.vis) {
      sig.current.vis = visSig;
      onVisible(ids);
    }

    const c = rects.current;
    const ctx = c?.getContext("2d");
    if (c && ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const col = colors.current;
      for (const i of flat) {
        const f = frames[i]!;
        const st = renders.get(f.id)?.status;
        ctx.globalAlpha = st === "ok" ? 0.4 : st === "failed" ? 0.5 : 1;
        ctx.fillStyle = st === "ok" ? col.muted : st === "failed" ? col.error : col.line;
        const mk = marks?.get(f.id);
        const edge = mk && markColors.current[mk];
        if (mk === "dim") ctx.globalAlpha = 0.35;
        const r = renders.get(f.id);
        const png = st === "ok" ? r?.png : r?.prev?.png;
        const url = png && f.w * z >= 4 ? imgUrl(repoId, png, "thumb") : undefined;
        let img = url ? thumbs.current.get(url) : undefined;
        if (url && !img) {
          img = new Image();
          img.onload = schedule;
          img.src = url;
          thumbs.current.set(url, img);
        }
        if (mk !== "ghost") {
          if (img?.complete && img.naturalWidth) {
            if (mk !== "dim") ctx.globalAlpha = 1;
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(img, f.x * z + x, f.y * z + y, f.w * z, f.h * z);
          } else ctx.fillRect(f.x * z + x, f.y * z + y, Math.max(f.w * z, 1), Math.max(f.h * z, 1));
        }
        if (edge) {
          // Far out, an outline alone vanishes on a few-pixel frame: tint the whole frame so changes read as coloured blocks.
          if (mk !== "ghost" && mk !== "source-only") {
            ctx.globalAlpha = 0.45;
            ctx.fillStyle = edge;
            ctx.fillRect(f.x * z + x, f.y * z + y, Math.max(f.w * z, 2), Math.max(f.h * z, 2));
          }
          ctx.globalAlpha = 1;
          ctx.strokeStyle = edge;
          ctx.lineWidth = 2;
          if (mk === "ghost" || mk === "moved") ctx.setLineDash([6, 4]);
          ctx.strokeRect(f.x * z + x, f.y * z + y, Math.max(f.w * z, 1), Math.max(f.h * z, 1));
          ctx.setLineDash([]);
        }
      }
      const s = selected === null ? undefined : frames[byId.get(selected) ?? -1];
      if (s) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = col.accent;
        ctx.lineWidth = 2;
        ctx.strokeRect(s.x * z + x - 1, s.y * z + y - 1, Math.max(s.w * z, 1) + 2, Math.max(s.h * z, 1) + 2);
      }
      ctx.globalAlpha = 1;
    }
    drawArrows(dpr);
    drawMini(dpr);
  };

  // Arrows are drawn in screen space so heads, badges and pills keep one size at any zoom. Only the hovered or selected frame has arrows;
  // they go on the lower canvas (hit targets) and the upper one, so they cross over the frames.
  const drawArrows = (dpr: number) => {
    const { frames, arrows, selected, edges } = drawIn.current;
    const lo = rects.current?.getContext("2d"), hi = over.current?.getContext("2d");
    const { w, h } = size.current;
    if (hi) {
      hi.setTransform(dpr, 0, 0, dpr, 0, 0);
      hi.clearRect(0, 0, w, h);
    }
    hits.current = [];
    if (!lo || !hi || !arrows) return;
    const { x, y, z } = view.current;
    const col = colors.current;
    const on = new Set([hoverFrame.current, selected]);
    const rect = (id: string) => {
      const f = frames[byId.get(id) ?? -1];
      return f && { x: f.x * z + x, y: f.y * z + y, w: f.w * z, h: f.h * z };
    };
    const slots = new Map<string, number>();
    for (const e of edges) {
      const hot = on.has(e.from);
      if (!hot) continue; // only the hovered or selected frame's arrows, at any zoom: all of them at once is noise
      const a = rect(e.from);
      if (!a) continue;
      const to = e.kind === "missing" ? undefined : arrows.id(e.page, e.to);
      const b = to === undefined ? undefined : rect(to);
      if (to !== undefined && !b) continue;
      const slot = slots.get(e.from) ?? 0;
      if (!b) slots.set(e.from, slot + 1);
      const c: Curve = b ? curveBetween(a, b) : stub(a, slot);
      if (Math.max(c.p0.x, c.p1.x) < 0 || Math.min(c.p0.x, c.p1.x) > w || Math.max(c.p0.y, c.p1.y) < 0 || Math.min(c.p0.y, c.p1.y) > h) continue;
      const bad = e.kind === "missing";
      const targets: CanvasRenderingContext2D[] = hot ? [lo, hi] : [lo];
      for (const g of targets) {
        g.globalAlpha = hot ? 1 : 0.55;
        g.strokeStyle = g.fillStyle = bad ? col.error : col.accent;
        g.lineWidth = hot ? 2 : 1.25;
        g.setLineDash(bad ? [5, 4] : []);
        g.beginPath();
        g.moveTo(c.p0.x, c.p0.y);
        g.bezierCurveTo(c.c0.x, c.c0.y, c.c1.x, c.c1.y, c.p1.x, c.p1.y);
        g.stroke();
        g.setLineDash([]);
        if (b) {
          const t = endAngle(c);
          g.beginPath();
          g.moveTo(c.p1.x, c.p1.y);
          g.lineTo(c.p1.x - 9 * Math.cos(t - 0.4), c.p1.y - 9 * Math.sin(t - 0.4));
          g.lineTo(c.p1.x - 9 * Math.cos(t + 0.4), c.p1.y - 9 * Math.sin(t + 0.4));
          g.closePath();
          g.fill();
        }
        // A badge (count, or a label) sits on the arrow's middle, or at the end of a stub; it is the click target.
        const m = b ? pointAt(c, 0.5) : c.p1;
        const label = b ? (e.n > 1 ? String(e.n) : "") : bad ? "missing" : `${e.page} \u203a ${e.to}`.slice(0, 28);
        if (label) {
          g.font = "11px system-ui, sans-serif";
          let tw = labelW.current.get(label);
          if (tw === undefined) labelW.current.set(label, (tw = g.measureText(label).width + 12));
          const bx = b ? m.x - tw / 2 : m.x, by = m.y - 9;
          g.globalAlpha = 1;
          g.fillStyle = col.line;
          g.beginPath();
          g.roundRect(bx, by, tw, 18, 9);
          g.fill();
          g.strokeStyle = bad ? col.error : col.accent;
          g.lineWidth = 1;
          g.stroke();
          g.fillStyle = bad ? col.error : col.accent;
          g.textBaseline = "middle";
          g.fillText(label, bx + 6, by + 9);
          if (g === lo && !bad) hits.current.push({ x: bx, y: by, w: tw, h: 18, target: `${e.page}/${e.to}` });
        }
      }
      lo.globalAlpha = 1;
      hi.globalAlpha = 1;
    }
  };

  const drawMini = (dpr: number) => {
    const c = mini.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const W = 184, H = 120, pad = 6;
    // Sized here, not on resize: the minimap remounts whenever a page has no frames for a moment.
    if (c.width !== Math.round(W * dpr)) [c.width, c.height] = [Math.round(W * dpr), Math.round(H * dpr)];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const s = Math.min((W - pad * 2) / bounds.w, (H - pad * 2) / bounds.h);
    const ox = (W - bounds.w * s) / 2 - bounds.x * s, oy = (H - bounds.h * s) / 2 - bounds.y * s;
    ctx.fillStyle = colors.current.border;
    ctx.globalAlpha = 0.5;
    for (const f of drawIn.current.frames) ctx.fillRect(f.x * s + ox, f.y * s + oy, Math.max(f.w * s, 1), Math.max(f.h * s, 1));
    // Compare marks show on the minimap too, so changed frames can be found from anywhere.
    ctx.globalAlpha = 1;
    const marks = drawIn.current.marks;
    if (marks) for (const f of drawIn.current.frames) {
      const c = markColors.current[marks.get(f.id) ?? ""];
      const mk = marks.get(f.id);
      if (!c || mk === "dim" || mk === "source-only") continue;
      ctx.fillStyle = c;
      ctx.fillRect(f.x * s + ox, f.y * s + oy, Math.max(f.w * s, 2), Math.max(f.h * s, 2));
    }
    const { x, y, z } = view.current;
    const { w, h } = size.current;
    ctx.strokeStyle = colors.current.accent;
    ctx.lineWidth = 1.5;
    ctx.strokeRect((-x / z) * s + ox, (-y / z) * s + oy, (w / z) * s, (h / z) * s);
  };
  const miniToWorld = (e: { clientX: number; clientY: number }) => {
    const r = mini.current!.getBoundingClientRect();
    const s = Math.min((184 - 12) / bounds.w, (120 - 12) / bounds.h);
    return { x: (e.clientX - r.left - (184 - bounds.w * s) / 2) / s + bounds.x, y: (e.clientY - r.top - (120 - bounds.h * s) / 2) / s + bounds.y };
  };

  const schedule = () => {
    if (!raf.current) raf.current = requestAnimationFrame(apply);
  };
  const scheduleRef = useRef(schedule); // the loader outlives renders: it calls the latest closure (current repo)
  scheduleRef.current = schedule;
  const zoomAt = (px: number, py: number, k: number) => {
    const v = view.current;
    const z = clamp(v.z * k, minZ(), MAX_ZOOM);
    k = z / v.z;
    view.current = { z, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    schedule();
  };
  const fit = () => {
    view.current = fitView();
    schedule();
  };

  // Size, colours and the native wheel listener (React's is passive, so it cannot stop the page from scrolling).
  useEffect(() => {
    const el = box.current!;
    const cs = getComputedStyle(document.documentElement);
    const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
    colors.current = { muted: v("--muted", "#5C6066"), line: v("--line", "#DDDEDA"), error: v("--error", "#B3261E"), accent: v("--accent", "#2F4BD8"), border: v("--border", "#898C92") };
    markColors.current = { added: v("--dg-ok", "#6FD08C"), removed: v("--dg-error", "#FF8A80"), failed: v("--dg-error", "#FF8A80"), modified: v("--dg-warn", "#F2C14E"), resized: v("--dg-warn", "#F2C14E"), moved: v("--dg-accent", "#9DB0FF"), ghost: v("--dg-accent", "#9DB0FF"), "source-only": v("--dg-line", "#8C93A1"), hit: v("--accent", "#2F4BD8") };
    const resize = () => {
      // The observer can fire after an unmount removed the canvas and before this effect's cleanup runs.
      const c = rects.current;
      if (!c) return;
      const { width, height } = el.getBoundingClientRect();
      size.current = { w: width, h: height };
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(width * dpr);
      c.height = Math.round(height * dpr);
      c.style.width = `${width}px`;
      c.style.height = `${height}px`;
      const o = over.current;
      if (o) [o.width, o.height, o.style.width, o.style.height] = [c.width, c.height, c.style.width, c.style.height];
      setSized(width > 0);
      schedule();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const k = e.deltaMode === 1 ? 33 : 1;
      if (e.ctrlKey || e.metaKey) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-clamp(e.deltaY * k, -60, 60) * 0.01));
      else {
        view.current = { ...view.current, x: view.current.x - e.deltaX * k, y: view.current.y - e.deltaY * k };
        schedule();
      }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", wheel);
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, [bounds]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!keys || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
      if (e.key === "f") fit();
      else if (e.key === "Escape") onSelect(null);
      else if (e.key === "+" || e.key === "=") zoomAt(size.current.w / 2, size.current.h / 2, 1.25);
      else if (e.key === "-") zoomAt(size.current.w / 2, size.current.h / 2, 1 / 1.25);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  // A new set of frames starts at "fit".
  useEffect(() => {
    sig.current = { dom: "", vis: "" };
    if (sized) fit();
  }, [frames, sized]);
  // Redraw when render state or selection changes (the element list re-renders by itself).
  useEffect(schedule, [renders, selected, marks, arrows]);
  useEffect(() => {
    const i = focus ? byId.get(focus.id) : undefined;
    const f = i === undefined ? undefined : frames[i];
    if (!f) return;
    // Two frames later: opening the inspect panel narrows the canvas, and the centre must be that of the narrower one.
    const go = () => {
      const { w, h } = size.current;
      const v = view.current;
      const sw = f.w * v.z;
      const z = sw >= w * 0.2 && sw <= w * 0.9 && f.h * v.z <= h * 0.9 ? v.z : clamp(Math.min((w * 0.7) / f.w, (h * 0.7) / f.h), minZ(), 1);
      view.current = { z, x: w / 2 - (f.x + f.w / 2) * z, y: h / 2 - (f.y + f.h / 2) * z };
      schedule();
    };
    const id = requestAnimationFrame(() => requestAnimationFrame(go));
    return () => cancelAnimationFrame(id);
  }, [focus]);

  const gesture = useRef<{ sx: number; sy: number; vx: number; vy: number; moved: boolean } | null>(null);
  // Touch pinch: two pointers zoom around their midpoint and pan with it.
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; mx: number; my: number; v: View } | null>(null);
  const two = () => {
    const [a, b] = [...touches.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
    const r = box.current!.getBoundingClientRect();
    return { d: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1), mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top };
  };
  const lift = (e: { pointerId: number }) => {
    touches.current.delete(e.pointerId);
    if (touches.current.size < 2) pinch.current = null;
  };
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.current.size === 2) {
      pinch.current = { ...two(), v: view.current };
      if (gesture.current) gesture.current.moved = true; // a pinch never ends as a click
      return;
    }
    gesture.current = { sx: e.clientX, sy: e.clientY, vx: view.current.x, vy: view.current.y, moved: false };
  };
  // The live frame's local point under the pointer (frame CSS px), or undefined outside it.
  const liveAt = (e: { clientX: number; clientY: number; currentTarget: HTMLElement }) => {
    const f = live && selected !== null ? frames[byId.get(selected) ?? -1] : undefined;
    if (!f) return;
    const r = e.currentTarget.getBoundingClientRect();
    const { x, y, z } = view.current;
    const lx = (e.clientX - r.left - x) / z - f.x, ly = (e.clientY - r.top - y) / z - f.y;
    return lx >= 0 && ly >= 0 && lx <= f.w && ly <= f.h ? { x: lx, y: ly } : undefined;
  };
  const linkAt = (p: { x: number; y: number }) => live?.snap.links.find((l) => p.x >= l.box[0] && p.y >= l.box[1] && p.x <= l.box[0] + l.box[2] && p.y <= l.box[1] + l.box[3]);
  const move = (e: RPointerEvent<HTMLDivElement>) => {
    if (arrows && e.pointerType === "mouse" && !gesture.current) {
      const r = e.currentTarget.getBoundingClientRect();
      const { x, y, z } = view.current;
      const wx = (e.clientX - r.left - x) / z, wy = (e.clientY - r.top - y) / z;
      const f = frames.findLast((f) => wx >= f.x && wx <= f.x + f.w && wy >= f.y && wy <= f.y + f.h);
      if ((f?.id ?? null) !== hoverFrame.current) {
        hoverFrame.current = f?.id ?? null;
        schedule();
      }
    }
    if (live && !gesture.current && e.pointerType === "mouse") {
      const p = liveAt(e);
      const node = p && hitNode(live.snap.nodes, p.x, p.y);
      const link = !!(p && linkAt(p)?.frame);
      if (node !== hover.node || link !== hover.link) setHover({ node, link });
    }
    if (touches.current.has(e.pointerId)) touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = pinch.current;
    if (p && touches.current.size === 2) {
      const n = two();
      const z = clamp(p.v.z * (n.d / p.d), minZ(), MAX_ZOOM);
      const wx = (p.mx - p.v.x) / p.v.z, wy = (p.my - p.v.y) / p.v.z;
      view.current = { z, x: n.mx - wx * z, y: n.my - wy * z };
      schedule();
      return;
    }
    const g = gesture.current;
    if (!g || touches.current.size > 1) return;
    const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
    if (!g.moved && Math.hypot(dx, dy) > 3) {
      g.moved = true;
      setDrag(true);
    }
    if (g.moved) {
      view.current = { ...view.current, x: g.vx + dx, y: g.vy + dy };
      schedule();
    }
  };
  const up = (e: RPointerEvent<HTMLDivElement>) => {
    lift(e);
    if (touches.current.size) return; // the other finger of a pinch is still down
    const g = gesture.current;
    gesture.current = null;
    setDrag(false);
    if (!g || g.moved) return;
    const r = e.currentTarget.getBoundingClientRect();
    const { x, y, z } = view.current;
    const wx = (e.clientX - r.left - x) / z, wy = (e.clientY - r.top - y) / z;
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const pill = !pins?.pinning && arrows && hitPill(hits.current, sx, sy); // while pinning, a click on a pill still places the pin
    if (pill) return arrows.onFollow(pill.target);
    const lp = !pins?.pinning && liveAt(e);
    if (live && lp) {
      const l = linkAt(lp);
      return l?.frame ? live.onLink(l.frame) : live.onEl(hitNode(live.snap.nodes, lp.x, lp.y)?.i ?? null);
    }
    const band = bands?.find((b) => wy >= b.y && wy <= b.y + b.h && wx >= bounds.x && wx <= bounds.x + bounds.w);
    if (band) return onBand?.(band.page);
    for (let i = frames.length - 1; i >= 0; i--) {
      const f = frames[i]!;
      if (wx >= f.x && wx <= f.x + f.w && wy >= f.y && wy <= f.y + f.h) return pins?.pinning === f.id ? pins.onPlace(f.id, Math.round(wx - f.x), Math.round(wy - f.y)) : onSelect(f.id);
    }
    onSelect(null);
  };
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  // The keyboard and screen-reader twin of the pills: one entry per link of the selected frame that leaves the canvas or is broken.
  const outs = edges.filter((e) => e.from === selected && (e.kind === "missing" || (e.kind === "page" && arrows?.id(e.page, e.to) === undefined)));

  return (
    <div ref={box} className={`cv${drag ? " drag" : ""}${pins?.pinning ? " pinning" : ""}${hover.link ? " onlink" : hover.node ? " oninspect" : ""}`} data-testid="canvas" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => { if (hoverFrame.current) { hoverFrame.current = null; schedule(); } }} onPointerCancel={(e) => { lift(e); gesture.current = null; }}>
      <canvas ref={rects} aria-hidden="true" />
      <div ref={layer} className="layer" data-testid="layer">
        {bands?.map((b) => (
          <div key={b.page} className="band" role="button" tabIndex={0} data-testid="band" title={`Click to open ${b.title} on its own.`} style={{ left: bounds.x, top: b.y, width: bounds.w, height: b.h }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onBand?.(b.page); } }}>
            <span>{b.title}<i>frames {b.count}</i>{b.error && <i> · could not load: {b.error}</i>}</span>
          </div>
        ))}
        {dom.map(({ i, url, old }) => {
          const f = frames[i];
          if (!f) return null;
          const r = renders.get(f.id);
          return (
            <div
              key={f.id}
              className={`fr${f.id === selected ? " sel" : ""}${r?.status === "failed" ? " bad" : url ? "" : " wait"}${marks?.has(f.id) ? ` mk-${marks.get(f.id)}` : ""}`}
              data-label={`${f.title} · ${f.w}×${f.h}`}
              data-stale={url && old ? (r?.status === "failed" ? "render failed" : "updating") : undefined}
              style={{ left: f.x, top: f.y, width: f.w, height: f.h, "--w": f.w, backgroundImage: url && `url(${url})` } as CSSProperties}
            />
          );
        })}
        {live && (() => {
          const f = selected === null ? undefined : frames[byId.get(selected) ?? -1];
          if (!f) return null;
          const at = (n: { box: [number, number, number, number] }, cls: string, key: string | number) => (
            <div key={key} className={cls} style={{ left: f.x + n.box[0], top: f.y + n.box[1], width: n.box[2], height: n.box[3] }} />
          );
          const sel = live.el === null ? undefined : live.snap.nodes[live.el];
          return (
            <>
              {live.snap.links.map((l, i) => l.frame && at(l, "plink", `l${i}`))}
              {hover.node && hover.node !== sel && at(hover.node, "hov", "h")}
              {sel && at(sel, "psel", "s")}
            </>
          );
        })()}
        {[...(pins?.marks ?? []).map((m) => ({ ...m, key: m.id, at: false })), ...(pins?.at ? [{ id: 0, ...pins.at, open: true, key: "new", at: true }] : [])].map((m) => {
          const f = frames[byId.get(m.frame) ?? -1];
          return f && <i key={m.key} className={`pin${m.open ? "" : " done"}${m.at ? " new" : ""}`} data-testid="pin" style={{ left: f.x + m.x, top: f.y + m.y }}>{m.at ? "+" : m.id}</i>;
        })}
      </div>
      <canvas ref={over} className="over" aria-hidden="true" />
      {outs.length > 0 && (
        <ul className="arrowlinks" aria-label="Links to other pages from the selected frame" onPointerDown={stop} onPointerUp={stop}>
          {outs.map((e) => (
            <li key={`${e.kind}/${e.page}/${e.to}`}>
              {e.kind === "missing" ? <>Broken link to {e.to}</> : <button onClick={() => arrows!.onFollow(`${e.page}/${e.to}`)}>Go to {e.to} on {e.page}</button>}
            </li>
          ))}
        </ul>
      )}
      <div className="zoom" onPointerDown={stop} onPointerUp={stop}>
        <button aria-label="Zoom out" onClick={() => zoomAt(size.current.w / 2, size.current.h / 2, 1 / 1.25)}>−</button>
        <button ref={zoomLabel} aria-label="Fit all frames" title="Fit all frames (F)" onClick={fit} />
        <button aria-label="Zoom in" onClick={() => zoomAt(size.current.w / 2, size.current.h / 2, 1.25)}>+</button>
      </div>
      <div
        className="mini"
        aria-hidden="true"
        onPointerDown={stop}
        onPointerUp={(e) => {
          e.stopPropagation();
          const p = miniToWorld(e);
          const v = view.current;
          view.current = { ...v, x: size.current.w / 2 - p.x * v.z, y: size.current.h / 2 - p.y * v.z };
          schedule();
        }}
      >
        <canvas ref={mini} style={{ width: 184, height: 120 }} />
      </div>
    </div>
  );
}
