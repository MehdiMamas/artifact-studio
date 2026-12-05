// The blueprint wall (#101): one row per journey, one tile per scenario. A built tile is the story in its own frame (the `wall` app's origin); a missing one is grey.
// Approve and pinned comments are per tile; with a second version picked, each tile says whether it is new, changed or removed since.
import { useCallback, useEffect, useRef, useState } from "react";
import type { CommitsResponse } from "../server/types.ts";
import { json } from "./api.ts";
import type { api } from "./api.ts";

interface Step { action: string; target?: string; value?: string }
interface Tile {
  page: string;
  pageTitle: string;
  id: string;
  label: string;
  trigger: string;
  given: string;
  when: string;
  then: string;
  steps: Step[];
  state: "built" | "missing";
  url?: string;
  change?: "same" | "new" | "changed" | "removed";
  approval: { by: string; sha: string; at: number; stale: boolean } | null;
  comments: { open: number; resolved: number };
}
interface Wall {
  ref: { sha: string; short: string };
  base?: { sha: string; short: string };
  app: { id: string; built: boolean };
  problems: string[];
  counts: { total: number; built: number; missing: number; approved: number };
  changes?: { new: number; changed: number; removed: number };
  rows: { journey: string; tiles: Tile[] }[];
}
interface Comment { id: number; short: string; body: string; author: { name: string }; state: "open" | "resolved"; frameChangedSince: boolean | null }

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const stepText = (s: Step) => [s.action, s.target, s.value && `"${s.value}"`].filter(Boolean).join(" ");

/** Whether this canvas has a wall (scenario files at HEAD): the header shows its button only then. */
export const hasWall = (client: ReturnType<typeof api>, artifact: string) => json<Wall>(`${client.A(artifact)}/wall`).then(() => true, () => false);

