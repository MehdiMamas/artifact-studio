// Topics (issue #56): tagged runs of work. A topic is a start tag and an end tag; Compare opens one against the other.
import { useEffect, useState } from "react";
import type { Topic, TopicsResponse } from "../server/types.ts";
import type { api } from "./api.ts";

type Client = ReturnType<typeof api>;

const day = (d: string) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** The sides of the topic's newest pair, older first; an open topic compares with the newest commit. */
export function topicSides(t: Topic): [string, string] {
  const p = t.pairs[t.pairs.length - 1]!;
  return p.end ? (p.swapped ? [p.end.tag, p.start.tag] : [p.start.tag, p.end.tag]) : [p.start.tag, "HEAD"];
}

/** "artifact-studio/topic/change-view/start-2" -> "change-view · start"; any other name is shown whole. */
export const tagLabel = (name: string) => {
  const m = /\/topic\/([^/]+)\/(start|end)(?:-\d+)?$/.exec(name);
  return m ? `${m[1]} · ${m[2]}` : name;
};

const STATE = { done: ["done", "chip ok"], open: ["in progress", "chip busy"], check: ["check tags", "chip err"] } as const;

export function Topics({ client, artifact, onCompare, onHistory, ping }: { client: Client; artifact: string; ping?: number; onCompare: (a: string, b: string) => void; onHistory: () => void }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<TopicsResponse>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (ping) setOpen(true); // the not-found card asks for the list
  }, [ping]);
  useEffect(() => {
    if (!open) return;
    setError(undefined);
    client.topics(artifact).then(setData).catch((e: Error) => setError(e.message));
  }, [client, artifact, open]);

  return (
    <span className="popwrap">
      <button className={`btn${open ? " on" : ""}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>Topics</button>
      {open && (
        <div className="pop" role="dialog" aria-label="Topics">
          <h2>Topics</h2>
          <p className="muted small">Tagged runs of work on this project. Compare opens a topic start against its end.</p>
          {error && <p className="small" role="alert">{error}</p>}
          {!data && !error && <p className="muted small" role="status">Loading topics…</p>}
          {data?.topics.length === 0 && <p className="muted small">No topic tags yet. Tag a start and an end commit as {artifact}/topic/&lt;name&gt;/start and /end.</p>}
          {data?.topics.map((t) => {
            const [label, cls] = STATE[t.state];
            return (
              <div key={t.slug} className="trow">
                <div className="hhead">
                  <strong className="trunc">{t.slug}{t.reopened ? ` (${t.pairs.length})` : ""}</strong>
                  <span className={cls}>{label}</span>
                  {t.reopened && <span className="chip">reopened</span>}
                </div>
                <div className="small mono">
                  {t.pairs.map((p) => `${t.reopened ? `pair ${p.n}: ` : "start "}${p.start.short} → ${t.reopened ? "" : "end "}${p.end ? p.end.short : "no end yet"}`).join(" · ")}
                </div>
                <div className="small muted">
                  {t.commits} commits · {day(t.date)}
                  {t.sharesWith.length > 0 && ` · shares commits with ${t.sharesWith.join(", ")}`}
                </div>
                <div className="hbar">
                  <button className="btn" onClick={() => { setOpen(false); onHistory(); }}>History</button>
                  <button className="btn p" onClick={() => { setOpen(false); onCompare(...topicSides(t)); }}>{t.state === "check" ? "Compare (start and end swapped, as Swap does)" : "Compare"}</button>
                </div>
              </div>
            );
          })}
          <p className="small muted">A topic with no end tag shows <span className="mono">no end yet</span> and compares to the newest commit.</p>
        </div>
      )}
    </span>
  );
}
