// Player for a frame that declares data-anim-times or data-states: the stored images per time (scrub) and per state, and the real animation in a script-less sandboxed iframe (Play).
import { useEffect, useRef, useState } from "react";
import type { FrameRow } from "../server/types.ts";
import { getLocal, imgUrl } from "./api.ts";

/** The frames origin listens on 127.0.0.1 only, so a viewer on another name (a tailnet https URL) cannot reach it. */
export const isLoopback = (host: string) => ["127.0.0.1", "localhost", "[::1]"].includes(host);

/** The sandbox of a script frame: scripts run, and with no allow-same-origin the frame has an opaque origin (no viewer cookies, storage or /api). */
export function ScriptSandbox({ src, frame, scale }: { src: string; frame: FrameRow; scale: number }) {
  return <iframe title="Live script frame" sandbox="allow-scripts" src={src} width={frame.w} height={frame.h} style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }} />;
}

/** A script frame (#92): the PNG stays the view; Play runs the real page from the frames origin in a sandbox without allow-same-origin. Only where the viewer can reach that origin: on loopback. */
export function ScriptPlayer({ artifact, page, frame, live, host = location.hostname }: { artifact: string; page: string; frame: FrameRow; live: boolean; host?: string }) {
  const [play, setPlay] = useState(false);
  const [at, setAt] = useState<{ port: number; token: string } | null>(null);
  const [w, setW] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!play || at) return;
    void getLocal().then((l) => l.framesPort && l.framesTokens?.[artifact] && setAt({ port: l.framesPort, token: l.framesTokens[artifact]! }), () => {});
  }, [play, at, artifact]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [play, at]);
  if (!live || !isLoopback(host)) return null; // a commit view, hosted, or a viewer that cannot reach the frames origin: the PNG is the view
  const src = at && `http://127.0.0.1:${at.port}/${at.token}/${encodeURIComponent(artifact)}/${["pages", page, ...frame.src.split("/")].map(encodeURIComponent).join("/")}`;
  return (
    <div className="anim" aria-label="Script frame">
      {play && src && (
        <div className="anim-stage" ref={box} style={{ aspectRatio: `${frame.w} / ${frame.h}` }}>
          <ScriptSandbox src={src} frame={frame} scale={w ? w / frame.w : 1} />
        </div>
      )}
      <div className="anim-bar">
        <button className="btn" aria-pressed={play} onClick={() => setPlay(!play)}>{play ? "Stop" : "Play"}</button>
        <span className="small muted">Runs this frame's scripts in a sandbox</span>
      </div>
    </div>
  );
}

const times = (v: Record<string, string>) => Object.keys(v).filter((k) => /^t=\d+$/.test(k));
const states = (v: Record<string, string>) => Object.keys(v).filter((k) => k.startsWith("state="));

/** `live`: the working tree is shown, so its files are what Play runs (a commit view would run the wrong ones). `noPlay`: the frame has the script Play, which wins. */
export function AnimPlayer({ repoId, artifact, page, frame, live, noPlay }: { repoId: number; artifact: string; page: string; frame: FrameRow; live: boolean; noPlay?: boolean }) {
  const v = frame.render.variants;
  const ts = v ? times(v) : [];
  const sts = v ? states(v) : [];
  const [st, setSt] = useState("");
  const [i, setI] = useState(0);
  const [reduce, setReduce] = useState(false);
  const [play, setPlay] = useState(false);
  const [w, setW] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ts.length]);
  if (!v || !(ts.length || sts.length)) return null;
  const key = v[st] ? st : reduce ? "motion=reduce" : ts[Math.min(i, ts.length - 1)] ?? "";
  const scale = w ? w / frame.w : 1;
  const src = `/local/a/${encodeURIComponent(artifact)}/live/${["pages", page, ...frame.src.split("/")].map(encodeURIComponent).join("/")}`;
  return (
    <div className="anim" aria-label="Animation">
      <div className="anim-stage" ref={box} style={{ aspectRatio: `${frame.w} / ${frame.h}` }}>
        {play ? (
          // sandbox="": no scripts, no same-origin; the route adds the same CSP the renderer uses.
          <iframe title="Live animation" sandbox="" src={src} width={frame.w} height={frame.h} style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }} />
        ) : (
          <img src={imgUrl(repoId, v[key] ?? frame.render.png!, "1x")} alt={`${frame.title} at ${key || "default"}`} />
        )}
      </div>
      <div className="anim-bar">
        {live && !noPlay && <button className="btn" aria-pressed={play} onClick={() => setPlay(!play)}>{play ? "Pause" : "Play"}</button>}
        {ts.length > 0 && <input type="range" aria-label="Time" min={0} max={ts.length - 1} step={1} value={Math.min(i, ts.length - 1)} disabled={play || reduce || !!v[st]} onChange={(e) => setI(Number(e.target.value))} />}
        <span className="mono small">{v[st] ? st.slice(6) : reduce ? "reduced motion" : ts.length ? `${key.slice(2)} ms` : "default"}</span>
      </div>
      {sts.length > 0 && (
        <label className="small">State <select aria-label="State" value={st} disabled={play} onChange={(e) => setSt(e.target.value)}>
          <option value="">{ts.length ? "Time (above)" : "Default"}</option>
          {sts.map((k) => <option key={k} value={k}>{k.slice(6)}</option>)}
        </select></label>
      )}
      {v["motion=reduce"] && <label className="small"><input type="checkbox" checked={reduce} disabled={play} onChange={(e) => setReduce(e.target.checked)} /> Reduced motion</label>}
    </div>
  );
}
