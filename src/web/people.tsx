// People and invitations (#85): who may see or change a canvas, as GitHub collaborators; and the invitations waiting for you.
import { useCallback, useEffect, useState } from "react";
import type { Invitation, PeopleList, Role } from "../core/git/people.ts";
import { json } from "./api.ts";

const post = <T,>(url: string, body: unknown) => json<T>(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ROLE_HELP: Record<Role, string> = { viewer: "viewer: reads", commenter: "commenter: reads and comments", editor: "editor: reads, comments and pushes changes" };

export function People({ repo, onClose }: { repo: string; onClose: () => void }) {
  const [data, setData] = useState<PeopleList>();
  const list = data?.people;
  const [login, setLogin] = useState("");
  const [role, setRole] = useState<Role | undefined>();
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await json<PeopleList>(`/api/people?${new URLSearchParams({ repo })}`));
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [repo]);
  useEffect(() => void load(), [load]);
  const act = async (f: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setErr("");
    setNote("");
    try {
      await f();
      setNote(done);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  const chosen = role ?? data?.defaultRole ?? "commenter";
  // Lowering someone's role needs a yes: the server answers 409 and the person confirms.
  const invite = async (force: boolean): Promise<unknown> => {
    try {
      return await post("/api/people", { repo, login: login.trim(), role: chosen, force });
    } catch (e) {
      if ((e as { status?: number }).status === 409 && !force && window.confirm((e as Error).message)) return invite(true);
      throw e;
    }
  };
  return (
    <section aria-label={`People on ${repo}`}>
      <h2>People on {repo}</h2>
      {err && <p className="err" role="alert">{err}</p>}
      {note && <p className="muted" role="status">{note}</p>}
      {data?.invitesNote && <p className="muted" role="status">{data.invitesNote}</p>}
      <ul className="list">
        {list?.map((p) => (
          <li key={p.login + p.pending}>
            <span>{p.login} <span className="muted">· {p.role}{p.pending ? " · invited, not accepted yet" : ""}</span></span>
            {p.role !== "admin" && <button type="button" disabled={busy} onClick={() => void act(() => post("/api/people/remove", { repo, login: p.login }), `${p.login} ${p.pending ? "invitation cancelled" : "removed"}.`)}>{p.pending ? "Cancel invite" : "Remove"}</button>}
          </li>
        ))}
        {list?.length === 0 && <li className="muted">Only you.</li>}
      </ul>
      <form onSubmit={(e) => { e.preventDefault(); void act(async () => { await invite(false); setLogin(""); }, `GitHub sent an invitation to ${login.trim()}.`); }}>
        <input aria-label="GitHub login" placeholder="GitHub login" value={login} onChange={(e) => setLogin(e.target.value)} pattern="[A-Za-z0-9][A-Za-z0-9-]*" maxLength={39} required />{" "}
        <select aria-label="Role" value={chosen} onChange={(e) => setRole(e.target.value as Role)}>
          {(Object.keys(ROLE_HELP) as Role[]).map((r) => <option key={r} value={r}>{ROLE_HELP[r]}</option>)}
        </select>{" "}
        <button type="submit" disabled={busy}>Invite</button> <button type="button" onClick={onClose}>Close</button>
      </form>
      <p className="muted">GitHub emails the invitation. On a personal repository GitHub gives every collaborator write access, so only editor works there; viewer and commenter need an organisation repository.</p>
    </section>
  );
}

export function Invitations({ onAccepted, onError }: { onAccepted: () => void; onError: (m: string) => void }) {
  const [list, setList] = useState<Invitation[]>([]);
  const [busy, setBusy] = useState("");
  useEffect(() => void json<{ invitations: Invitation[] }>("/api/invitations").then((r) => setList(r.invitations), () => {}), []);
  if (!list.length) return null;
  const accept = async (i: Invitation) => {
    setBusy(i.repo);
    try {
      await post("/api/invitations/accept", { repo: i.repo });
      await post("/api/canvases/open", { repo: i.repo }); // the clone, so it is on this laptop when the list reloads
      setList((l) => l.filter((x) => x.id !== i.id));
      onAccepted();
    } catch (e) {
      onError((e as Error).message);
    }
    setBusy("");
  };
  return (
    <section aria-label="Pending invitations">
      <h2>Pending invitations {list.length}</h2>
      <ul className="list">
        {list.map((i) => (
          <li key={i.id}>
            <span>{i.repo} <span className="muted">· {i.role} · from {i.inviter}</span></span>
            <button type="button" disabled={busy === i.repo} onClick={() => void accept(i)}>{busy === i.repo ? "Accepting…" : "Accept"}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
