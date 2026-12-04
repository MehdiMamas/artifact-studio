// My canvases (#59): the home screen of a hub of canvas repositories, and the first-run checks that stand in front of it.
import { useCallback, useEffect, useState } from "react";
import type { Check } from "../core/git/repo.ts";
import type { CanvasRow, CanvasesResponse } from "../server/canvases.ts";
import type { AppRow } from "../server/types.ts";
import { json } from "./api.ts";
import { Invitations, People } from "./people.tsx";

const post = <T,>(url: string, body: unknown) => json<T>(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ago = (iso: string) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};

const TITLE: Record<Check["id"], [string, string]> = {
  git: ["git is new enough", "git 2.25 or newer is needed for blobless clones."],
  gh: ["gh is installed", "The GitHub CLI (gh) is not installed. Studio uses its login to list your canvases and to create repos."],
  auth: ["gh is signed in with repo scope", "gh is not signed in with the repo scope."],
  helper: ["git can push over HTTPS", "git does not yet use your gh login to push."],
  identity: ["git knows your name and email", "git has no user.name or user.email, so a new canvas cannot make its first commit."],
};

export function Checks({ checks, onRecheck, busy }: { checks: Check[]; onRecheck: () => void; busy: boolean }) {
  const bad = checks.find((c) => !c.ok);
  return (
    <main className="home" aria-label="Set up this laptop">
      <h1>Set up this laptop</h1>
      <ol className="list">
        {checks.map((c) => (
          <li key={c.id}>
            <span>{TITLE[c.id][0]}</span>
            <span className={c.ok ? "muted" : "err"}>{c.ok ? "ok" : c === bad ? "fix" : "next"}</span>
          </li>
        ))}
      </ol>
      <p className="muted">Studio checks these on first start and at every start after. It never installs or signs in for you; it shows the command.</p>
      {bad && (
        <section>
          <h2>{TITLE[bad.id][1]}</h2>
          {bad.found && <pre>{bad.found}</pre>}
          {bad.fix.map((f) => <p key={f}><code>{f}</code></p>)}
          <p className="muted">Then press Re-check.</p>
        </section>
      )}
      <p><button type="button" onClick={onRecheck} disabled={busy}>Re-check</button></p>
    </main>
  );
}

