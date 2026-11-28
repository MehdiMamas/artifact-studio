import { useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactRow, FrameDetail, FrameRow, RenderInfo, SnapshotResponse } from "../server/types.ts";
import { api, getLocal } from "./api.ts";
import type { Local } from "./api.ts";
import { Canvas } from "./Canvas.tsx";
import { CompareApp, enterCompare, inCompare, leaveCompare } from "./compare.tsx";
import { Timeline } from "./history.tsx";

const COLLAPSE_ABOVE = 300;
// The rail is a windowed list of fixed-height rows (section headers and frames): thousands of frames, only the visible rows in the page.
const ROW = 32;
const OVERSCAN = 8;

export function App() {
  const [local, setLocal] = useState<Local>();
  const [artifacts, setArtifacts] = useState<ArtifactRow[]>();
  const [artifact, setArtifact] = useState<string>();
  const [page, setPage] = useState<string>();
  const [snap, setSnap] = useState<SnapshotResponse>();
  const [error, setError] = useState<{ title: string; text: string }>();
  const [renders, setRenders] = useState(new Map<string, RenderInfo>());
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [selected, setSelected] = useState<string | null>(null);
  const [cmp, setCmp] = useState(inCompare);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const client = useMemo(() => local && api(local), [local]);
  const asked = useRef(new Set<string>());
  const timer = useRef(0);

  useEffect(() => {
    getLocal()
      .then(async (l) => {
        setLocal(l);
        const { artifacts } = await api(l).artifacts();
        setArtifacts(artifacts);
        setArtifact(artifacts.find((a) => a.valid)?.id ?? artifacts[0]?.id);
      })
      .catch((e: Error) => setError({ title: "The studio server did not answer", text: e.message }));
  }, []);

  useEffect(() => {
    if (!client || !artifact) return;
    let alive = true;
    setSnap(undefined);
    setError(undefined);
    setSelected(null);
    asked.current = new Set();
    client
      .snapshot(artifact, page)
      .then((s) => {
        if (!alive) return;
        setSnap(s);
        setRenders(new Map(s.frames.map((f) => [f.id, f.render])));
        // Everything is queued in the background; what is on screen is asked for first (see onVisible).
        if (s.frames.some((f) => f.render.status === "queued")) void client.render(artifact, s.page.id);
      })
      .catch((e: Error & { status?: number; body?: { findings?: { code: string; file: string; message: string }[] } }) => {
        if (!alive) return;
        const f = e.body?.findings ?? [];
        setError({ title: e.status === 422 ? "This artifact is not valid" : "Could not open the artifact", text: [e.message, ...f.slice(0, 8).map((x) => `${x.code} ${x.file} ${x.message}`)].join("\n") });
      });
    return () => {
      alive = false;
    };
  }, [client, artifact, page]);

  // Render events arrive in bursts; apply them together every 100 ms.
  useEffect(() => {
    if (!client || !snap) return;
    let batch: [string, RenderInfo][] = [];
    const flush = window.setInterval(() => {
      if (!batch.length) return;
      const b = batch;
      batch = [];
      setRenders((m) => new Map([...m, ...b]));
    }, 100);
    const close = client.events((e) => {
      if (e.type === "progress") setProgress({ done: e.done, total: e.total });
      else if (e.type === "frame" && e.artifact === snap.artifact.id && e.page === snap.page.id) batch.push([e.frameId, e.render]);
    });
    return () => {
      close();
      clearInterval(flush);
    };
  }, [client, snap]);

  const onVisible = (ids: string[]) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!client || !snap) return;
      const want = ids.filter((id) => !asked.current.has(id) && renders.get(id)?.status === "queued");
      if (!want.length) return;
      want.forEach((id) => asked.current.add(id));
      void client.render(snap.artifact.id, snap.page.id, want);
    }, 150);
  };

  const frames = snap?.frames ?? [];
  const pick = (id: string | null) => setSelected(id);
  const art = artifacts?.find((a) => a.id === artifact);

  if (cmp && client && artifact && snap)
    return <CompareApp client={client} artifact={artifact} page={snap.page.id} repoId={snap.repo.id} crumb={`${local!.owner}/${local!.repo} › ${art?.title ?? ""}`} onExit={() => { leaveCompare(); setCmp(false); }} />;

  return (
    <div className="app">
      <header className="top">
        <a className="logo" href="/" aria-label="All projects"><i /></a>
        <span className="crumb">
          {local ? `${local.owner}/${local.repo}` : ""}
          <span>›</span>
          {artifacts && artifacts.length > 1 ? (
            <select className="pick" aria-label="Artifact" value={artifact} onChange={(e) => { setPage(undefined); setArtifact(e.target.value); }}>
              {artifacts.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
            </select>
          ) : (
            art?.title
          )}
        </span>
        {snap && art && art.pages.length > 0 && (
          <select className="pick" aria-label="Page" value={snap.page.id} onChange={(e) => setPage(e.target.value)}>
            {art.pages.map((p) => <option key={p.id} value={p.id}>Page: {p.title}</option>)}
          </select>
        )}
        <span className="pick ref" title="Local mode reads the working tree; refs arrive with GitHub mode">Working tree</span>
        {progress.total > 0 && <span className="chip busy" role="status">Rendering {progress.done} of {progress.total} frames</span>}
        <span className="count">{frames.length} frames</span>
        <button className="btn" disabled title="Play arrives with issue #5">Play</button>
        <button className="btn p" disabled={!snap} onClick={() => { setSelected(null); setCmp(true); }}>Compare</button>
      </header>

      {error && (
        <div className="msg" role="alert">
          <h1>{error.title}</h1>
          <pre className="mono">{error.text}</pre>
        </div>
      )}
      {artifacts?.length === 0 && (
        <div className="msg">
          <h1>No artifact found</h1>
          <p>This folder has no artifact.json. Run <code>studio validate</code> on it to see why.</p>
        </div>
      )}

      {snap && (
        <>
          <Rail key={snap.artifact.id+snap.page.id} snap={snap} selected={selected} onPick={(id) => { pick(id); setFocus({ id, n: (focus?.n ?? 0) + 1 }); }} />
          <Canvas frames={frames} renders={renders} repoId={snap.repo.id} selected={selected} focus={focus} onSelect={pick} onVisible={onVisible} />
          {selected && <Panel key={selected} snap={snap} frame={frames.find((f) => f.id === selected)} onCompare={(a, b) => { enterCompare(a, b); setSelected(null); setCmp(true); }} />}
        </>
      )}
      {!snap && !error && artifacts?.length !== 0 && <div className="msg" role="status">Opening…</div>}
    </div>
  );
}

