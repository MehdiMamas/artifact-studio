import type { LinkRow } from "../core/render/links.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Snapshot } from "../core/render/snapshot.ts";
import type { ArtifactRow, CommitsResponse, FrameDetail, FrameRow, Health, RenderInfo, SearchResponse, SnapshotResponse } from "../server/types.ts";
import { api, getLocal, json, keepPrev, mergeRenders } from "./api.ts";
import type { Local } from "./api.ts";
import { Canvas } from "./Canvas.tsx";
import { CompareApp, enterCompare, inCompare, leaveCompare } from "./compare.tsx";
import { Card, MyCanvases, ProjectApps } from "./canvases.tsx";
import { Timeline } from "./history.tsx";
import type { Client } from "./history.tsx";
import { Topics } from "./topics.tsx";
import { hasWall, WallApp } from "./wall.tsx";
import { ApproveDialog, CommentsTab, ReviewChip, StaleBanner, useReview, type PinMark } from "./reviews.tsx";
import { AnimPlayer, isLoopback, ScriptPlayer } from "./anim.tsx";
import { Boundary, ElementRows, Hl, KeyMap, Preview, SourceTab } from "./inspect.tsx";
import { ALL, allId, combine, splitId, type Band } from "./stack.ts";

const COLLAPSE_ABOVE = 300;
// The rail is a windowed list of fixed-height rows (section headers and frames): thousands of frames, only the visible rows in the page.
const ROW = 32;
const OVERSCAN = 8;

type Tab = "Inspect" | "Source" | "History" | "Comments";
type Mode = "preview" | "play";
// The viewer's own URL keys (compare.tsx owns compare, a, b, frame, view, at and filter).
const query = () => new URLSearchParams(location.search);
const setQuery = (o: Record<string, string | null | undefined>) => {
  const p = query();
  for (const [k, v] of Object.entries(o)) v ? p.set(k, v) : p.delete(k);
  history.replaceState(null, "", `?${p}`);
};
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable);