function Row({ c, me, onOpen, onRelink, onSync, onPin, onPeople, busy, syncing }: { c: CanvasRow; me: string; onOpen: (c: CanvasRow) => void; onRelink: (c: CanvasRow) => void; onSync: (c: CanvasRow) => void; onPin: (c: CanvasRow) => void; onPeople: (c: CanvasRow) => void; busy: boolean; syncing: boolean }) {
  const href = `/?${new URLSearchParams({ artifact: c.folder })}`;
  return (
    <li>
      <div>
        <div>
          {c.repo ? c.repo.replace("/", " / ") : c.name} <span className="muted">{c.private ? "Private" : "Public"}</span>
          {!c.local && <span className="muted"> · not on this machine</span>}
          {c.pinned && <span className="muted"> · pinned</span>}
          {c.remoteMissing && <b className="err"> · remote missing</b>}
          {c.noOrigin && <b className="err"> · no GitHub repo</b>}
          {c.push === "queued" && <span className="muted"> · queued ({c.ahead})</span>}
          {c.push === "rejected" && <b className="err"> · rejected ({c.ahead})</b>}
          {!c.push && c.ahead > 0 && <span className="muted"> · ahead {c.ahead}</span>}
          {c.behind > 0 && !c.diverged && <span className="muted"> · behind {c.behind}</span>}
          {c.diverged && <b className="err"> · Diverged (ahead {c.ahead}, behind {c.behind})</b>}
          {c.openComments > 0 && <span className="muted"> · {c.openComments} open comment{c.openComments === 1 ? "" : "s"}</span>}
        </div>
        {c.sync && <div className={c.sync.result === "conflict" || c.sync.result === "failed" ? "err" : "muted"} role="status">{c.sync.message}</div>}
        {c.mine && c.repo && <button type="button" onClick={() => onPeople(c)}>People</button>}
        <div className="muted">{c.newestTag.replace(/^.*\//, "")} {c.lastCommit ? ago(c.lastCommit) : ""}{c.mine || !me ? "" : ""}</div>
      </div>
      {c.remoteMissing || c.noOrigin ? (
        <button type="button" onClick={() => onRelink(c)}>Re-link</button>
      ) : c.local ? (
        <span>
          {c.behind > 0 && <button type="button" disabled={syncing} onClick={() => onSync(c)}>{syncing ? "Syncing…" : "Sync"}</button>}{" "}
          <button type="button" aria-pressed={c.pinned} title="A pinned canvas is never removed from this laptop to save space" onClick={() => onPin(c)}>{c.pinned ? "Unpin" : "Pin"}</button>{" "}
          <a className="btn" href={href}>Open</a>
        </span>
      ) : (
        <span>
          <button type="button" aria-pressed={c.pinned} title="A pinned canvas is never removed from this laptop to save space" onClick={() => onPin(c)}>{c.pinned ? "Unpin" : "Pin"}</button>{" "}
          <button type="button" disabled={busy} onClick={() => onOpen(c)}>{busy ? "Cloning…" : "Open"}</button>
        </span>
      )}
    </li>
  );
}

/** Apps published into your canvases (#100): each opens on its own origin in a new tab. Nothing shows when there are none. */
export function Apps() {
  const [apps, setApps] = useState<AppRow[]>([]);
  useEffect(() => void json<{ apps: AppRow[] }>("/api/apps").then((r) => setApps(r.apps), () => {}), []);
  if (!apps.length) return null;
  return (
    <section aria-label="Apps">
      <h2>Apps</h2>
      <ul className="list">
        {apps.map((a) => (
          <li key={a.canvas + a.id}>
            <div>
              <div><span aria-hidden="true">{a.icon || "▣"}</span> {a.title}</div>
              <div className="muted">{a.canvas}</div>
            </div>
            <a className="btn" href={a.url} target="_blank" rel="noreferrer">Open</a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Space({ onDone, onError }: { onDone: () => void; onError: (m: string) => void }) {
  const [s, setS] = useState<{ days: number; capMb: number }>();
  const [note, setNote] = useState("");
  useEffect(() => void json<{ days: number; capMb: number }>("/api/settings/offload").then(setS, () => {}), []);
  if (!s) return null;
  const save = async () => {
    try {
      setS(await json("/api/settings/offload", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(s) }));
      setNote("Saved.");
    } catch (e) {
      onError((e as Error).message);
    }
  };
  const free = async () => {
    try {
      const { offloaded } = await post<{ offloaded: string[] }>("/api/canvases/offload", {});
      setNote(offloaded.length ? `Removed from this laptop: ${offloaded.join(", ")}. GitHub still has them.` : "Nothing to remove: every canvas is recent, pinned, or has work GitHub does not have yet.");
      onDone();
    } catch (e) {
      onError((e as Error).message);
    }
  };
  return (
    <details>
      <summary>Space on this laptop</summary>
      <p className="muted">A canvas you have not opened for a while is removed from this laptop, only when it is clean and fully on GitHub. Opening it clones it again. Pinned canvases stay.</p>
      <p>
        <label>Remove after <input type="number" min={1} max={3650} value={s.days} onChange={(e) => setS({ ...s, days: Number(e.target.value) })} /> days unopened</label>{" "}
        <label>Keep at most <input type="number" min={0.1} step={0.1} value={s.capMb / 1024} onChange={(e) => setS({ ...s, capMb: Math.max(1, Math.round(Number(e.target.value) * 1024)) })} /> GB</label>{" "}
        <button type="button" onClick={() => void save()}>Save</button> <button type="button" onClick={() => void free()}>Free up space now</button>
      </p>
      {note && <p className="muted" role="status">{note}</p>}
    </details>
  );
}

export function MyCanvases() {
  const [data, setData] = useState<CanvasesResponse>();
  const [checks, setChecks] = useState<Check[]>();
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"mine" | "shared">("mine");
  const [q, setQ] = useState("");
  const [opening, setOpening] = useState("");
  const [relink, setRelink] = useState<CanvasRow>();
  const [target, setTarget] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState("");
  const [peopleOf, setPeopleOf] = useState("");

  const load = useCallback(async (fresh = false) => {
    try {
      const cs = await json<Check[]>("/api/checks");
      setChecks(cs);
      if (cs.some((c) => !c.ok)) return;
      setData(await json<CanvasesResponse>(`/api/canvases${fresh ? "?fresh=1" : ""}`));
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  if (checks?.some((c) => !c.ok)) return <Checks checks={checks} busy={busy} onRecheck={() => { setBusy(true); void load(true).finally(() => setBusy(false)); }} />;

  const open = async (c: CanvasRow) => {
    setOpening(c.repo);
    setErr("");
    try {
      const { folder } = await post<{ folder: string }>("/api/canvases/open", { repo: c.repo });
      location.href = `/?${new URLSearchParams({ artifact: folder })}`;
    } catch (e) {
      setErr((e as Error).message);
      setOpening("");
    }
  };
  const sync = async (c: CanvasRow) => {
    setSyncing(c.folder);
    setErr("");
    try {
      const out = await post<{ result: string }>(`/api/canvases/${encodeURIComponent(c.folder)}/sync`, {});
      if (out.result === "detached") setErr(`${c.folder} is not on a branch (detached HEAD), so there is nothing to sync. Check out its branch first.`);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    }
    setSyncing("");
  };
  const pin = async (c: CanvasRow) => {
    setErr("");
    try {
      await post(`/api/canvases/${encodeURIComponent(c.folder)}/pin`, { pinned: !c.pinned });
      await load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const create = async () => {
    setBusy(true);
    setErr("");
    try {
      const { folder } = await post<{ folder: string }>("/api/canvases", { name });
      location.href = `/?${new URLSearchParams({ artifact: folder })}`;
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const link = async (create: boolean) => {
    if (!relink) return;
    setBusy(true);
    setErr("");
    try {
      await post(`/api/canvases/${encodeURIComponent(relink.folder)}/relink`, create ? { create: true } : { repo: target });
      setRelink(undefined);
      await load(true);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };

  const rows = (data?.canvases ?? []).filter((c) => (tab === "mine" ? c.mine : !c.mine) && (c.repo || c.name).toLowerCase().includes(q.toLowerCase()));
  const mine = data?.canvases.filter((c) => c.mine).length ?? 0;
  const shared = (data?.canvases.length ?? 0) - mine;
  const first = data && data.canvases.length > 0 && data.canvases.every((c) => !c.local);

  return (
    <main className="home" aria-label="My canvases">
      <header className="row">
        <h1>My canvases</h1>
        {data?.me && <span className="muted">github.com/{data.me}</span>}
        <button type="button" onClick={() => setCreating(true)}>New canvas</button>
      </header>
      {err && <p className="err" role="alert">{err}</p>}
      {data?.attention.map((m) => <p key={m} className="err" role="alert">Needs attention: {m}</p>)}
      {data?.offline && <p className="muted">Offline. Canvases on this laptop open from their copy; the others need a network.</p>}
      {creating && (
        <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <h2>New canvas</h2>
          <p><input aria-label="Canvas name" placeholder="my-project" value={name} onChange={(e) => setName(e.target.value)} pattern="[a-z0-9][a-z0-9-]*" required /></p>
          <p className="muted">Creates a private GitHub repo called {data?.me}/{name || "<name>"}-canvas with the topic studio-canvas, and a folder in your hub.</p>
          <button type="submit" disabled={busy}>Create canvas and repo</button> <button type="button" onClick={() => setCreating(false)}>Cancel</button>
        </form>
      )}
      {relink && (
        <section>
          <h2>Remote missing: {relink.folder}</h2>
          <p>{relink.repo ? `GitHub has no repo ${relink.repo}.` : `${relink.folder} has no GitHub repo.`} The local copy and its history are safe. Nothing can be saved to GitHub until you choose.</p>
          <p><label>Link to another repo <input value={target} onChange={(e) => setTarget(e.target.value)} placeholder={`${data?.me}/${relink.folder}-canvas`} /></label></p>
          <button type="button" disabled={busy || !target} onClick={() => void link(false)}>Link this repo</button> <button type="button" disabled={busy} onClick={() => void link(true)}>Create it again and push</button> <button type="button" onClick={() => setRelink(undefined)}>Cancel</button>
        </section>
      )}
      {!data && !err && <p className="muted">Loading…</p>}
      {first && !creating && (
        <section>
          <h2>Your hub is empty on this laptop</h2>
          <p>Signed in with the gh login already on this machine as {data.me}. GitHub holds {data.canvases.length} canvas{data.canvases.length === 1 ? "" : "es"}; nothing is copied until you open one. Opening one clones it with <code>git clone --filter=blob:none</code>: history now, file contents when needed.</p>
        </section>
      )}
      {data && (
        <>
          <p>
            <button type="button" aria-pressed={tab === "mine"} onClick={() => setTab("mine")}>Mine {mine}</button>{" "}
            <button type="button" aria-pressed={tab === "shared"} onClick={() => setTab("shared")}>Shared with you {shared}</button>{" "}
            <input type="search" aria-label="Find a canvas" placeholder="Find a canvas…" value={q} onChange={(e) => setQ(e.target.value)} />
          </p>
          <Invitations onAccepted={() => void load(true)} onError={setErr} />
          {peopleOf && <People repo={peopleOf} onClose={() => setPeopleOf("")} />}
          <Apps />
          <Space onDone={() => void load()} onError={setErr} />
          {rows.length === 0 ? <p className="muted">No canvases here.</p> : (
            <ul className="list">{rows.map((c) => <Row key={c.folder + c.repo} c={c} me={data.me} busy={opening === c.repo} syncing={syncing === c.folder} onSync={sync} onPin={pin} onPeople={(x) => setPeopleOf(x.repo)} onOpen={open} onRelink={(x) => { setRelink(x); setTarget(""); document.querySelector(".home")?.scrollTo({ top: 0 }); }} />)}</ul>
          )}
        </>
      )}
    </main>
  );
}
