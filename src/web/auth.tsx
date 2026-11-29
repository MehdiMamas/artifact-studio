import { type ReactNode, useCallback, useEffect, useState } from "react";
import { json, setCsrf } from "./api.ts";
import type { Local } from "./api.ts";

interface Me {
  login: string;
  name: string | null;
  avatarInitials: string;
  csrf: string;
  installUrl: string;
}
interface Project {
  id: number;
  owner: string;
  name: string;
  private: boolean;
  state: string;
}
interface Install {
  id: number;
  account: string;
  repos: { fullName: string; private: boolean; added: boolean }[];
}
type State = "loading" | "in" | "out" | "local" | "error";

const WORDS: Record<string, string> = { cloning: "Copying from GitHub…", ready: "Ready", disconnected: "Disconnected" };

// Server mode only: /api/me answers 200 (signed in), 401 (sign in), 404 (local mode, no gate).
export function AuthGate({ children }: { children: (repo?: Local) => ReactNode }) {
  const [state, setState] = useState<State>("loading");
  const [me, setMe] = useState<Me>();
  const denied = new URLSearchParams(location.search).get("auth");
  useEffect(() => {
    fetch("/api/me", { credentials: "same-origin" })
      .then(async (r) => {
        if (r.status === 404) return setState("local");
        if (r.status === 401) return setState("out");
        if (!r.ok) return setState("error");
        const m = (await r.json()) as Me;
        setCsrf(m.csrf);
        setMe(m);
        setState("in");
      })
      .catch(() => setState("error"));
  }, []);
  if (state === "local") return <>{children()}</>;
  if (state === "in" && me) return <Home me={me}>{children}</Home>;
  return (
    <main className="home">
      <h1>Artifact Studio</h1>
      {state === "loading" ? (
        <p className="muted">Loading…</p>
      ) : state === "error" ? (
        <p role="alert">Cannot reach the server. Reload to try again.</p>
      ) : (
        <>
          <p>Sign in with GitHub to open the repositories you can read.</p>
          {denied && <p role="alert" className="err">{denied === "unavailable" ? "GitHub is not answering. Try again in a minute." : "GitHub did not accept the sign-in."}</p>}
          <a className="btn" href="/auth/github/start">Sign in with GitHub</a>
        </>
      )}
    </main>
  );
}

/** After sign-in: the project at /p/:owner/:repo opens in the viewer; any other address shows the chooser. */
function Home({ me, children }: { me: Me; children: (repo?: Local) => ReactNode }) {
  const [projects, setProjects] = useState<Project[]>();
  const [installs, setInstalls] = useState<Install[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const [p, i] = await Promise.all([json<{ repos: Project[] }>("/api/repos"), json<Install[]>("/api/installations")]);
      setProjects(p.repos);
      setInstalls(i);
      setError("");
    } catch (e) {
      if ((e as { status?: number }).status === 401) return location.assign("/");
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);
  const cloning = projects?.some((p) => p.state === "cloning");
  useEffect(() => {
    if (!cloning) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [cloning, load]);

  const m = /^\/p\/([^/]+)\/([^/]+)\/?$/.exec(location.pathname);
  const open = m && projects?.find((p) => p.owner === decodeURIComponent(m[1]!) && p.name === decodeURIComponent(m[2]!));
  if (open?.state === "ready") return <>{children({ owner: open.owner, repo: open.name, repoId: open.id })}</>;

  const add = async (fullName: string) => {
    setBusy(true);
    try {
      await json("/api/repos", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fullNames: [fullName] }) });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const signOut = async () => {
    await json("/auth/signout", { method: "POST" }).catch(() => undefined);
    location.assign("/");
  };
  const addable = (installs ?? []).flatMap((i) => i.repos.filter((r) => !r.added));

  return (
    <main className="home">
      <header className="row">
        <h1>Choose repositories</h1>
        <span className="muted">{me.login}</span>
        <button type="button" onClick={signOut}>Sign out</button>
      </header>
      {error && <p role="alert" className="err">{error}</p>}
      {m && projects && !open && <p role="alert" className="err">No project {decodeURIComponent(m[1]!)}/{decodeURIComponent(m[2]!)} was found. It may not exist, or you may not be able to read it; add it below if you can.</p>}
      {open && <p role="status">{open.owner}/{open.name}: {WORDS[open.state] ?? open.state}</p>}
      {!projects || !installs ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {projects.length > 0 && (
            <section>
              <h2>Your projects</h2>
              <ul className="list">
                {projects.map((p) => (
                  <li key={p.id}>
                    {p.state === "ready" ? <a href={`/p/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.name)}`}>{p.owner}/{p.name}</a> : <span>{p.owner}/{p.name}</span>}
                    <span className="muted">{WORDS[p.state] ?? p.state}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {installs.length === 0 ? (
            <section>
              <h2>Install the App</h2>
              <p>Artifact Studio reads a repository only through its GitHub App. Install it, choose repositories, then return here.</p>
              <a className="btn" href={me.installUrl}>Install the App on GitHub</a>
            </section>
          ) : addable.length === 0 && projects.length === 0 ? (
            <section>
              <h2>No repository is shared with the App</h2>
              <p>The GitHub App is installed but no repository is shared with it. Choose repositories on GitHub, then return here.</p>
              <a className="btn" href={me.installUrl}>Choose repositories on GitHub</a>
            </section>
          ) : (
            addable.length > 0 && (
              <section>
                <h2>Add a repository</h2>
                <ul className="list">
                  {addable.map((r) => (
                    <li key={r.fullName}>
                      <span>{r.fullName}</span>
                      <span className="muted">{r.private ? "private" : "public"}</span>
                      <button type="button" disabled={busy} onClick={() => add(r.fullName)}>Add</button>
                    </li>
                  ))}
                </ul>
              </section>
            )
          )}
        </>
      )}
    </main>
  );
}
