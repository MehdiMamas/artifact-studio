import { useEffect, useRef, useState } from "react";

type Todo = { id: number; title?: string; done: boolean };
type State =
  | { k: "loading"; slow: boolean }
  | { k: "error"; msg: string }
  | { k: "ready"; items: Todo[]; total: number };

export type AutoAction = "load" | "add-blank" | "add-title";

export function App({ autoAction = "load" }: { autoAction?: AutoAction }) {
  const [st, setSt] = useState<State>({ k: "loading", slow: false });
  const [title, setTitle] = useState("");
  const [formErr, setFormErr] = useState("");
  const [n, setN] = useState(0); // bump to reload
  const ran = useRef(false);

  useEffect(() => {
    setSt({ k: "loading", slow: false });
    const slow = setTimeout(() => setSt((s) => (s.k === "loading" ? { k: "loading", slow: true } : s)), 1000);
    fetch("/api/todos")
      .then(async (r) => {
        if (!r.ok) throw new Error("http");
        const d = await r.json();
        setSt({ k: "ready", items: d.items, total: d.total });
      })
      .catch((e) => setSt({ k: "error", msg: e instanceof TypeError ? "You are offline." : "Could not load your todos." }))
      .finally(() => clearTimeout(slow));
    return () => clearTimeout(slow);
  }, [n]);

  async function add(t: string) {
    setFormErr("");
    const r = await fetch("/api/todos", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: t }) }).catch(() => null);
    if (!r) return setFormErr("Could not save: you are offline.");
    const d = await r.json().catch(() => ({}));
    if (r.status === 422) return setFormErr(d.error ?? "Invalid input");
    if (!r.ok) return setFormErr("Could not save. Try again.");
    setSt((s) => (s.k === "ready" ? { ...s, items: [...s.items, d], total: s.total + 1 } : s));
    setTitle("");
  }

  // The scenario's "when" step runs here, so a story, Play and a test all do the same thing.
  useEffect(() => {
    if (st.k !== "ready" || ran.current) return;
    ran.current = true;
    if (autoAction === "add-blank") void add("");
    if (autoAction === "add-title") void add("Walk the dog");
  }, [st.k]);

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 420, margin: "0 auto", padding: 16 }}>
      <h1 style={{ fontSize: 20 }}>Todos</h1>
      <form onSubmit={(e) => { e.preventDefault(); void add(title); }} style={{ display: "flex", gap: 8 }}>
        <input aria-label="New todo" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs doing?" style={{ flex: 1, padding: 8 }} />
        <button type="submit">Add</button>
      </form>
      {formErr && <p role="alert" style={{ color: "#b00020" }}>{formErr}</p>}
      {st.k === "loading" && <p role="status">Loading…{st.slow && " Still loading, hang on."}</p>}
      {st.k === "error" && (
        <p role="alert" style={{ color: "#b00020" }}>{st.msg} <button onClick={() => setN(n + 1)}>Retry</button></p>
      )}
      {st.k === "ready" && st.items.length === 0 && <p>Nothing to do yet. Add your first todo above.</p>}
      {st.k === "ready" && st.items.length > 0 && (
        <>
          <ul>{st.items.map((t) => <li key={t.id} style={{ textDecoration: t.done ? "line-through" : "none" }}>{t.title ?? "(untitled)"}</li>)}</ul>
          {st.total > st.items.length && <p style={{ color: "#666" }}>Showing {st.items.length} of {st.total}</p>}
        </>
      )}
    </main>
  );
}
