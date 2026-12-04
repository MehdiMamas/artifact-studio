// Compare mode (issue #5): two commits of one page, the changed-frames canvas, and the divider.
import { useEffect, useMemo, useRef, useState } from "react";
import type { CommitInfo, CommitsResponse, CompareFrame, CompareResponse, FrameRow, RenderInfo, SourceDiffResponse } from "../server/types.ts";
import { sizedUrl } from "./api.ts";
import type { api } from "./api.ts";
import { Canvas } from "./Canvas.tsx";
import { Branches, Timeline } from "./history.tsx";
import { Topics } from "./topics.tsx";

type Client = ReturnType<typeof api>;
type Cls = CompareFrame["class"];
type View = "image" | "source" | null;
type Box = { x: number; y: number; w: number; h: number };
interface Pair {
  a: string;
  b: string;
}

const LABEL: Record<Cls, string> = { added: "+ Added", removed: "− Removed", modified: "~ Modified", resized: "Resized", moved: "Moved", "source-only": "Source only", failed: "Failed", unchanged: "Unchanged", pending: "Rendering" };
const CHIPS: { cls: Cls; key: keyof CompareResponse["summary"] }[] = [
  { cls: "added", key: "added" },
  { cls: "removed", key: "removed" },
  { cls: "modified", key: "modified" },
  { cls: "resized", key: "resized" },
  { cls: "moved", key: "moved" },
  { cls: "source-only", key: "sourceOnly" },
  { cls: "failed", key: "failed" },
];

