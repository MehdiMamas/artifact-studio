import { type ReactNode, useEffect, useState } from "react";

type State = "loading" | "in" | "out" | "local" | "error";

// Server mode only: /api/me answers 200 (signed in), 401 (sign in), 404 (local mode, no gate).
export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>("loading");
  const [login, setLogin] = useState("");
  useEffect(() => {
    fetch("/api/me", { credentials: "same-origin" })
      .then(async (r) => {
        if (r.status === 404) return setState("local");
        if (r.status === 401) return setState("out");
        if (!r.ok) return setState("error");
        setLogin(((await r.json()) as { login?: string }).login ?? "");
        setState("in");
      })
      .catch(() => setState("error"));
  }, []);
  if (state === "local" || state === "in") return <>{children}</>;
  const box = { maxWidth: 420, margin: "20vh auto 0", padding: "0 16px", fontFamily: "inherit" } as const;
  if (state === "loading") return <p style={box}>Loading…</p>;
  if (state === "error") return <p style={box}>Cannot reach the server. Reload to try again.</p>;
  return (
    <main style={box}>
      <h1 style={{ fontSize: 22 }}>Artifact Studio</h1>
      <p>Sign in with GitHub to open the repositories you can read.{login ? ` (${login})` : ""}</p>
      <a href="/auth/github/start" style={{ display: "inline-block", padding: "10px 16px", background: "#24292f", color: "#fff", borderRadius: 6, textDecoration: "none" }}>
        Sign in with GitHub
      </a>
    </main>
  );
}