/** `repo` is set in hosted mode (the chosen project); local mode asks the server which folder it serves. */
export function App({ repo }: { repo?: Local }) {
  const q0 = useMemo(query, []);
  const [local, setLocal] = useState<Local>();
  const [artifacts, setArtifacts] = useState<ArtifactRow[]>();
  const [artifact, setArtifact] = useState<string>();
  const [page, setPage] = useState<string | undefined>(q0.get("page") ?? undefined);
  const [snap, setSnap] = useState<SnapshotResponse>();
  // All pages: the splitter bands between the stacked pages (empty in a single page).
  const wasAll = useRef<boolean | null>(null);
  const [bands, setBands] = useState<Band[]>([]);
  const [error, setError] = useState<{ title: string; text: string }>();
  const [renders, setRenders] = useState(new Map<string, RenderInfo>());
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [health, setHealth] = useState<Health>();
  const [selected, setSelected] = useState<string | null>(null);
  const [cmp, setCmp] = useState(inCompare);
  // The blueprint wall (#101): ?wall=1; its header button shows only for a canvas that has scenario files.
  const [wallOn, setWallOn] = useState(q0.get("wall") === "1");
  const [wallHas, setWallHas] = useState(false);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const [tab, setTab] = useState<Tab>("Inspect");
  const [mode, setMode] = useState<Mode | null>(null);
  const [side, setSide] = useState(true);
  const [el, setEl] = useState<number | null>(null);
  const [fsnap, setFsnap] = useState<{ id: string; s: Snapshot }>();
  const [srcAt, setSrcAt] = useState<{ file?: string; line?: number }>({});
  const [section, setSection] = useState<string | null>(q0.get("section"));
  const [q, setQ] = useState(q0.get("q") ?? "");
  const [hits, setHits] = useState<SearchResponse>();
  const [help, setHelp] = useState(false);
  const [exporting, setExporting] = useState<string>();
  const [exportError, setExportError] = useState<string>();
  // ?commit= opens the canvas as it was at that commit: read-only, no comments.
  const commit = q0.get("commit") ?? undefined;
  const client = useMemo(() => local && api(local, commit), [local]);
  const [bump, setBump] = useState(0);
  const [dlg, setDlg] = useState(false);
  // Review pins: the frame being pinned (a draft with no element open), the point just clicked, and the pins of the frame's comments.
  // Link arrows (#57): off by default on a phone; the choice is kept per browser.
  const [arrowsOn, setArrowsOn] = useState(() => {
    try { const v = localStorage.getItem("studio.arrows"); if (v) return v === "on"; } catch { /* storage blocked */ }
    return window.innerWidth >= 768;
  });
  const [links, setLinks] = useState<LinkRow[]>([]);
  const [pinning, setPinning] = useState<string | null>(null);
  const [pinAt, setPinAt] = useState<{ frame: string; x: number; y: number } | null>(null);
  const [pinMarks, setPinMarks] = useState<PinMark[]>([]);
  useEffect(() => {
    setWallHas(false);
    if (client && artifact) void hasWall(client, artifact).then(setWallHas);
  }, [client, artifact]);
  const rv0 = useReview(client, artifact, bump);
  const rv = commit ? { ...rv0, off: true } : rv0;
  const asked = useRef(new Set<string>());
  const timer = useRef(0);
  // What to open once the next snapshot arrives: the URL on first load, or a Play link into another page.
  const want = useRef<{ id: string; mode: Mode | null } | null>(q0.get("sel") ? { id: q0.get("sel")!, mode: (q0.get("mode") as Mode) || null } : null);

  useEffect(() => {
    (repo ? Promise.resolve(repo) : getLocal())
      .then(async (l) => {
        setLocal(l);
        void json<Health>("/healthz").then(setHealth, () => {});
        const { artifacts } = await api(l).artifacts();
        setArtifacts(artifacts);
        // ?artifact= names the canvas, so each one in a hub with several has its own link; local mode's bare "/" (the logo) lists them all when there are several; any other link with no artifact, or a folder with one canvas, opens the first canvas.
        if (!repo && !q0.toString() && (artifacts.length > 1 || l.hub)) return;
        // A link to a project that is not here lands on the projects list instead of a different canvas.
        if (!repo && q0.get("artifact") && !artifacts.some((a) => a.id === q0.get("artifact")) && artifacts.length > 1) return location.replace("/");
        setArtifact(artifacts.find((a) => a.id === q0.get("artifact") || a.root === q0.get("artifact"))?.id ?? artifacts.find((a) => a.valid)?.id ?? artifacts[0]?.id);
      })
      .catch((e: Error & { status?: number }) => (e.status === 401 ? location.assign("/") : setError({ title: "The studio server did not answer", text: e.message })));
  }, []);

  useEffect(() => {
    if (!client || !artifact) return;
    let alive = true;
    setSnap(undefined);
    setError(undefined);
    setSelected(null);
    setMode(null);
    asked.current = new Set();
    // All pages loads every page of the canvas; a canvas with one page just opens that page.
    const load = async (): Promise<{ s: SnapshotResponse; bands: Band[]; parts: SnapshotResponse[] }> => {
      const s0 = await client.snapshot(artifact, page === ALL ? undefined : page);
      const ids = s0.artifact.pages;
      if (page !== ALL || ids.length < 2) return { s: s0, bands: [], parts: [s0] };
      if (ids.includes(ALL)) return { s: await client.snapshot(artifact, ALL), bands: [], parts: [] }; // a real page named "all" wins over the mode
      // One page that fails to load is a band with an error, not a blank canvas.
      const got = await Promise.allSettled(ids.map((p) => (p === s0.page.id ? s0 : client.snapshot(artifact, p))));
      const errors: Record<string, string> = {};
      const parts = got.map((r, i) => {
        if (r.status === "fulfilled") return r.value;
        errors[ids[i]!] = r.reason instanceof Error ? r.reason.message : "unknown error";
        return { ...s0, page: { id: ids[i]!, title: ids[i]!, sections: [] }, frames: [], findings: [] };
      });
      const c = combine(parts, errors);
      return { s: c.snap, bands: c.bands, parts };
    };
    load()
      .then(({ s, bands, parts }) => {
        if (!alive) return;
        setSnap(s);
        setBands(bands);
        setRenders(new Map(s.frames.map((f) => [f.id, f.render])));
        const w = want.current;
        want.current = null;
        if (w && s.frames.some((f) => f.id === w.id)) {
          setSelected(w.id);
          setMode(w.mode === "play" || w.mode === "preview" ? w.mode : null);
          setFocus((f) => ({ id: w.id, n: (f?.n ?? 0) + 1 }));
        }
        // A section of one mode means nothing in the other.
        if (wasAll.current !== null && wasAll.current !== (bands.length > 0)) setSection(null);
        wasAll.current = bands.length > 0;
        if (!s.page.sections.some((x) => x.id === section) && !s.frames.some((f) => f.section === section)) setSection(null);
        // Everything is queued in the background; what is on screen is asked for first (see onVisible).
        for (const p of parts) if (p.frames.some((f) => f.render.status === "queued")) void client.render(artifact, p.page.id);
      })
      .catch((e: Error & { status?: number; body?: { findings?: { code: string; file: string; message: string }[] } }) => {
        if (!alive) return;
        if (e.status === 401) return location.assign("/"); // the sign-in ended: back to the sign-in page
        if (page && (e.body as { code?: string } | undefined)?.code === "PAGE_NOT_FOUND") return setPage(undefined); // a page that is gone opens the first page
        const f = e.body?.findings ?? [];
        setError({ title: e.status === 422 ? "This artifact is not valid" : "Could not open the artifact", text: [e.message, ...f.slice(0, 8).map((x) => `${x.code} ${x.file} ${x.message}`)].join("\n") });
      });
    return () => {
      alive = false;
    };
  }, [client, artifact, page]);

  const isAll = snap?.page.id === ALL && bands.length > 0;
  /** Exports the page on screen: buttons stay off while it runs, the server's message shows on a refusal, then the file is saved. */
  const runExport = async (f: "pdf" | "zip" | "pptx") => {
    if (!client || !snap || exporting) return;
    setExporting(f);
    setExportError(undefined);
    try {
      const { blob, name } = await client.exportPage(snap.artifact.id, snap.page.id, f);
      const url = URL.createObjectURL(blob);
      const a = Object.assign(document.createElement("a"), { href: url, download: name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "The export failed.");
    } finally {
      setExporting(undefined);
    }
  };
  // The (page, frame id) pair the server knows a frame by; in All pages the id carries the page.
  const loc = (id: string): [string, string] => (isAll ? splitId(id) : [snap!.page.id, id]);
  // The renders of every page on screen, keyed like the frames.
  const refresh = async () => {
    const ps = isAll ? snap!.page.sections.map((x) => x.id) : [snap!.page.id];
    const parts = (await Promise.allSettled(ps.map((p) => client!.snapshot(snap!.artifact.id, p)))).flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    return new Map(parts.flatMap((s) => s.frames.map((f) => [isAll ? allId(s.page.id, f.id) : f.id, f.render] as const)));
  };

  // Render events arrive in bursts; apply them together every 100 ms.
  useEffect(() => {
    if (!client || !snap) return;
    let batch: [string, RenderInfo][] = [];
    const flush = window.setInterval(() => {
      if (!batch.length) return;
      const b = batch;
      batch = [];
      setRenders((m) => new Map([...m, ...b.map(([id, r]) => [id, keepPrev(m.get(id), r)] as const)]));
    }, 100);
    const close = client.events((e) => {
      if (e.type === "review" || e.type === "commit") setBump((n) => n + 1);
      else if (e.type === "reload") location.reload(); // the repository moved to a new tree
      else if (e.type === "reset") {
        void refresh().then((r) => setRenders((m) => mergeRenders(m, r)), () => {});
        void json<Health>("/healthz").then(setHealth, () => {});
      }
      else if (e.type === "progress") {
        setProgress({ done: e.done, total: e.total });
        if (e.total === 0) void json<Health>("/healthz").then(setHealth, () => {}); // a run ended: the disk may have filled
      }
      else if (e.type === "frame" && e.artifact === snap.artifact.id && (isAll ? snap.page.sections.some((x) => x.id === e.page) : e.page === snap.page.id)) batch.push([isAll ? allId(e.page, e.frameId) : e.frameId, e.render]);
    });
    return () => {
      close();
      clearInterval(flush);
    };
  }, [client, snap]);

  // The page's links are read when the page changes and again when a render run ends (new snapshots hold new links);
  // not only when idle, or a page that is always rendering never shows arrows.
  const busy = progress.total > 0;
  useEffect(() => {
    if (!client || !snap) return;
    let live = true;
    // All pages: every page's links, with the source frame named as the canvas names it (`page/frameId`).
    const pages = isAll ? snap.page.sections.map((x) => x.id) : [snap.page.id];
    void Promise.all(pages.map((p) => client.links(snap.artifact.id, p).then((r) => (isAll ? r.links.map((l) => ({ ...l, from: allId(p, l.from) })) : r.links), (): LinkRow[] => []))).then((r) => live && setLinks(r.flat()));
    return () => { live = false; };
  }, [client, snap, busy, isAll]);

  // A commit's frames still rendering: ask again until they are in (the render events name the working tree's frames only).
  useEffect(() => {
    if (!commit || !client || !snap || ![...renders.values()].some((r) => r.status === "queued")) return;
    const t = setTimeout(() => void refresh().then((r) => setRenders((m) => mergeRenders(m, r)), () => {}), 1500);
    return () => clearTimeout(t);
  }, [commit, client, snap, renders]);

  // Search: 150 ms after the last key, the previous request cancelled.
  useEffect(() => {
    if (!client || !snap || !q.trim()) return setHits(undefined);
    const ac = new AbortController();
    const find = async (): Promise<SearchResponse> => {
      const text = q.trim().slice(0, 100);
      if (!isAll) return client.search(snap.artifact.id, snap.page.id, text, ac.signal);
      const rs = await Promise.all(snap.page.sections.map(async (x) => ({ x, r: await client.search(snap.artifact.id, x.id, text, ac.signal) })));
      return { ...rs[0]!.r, total: rs.reduce((n, { r }) => n + r.total, 0), frames: rs.flatMap(({ x, r }) => r.frames.map((h) => ({ ...h, id: allId(x.id, h.id), section: x.id }))) };
    };
    const t = setTimeout(() => find().then(setHits, () => {}), 150);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [client, snap, q]);

  const sel = selected === null ? undefined : snap?.frames.find((f) => f.id === selected);
  const png = sel && renders.get(sel.id)?.status === "ok" ? renders.get(sel.id)?.png : undefined;
  // The element snapshot of the selected frame, fetched once it has rendered: the canvas makes it live in place, Preview reuses it.
  useEffect(() => {
    setEl(null);
    setSrcAt({});
    if (!client || !snap || !sel || !png) return;
    let alive = true;
    client.frameSnapshot(snap.artifact.id, ...loc(sel.id)).then((s) => alive && setFsnap({ id: sel.id, s }), () => {});
    return () => {
      alive = false;
    };
  }, [client, snap, sel?.id, png]);

  useEffect(() => {
    if (snap) setQuery({ artifact: snap.artifact.id, page: snap.page.id, sel: selected, mode, section, q: q.trim() || null });
  }, [snap, selected, mode, section, q]);

  const onVisible = (ids: string[]) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!client || !snap) return;
      const want = ids.filter((id) => !asked.current.has(id) && renders.get(id)?.status === "queued");
      if (!want.length) return;
      want.forEach((id) => asked.current.add(id));
      const by = new Map<string, string[]>();
      for (const id of want) {
        const [p, f] = loc(id);
        by.set(p, [...(by.get(p) ?? []), f]);
      }
      for (const [p, fs] of by) void client.render(snap.artifact.id, p, fs);
    }, 150);
  };

  const open = (id: string, m: Mode) => {
    setSelected(id);
    setMode(m);
    if (client && snap && renders.get(id)?.status === "queued") { const [p, f] = loc(id); void client.render(snap.artifact.id, p, [f]); }
  };
  const close = () => {
    setMode(null);
    if (selected) setFocus((f) => ({ id: selected, n: (f?.n ?? 0) + 1 }));
  };
  // A Play link names "pageId/frameId"; another page loads first and then opens the frame.
  // From the canvas (m null) the target is selected and brought into view; from Play it opens in Play.
  const follow = (target: string, m: Mode | null = "play") => {
    const [pg, id0] = splitId(target);
    // In All pages every page is already here: the id is the target itself.
    const id = isAll ? target : id0;
    if (snap && (isAll || pg === snap.page.id)) {
      if (m) return open(id, m);
      setSelected(id);
      return setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }));
    }
    if (!snap) return;
    want.current = { id, mode: m };
    setPage(pg);
  };

  // The global key map. Esc closes the innermost thing: dialog, then Play, then Preview (the canvas handles selection itself).
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (help) return setHelp(false);
        if (mode === "play") return setMode("preview");
        if (mode === "preview") return el !== null ? setEl(null) : close();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        return document.getElementById("search")?.focus();
      }
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey || help) return;
      const k = e.key;
      if (k === "/") {
        e.preventDefault();
        document.getElementById("search")?.focus();
      } else if (k === "?") setHelp(true);
      else if (!selected) return;
      else if (k === "Enter" && !mode && !(e.target instanceof HTMLButtonElement)) open(selected, "preview");
      else if (k === "p" || k === "P") open(selected, mode === "play" ? "preview" : "play");
      else if ("iIsShH".includes(k)) {
        setTab(({ i: "Inspect", s: "Source", h: "History" } as const)[k.toLowerCase() as "i" | "s" | "h"]);
        setSide(true);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const all = snap?.frames ?? [];
  const frames = useMemo(() => (section ? all.filter((f) => f.section === section) : all), [all, section]);
  const marks = useMemo(() => {
    if (!hits) return undefined;
    const on = new Set(hits.frames.map((h) => h.id));
    return new Map(frames.map((f) => [f.id, on.has(f.id) ? "hit" : "dim"]));
  }, [hits, frames]);
  const pick = (id: string | null) => setSelected(id);
  const art = artifacts?.find((a) => a.id === artifact);
  const secTitle = (id?: string) => snap?.page.sections.find((s) => s.id === id)?.title ?? id ?? "";

  // Compare stays mounted while another page's snapshot loads (it fetches its own data), so switching pages does not flash the canvas.
  const cmpPage = (page === ALL ? art?.pages[0]?.id : page) ?? snap?.page.id;
  if (cmp && client && artifact && local && cmpPage)
    return <CompareApp client={client} artifact={artifact} page={cmpPage} pages={art?.pages ?? []} onPage={setPage} repoId={local.repoId} crumb={`${local!.owner}/${local!.repo} › ${art?.title ?? ""}`} onExit={() => { leaveCompare(); setCmp(false); }} />;

  if (wallOn && client && artifact && local)
    return <WallApp client={client} artifact={artifact} crumb={`${local.owner}/${local.repo} › ${art?.title ?? ""}`} onExit={() => { setQuery({ wall: null, ref: null, base: null }); setWallOn(false); }} />;

  // The panel and its tabs talk to the server by the real page and frame id.
  const [selPage, selId] = sel ? loc(sel.id) : ["", ""];
  const psnap = snap && isAll ? { ...snap, page: { id: selPage, title: snap.page.sections.find((x) => x.id === selPage)?.title ?? selPage, sections: snap.page.sections } } : snap;
  const pframe = sel && isAll ? { ...sel, id: selId } : sel;
  const panel = snap && psnap && sel && pframe && client && (
    <Boundary className="panel">
      <Panel
        key={sel.id}
        client={client}
        snap={psnap}
        frame={pframe}
        live={!commit && !repo}
        tab={tab}
        onTab={setTab}
        reviews={rv.off ? undefined : { bump, onReview: () => setDlg(true), pin: pinAt?.frame === sel.id ? pinAt : null, onPinning: (on) => { setPinning(on ? sel.id : null); if (!on) setPinAt(null); }, onPins: (m) => setPinMarks(isAll ? m.map((x) => ({ ...x, frame: allId(selPage, x.frame) })) : m) }}
        node={fsnap?.id === sel.id && el !== null ? fsnap.s.nodes[el] : undefined}
        nodes={fsnap?.id === sel.id ? fsnap.s.nodes : []}
        srcAt={srcAt}
        onSource={(file, line) => { setSrcAt({ file, line }); setTab("Source"); }}
        onPreview={() => open(sel.id, "preview")}
        onCompare={(a, b) => { enterCompare(a, b); setSelected(null); setCmp(true); }}
      />
    </Boundary>
  );

  if (!repo && !q0.toString() && !error && (local?.hub || !artifacts || artifacts.length > 1)) return local?.hub ? <MyCanvases /> : <Projects local={local} artifacts={artifacts} />;

  return (
    <div className="app">
      <header className="top">
        <a className="logo" href="/" aria-label="All projects"><i /></a>
        <span className="crumb">
          {local ? `${local.owner}/${local.repo}` : ""}
          <span>›</span>
          {artifacts && artifacts.length > 0 ? (
            // Always shown, even with one canvas, so switching projects never depends on knowing the logo goes home.
            <select className="pick" aria-label="Project" value={artifact} onChange={(e) => { if (!e.target.value) { location.href = "/"; return; } setPage(undefined); setArtifact(e.target.value); }}>
              {artifacts.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
              <option value="">All projects…</option>
            </select>
          ) : (
            art?.title
          )}
        </span>
        {snap && art && art.pages.length > 0 && (
          <select className="pick" aria-label="Page" value={snap.page.id} onChange={(e) => setPage(e.target.value)}>
            {art.pages.length > 1 && !art.pages.some((p) => p.id === ALL) && <option value={ALL}>Page: All pages</option>}
            {art.pages.filter((p) => !commit || snap.artifact.pages.includes(p.id)).map((p) => <option key={p.id} value={p.id}>Page: {p.title}</option>)}
          </select>
        )}
        {snap && client && <VersionPick client={client} artifact={snap.artifact.id} page={snap.page.id} at={commit ? snap.commit.sha : undefined} />}
        {!rv.off && <ReviewChip r={rv.r} onOpen={() => setDlg(true)} />}
        {health && (health.disk.state === "low" || health.disk.state === "full") && <span className="chip err" role="status" title={health.disk.used === undefined ? undefined : `${Math.round(health.disk.used * 100)}% of the disk is used: frames off screen wait to render`}>Disk {health.disk.used === undefined ? "nearly full" : `${Math.round(health.disk.used * 100)}%`}</span>}
        {progress.total > 0 && <span className="chip busy" role="status">Rendering {progress.done} of {progress.total} frames</span>}
        <span className="count">{all.length} frames</span>
        {snap && <Topics client={client!} artifact={artifact!} onCompare={(a, b) => { enterCompare(a, b); setSelected(null); setCmp(true); }} onHistory={() => setTab("History")} />}
        {artifact && <ProjectApps canvas={artifact} />}
        {wallHas && <button className="btn" title="The blueprint wall: every scenario of this canvas" onClick={() => { setQuery({ wall: "1" }); setWallOn(true); }}>Wall</button>}
        <button className="btn" aria-pressed={arrowsOn} title="Show link arrows between frames" onClick={() => { setArrowsOn(!arrowsOn); try { localStorage.setItem("studio.arrows", arrowsOn ? "off" : "on"); } catch { /* storage blocked */ } }}>Link arrows</button>
        <button className="btn" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" onClick={() => setHelp(true)}>?</button>
        <button className="btn" disabled={!selected} title={selected ? "Play from the selected frame (P)" : "Select a frame to play"} onClick={() => selected && open(selected, "play")}>Play</button>
        {snap && !isAll && !commit && client && (
          <span className="exp">
            {/* One native menu, not three buttons: the bar fits a 1024 px window. */}
            <select className="pick" aria-label="Export this page" title="Download this page. Takes a few seconds." disabled={!!exporting} aria-busy={!!exporting} value="" onChange={(e) => e.target.value && void runExport(e.target.value as "pdf" | "zip" | "pptx")}>
              <option value="">{exporting ? "Exporting…" : "Export"}</option>
              <option value="pdf">PDF</option>
              <option value="zip">PNG zip</option>
              <option value="pptx">PowerPoint</option>
            </select>
            {exportError && <span className="chip err" role="alert" title="Click to dismiss" onClick={() => setExportError(undefined)}>{exportError}</span>}
          </span>
        )}
        <button className="btn p" disabled={!snap || isAll} title={isAll ? "Compare works on one page. Pick a page in the page select." : undefined} onClick={() => { setSelected(null); setCmp(true); }}>Compare</button>
      </header>

      {commit && snap && (
        <div className="atbar" role="status">
          <span>Viewing <b className="mono">{snap.commit.short}</b> · {new Date(snap.commit.date).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}</span>
          <a className="btn" href={`/?${new URLSearchParams({ artifact: snap.artifact.id, page: snap.page.id })}`}>Latest</a>
          <a className="btn" href={`/?${new URLSearchParams({ artifact: snap.artifact.id, page: isAll ? (sel ? selPage : cmpPage ?? "") : snap.page.id, compare: "1", b: snap.commit.sha })}`}>Compare with previous</a>
        </div>
      )}
      {!rv.off && <StaleBanner r={rv.r} onCompare={() => { enterCompare(rv.r!.review!.sha, rv.r!.sha); setSelected(null); setCmp(true); }} onReview={() => setDlg(true)} />}
      {dlg && client && artifact && rv.r && <ApproveDialog client={client} artifact={artifact} r={rv.r} onClose={() => setDlg(false)} onDone={() => setBump((n) => n + 1)} />}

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
          <Boundary className="rail">
            <Rail
              key={snap.artifact.id + snap.page.id}
              snap={snap}
              selected={selected}
              q={q}
              onQ={setQ}
              hits={hits}
              section={section}
              onSection={(id) => setSection((s) => (s === id ? null : id))}
              onPick={(id) => { pick(id); setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 })); }}
              onOpen={(id) => open(id, "preview")}
            />
          </Boundary>
          <Boundary className="cv">
            <Canvas bands={isAll ? bands.filter((b) => !section || b.page === section) : undefined} onBand={setPage} frames={frames} renders={renders} repoId={snap.repo.id} selected={selected} focus={focus} onSelect={pick} onVisible={onVisible} marks={marks} keys={!mode && !help} pins={{ marks: pinMarks, pinning, at: pinAt, onPlace: (frame, x, y) => setPinAt({ frame, x, y }) }} arrows={arrowsOn && links.length ? { rows: links, id: (p, f) => (isAll ? allId(p, f) : p === snap.page.id ? f : undefined), onFollow: (t) => follow(t, null) } : undefined} live={sel && fsnap?.id === sel.id ? { snap: fsnap.s, el, onEl: (i) => { setEl(i); if (i !== null) setTab("Inspect"); }, onLink: (t) => follow(t, null) } : undefined} />
          </Boundary>
          {section && (
            <div className="secbar" role="status">
              <span>{secTitle(section)} · {frames.length} frames</span>
              <button className="lnk" onClick={() => setSection(null)}>Show all</button>
            </div>
          )}
          {!mode && panel}
          {mode && sel && (
            <Boundary className="ov">
              <Preview
                frame={sel}
                png={png}
                repoId={snap.repo.id}
                snap={fsnap?.id === sel.id ? fsnap.s : undefined}
                mode={mode}
                el={el}
                panel={panel}
                side={side}
                onSide={() => setSide((v) => !v)}
                onMode={setMode}
                onEl={(i) => { setEl(i); if (i !== null) setTab("Inspect"); }}
                onLink={follow}
                onClose={close}
              />
            </Boundary>
          )}
        </>
      )}
      {!snap && !error && artifacts?.length !== 0 && <div className="msg" role="status">Opening…</div>}
      {help && <KeyMap onClose={() => setHelp(false)} />}
    </div>
  );
}