const query = () => new URLSearchParams(location.search);
export const inCompare = () => query().has("compare");
const setQuery = (o: Record<string, string | null>) => {
  const p = query();
  for (const [k, v] of Object.entries(o)) v === null ? p.delete(k) : p.set(k, v);
  history.replaceState(null, "", `?${p}`);
};
export const enterCompare = (a: string, b: string) => setQuery({ compare: "1", a, b, frame: null, view: null, at: null, filter: null });
export const leaveCompare = () => setQuery({ compare: null, a: null, b: null, frame: null, view: null, at: null, filter: null });
const day = (c?: CommitInfo | null) => (!c ? "" : !c.date ? "uncommitted" : new Date(c.date).toLocaleDateString("en-GB", { day: "numeric", month: "short" }));
const tag = (side: "A" | "B", c?: CommitInfo | null) => (c ? `${side} · ${c.short} · ${day(c)}` : `${side} · no base`);
// An invalid manifest is refused with its findings; show them under the message.
const why = (e: Error & { body?: { code?: string; findings?: { code: string; message: string }[] } }) => [e.message, ...(e.body?.findings ?? []).map((f) => `${f.code} · ${f.message}`)].join("\n");
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function CompareApp({ client, artifact, page, pages, onPage, repoId, crumb, onExit }: { client: Client; artifact: string; page: string; pages: { id: string; title: string }[]; onPage: (id: string) => void; repoId: number; crumb: string; onExit: () => void }) {
  const [commits, setCommits] = useState<CommitsResponse>();
  const [pair, setPair] = useState<Pair>();
  const [data, setData] = useState<CompareResponse>();
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  // A topic tag in the link that no longer exists: shown as a card, not as the plain error.
  const [missing, setMissing] = useState<string>();
  const [ping, setPing] = useState(0);
  const [frame, setFrame] = useState<string | null>(() => query().get("frame"));
  // null is the default tab of the frame's class (Source for a source-only frame, the image otherwise).
  const [view, setView] = useState<View>(() => {
    const v = query().get("view");
    return v === "image" || v === "source" ? v : null;
  });
  const [at, setAt] = useState(() => {
    const v = parseFloat(query().get("at") ?? "");
    return Number.isFinite(v) ? clamp(v, 0, 100) : 50;
  });
  const [filter, setFilter] = useState<Set<string>>(() => new Set((query().get("filter") ?? "").split(",").filter(Boolean)));
  const [dim, setDim] = useState(false);
  const [hist, setHist] = useState<"timeline" | "branches" | null>(null);
  const timer = useRef(0);

  useEffect(() => {
    client
      .commits(artifact)
      .then((c) => {
        setCommits(c);
        const q = query();
        const [head, prev] = c.commits;
        if (!head) return setError("This repository has no commits yet.");
        // A short sha in the link must match the option values, which are full.
        const full = (v: string) => c.commits.find((x) => x.sha.startsWith(v))?.sha ?? v;
        const b = full(q.get("b") ?? (c.dirty ? "WORKTREE" : head.sha));
        // No base given: the commit before b in this canvas's history, so a commit link shows what it changed.
        const i = c.commits.findIndex((x) => x.sha === b);
        const before = b === "WORKTREE" ? head.sha : i >= 0 ? (c.commits[i + 1]?.sha ?? "none") : (prev?.sha ?? "none");
        setPair({ a: full(q.get("a") ?? before), b });
      })
      .catch((e: Error) => setError(e.message));
  }, [client, artifact]);

  useEffect(() => {
    if (!pair) return;
    let alive = true;
    let again = 0;
    client
      .compare(artifact, pair.a, pair.b, page)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError(undefined);
        setMissing(undefined);
        if (d.status === "pending") again = window.setTimeout(() => setTick((t) => t + 1), 1000);
      })
      .catch((e: Error & { body?: { code?: string } }) => {
        if (!alive) return;
        const gone = e.body?.code === "REF_NOT_FOUND" ? [pair.a, pair.b].find((x) => isTopicTag(x) && e.message.includes(x)) : undefined;
        if (gone) return setMissing(gone);
        setMissing(undefined);
        setError(why(e));
      });
    return () => {
      alive = false;
      clearTimeout(again);
    };
  }, [client, artifact, page, pair, tick]);

  // A finished render tells us to ask again; bursts are merged.
  useEffect(
    () =>
      client.events((e) => {
        if (e.type !== "compare") return;
        clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setTick((t) => t + 1), 300);
      }),
    [client],
  );

  useEffect(() => {
    if (!pair) return; // the first run would erase a= and b= before they are read
    setQuery({ compare: "1", a: pair.a, b: pair.b, frame, view: frame ? view : null, at: frame && at !== 50 ? String(at) : null, filter: filter.size ? [...filter].join(",") : null });
  }, [pair, frame, view, at, filter]);

  const changed = useMemo(() => data?.frames.filter((f) => f.class !== "unchanged") ?? [], [data]);
  const shown = changed.filter((f) => !filter.size || filter.has(f.class));

  const { frames, renders, marks } = useMemo(() => {
    const fr: FrameRow[] = [];
    const rn = new Map<string, RenderInfo>();
    const mk = new Map<string, string>();
    const row = (id: string, title: string, s: { x: number; y: number; w: number; h: number }, render: RenderInfo): FrameRow => ({ id, title, kind: "html", src: "", x: s.x, y: s.y, w: s.w, h: s.h, render });
    // Removed frames go last so a renamed frame's added twin at the same spot does not cover them.
    const order = [...(data?.frames ?? [])].sort((x, y) => Number(x.class === "removed") - Number(y.class === "removed"));
    for (const f of order) {
      const s = f.b ?? f.a;
      if (!s) continue;
      // A moved frame leaves a dashed outline where it was.
      if (f.moved && f.a && f.b) {
        const ghost = `${f.id}~a`;
        fr.push(row(ghost, `${f.title} (was here)`, f.a, { status: "queued" }));
        rn.set(ghost, { status: "queued" });
        mk.set(ghost, "ghost");
      }
      const r: RenderInfo = s.png ? { status: "ok", png: s.png } : { status: f.class === "failed" ? "failed" : "queued" };
      fr.push(row(f.id, f.title, s, r));
      rn.set(f.id, r);
      mk.set(f.id, (dim && f.class === "unchanged") || (filter.size > 0 && !filter.has(f.class)) ? "dim" : f.class);
    }
    return { frames: fr, renders: rn, marks: mk };
  }, [data, dim, filter]);

  const openFrame = (id: string | null) => {
    setView(null);
    setFrame(id);
  };
  const toggle = (c: string) => setFilter((s) => (s.has(c) ? new Set([...s].filter((x) => x !== c)) : new Set(s).add(c)));
  const open = frame ? data?.frames.find((f) => f.id === frame) : undefined;

  const isTopicTag = (x: string) => x.startsWith(`${artifact}/topic/`);
  // The label of a side that is not in the first 50 commits: a topic tag, the newest commit, or a commit picked from History.
  const extra = (side: "a" | "b") => {
    const v = pair![side];
    const i = side === "a" ? data?.base : data?.head;
    const short = i?.short ?? v;
    if (v === "HEAD") return `newest · ${short}${isTopicTag(pair!.a) ? " · no end yet" : ""}`;
    if (isTopicTag(v)) return `${/\/start(-\d+)?$/.test(v) ? "start" : "end"} · ${short} · ${day(i)}`;
    return `${short} · ${v}`;
  };
  const slug = pair && [pair.a, pair.b].map((x) => new RegExp(`^${artifact.replace(/[^\w]/g, "\\$&")}/topic/([^/]+)/`).exec(x)?.[1]).find(Boolean);
  const opts = (side: "a" | "b") => (
    <>
      {side === "a" && <option value="none">No base (everything is added)</option>}
      {side === "b" && commits?.dirty && <option value="WORKTREE">Working tree (uncommitted)</option>}
      {commits?.commits.map((c) => (
        <option key={c.sha} value={c.sha}>{c.short} · {day(c)} · {c.subject}</option>
      ))}
      {/* A branch or a commit picked from History may not be in the first 50 of the timeline. */}
      {pair && !["none", "WORKTREE"].includes(pair[side]) && !commits?.commits.some((c) => c.sha === pair[side]) && <option value={pair[side]}>{extra(side)}</option>}
    </>
  );

  if (open && pair && data)
    return (
      <FrameView
        key={open.id}
        client={client}
        artifact={artifact}
        page={page}
        repoId={repoId}
        pair={pair}
        data={data}
        f={open}
        changed={changed}
        view={view}
        setView={setView}
        at={at}
        setAt={setAt}
        onOpen={openFrame}
        onBack={() => openFrame(null)}
      />
    );

  return (
    <div className="app cmp">
      <header className="top">
        <a className="logo" href="/" aria-label="All projects"><i /></a>
        <span className="crumb">{crumb}</span>
        {pages.length > 1 && (
          <select className="pick" aria-label="Page" value={page} onChange={(e) => { setFrame(null); onPage(e.target.value); }}>
            {pages.map((p) => <option key={p.id} value={p.id}>Page: {p.title}</option>)}
          </select>
        )}
        {pair && commits && (
          <>
            {slug && <><span className="chip tg">Topic</span><strong className="trunc">{slug}</strong></>}
            <label className="side">A <select className="pick" aria-label="Older commit A" value={pair.a} onChange={(e) => setPair({ ...pair, a: e.target.value })}>{opts("a")}</select></label>
            <span aria-hidden="true">⇄</span>
            <label className="side">B <select className="pick" aria-label="Newer commit B" value={pair.b} onChange={(e) => setPair({ ...pair, b: e.target.value })}>{opts("b")}</select></label>
            <button className="btn" disabled={pair.a === "none" || pair.b === "WORKTREE"} title="Swap A and B" onClick={() => setPair({ a: pair.b, b: pair.a })}>Swap</button>
            {data?.parents && data.parents.length > 1 && (
              <label className="side">Parent <select className="pick" aria-label="Compare the merge with parent" value={data.parents.some((p) => p.sha === pair.a) ? pair.a : ""} onChange={(e) => setPair({ ...pair, a: e.target.value })}>
                {!data.parents.some((p) => p.sha === pair.a) && <option value="">other</option>}
                {data.parents.map((p) => <option key={p.sha} value={p.sha}>{p.short}{p.name ? ` (${p.name})` : ""}</option>)}
              </select></label>
            )}
            <button className={`btn${hist ? " on" : ""}`} aria-pressed={!!hist} onClick={() => setHist(hist ? null : "timeline")}>History</button>
            <Topics client={client} artifact={artifact} ping={ping} onCompare={(a, b) => { setMissing(undefined); setError(undefined); setData(undefined); setPair({ a, b }); }} onHistory={() => setHist("timeline")} />
          </>
        )}
        {data?.mergeBase && data.mergeBase.behind > 0 && <span className="chip" title="Where the two histories meet">merge base {data.mergeBase.short} · B is {data.mergeBase.ahead} ahead, {data.mergeBase.behind} behind A</span>}
        {(data?.head.orphan || data?.base?.orphan) && <span className="chip err" title="No branch contains this commit; a force-push may have left it behind">{data.head.orphan ? "B" : "A"} not on any branch</span>}
        {data?.status === "pending" && data.pending && <span className="chip busy" role="status">Rendering {data.pending.done} of {data.pending.total} frames</span>}
        <span className="count" />
        <button className="btn p" onClick={onExit}>Exit compare</button>
      </header>

      {missing && (
        <div className={`nf${hist ? " side" : ""}`} role="alert">
          <h1>Tag not found</h1>
          <p>No tag <span className="mono">{missing}</span> in this project. It may have been deleted, or the link was copied from another project.</p>
          <p className="muted small mono">Error REF_NOT_FOUND. Compare cannot open without both sides.</p>
          <div className="hbar">
            <button className="btn p" onClick={() => setPing((n) => n + 1)}>Open Topics</button>
            <button className="btn" onClick={() => setHist("timeline")}>Open History</button>
          </div>
        </div>
      )}
      {error && <div className="msg" role="alert"><h1>Cannot compare</h1><pre className="mono">{error}</pre></div>}
      {!data && !error && !missing && <div className="msg" role="status">Comparing…</div>}
      {data?.banner && <div className="banner" role="status">{data.banner}</div>}
      {data && [...data.findings.base, ...data.findings.head].length > 0 && (
        <div className="banner" role="status">
          {[...new Map([...data.findings.base, ...data.findings.head].map((x) => [`${x.code} ${x.message}`, x])).values()].map((x, k) => <div key={k}>{x.code} · {x.message}</div>)}
        </div>
      )}

      {missing && hist === "timeline" && <nav className="rail" aria-label="History"><Timeline client={client} artifact={artifact} onCompare={(a, b) => { setPair({ a, b }); setHist(null); }} /></nav>}
      {data && (
        <>
          <nav className="rail" aria-label={hist ? "History" : "Changed frames"}>
            {hist === "timeline" && <Timeline client={client} artifact={artifact} viewing={pair?.b} onCompare={(a, b) => { setPair({ a, b }); setHist(null); }} onBranches={() => setHist("branches")} />}
            {hist === "branches" && <Branches client={client} artifact={artifact} onCompare={(a, b) => { setPair({ a, b }); setHist(null); }} onBack={() => setHist("timeline")} />}
            {!hist && <>
            <div className="chips">
              {CHIPS.filter((c) => data.summary[c.key] > 0).map((c) => (
                <button key={c.cls} className={`chip k-${c.cls}${filter.has(c.cls) ? " on" : ""}`} aria-pressed={filter.has(c.cls)} onClick={() => toggle(c.cls)}>{LABEL[c.cls]} {data.summary[c.key]}</button>
              ))}
              <span className="muted small">{data.summary.unchanged} unchanged</span>
            </div>
            <label className="small"><input type="checkbox" checked={dim} onChange={(e) => setDim(e.target.checked)} /> Dim unchanged</label>
            <h2 className="sec2">Changed frames · {shown.length}</h2>
            {/* shortcut: the list is not windowed; a page with thousands of changed frames needs the rail's windowing, when one shows up. */}
            {shown.map((f) => (
              <button key={f.id} className={`li k-${f.class}`} onClick={() => openFrame(f.id)}>
                <span className="trunc">{f.title}</span>
                <em>{LABEL[f.class]}</em>
              </button>
            ))}
            {!shown.length && <p className="muted small">{changed.length ? "Nothing matches the filter." : "No frame changed."}</p>}
            </>}
          </nav>
          <Canvas frames={frames} renders={renders} repoId={repoId} selected={null} focus={null} marks={marks} onSelect={(id) => id && openFrame(id.replace(/~a$/, ""))} onVisible={() => {}} />
        </>
      )}
    </div>
  );
}

