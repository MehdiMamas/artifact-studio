// Animation player for a frame that declares data-anim-times: the stored images per time (scrub), and the real animation in a script-less sandboxed iframe (Play).
import { useEffect, useRef, useState } from "react";
import type { FrameRow } from "../server/types.ts";
import { imgUrl } from "./api.ts";

const times = (v: Record<string, string>) => Object.keys(v).filter((k) => /^t=\d+$/.test(k));

/** `live`: the working tree is shown, so its files are what Play runs (a commit view would run the wrong ones). */
export function AnimPlayer({ repoId, artifact, page, frame, live }: { repoId: number; artifact: string; page: string; frame: FrameRow; live: boolean }) {
  const v = frame.render.variants;
  const ts = v ? times(v) : [];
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
  if (!v || !ts.length) return null;
  const key = reduce ? "motion=reduce" : ts[Math.min(i, ts.length - 1)]!;
  const scale = w ? w / frame.w : 1;
  const src = `/local/a/${encodeURIComponent(artifact)}/live/${["pages", page, ...frame.src.split("/")].map(encodeURIComponent).join("/")}`;
  return (
    <div className="anim" aria-label="Animation">
      <div className="anim-stage" ref={box} style={{ aspectRatio: `${frame.w} / ${frame.h}` }}>
        {play ? (
          // sandbox="": no scripts, no same-origin; the route adds the same CSP the renderer uses.
          <iframe title="Live animation" sandbox="" src={src} width={frame.w} height={frame.h} style={{ transform: `scale(${scale})`, transformOrigin: "0 0" }} />
        ) : (
          <img src={imgUrl(repoId, v[key]!, "1x")} alt={`${frame.title} at ${key}`} />
        )}
      </div>
      <div className="anim-bar">
        {live && <button className="btn" aria-pressed={play} onClick={() => setPlay(!play)}>{play ? "Pause" : "Play"}</button>}
        <input type="range" aria-label="Time" min={0} max={ts.length - 1} step={1} value={Math.min(i, ts.length - 1)} disabled={play || reduce} onChange={(e) => setI(Number(e.target.value))} />
        <span className="mono small">{reduce ? "reduced motion" : `${key.slice(2)} ms`}</span>
      </div>
      {v["motion=reduce"] && <label className="small"><input type="checkbox" checked={reduce} disabled={play} onChange={(e) => setReduce(e.target.checked)} /> Reduced motion</label>}
    </div>
  );
}
