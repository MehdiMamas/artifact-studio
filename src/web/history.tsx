// History (issue #4): the commit timeline of one artifact and the branch list, shared by the viewer panel and compare mode.
import { useEffect, useState } from "react";
import type { BranchesResponse, CommitsResponse } from "../server/types.ts";
import { json, type api } from "./api.ts";
import { tagLabel } from "./topics.tsx";

export type Client = ReturnType<typeof api>;
type Row = CommitsResponse["commits"][number];

const day = (d: string) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]!.toUpperCase()).slice(0, 2).join("");

function line(c: Row): string {
  if (c.tagOnly) return "Does not touch this canvas.";
  if (c.kind === "invalid") return "! invalid manifest";
  if (c.kind === "merge") return `merge · ${c.parents.length} parents`;
  if (c.kind === "first") return `first version · ${c.frames} added`;
  return `${day(c.date)} · ${initials(c.author)} · ${c.changed === null ? "not compared yet" : `${c.changed} frames changed`}`;
}

/** The commits of the artifact on one branch, newest first; each row compares with its first parent. */
export function Timeline({ client, artifact, viewing, onCompare, onBranches }: { client: Client; artifact: string; viewing?: string; onCompare: (a: string, b: string) => void; onBranches?: () => void }) {
  const [branches, setBranches] = useState<BranchesResponse>();
  const [ref, setRef] = useState<string>();
  const [all, setAll] = useState(false);
  const [data, setData] = useState<CommitsResponse>();
  const [error, setError] = useState<string>();
  // One request for the verdicts already given (nothing is rendered for it); a commit with no review shows no chip.
  const [verdicts, setVerdicts] = useState(new Map<string, string>());
  useEffect(() => {
    json<{ reviews: { sha: string; verdict: string }[] }>(`${client.A(artifact)}/reviews.json`).then((r) => setVerdicts(new Map(r.reviews.map((x) => [x.sha, x.verdict]))), () => {});
  }, [client, artifact]);
  useEffect(() => {
    client.branches(artifact).then((b) => {
      setBranches(b);
      setRef((r) => r ?? b.current ?? b.branches[0]?.name);
    }).catch((e: Error) => setError(e.message));
  }, [client, artifact]);
  useEffect(() => {
    if (!ref || !branches) return;
    let alive = true;
    setData(undefined);
    setError(undefined);
    // The sha, not the name: a git branch name may hold characters the server's ref check refuses.
    const sha = branches.branches.find((b) => b.name === ref)?.sha ?? ref;
    client.commits(artifact, { ref: sha, all }).then((d) => alive && setData(d)).catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [client, artifact, branches, ref, all]);

  return (
    <div className="hist">
      <div className="hbar">
        {branches && ref && (
          <select className="pick" aria-label="Branch" value={ref} onChange={(e) => setRef(e.target.value)}>
            {branches.branches.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
          </select>
        )}
        {onBranches && <button className="btn" onClick={onBranches}>All branches</button>}
      </div>
      <p className="muted small">Commits of this canvas. A tag chip shows where a topic starts or ends. A commit that only carries a tag is listed grey.</p>
      <label className="small"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> All commits (not only the first-parent line)</label>
      {error && <p className="small" role="alert">{error}</p>}
      {!data && !error && <p className="muted small" role="status">Loading history…</p>}
      {data?.commits.length === 0 && <p className="muted small">No commit on this branch touches the artifact.</p>}
      {data?.commits.map((c) => (
        <div key={c.sha} className={`hrow${c.side ? " off" : ""}${c.tagOnly ? " tagonly" : ""}`}>
          <div className="hhead">
            <span className="mono">{c.short}</span>
            <span className="trunc">{c.subject}</span>
            {c.tags?.map((t) => <span key={t} className="chip tg" title={t}>{tagLabel(t)}</span>)}
            {c.tagOnly && <span className="chip">tag only</span>}
            {c.sha === viewing && <span className="chip">viewing</span>}
            {verdicts.has(c.sha) && <span className={`chip ${verdicts.get(c.sha) === "approved" ? "busy" : "err"}`}>{verdicts.get(c.sha) === "approved" ? "✓ Approved" : "Changes requested"}</span>}
          </div>
          <div className={`small ${c.kind === "invalid" ? "bad" : "muted"}`}>{line(c)}</div>
          {c.tagOnly ? null : c.parents[0] ? <button className="lnk" onClick={() => onCompare(c.parents[0]!, c.sha)}>Compare with previous</button> : <span className="muted small">No previous commit</span>}
        </div>
      ))}
    </div>
  );
}

/** Every local branch with how far it is from the checked-out one; picking one compares it with that branch. */
export function Branches({ client, artifact, onCompare, onBack }: { client: Client; artifact: string; onCompare: (a: string, b: string) => void; onBack: () => void }) {
  const [data, setData] = useState<BranchesResponse>();
  const [error, setError] = useState<string>();
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<string>();
  useEffect(() => {
    client.branches(artifact).then(setData).catch((e: Error) => setError(e.message));
  }, [client, artifact]);
  const base = data?.current ?? data?.branches[0]?.name;
  const shown = data?.branches.filter((b) => b.name.toLowerCase().includes(q.toLowerCase())) ?? [];
  return (
    <div className="hist">
      <div className="hbar"><button className="btn" onClick={onBack}>Back to history</button></div>
      <input className="inp" aria-label="Filter branches" placeholder="Filter branches" value={q} onChange={(e) => setQ(e.target.value)} />
      {error && <p className="small" role="alert">{error}</p>}
      {!data && !error && <p className="muted small" role="status">Loading branches…</p>}
      {shown.map((b) => (
        <button key={b.name} className={`li${b.name === pick ? " on" : ""}`} aria-pressed={b.name === pick} onClick={() => setPick(b.name)}>
          <span className="trunc">{b.name}</span>
          <em>{!b.hasArtifact ? "no artifact" : b.name === base ? "checked out" : `${b.ahead} ahead, ${b.behind} behind ${base}`}</em>
        </button>
      ))}
      {data && !shown.length && <p className="muted small">No branch matches.</p>}
      {base && pick && pick !== base && <button className="btn p" style={{ marginTop: 12 }} disabled={!data?.branches.find((b) => b.name === pick)?.hasArtifact} onClick={() => onCompare(data!.branches.find((b) => b.name === base)!.sha, data!.branches.find((b) => b.name === pick)!.sha)}>Compare {pick} with {base}</button>}
    </div>
  );
}