const movedBy = (a: Box, b: Box) =>
  [b.x - a.x && `${Math.abs(b.x - a.x).toLocaleString("en-US")} px ${b.x > a.x ? "right" : "left"}`, b.y - a.y && `${Math.abs(b.y - a.y).toLocaleString("en-US")} px ${b.y > a.y ? "down" : "up"}`].filter(Boolean).join(" and ");

function describe(f: CompareFrame, data: CompareResponse): string {
  const sz = (s?: { w: number; h: number }) => (s ? `${s.w} × ${s.h}` : "");
  switch (f.class) {
    case "modified": {
      const p = f.pixels;
      return p ? `${(p.ratio * 100).toFixed(1)}% of pixels differ in ${p.regions.length} region${p.regions.length === 1 ? "" : "s"}` : "";
    }
    case "resized": return `${sz(f.a)} → ${sz(f.b)}`;
    case "added": return data.base ? `Added in ${data.head.short} · nothing to compare` : "First version: nothing to compare";
    case "removed": return `Removed in ${data.head.short} · last seen ${data.base?.short ?? ""}`;
    case "moved": return `Moved ${movedBy(f.a!, f.b!)} · pixels identical`;
    case "source-only": return "Pixels identical · the source changed";
    case "failed": return "The frame did not render";
    default: return "";
  }
}