interface RailProps {
  snap: SnapshotResponse;
  selected: string | null;
  q: string;
  onQ: (q: string) => void;
  hits?: SearchResponse;
  section: string | null;
  onSection: (id: string) => void;
  onPick: (id: string) => void;
  onOpen: (id: string) => void;
}

function Rail({ snap, selected, q, onQ, hits, section, onSection, onPick, onOpen }: RailProps) {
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
  const [act, setAct] = useState(0);
  useEffect(() => setAct(0), [hits]);
  const secTitle = (id?: string) => snap.page.sections.find((s) => s.id === id)?.title ?? id ?? "";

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
  const found = q.trim() ? hits?.frames : undefined;

  return (
    <nav className="rail" ref={nav} onScroll={measure} aria-label="Frames">
      <div className="srch">
        <input
          id="search"
          className="inp"
          type="search"
          placeholder="Search frames  /"
          aria-label="Search frames"
          maxLength={100}
          value={q}
          onChange={(e) => onQ(e.target.value)}
          onKeyDown={(e) => {
            const n = found?.length ?? 0;
            if (e.key === "Escape") {
              onQ("");
              e.currentTarget.blur();
            } else if (e.key === "ArrowDown" && n) setAct((a) => (a + 1) % n);
            else if (e.key === "ArrowUp" && n) setAct((a) => (a - 1 + n) % n);
            else if (e.key === "Enter" && found?.[act]) {
              onPick(found[act]!.id);
              if (e.ctrlKey || e.metaKey || e.shiftKey) onOpen(found[act]!.id);
            } else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        {q && <button className="lnk clr" onClick={() => onQ("")}>Clear</button>}
      </div>
      {found ? (
        <div className="hits" role="listbox" aria-label="Search results">
          {found.map((h, i) => (
            <button key={h.id} role="option" aria-selected={i === act} className={`hit${i === act ? " act" : ""}${h.id === selected ? " on" : ""}`} onClick={() => onPick(h.id)} onDoubleClick={() => onOpen(h.id)}>
              <span className="trunc"><Hl text={h.title} q={q} /> <span className="muted">· {secTitle(h.section) || "Other"} · {h.w}×{h.h}</span></span>
              {h.field === "text" && h.snippet && <span className="snip trunc"><Hl text={h.snippet} q={q} /></span>}
            </button>
          ))}
          {!found.length && <p className="small muted">No frame matches “{q.trim()}”</p>}
          <p className="sfind mono">{found.length} of {hits!.total} frames · Enter opens · Esc closes</p>
        </div>
      ) : (
        <div ref={list} style={{ position: "relative", height: rows.length * ROW, marginTop: 8 }}>
          {rows.slice(from, to).map(({ g, f }, k) => {
            const style = { position: "absolute" as const, top: (from + k) * ROW, height: ROW, margin: 0 };
            return f ? (
              <button key={f.id} style={style} className={`li${f.id === selected ? " on" : ""}`} onClick={() => onPick(f.id)} onDoubleClick={() => onOpen(f.id)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onPick(f.id); onOpen(f.id); } }}>
                <span className="trunc">{f.title}</span>
                <em>{f.w}×{f.h}</em>
              </button>
            ) : (
              <div key={`s:${g.id}`} style={style} className={`sec${opened(g.id) ? "" : " shut"}${section === g.id ? " on" : ""}`}>
                <button className="caret" aria-label={`${opened(g.id) ? "Collapse" : "Expand"} ${g.title}`} aria-expanded={!!opened(g.id)} onClick={() => toggle(g.id)} />
                <button className="st" aria-pressed={section === g.id} title={section === g.id ? "Show all sections" : "Show only this section"} onClick={() => onSection(g.id)}>{g.title} · {g.frames.length}</button>
              </div>
            );
          })}
        </div>
      )}
    </nav>
  );
}

