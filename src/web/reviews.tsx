import { useCallback, useEffect, useState } from "react";
import type { ReviewStatus } from "../server/types.ts";
import { json } from "./api.ts";
import type { Client } from "./history.tsx";

export interface Review { sha: string; short: string; status: ReviewStatus; review?: { sha: string; short: string; verdict: string; author?: { login: string; name?: string | null }; createdAt?: number; note?: string }; changedFrames?: string[]; pending?: number }
export interface Cmt { id: number; short: string; page: string; frame: string; anchor: { elementPath?: string; x?: number; y?: number }; body: string; author: { login: string; name?: string | null }; state: "open" | "resolved"; frameChangedSince: boolean | null }
export interface PinMark { id: number; frame: string; x: number; y: number; open: boolean }
const MAX_DRAFT = 4000;
interface CList { ref: { sha: string; short: string }; open: number; resolved: number; comments: Cmt[] }

const send = <T,>(url: string, method: string, body: object) => json<T>(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** The review state of the artifact at HEAD; `off` when the folder has no git history (hosted mode). Refetches when `bump` changes (review.changed, commit.new). */
export function useReview(client: Client | undefined, artifact: string | undefined, bump: number) {
  const [r, setR] = useState<Review>();
  const [off, setOff] = useState(false);
  const load = useCallback(() => {
    if (!client || !artifact) return;
    json<Review>(`${client.A(artifact)}/reviews?ref=HEAD`).then((x) => { setR(x); setOff(false); }, () => setOff(true));
  }, [client, artifact]);
  useEffect(load, [load, bump]);
  return { r, off, load };
}

/** The frames' wording for the failures a review screen can meet; a CONFLICT also means the screen is out of date, so the caller reloads. */
const say = (e: unknown): string => {
  const x = e as Error & { body?: { code?: string }; retryAfter?: number };
  if (x.body?.code === "RENDER_PENDING") return "This commit is still rendering. Try again in a moment.";
  if (x.body?.code === "CONFLICT") return "Updated by someone else";
  if (x.body?.code === "RATE_LIMITED") return `Too many requests. Trying again in ${x.retryAfter ?? 30} s`;
  return x.message;
};

const when = (t?: number) => (t ? new Date(t * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");

export function ReviewChip({ r, onOpen }: { r?: Review; onOpen: () => void }) {
  if (!r) return null;
  const [cls, text] = r.status === "approved" ? ["busy", `✓ Approved at ${r.review?.short}`] : r.status === "stale" ? ["err", `Stale: ${r.changedFrames?.length ?? 0} frames changed since`] : r.status === "changes_requested" ? ["err", "Changes requested"] : ["", "Not reviewed"];
  return <button className={`chip rv ${cls}`} onClick={onOpen} title="Review this commit">{text}</button>;
}

export function StaleBanner({ r, onCompare, onReview }: { r?: Review; onCompare: () => void; onReview: () => void }) {
  if (r?.status !== "stale" || !r.review) return null;
  return (
    <div className="msg stale" role="status">
      Approved at <span className="mono">{r.review.short}</span> by {r.review.author?.name ?? r.review.author?.login ?? "someone"} on {when(r.review.createdAt)}. {r.changedFrames?.length ?? 0} frames changed since.{" "}
      <button className="lnk" onClick={onCompare}>See what changed</button> · <button className="lnk" onClick={onReview}>Review this commit…</button>
    </div>
  );
}

export function ApproveDialog({ client, artifact, r, onClose, onDone }: { client: Client; artifact: string; r: Review; onClose: () => void; onDone: () => void }) {
  const [open, setOpen] = useState(0);
  useEffect(() => { json<CList>(`${client.A(artifact)}/comments?ref=HEAD`).then((l) => setOpen(l.open), () => {}); }, [client, artifact]);
  const [verdict, setVerdict] = useState("approved");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setErr(undefined);
    try {
      await send(`${client.A(artifact)}/reviews`, "POST", { sha: r.sha, verdict, ...(note.trim() ? { note: note.trim() } : {}) });
      onDone();
      onClose();
    } catch (e) {
      setErr(say(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Review this commit">
      <div className="card">
        <h2>Review {artifact} at <span className="mono">{r.short}</span></h2>
        <p className="small">{open} open comment{open === 1 ? "" : "s"} on this commit</p>
        <label className="small"><input type="radio" name="v" checked={verdict === "approved"} onChange={() => setVerdict("approved")} /> Approve this commit</label>
        <label className="small"><input type="radio" name="v" checked={verdict === "changes_requested"} onChange={() => setVerdict("changes_requested")} /> Request changes</label>
        <input className="inp" aria-label="Optional note" placeholder="Optional note" value={note} onChange={(e) => setNote(e.target.value)} />
        {err && <p className="small bad" role="alert">{err}</p>}
        <div className="row"><button className="btn" onClick={onClose}>Cancel</button><button className="btn p" disabled={busy} onClick={submit}>{verdict === "approved" ? "Approve" : "Request changes"}</button></div>
      </div>
    </div>
  );
}

/** Comments for one frame at HEAD, a form to add one (the draft survives a reload in sessionStorage) and Resolve. */
export function CommentsTab({ client, artifact, page, frame, elementPath, sha, bump, onReview, pin, onPinning, onPins }: { client: Client; artifact: string; page: string; frame: string; elementPath?: string; sha?: string; bump: number; onReview: () => void; pin?: { x: number; y: number } | null; onPinning: (on: boolean) => void; onPins: (p: PinMark[]) => void }) {
  const [l, setL] = useState<CList>();
  const [err, setErr] = useState<string>();
  const key = `draft:${artifact}:${page}:${frame}`;
  const [draft, setDraft] = useState<string | null>(() => { try { return sessionStorage.getItem(key); } catch { return null; } });
  const keep = (v: string | null) => {
    if (v !== null) v = v.slice(0, MAX_DRAFT); // sessionStorage is small and shared: a draft never needs more than the server accepts
    setDraft(v);
    try { if (v === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, v); } catch { /* private window: the draft just does not survive a reload */ }
  };
  const load = useCallback(() => {
    json<CList>(`${client.A(artifact)}/comments?${new URLSearchParams({ ref: "HEAD", page, frame, state: "all" })}`).then((x) => { setL(x); }, (e: Error) => setErr(e.message));
  }, [client, artifact, page, frame]);
  useEffect(load, [load, bump]);
  // A comment is pinned: while a draft has no element, the canvas takes the next click on this frame as its point.
  const pinned = elementPath !== undefined || !!pin;
  useEffect(() => { onPinning(draft !== null && elementPath === undefined); return () => onPinning(false); }, [draft === null, elementPath]);
  useEffect(() => { onPins((l?.comments ?? []).filter((c) => c.anchor.x !== undefined).map((c) => ({ id: c.id, frame, x: c.anchor.x!, y: c.anchor.y!, open: c.state === "open" }))); return () => onPins([]); }, [l, frame]);
  const act = async (f: () => Promise<unknown>) => {
    setErr(undefined);
    try { await f(); } catch (e) { setErr(say(e)); }
    load();
  };
  const post = () => act(async () => {
    await send(`${client.A(artifact)}/comments`, "POST", { sha: sha ?? l!.ref.sha, page, frame, body: draft!.trim(), ...(elementPath ? { elementPath } : { x: pin!.x, y: pin!.y }) });
    keep(null);
  });
  const resolve = (c: Cmt) => act(() => send(`${client.A(artifact).replace(/\/artifacts\/[^/]+$/, "")}/comments/${c.id}`, "PATCH", { state: "resolved", expectedState: "open" }));
  return (
    <div className="pb">
      {err && <p className="small bad" role="alert">{err}</p>}
      {l && <p className="small muted">{l.open} open · {l.resolved} resolved</p>}
      {l?.comments.map((c) => (
        <div key={c.id} className="cmt">
          <div className="small muted">#{c.id} · {c.author.name ?? c.author.login} · written on <span className="mono">{c.short}</span></div>
          <div>{c.body}</div>
          <div className="small muted">{c.anchor.elementPath ? `on element ${c.anchor.elementPath}` : `on point x ${c.anchor.x}, y ${c.anchor.y}`}{c.frameChangedSince ? " · frame changed since" : ""}</div>
          {c.state === "open" ? <button className="lnk" onClick={() => resolve(c)}>Resolve</button> : <span className="small">✓ Resolved</span>}
        </div>
      ))}
      {l && !l.comments.length && <p className="small muted">No comments on this frame.</p>}
      <div className="row"><button className="btn" onClick={onReview}>Review…</button></div>
      {draft === null ? (
        <div className="row"><button className="btn" onClick={() => keep("")}>Add comment</button></div>
      ) : (
        <div className="cform">
          <p className="small muted">{elementPath ? `On element ${elementPath}` : pin ? `On the point x ${pin.x}, y ${pin.y}` : "Click the frame to place a pin, or pick an element in the preview"} · commit <span className="mono">{(sha ?? l?.ref.sha ?? "").slice(0, 7)}</span></p>
          <textarea className="inp" aria-label="Comment" rows={3} value={draft} maxLength={4000} onChange={(e) => keep(e.target.value)} />
          <div className="row"><button className="btn p" disabled={!draft.trim() || !pinned || !(sha || l)} onClick={post}>Post comment</button><button className="btn" onClick={() => keep(null)}>Cancel</button></div>
        </div>
      )}
    </div>
  );
}