function FrameView({ client, artifact, page, repoId, pair, data, f, changed, view, setView, at, setAt, onOpen, onBack }: {
  client: Client; artifact: string; page: string; repoId: number; pair: Pair; data: CompareResponse; f: CompareFrame; changed: CompareFrame[];
  view: View; setView: (v: View) => void; at: number; setAt: (n: number) => void; onOpen: (id: string) => void; onBack: () => void;
}) {
  const [zoom, setZoom] = useState<"fit" | "1" | "2">("fit");
  const [outline, setOutline] = useState(false);
  // An animated or stateful frame also differs per variant ("t=500", "motion=reduce", "state=hover:.btn"): the picker swaps the image pair and the changed pixels.
  const [vk, setVk] = useState("");
  const vkeys = Object.keys(f.variants ?? {});
  const v = vk ? f.variants?.[vk] : undefined;
  const shown: CompareFrame = v ? { ...f, a: f.a && { ...f.a, png: v.a }, b: f.b && { ...f.b, png: v.b }, pixels: v.pixels } : f;
  const i = changed.findIndex((c) => c.id === f.id);
  const prev = i > 0 ? changed[i - 1] : undefined;
  const next = i >= 0 ? changed[i + 1] : undefined;
  const both = !!f.a && !!f.b && f.class !== "failed";
  const tab = view ?? (f.class === "source-only" ? "source" : "image");
  const slider = both && (f.class === "modified" || f.class === "resized");

  return (
    <div className="app fv">
      <header className="top">
        <button className="btn" onClick={onBack}>‹ Compare</button>
        <strong>{f.title}</strong>
        <span className={`chip k-${f.class}`}>{LABEL[f.class]}</span>
        <span className="muted trunc">{describe(f, data)}</span>
        <span className="count">{i >= 0 ? `${i + 1} of ${changed.length} changed` : ""}</span>
        <button className="lnk" disabled={!prev} onClick={() => prev && onOpen(prev.id)}>Earlier changed frame</button>
        <button className="lnk" disabled={!next} onClick={() => next && onOpen(next.id)}>Following changed frame</button>
      </header>
      <div className="tabbar" role="tablist">
        <button role="tab" aria-selected={tab === "image"} className={`tab${tab === "image" ? " on" : ""}`} onClick={() => setView("image")}>{slider ? "Divider" : "Image"}</button>
        <button role="tab" aria-selected={tab === "source"} className={`tab${tab === "source" ? " on" : ""}`} onClick={() => setView("source")}>Source</button>
        <span className="grow" />
        {tab === "image" && vkeys.length > 0 && (
          <label className="small">Variant <select aria-label="Variant" value={vk} onChange={(e) => setVk(e.target.value)}>
            <option value="">Main image</option>
            {vkeys.map((k) => <option key={k} value={k}>{k}{f.variants![k]!.a && f.variants![k]!.b ? "" : " (one side only)"}</option>)}
          </select></label>
        )}
        {tab === "image" && (
          <>
            {slider && (shown.pixels?.regions.length ?? 0) > 0 && <label className="small"><input type="checkbox" checked={outline} onChange={(e) => setOutline(e.target.checked)} /> Outline changes</label>}
            {(["fit", "1", "2"] as const).map((z) => (
              <button key={z} role="tab" aria-selected={zoom === z} className={`tab${zoom === z ? " on" : ""}`} onClick={() => setZoom(z)}>{z === "fit" ? "Fit" : `${Number(z) * 100}%`}</button>
            ))}
          </>
        )}
      </div>
      {tab === "source" ? (
        <Source client={client} artifact={artifact} page={page} pair={pair} f={f} />
      ) : (
        <Stage repoId={repoId} f={shown} data={data} zoom={zoom} slider={slider} outline={outline} at={at} onAt={setAt} />
      )}
    </div>
  );
}

