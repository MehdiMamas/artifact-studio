// Play: the real app on MSW, with an edge-case panel. Buttons switch the active scenario.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { setupWorker } from "msw/browser";
import { App } from "./App";
import { handlersFor, scenarios, type Scenario } from "./scenarios";

const worker = setupWorker();
const first = scenarios.find((s) => s.id === new URLSearchParams(location.search).get("scenario")) ?? scenarios[0]!;

function Play() {
  const [cur, setCur] = useState<Scenario>(first);
  const [run, setRun] = useState(0);
  const pick = (s: Scenario) => { worker.resetHandlers(...handlersFor(s)); setCur(s); setRun(run + 1); };
  return (
    <div style={{ display: "flex", gap: 24, fontFamily: "system-ui", flexWrap: "wrap" }}>
      <aside aria-label="Edge cases" style={{ padding: 16, minWidth: 220 }}>
        <h2 style={{ fontSize: 14 }}>Edge cases</h2>
        {scenarios.map((s) => (
          <button key={s.id} data-testid={`scn-${s.id}`} aria-pressed={s.id === cur.id} onClick={() => pick(s)}
            style={{ display: "block", width: "100%", margin: "4px 0", padding: 8, textAlign: "left", fontWeight: s.id === cur.id ? 700 : 400 }}>
            {s.label}
          </button>
        ))}
        <p style={{ fontSize: 12, color: "#555" }}>{cur.trigger}</p>
      </aside>
      <div style={{ flex: 1, minWidth: 280 }}><App key={`${cur.id}-${run}`} autoAction={cur.action} /></div>
    </div>
  );
}

await worker.start({ onUnhandledRequest: "bypass", serviceWorker: { url: "./mockServiceWorker.js" } });
worker.use(...handlersFor(first));
createRoot(document.getElementById("root")!).render(<StrictMode><Play /></StrictMode>);