interface PanelProps {
  client: ReturnType<typeof api>;
  snap: SnapshotResponse;
  frame: FrameRow;
  tab: Tab;
  onTab: (t: Tab) => void;
  reviews?: { bump: number; onReview: () => void; pin: { x: number; y: number } | null; onPinning: (on: boolean) => void; onPins: (p: PinMark[]) => void };
  node?: Snapshot["nodes"][number];
  nodes: Snapshot["nodes"];
  srcAt: { file?: string; line?: number };
  onSource: (file: string, line?: number) => void;
  onPreview: () => void;
  onCompare: (a: string, b: string) => void;
  /** The working tree is shown (not a commit): Play can run its files. */
  live: boolean;
}

function Panel({ client, snap, frame, tab, onTab, reviews, node, nodes, srcAt, onSource, onPreview, onCompare, live }: PanelProps) {
  const [detail, setDetail] = useState<FrameDetail>();
  useEffect(() => {
    client.frame(snap.artifact.id, snap.page.id, frame.id).then(setDetail).catch(() => setDetail(undefined));
  }, [frame.id, frame.render.status]);
  const d = detail?.render.diagnostics ?? [];
  const section = snap.page.sections.find((s) => s.id === frame.section)?.title ?? frame.section ?? "";
  return (
    <aside className="panel" aria-label="Frame details">
      <div className="tabs" role="tablist">
        {(["Inspect", "Source", "History"] as const).map((t) => <button key={t} className={`tab${tab === t ? " on" : ""}`} role="tab" aria-selected={tab === t} onClick={() => onTab(t)}>{t}</button>)}
        {reviews && <button className={`tab${tab === "Comments" ? " on" : ""}`} role="tab" aria-selected={tab === "Comments"} onClick={() => onTab("Comments")}>Comments</button>}
      </div>
      {/* shortcut: History lists the page's commits, not only the ones that touched this frame; a per-frame filter needs the frame's files per commit. */}
      {tab === "History" && <div className="pb"><Timeline client={client} artifact={snap.artifact.id} viewing={snap.commit.sha} onCompare={onCompare} /></div>}
      {tab === "Comments" && reviews && <CommentsTab client={client} artifact={snap.artifact.id} page={snap.page.id} frame={frame.id} elementPath={node?.path} bump={reviews.bump} onReview={reviews.onReview} pin={reviews.pin} onPinning={reviews.onPinning} onPins={reviews.onPins} />}
      {tab === "Source" && <SourceTab client={client} artifact={snap.artifact.id} page={snap.page.id} frame={frame.id} at={srcAt} onFile={(f) => onSource(f)} />}
      {tab === "Inspect" && (
        <div className="pb">
          {node ? (
            <ElementRows node={node} nodes={nodes} diags={d} onSource={onSource} />
          ) : (
            <>
              <div className="kv"><span>Title</span><span>{frame.title}</span></div>
              <div className="kv"><span>Id</span><span className="mono">{frame.id}</span></div>
              <div className="kv"><span>Size</span><span>{frame.w} × {frame.h}</span></div>
              <AnimPlayer key={frame.id} repoId={snap.repo.id} artifact={snap.artifact.id} page={snap.page.id} frame={frame} live={live} noPlay={!!frame.scripts && live && isLoopback(location.hostname)} />
              {frame.scripts && <ScriptPlayer key={`s${frame.id}`} artifact={snap.artifact.id} page={snap.page.id} frame={frame} live={live} />}
              <div className="kv"><span>Source</span><span><button className="lnk mono" onClick={() => onSource(`pages/${snap.page.id}/${frame.src}`)}>pages/{snap.page.id}/{frame.src}</button></span></div>
              <div className="kv"><span>Section</span><span>{section}</span></div>
              <div className="kv"><span>Last changed</span><span>{detail?.lastChanged ? detail.lastChanged.slice(0, 10) : "…"}</span></div>
              <div className="kv">
                <span>Diagnostics</span>
                <span>
                  {frame.render.reason === "store_full" ? "Not rendered: storage is full" : frame.render.reason === "storage_low" ? "Waiting: storage is nearly full" : frame.render.status === "failed" ? "Render failed" : d.length ? d.map((x, i) => <div key={i}>{x.message}</div>) : frame.render.status === "queued" ? "Not rendered yet" : "None"}
                  {detail?.findings.map((x, i) => <div key={i}>{x.code} {x.message}</div>)}
                </span>
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
                <button className="btn p" onClick={onPreview}>Open preview</button>
                <button className="btn" disabled title="Permanent links need GitHub mode">Copy permanent link</button>
              </div>
              <p className="small muted" style={{ marginTop: 16 }}>Select an element in the preview to inspect it</p>
            </>
          )}
        </div>
      )}
    </aside>
  );
}