function Rail({ snap, selected, onPick }: { snap: SnapshotResponse; selected: string | null; onPick: (id: string) => void }) {
  const groups = useMemo(() => {
    const by = new Map<string, FrameRow[]>();
    for (const f of snap.frames) by.set(f.section ?? "", [...(by.get(f.section ?? "") ?? []), f]);
    const known = snap.page.sections.map((s) => ({ id: s.id, title: s.title, frames: by.get(s.id) ?? [] }));
    const rest = [...by].filter(([id]) => !snap.page.sections.some((s) => s.id === id)).map(([id, frames]) => ({ id, title: id || "Other", frames }));
    return [...known, ...rest].filter((g) => g.frames.length);
  }, [snap]);
  const big = snap.frames.length > COLLAPSE_ABOVE;
  const [shut, setShut] = useState<Set<string>>(() => new Set(big ? groups.map((g) => g.id) : []));
  const toggle = (id: string) => setShut((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id)));
  const opened = (id: string) => !shut.has(id) || groups.find((g) => g.id === id)?.frames.some((f) => f.id === selected);

  const rows = groups.flatMap((g) => [{ g } as { g: (typeof groups)[number]; f?: FrameRow }, ...(opened(g.id) ? g.frames.map((f) => ({ g, f })) : [])]);
  const list = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const [win, setWin] = useState({ top: 0, h: 800 });
  const measure = () => {
    const n = nav.current;
    if (n) setWin({ top: Math.max(0, n.scrollTop - (list.current?.offsetTop ?? 0)), h: n.clientHeight });
  };
  useEffect(measure, [rows.length]);
  const from = Math.max(0, Math.floor(win.top / ROW) - OVERSCAN);
  const to = Math.min(rows.length, Math.ceil((win.top + win.h) / ROW) + OVERSCAN);

  return (
    <nav className="rail" ref={nav} onScroll={measure} aria-label="Frames">
      {/* shortcut: search is issue #9; the box is shown so the layout matches the design but does nothing yet. */}
      <button className="inp" disabled title="Search arrives with issue #9">Search frames&nbsp;&nbsp;/</button>
      <div ref={list} style={{ position: "relative", height: rows.length * ROW, marginTop: 8 }}>
        {rows.slice(from, to).map(({ g, f }, k) => {
          const style = { position: "absolute" as const, top: (from + k) * ROW, height: ROW, margin: 0 };
          return f ? (
            <button key={f.id} style={style} className={`li${f.id === selected ? " on" : ""}`} onClick={() => onPick(f.id)}>
              <span className="trunc">{f.title}</span>
              <em>{f.w}×{f.h}</em>
            </button>
          ) : (
            <button key={`s:${g.id}`} style={style} className={`sec${opened(g.id) ? "" : " shut"}`} aria-expanded={opened(g.id)} onClick={() => toggle(g.id)}>{g.title} · {g.frames.length}</button>
          );
        })}
      </div>
    </nav>
  );
}

