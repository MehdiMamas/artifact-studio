// Issue #9: the element inspector, the Source tab, full-screen Preview and Play, the key map and the per-panel error boundary.
import { Component, Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Snapshot, SnapNode } from "../core/render/snapshot.ts";
import type { FrameDetail, FrameRow, SourceResponse } from "../server/types.ts";
import type { api } from "./api.ts";
import { imgUrl } from "./api.ts";
import { pct } from "./Canvas.tsx";
import { a11yTree, contrast, hitNode, marks } from "./inspect-lib.ts";

type Client = ReturnType<typeof api>;

/** One panel failing (a bad snapshot, a render bug) leaves the rest of the studio working. */
export class Boundary extends Component<{ children: ReactNode; className?: string }, { err?: Error; n: number }> {
  state: { err?: Error; n: number } = { n: 0 };
  static getDerivedStateFromError(err: Error) {
    return { err };
  }
  render() {
    if (!this.state.err) return <Fragment key={this.state.n}>{this.props.children}</Fragment>;
    return (
      <div className={`${this.props.className ?? ""} failed`} role="alert">
        <p>This panel failed to load</p>
        <p className="mono muted">{this.state.err.message}</p>
        <button className="btn" onClick={() => this.setState((s) => ({ err: undefined, n: s.n + 1 }))}>Reload panel</button>
      </div>
    );
  }
}

/** Text with every query word wrapped in <mark>. */
export const Hl = ({ text, q }: { text: string; q: string }) => <>{marks(text, q).map((p, i) => (p.hit ? <mark key={i}>{p.t}</mark> : p.t))}</>;

const px = (v: number[]) => (v.every((x) => x === v[0]) ? `${v[0]}` : v.join(" "));

export function ElementRows({ node, nodes, diags, onSource }: { node: SnapNode; nodes: SnapNode[]; diags: FrameDetail["render"]["diagnostics"]; onSource: (file: string, line?: number) => void }) {
  const s = node.style;
  const c = s.background === "image" ? null : contrast(s.color, s.background, s.fontSize, s.fontWeight);
  const mine = diags.filter((d) => d.node === node.i);
  return (
    <>
      <div className="kv"><span>Path</span><span className="mono">{node.path}</span></div>
      <div className="kv"><span>Box</span><span className="mono">{node.box.map(Math.round).join(", ")}</span></div>
      {node.text && <div className="kv"><span>Text</span><span>{node.text.slice(0, 300)}</span></div>}
      <div className="kv"><span>Font</span><span className="mono">{s.fontFamily.split(",")[0]} {s.fontWeight} {s.fontSize}px / {s.lineHeight}</span></div>
      <div className="kv">
        <span>Colour</span>
        <span className="mono">
          <i className="sw" style={{ background: s.color }} />{s.color} on {s.background === "image" ? "an image" : <><i className="sw" style={{ background: s.background }} />{s.background}</>}
          <div>{c ? `Contrast ${c}` : "Contrast not measured"}</div>
        </span>
      </div>
      <div className="kv"><span>Padding</span><span className="mono">{px(s.padding)}</span></div>
      <div className="kv"><span>Radius</span><span className="mono">{s.radius}</span></div>
      <div className="kv"><span>Role</span><span>{node.a11y.role || "none"}{node.a11y.name ? ` · "${node.a11y.name}"` : ""}</span></div>
      <div className="kv">
        <span>Source</span>
        <span><button className="lnk mono" onClick={() => onSource(node.src.file, node.src.line)}>{node.src.file}{node.src.line ? `:${node.src.line}` : ""}</button></span>
      </div>
      <div className="kv"><span>Diagnostics</span><span>{mine.length ? mine.map((d, i) => <div key={i}>{d.code} {d.message}</div>) : "None"}</span></div>
      <details className="tree">
        <summary className="small">Accessibility tree</summary>
        <pre className="mono">{a11yTree(nodes)}</pre>
      </details>
    </>
  );
}

export function SourceTab({ client, artifact, page, frame, at, onFile }: { client: Client; artifact: string; page: string; frame: string; at: { file?: string; line?: number }; onFile: (file: string) => void }) {
  const [src, setSrc] = useState<SourceResponse>();
  const [err, setErr] = useState<string>();
  const hl = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    setErr(undefined);
    client
      .source(artifact, page, frame, at.file)
      .then((s) => alive && setSrc(s))
      .catch((e: Error & { status?: number }) => alive && setErr(e.status === 413 ? "This file is over 2 MB" : e.status === 404 ? "This file is not part of the frame" : e.message));
    return () => {
      alive = false;
    };
  }, [frame, at.file]);
  useLayoutEffect(() => hl.current?.scrollIntoView({ block: "center" }), [src, at.line]);
  if (err) return <div className="pb muted" role="alert">{err}</div>;
  if (!src) return <div className="pb muted" role="status">Loading…</div>;
  const line = src.path === (at.file ?? src.files[0]) ? at.line : undefined;
  return (
    <div className="srcv">
      <div className="ftabs" role="tablist">
        {src.files.map((f) => <button key={f} role="tab" aria-selected={f === src.path} className={`tab mono${f === src.path ? " on" : ""}`} onClick={() => onFile(f)}>{f.split("/").pop()}</button>)}
      </div>
      {src.binary ? (
        <p className="pb muted">Source is binary</p>
      ) : (
        <div className="code mono">
          {src.text!.split("\n").map((t, i) => (
            <div key={i} ref={i + 1 === line ? hl : undefined} className={i + 1 === line ? "ln on" : "ln"}><span>{i + 1}</span>{t}</div>
          ))}
        </div>
      )}
      <div className="sfoot mono">
        <span className="trunc">{src.path} · {src.blob.slice(0, 7)} · {src.ref === "WORKTREE" ? "working tree" : src.ref}</span>
        <button className="lnk" onClick={() => void navigator.clipboard?.writeText(src.path)}>Copy path</button>
      </div>
    </div>
  );
}