function Stage({ repoId, f, data, zoom, slider, outline, at, onAt }: { repoId: number; f: CompareFrame; data: CompareResponse; zoom: "fit" | "1" | "2"; slider: boolean; outline: boolean; at: number; onAt: (n: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const clip = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ left: number; width: number } | null>(null);
  const cur = useRef(at);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setRoom({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const a = f.a, b = f.b;
  // The one image of a frame with no divider: the side that has it (for a failed frame, the side that rendered).
  const one = slider ? undefined : f.class === "removed" ? a : f.class === "failed" ? (b?.png ? b : a?.png ? a : (b ?? a)) : (b ?? a);
  const oneSide = one && one === a && one !== b ? "A" : "B";
  const W = one ? one.w : Math.max(a?.w ?? 0, b?.w ?? 0);
  const H = one ? one.h : Math.max(a?.h ?? 0, b?.h ?? 0);
  const s = zoom === "fit" ? clamp(Math.min((room.w - 48) / W, (room.h - 72) / H), 0.01, 1) : Number(zoom);
  const sw = W * s, sh = H * s;
  const dpr = window.devicePixelRatio || 1;
  const src = (x: { w: number; png?: string }) => {
    if (!x.png) return undefined;
    const px = x.w * s * dpr;
    return sizedUrl(repoId, x.png, x.w, px);
  };

  // The divider and the B clip move with a compositor-only transform and clip-path written straight to the DOM: no React render, no layout.
  const put = (p: number) => {
    cur.current = p;
    if (clip.current) clip.current.style.clipPath = `inset(0 0 0 ${p}%)`;
    if (line.current) line.current.style.transform = `translateX(${(p * sw) / 100}px)`;
    const h = handle.current;
    if (h) {
      h.setAttribute("aria-valuenow", String(Math.round(p)));
      h.setAttribute("aria-valuetext", `${Math.round(100 - p)}% newer commit shown`);
    }
  };
  const at_ = (e: { clientX: number }) => clamp(((e.clientX - drag.current!.left) / drag.current!.width) * 100, 0, 100);
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    drag.current = { left: r.left, width: r.width };
    e.currentTarget.setPointerCapture(e.pointerId);
    put(at_(e));
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => drag.current && put(at_(e));
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    onAt(Math.round(cur.current));
  };
  const key = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 1;
    const p = e.key === "ArrowLeft" ? cur.current - step : e.key === "ArrowRight" ? cur.current + step : e.key === "Home" ? 0 : e.key === "End" ? 100 : null;
    if (p === null) return;
    e.preventDefault();
    put(clamp(p, 0, 100));
    onAt(Math.round(cur.current));
  };

  // For a failed frame: which commits it did not render at, and the validator's reasons.
  const why = f.class === "failed" && (
    <div className="why" role="alert">
      <strong>The frame did not render at {[!a?.png && a ? data.base?.short : "", !b?.png && b ? data.head.short : ""].filter(Boolean).join(" and ")}</strong>
      {f.findings?.map((x, k) => <div key={k} className="mono">{x.code} · {x.message}</div>)}
    </div>
  );
  if (!W || (!a?.png && !b?.png))
    return <div className="dv" ref={box} role="status">{f.class === "failed" ? why : "Waiting for the render…"}</div>;

  const side = (x: typeof a, label: "A" | "B") => x && <img src={src(x)} alt={`${label} ${label === "A" ? data.base?.short ?? "" : data.head.short}`} draggable={false} decoding="async" style={{ width: x.w * s, height: x.h * s }} />;
  // The part of the stage a side does not cover is hatched; this names it.
  const ends = (x: typeof a, label: "A" | "B") =>
    x && (x.w < W || x.h < H) && <span className="ends mono" style={x.h < H ? { left: 12, top: x.h * s + 12 } : { left: x.w * s + 12, top: 12 }}>{label} ends here · {x.w} × {x.h}</span>;
  const note = f.class === "source-only" ? "No visible change" : f.class === "added" && !data.base ? "First version: nothing to compare" : "";
  const color = f.class === "added" ? "ok" : f.class === "removed" ? "error" : f.class;

  return (
    <div className="dv" ref={box}>
      <span className="tagA mono">{slider || oneSide === "A" ? tag("A", data.base) : note}</span>
      <span className="tagB mono">{slider || oneSide === "B" ? tag("B", data.head) : ""}</span>
      <div className={`stage k-${color}`} style={{ width: sw, height: sh }} onPointerDown={slider ? down : undefined} onPointerMove={slider ? move : undefined} onPointerUp={slider ? up : undefined} onPointerCancel={slider ? up : undefined}>
        {slider ? (
          <>
            <div className="dv-a">{side(a, "A")}</div>
            <div className="dv-b" ref={clip} style={{ clipPath: `inset(0 0 0 ${at}%)` }}>{side(b, "B")}</div>
            {ends(a, "A")}
            {ends(b, "B")}
            {outline && f.pixels?.regions.map((r, k) => <i key={k} className="region" style={{ left: r.x * s, top: r.y * s, width: r.w * s, height: r.h * s }} />)}
            <div className="dv-line" ref={line} style={{ transform: `translateX(${(at * sw) / 100}px)` }}>
              <button ref={handle} className="dv-handle" role="slider" aria-label="Divider between the older and the newer commit" aria-orientation="horizontal" aria-valuemin={0} aria-valuemax={100} aria-valuenow={at} aria-valuetext={`${100 - at}% newer commit shown`} onKeyDown={key}><span>⇄</span></button>
            </div>
          </>
        ) : (
          side(one, oneSide)
        )}
      </div>
      {f.class === "moved" && f.a && f.b && <PosMap a={f.a} b={f.b} />}
      {why}
    </div>
  );
}

/** Old and new position of a moved frame, to scale. */
function PosMap({ a, b }: { a: Box; b: Box }) {
  const [x0, y0] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  const k = Math.min(144 / (Math.max(a.x + a.w, b.x + b.w) - x0), 64 / (Math.max(a.y + a.h, b.y + b.h) - y0));
  const r = (z: Box) => ({ x: 8 + (z.x - x0) * k, y: 8 + (z.y - y0) * k, width: z.w * k, height: z.h * k });
  return (
    <svg className="posmap" width="160" height="96" role="img" aria-label={`Moved ${movedBy(a, b)}`}>
      <rect className="old" {...r(a)} />
      <rect className="new" {...r(b)} />
      <text x="8" y="90">dashed: old · solid: new</text>
    </svg>
  );
}

function Source({ client, artifact, page, pair, f }: { client: Client; artifact: string; page: string; pair: Pair; f: CompareFrame }) {
  const [d, setD] = useState<SourceDiffResponse>();
  const [err, setErr] = useState<string>();
  useEffect(() => {
    client.sourceDiff(artifact, pair.a, pair.b, page, f.id).then(setD).catch((e: Error) => setErr(e.message));
  }, [client, artifact, page, pair.a, pair.b, f.id]);
  if (err) return <div className="msg" role="alert">{err}</div>;
  if (!d) return <div className="msg" role="status">Loading the source…</div>;
  const lines = (t: string) => t.split("\n").map((l, k) => <div key={k} className={l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") ? "hunk" : ""}>{l || " "}</div>);
  return (
    <div className="src">
      <pre className="diff mono" aria-label="Unified diff">
        <div className="file">{d.file}</div>
        {d.diff ? lines(d.diff) : <div className="hunk">No change in this file.</div>}
        {d.deps.map((x) => (
          <div key={x.path}>
            <div className="file">{x.path}</div>
            {lines(x.diff)}
          </div>
        ))}
      </pre>
      <aside className="manifest">
        <h2>Manifest row</h2>
        <table>
          <thead><tr><th>FIELD</th><th>A</th><th>B</th></tr></thead>
          <tbody>
            {d.fields.map((r) => (
              <tr key={r.name} className={r.a !== r.b ? "chg" : ""}><td>{r.name}</td><td className="mono">{r.a}</td><td className="mono">{r.b}</td></tr>
            ))}
          </tbody>
        </table>
        {d.fields.every((r) => r.a === r.b) && <p className="muted small">no change</p>}
        <h2>Changed dependencies</h2>
        {d.deps.map((x) => <div className="dep" key={x.path}><span className="mono">{x.path}</span><span className="mono"><b className="a">+{x.add}</b> <b className="d">−{x.del}</b></span></div>)}
        {!d.deps.length && <p className="muted small">None</p>}
        <p className="muted small">Unchanged dependencies: {d.unchangedDeps}</p>
      </aside>
    </div>
  );
}