/** Local mode's home: every canvas the served folder holds, each opening by its own link. */
function Projects({ local, artifacts }: { local?: Local; artifacts?: ArtifactRow[] }) {
  return (
    <main className="home wide">
      <header className="row">
        <h1>All projects</h1>
        {local && <span className="muted">{local.owner}/{local.repo}</span>}
      </header>
      {!artifacts ? (
        <p className="muted">Loading…</p>
      ) : artifacts.length === 0 ? (
        <p>No canvas in this folder yet.</p>
      ) : (
        <ul className="cards grid">
          {artifacts.map((a) => <Card key={a.id} id={a.id} title={a.title} logo={a.logo} src={local ? `/api/repos/${local.owner}/${local.repo}/artifacts/${encodeURIComponent(a.id)}/logo` : undefined} chips={[{ text: a.valid ? `${a.pages.length} pages · ${a.frameCount} frames` : "not valid", tone: a.valid ? undefined : "err" }]} actions={<a className="btn" href={`/?${new URLSearchParams({ artifact: a.id })}`}>Open</a>} />)}
        </ul>
      )}
    </main>
  );
}

/** Which version of the canvas to view: the working tree, a tag, or any recent commit. Picking one reloads the viewer at `?commit=`. */
function VersionPick({ client, artifact, page, at }: { client: Client; artifact: string; page: string; at?: string }) {
  const [rows, setRows] = useState<CommitsResponse["commits"]>();
  useEffect(() => {
    let live = true;
    client.commits(artifact, { light: true }).then((r) => live && setRows(r.commits), () => live && setRows([]));
    return () => { live = false; };
  }, [client, artifact]);
  const go = (sha: string) => {
    const q = new URLSearchParams({ artifact, page });
    if (sha) q.set("commit", sha);
    location.assign(`/?${q}`);
  };
  // Release tags (`<project>/vN`), not topic tags.
  const rel = (c: CommitsResponse["commits"][number]) => (c.tags ?? []).filter((t) => !t.includes("/topic/"));
  const tagged = (rows ?? []).filter((c) => rel(c).length);
  const label = (c: CommitsResponse["commits"][number]) => `${c.short} · ${c.subject.length > 48 ? `${c.subject.slice(0, 47)}…` : c.subject}`;
  return (
    <select className="pick ver" aria-label="Version" title="View the canvas at a tag or commit" value={at ?? ""} onChange={(e) => go(e.target.value)}>
      <option value="">Working tree</option>
      {at && !rows?.some((c) => c.sha === at) && <option value={at}>{at.slice(0, 7)}</option>}
      {tagged.length > 0 && (
        <optgroup label="Tags">
          {tagged.map((c) => <option key={`t${c.sha}`} value={c.sha}>{rel(c).join(", ")}</option>)}
        </optgroup>
      )}
      {rows && rows.length > 0 && (
        <optgroup label="Commits">
          {rows.map((c) => <option key={c.sha} value={c.sha}>{label(c)}</option>)}
        </optgroup>
      )}
    </select>
  );
}