function Panel({ snap, frame, onCompare }: { snap: SnapshotResponse; frame?: FrameRow; onCompare: (a: string, b: string) => void }) {
  const [detail, setDetail] = useState<FrameDetail>();
  const [tab, setTab] = useState<"Inspect" | "History">("Inspect");
  const local = useMemo(() => snap.repo.fullName.split("/") as [string, string], [snap]);
  const client = useMemo(() => api({ owner: local[0], repo: local[1], repoId: snap.repo.id }), [local, snap.repo.id]);
  useEffect(() => {
    if (!frame) return;
    client.frame(snap.artifact.id, snap.page.id, frame.id).then(setDetail).catch(() => setDetail(undefined));
  }, [frame?.id, frame?.render.status]);
  if (!frame) return null;
  const d = detail?.render.diagnostics ?? [];
  const section = snap.page.sections.find((s) => s.id === frame.section)?.title ?? frame.section ?? "";
  return (
    <aside className="panel" aria-label="Frame details">
      <div className="tabs" role="tablist">
        {(["Inspect", "History"] as const).map((t) => <button key={t} className={`tab${tab === t ? " on" : ""}`} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t}</button>)}
        {["Source", "Comments"].map((t) => <button key={t} className="tab" role="tab" disabled title="Not in local mode yet">{t}</button>)}
      </div>
      {/* shortcut: History lists the page's commits, not only the ones that touched this frame; a per-frame filter needs the frame's files per commit. */}
      {tab === "History" && <div className="pb"><Timeline client={client} artifact={snap.artifact.id} viewing={snap.commit.sha} onCompare={onCompare} /></div>}
      {tab === "Inspect" && <div className="pb">
        <div className="kv"><span>Title</span><span>{frame.title}</span></div>
        <div className="kv"><span>Id</span><span className="mono">{frame.id}</span></div>
        <div className="kv"><span>Size</span><span>{frame.w} × {frame.h}</span></div>
        <div className="kv"><span>Source</span><span className="mono">pages/{snap.page.id}/{frame.src}</span></div>
        <div className="kv"><span>Section</span><span>{section}</span></div>
        <div className="kv"><span>Last changed</span><span>{detail?.lastChanged ? detail.lastChanged.slice(0, 10) : "…"}</span></div>
        <div className="kv">
          <span>Diagnostics</span>
          <span>
            {frame.render.status === "failed" ? "Render failed" : d.length ? d.map((x, i) => <div key={i}>{x.message}</div>) : frame.render.status === "queued" ? "Not rendered yet" : "None"}
            {detail?.findings.map((x, i) => <div key={i}>{x.code} {x.message}</div>)}
          </span>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
          <button className="btn p" disabled title="Preview arrives with a later issue">Open preview</button>
          <button className="btn" disabled title="Permanent links need GitHub mode">Copy permanent link</button>
        </div>
        <p className="small muted" style={{ marginTop: 16 }}>Click an element in the preview to inspect it</p>
      </div>}
    </aside>
  );
}
