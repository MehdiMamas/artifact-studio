// Play: the page with a panel of its edge cases. A button installs that scenario's mocks, remounts the page and replays its steps.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { plays } from "./generated/plays";
import { installMocks } from "./mock";
import { replay } from "./replay";

const current = plays.find((p) => p.page === new URLSearchParams(location.search).get("page")) ?? plays[0]!;

function Play() {
  const [id, setId] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  const stage = useRef<HTMLDivElement>(null);
  const off = useRef<(() => void) | undefined>(undefined);
  const cur = current.scenarios.find((s) => s.id === id);

  // The mocks go in before the page mounts (its first fetch runs on mount); the steps replay after.
  const pick = (sid: string) => { off.current?.(); off.current = installMocks(current.scenarios.find((s) => s.id === sid)!.mock); setId(sid); setRun((n) => n + 1); };
  useEffect(() => {
    if (!cur) return;
    const ctl = new AbortController(); // a newer click cancels the steps still waiting from the last one
    void replay(stage.current!, cur.steps, ctl.signal).catch((e) => !ctl.signal.aborted && console.error(e));
    return () => ctl.abort();
  }, [cur, run]);

  return (
    <div style={{ display: "flex", gap: 24, fontFamily: "system-ui", flexWrap: "wrap" }}>
      <aside aria-label="Edge cases" style={{ padding: 16, minWidth: 220 }}>
        <nav aria-label="Pages" style={{ marginBottom: 12, fontSize: 13 }}>
          {plays.map((p) => <a key={p.page} href={`?page=${p.page}`} style={{ marginRight: 8, fontWeight: p === current ? 700 : 400 }}>{p.title}</a>)}
        </nav>
        <h2 style={{ fontSize: 14 }}>Edge cases</h2>
        {current.scenarios.map((s) => (
          <button key={s.id} data-testid={`scn-${s.id}`} aria-pressed={s.id === id} onClick={() => pick(s.id)}
            style={{ display: "block", width: "100%", margin: "4px 0", padding: 8, textAlign: "left", fontWeight: s.id === id ? 700 : 400 }}>
            {s.label}
          </button>
        ))}
        <p style={{ fontSize: 12, color: "#555" }}>{cur?.trigger ?? "Pick an edge case."}</p>
      </aside>
      <div ref={stage} data-testid="stage" style={{ flex: 1, minWidth: 280 }}>{cur && <current.Component key={`${cur.id}-${run}`} />}</div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Play />);