export function WallApp({ client, artifact, crumb, onExit }: { client: ReturnType<typeof api>; artifact: string; crumb: string; onExit: () => void }) {
  const q = new URLSearchParams(location.search);
  const [ref, setRef] = useState(q.get("ref") ?? "");
  const [base, setBase] = useState(q.get("base") ?? "");
  const [wall, setWall] = useState<Wall>();
  const [commits, setCommits] = useState<CommitsResponse["commits"]>([]);
  const [error, setError] = useState<string>();
  const A = client.A(artifact);

  const load = useCallback(() => {
    json<Wall>(`${A}/wall?${new URLSearchParams({ ...(ref ? { ref } : {}), ...(base ? { base } : {}) })}`).then((w) => { setWall(w); setError(undefined); }, (e: Error) => setError(e.message));
  }, [A, ref, base]);
  useEffect(load, [load]);
  useEffect(() => { void client.commits(artifact, { light: true }).then((r) => setCommits(r.commits), () => {}); }, [client, artifact]);
  const pick = (k: "ref" | "base", v: string) => {
    (k === "ref" ? setRef : setBase)(v);
    const p = new URLSearchParams(location.search);
    v ? p.set(k, v) : p.delete(k);
    history.replaceState(null, "", `?${p}`);
  };
  // A ref from the URL (a tag, a short sha) that the commit list does not show is kept as its own option.
  const opts = (cur: string) => [...(cur && !commits.some((c) => c.sha === cur) ? [<option key="cur" value={cur}>{cur}</option>] : []), ...commits.map((c) => <option key={c.sha} value={c.sha}>{c.short} {c.subject.slice(0, 40)}</option>)];

  return (
    <div className="app wall">
      <header className="top">
        <a className="logo" href="/" aria-label="All projects"><i /></a>
        <span className="crumb">{crumb}<span>›</span>Wall</span>
        <label className="wall-pick">Version <select className="pick" aria-label="Version" value={ref} onChange={(e) => pick("ref", e.target.value)}><option value="">Latest</option>{opts(ref)}</select></label>
        <label className="wall-pick">Compare with <select className="pick" aria-label="Compare with" value={base} onChange={(e) => pick("base", e.target.value)}><option value="">None</option>{opts(base)}</select></label>
        {wall && (
          <span className="wall-counts" role="status">
            <span className="chip">{wall.counts.built} of {wall.counts.total} built</span>
            <span className="chip">{wall.counts.missing} missing</span>
            <span className="chip ok">{wall.counts.approved} approved</span>
            {wall.changes && <span className="chip">{wall.changes.new} new, {wall.changes.changed} changed, {wall.changes.removed} removed</span>}
          </span>
        )}
        <button className="btn" onClick={onExit}>Canvas</button>
      </header>
      <main className="wall-body">
        {error && <p className="chip err" role="alert">{error}</p>}
        {!wall && !error && <p className="muted">Loading the wall…</p>}
        {wall && !wall.app.built && <p className="chip" role="status">No built states yet: publish the Storybook build of <code>blueprint/</code> as the app “wall”.</p>}
        {wall?.problems.map((p) => <p key={p} className="chip err" role="alert">{p}</p>)}
        {wall?.rows.map((r) => (
          <section key={r.journey} className="wall-journey" aria-label={r.journey}>
            <h2>{r.journey}</h2>
            <div className="wall-row">
              {r.tiles.map((t) => <TileView key={`${t.page}/${t.id}${t.change === "removed" ? "/gone" : ""}`} tile={t} A={A} sha={wall.ref.sha} readOnly={t.change === "removed"} onChange={load} />)}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}

function TileView({ tile: t, A, sha, readOnly, onChange }: { tile: Tile; A: string; sha: string; readOnly: boolean; onChange: () => void }) {
  const [hover, setHover] = useState(false);
  const [step, setStep] = useState(0);
  const [talk, setTalk] = useState(false);
  const [err, setErr] = useState<string>();
  const missing = t.state === "missing";
  const still = useRef(reduced());

  // Hover plays the steps one after another; with reduced motion they are listed and nothing moves.
  useEffect(() => {
    if (!hover || still.current || t.steps.length < 2) return setStep(0);
    const id = setInterval(() => setStep((s) => (s + 1) % t.steps.length), 900);
    return () => clearInterval(id);
  }, [hover, t.steps.length]);

  const approve = async () => {
    setErr(undefined);
    try {
      await json(`${A}/wall/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page: t.page, scenario: t.id, approved: !(t.approval && !t.approval.stale), ref: sha }) });
      onChange();
    } catch (e) { setErr((e as Error).message); }
  };
  const approved = !!t.approval && !t.approval.stale;

  return (
    <article className={`tile ${missing ? "missing" : ""} ${t.change ?? ""}`} data-tile={`${t.page}/${t.id}`} onMouseEnter={() => { still.current = reduced(); setHover(true); }} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}>
      <div className="tile-view">
        {missing || readOnly || !t.url ? <div className="tile-grey">{readOnly ? "Removed" : "Missing: no built state yet"}</div> : <iframe title={`${t.label} render`} src={t.url} loading="lazy" tabIndex={-1} sandbox="allow-scripts allow-same-origin" />}
        {t.change && t.change !== "same" && <span className={`chip tile-change ${t.change}`}>{t.change}</span>}
        {hover && !missing && t.steps.length > 0 && (
          <ol className="tile-steps" aria-label="Steps">
            {t.steps.map((s, i) => <li key={i} className={still.current || i === step ? "on" : ""}>{stepText(s)}</li>)}
          </ol>
        )}
      </div>
      <div className="tile-info">
        <h3 title={`${t.pageTitle}: ${t.label}`}>{t.label}</h3>
        <p className="muted" title={`Given ${t.given}. When ${t.when}. Then ${t.then}.`}>{t.then}</p>
        <div className="tile-actions">
          <button className="btn" aria-pressed={approved} disabled={missing || readOnly} title={missing ? "Nothing to approve: no built state" : t.approval?.stale ? "Approved before this tile changed: approve again" : `Approve ${t.label}`} onClick={() => void approve()}>
            {approved ? "✓ Approved" : t.approval?.stale ? "Approve again" : "✓ Approve"}
          </button>
          <button className="btn" aria-expanded={talk} disabled={readOnly} onClick={() => setTalk(!talk)}>Comments{t.comments.open ? ` (${t.comments.open})` : ""}</button>
        </div>
        {t.approval && <p className={`chip ${t.approval.stale ? "warn" : "ok"}`}>{t.approval.stale ? `${t.approval.by} approved at ${t.approval.sha}; the tile changed since` : `Approved by ${t.approval.by} at ${t.approval.sha}`}</p>}
        {err && <p className="chip err" role="alert">{err}</p>}
        {talk && <TileComments A={A} sha={sha} tile={t} onChange={onChange} />}
      </div>
    </article>
  );
}

function TileComments({ A, sha, tile: t, onChange }: { A: string; sha: string; tile: Tile; onChange: () => void }) {
  const [list, setList] = useState<Comment[]>([]);
  const [text, setText] = useState("");
  const [err, setErr] = useState<string>();
  const read = useCallback(() => {
    json<{ comments: Comment[] }>(`${A}/comments?${new URLSearchParams({ ref: sha, page: `wall:${t.page}`, frame: t.id })}`).then((r) => setList(r.comments), (e: Error) => setErr(e.message));
  }, [A, sha, t.page, t.id]);
  useEffect(read, [read]);
  const add = async () => {
    setErr(undefined);
    try {
      await json(`${A}/comments`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sha, page: `wall:${t.page}`, frame: t.id, body: text }) });
      setText("");
      read();
      onChange();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="tile-talk">
      <ul>{list.map((c) => <li key={c.id} className={c.state}><b>{c.author.name}</b> <span className="muted">{c.short}{c.frameChangedSince ? " · tile changed since" : ""}</span><br />{c.body}</li>)}</ul>
      <textarea aria-label={`Comment on ${t.label}`} rows={2} value={text} onChange={(e) => setText(e.target.value)} />
      <button className="btn p" disabled={!text.trim()} onClick={() => void add()}>Pin comment</button>
      {err && <p className="chip err" role="alert">{err}</p>}
    </div>
  );
}