interface PreviewProps {
  frame: FrameRow;
  png?: string;
  repoId: number;
  snap?: Snapshot;
  mode: "preview" | "play";
  el: number | null;
  panel: ReactNode;
  side: boolean;
  onSide: () => void;
  onMode: (m: "preview" | "play") => void;
  onEl: (i: number | null) => void;
  onLink: (target: string) => void;
  onClose: () => void;
}

export function Preview({ frame, png, repoId, snap, mode, el, panel, side, onSide, onMode, onEl, onLink, onClose }: PreviewProps) {
  const stage = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [hover, setHover] = useState<SnapNode>();
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(e!.contentRect.width));
    ro.observe(stage.current!);
    return () => ro.disconnect();
  }, []);
  // shortcut: fitted to the width only (tall frames scroll); zooming the preview is not in this issue.
  const s = w ? Math.min(1, (w - 48) / frame.w) : 0;
  const at = (e: { clientX: number; clientY: number; currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    return snap && hitNode(snap.nodes, (e.clientX - r.left) / s, (e.clientY - r.top) / s);
  };
  const sel = el === null ? undefined : snap?.nodes[el];
  const box = (n: SnapNode, cls: string, badge?: boolean) => (
    <div className={cls} style={{ left: n.box[0] * s, top: n.box[1] * s, width: n.box[2] * s, height: n.box[3] * s }}>
      {badge && <span className="badge mono">{Math.round(n.box[2])} × {Math.round(n.box[3])}</span>}
    </div>
  );
  const links = snap?.links ?? [];
  return (
    <div className="ov" role="dialog" aria-label={`Preview of ${frame.title}`}>
      <header className="top">
        <button className="btn" onClick={onClose}>Canvas</button>
        <span className="crumb">{frame.title} · {frame.w} × {frame.h} · Working tree</span>
        <span className="count">{s ? pct(s) : ""}</span>
        <button className="btn" disabled title="Hi-res renders arrive with GitHub mode">Render at 3×</button>
        <button className="btn" aria-pressed={side} onClick={onSide}>Inspect</button>
        <button className="btn" disabled title="Comments need GitHub mode">Comments</button>
        <button className="btn p" aria-pressed={mode === "play"} onClick={() => onMode(mode === "play" ? "preview" : "play")}>Play</button>
      </header>
      <div className="pstage" ref={stage}>
        {!png ? (
          <p className="muted">{frame.render.status === "failed" ? "This frame failed to render" : "Rendering…"}</p>
        ) : (
          <div
            className={`pimg${mode === "play" ? " play" : ""}`}
            style={{ width: frame.w * s, height: frame.h * s }}
            onPointerMove={(e) => mode === "preview" && setHover(at(e))}
            onPointerLeave={() => setHover(undefined)}
            onClick={(e) => mode === "preview" && onEl(at(e)?.i ?? null)}
          >
            <img src={imgUrl(repoId, png, "2x")} alt={frame.title} width={frame.w * s} height={frame.h * s} draggable={false} />
            {mode === "preview" && hover && hover !== sel && box(hover, "hov")}
            {mode === "preview" && sel && box(sel, "psel", true)}
            {mode === "play" &&
              links.map((l, i) => (
                <button
                  key={i}
                  className="plink"
                  disabled={!l.frame}
                  title={l.frame ? `Opens ${l.frame}` : `${l.href} is not a frame`}
                  style={{ left: l.box[0] * s, top: l.box[1] * s, width: l.box[2] * s, height: l.box[3] * s }}
                  onClick={() => l.frame && onLink(l.frame)}
                />
              ))}
          </div>
        )}
        {!snap && png && <p className="small muted">Loading elements…</p>}
      </div>
      {mode === "play" && (
        <div className="pbar" role="status">
          <span>Playing · {frame.title} · {links.length} link{links.length === 1 ? "" : "s"} on this frame</span>
          <button className="btn" onClick={() => onMode("preview")}>Exit play</button>
        </div>
      )}
      {side && panel}
    </div>
  );
}

export const KEYS: [string, string][] = [
  ["Enter", "Open the selected frame in Preview"],
  ["/  or  Ctrl K", "Search frames"],
  ["I", "Inspect panel"],
  ["S", "Source panel"],
  ["H", "History panel"],
  ["M", "Comments panel (GitHub mode)"],
  ["P", "Play the selected frame"],
  ["F", "Fit all frames"],
  ["+  −", "Zoom"],
  ["Esc", "Close the innermost thing"],
  ["?", "This key map"],
];

export function KeyMap({ onClose }: { onClose: () => void }) {
  const b = useRef<HTMLButtonElement>(null);
  useEffect(() => b.current?.focus(), []);
  return (
    <div className="scrim" onClick={onClose}>
      <div className="dlg" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()}>
        <h2>Keyboard shortcuts</h2>
        {KEYS.map(([k, v]) => <div key={k} className="kv"><span className="mono">{k}</span><span>{v}</span></div>)}
        <button ref={b} className="btn" style={{ marginTop: 16 }} onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
