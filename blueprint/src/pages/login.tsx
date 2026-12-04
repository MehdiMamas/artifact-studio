import { useState } from "react";

type State = { k: "idle" } | { k: "busy" } | { k: "done"; name: string } | { k: "error"; msg: string };

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [st, setSt] = useState<State>({ k: "idle" });

  async function submit() {
    if (!email || !password) return setSt({ k: "error", msg: "Enter your email and password." });
    setSt({ k: "busy" });
    const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) }).catch(() => null);
    if (!r) return setSt({ k: "error", msg: "You are offline." });
    if (r.status === 429) return setSt({ k: "error", msg: "Too many attempts. Wait a minute and try again." });
    if (!r.ok) return setSt({ k: "error", msg: "Wrong email or password." });
    const d = await r.json().catch(() => ({}));
    setSt({ k: "done", name: d.name ?? "there" });
  }

  if (st.k === "done") return <main style={box}><h1 style={{ fontSize: 20 }}>Welcome back, {st.name}</h1></main>;
  return (
    <main style={box}>
      <h1 style={{ fontSize: 20 }}>Sign in</h1>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} style={{ display: "grid", gap: 8 }}>
        <input aria-label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} style={{ padding: 8 }} />
        <input aria-label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} style={{ padding: 8 }} />
        <button type="submit" disabled={st.k === "busy"}>{st.k === "busy" ? "Signing in…" : "Sign in"}</button>
      </form>
      {st.k === "error" && <p role="alert" style={{ color: "#b00020" }}>{st.msg}</p>}
    </main>
  );
}

const box = { fontFamily: "system-ui", maxWidth: 420, margin: "0 auto", padding: 16 } as const;
