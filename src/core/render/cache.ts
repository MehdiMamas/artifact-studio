// Render cache: a frame whose render key (engine, size, source blob, dependency blobs) was rendered before is served from the renders row, never rendered again.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { realInside } from "../format/scan.ts";
import { now, tx } from "../db/db.ts";
import type { ContentStore } from "../store/store.ts";
import { blobSha, depBlob, liveDeps, renderKey, scriptSuffix } from "./keys.ts";
import type { Dep, FrameJob, Renderer, RenderResult } from "./render.ts";

export interface Where {
  repoId: number;
  /** Tree the frame was read from (the commit's tree SHA). */
  treeSha: string;
}

interface RenderRow {
  renderKey: string;
  png: string;
  png1x: string;
  png05x: string | null;
  png025x: string | null;
  thumb: string;
  snapshot: string;
  deps: string;
  diagnostics: string;
  variants: string | null;
}

// shortcut: one lock table per process, so two server processes on one data folder could both render a key; the M2 server is one process (jobs.key keeps its queue single).
const locks = new Map<string, Promise<unknown>>();
async function locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  locks.set(key, tail);
  try {
    return await run;
  } finally {
    if (locks.get(key) === tail) locks.delete(key);
  }
}

/** A cached render whose dependencies still have the same blobs in this checkout. */
export function lookup(db: DatabaseSync, job: FrameJob, engine: string, srcBlob: string): RenderRow | undefined {
  const { w, h } = job.frame;
  // shortcut: finds candidates through snapshot_frames by srcBlob without an index (the ER frame has none); add one if M7 measures this slow.
  const rows = db
    .prepare(
      `SELECT DISTINCT r.renderKey, r.png, r.png1x, r.png05x, r.png025x, r.thumb, r.snapshot, r.deps, r.diagnostics, r.variants FROM renders r JOIN snapshot_frames s ON s.renderKey = r.renderKey
       WHERE s.srcBlob = ? AND s.w = ? AND s.h = ? AND r.engine = ? AND r.state = 'ok'`,
    )
    .all(srcBlob, w, h, engine) as unknown as RenderRow[];
  for (const row of rows) {
    const deps = JSON.parse(row.deps) as Dep[];
    if (renderKey(engine, w, h, srcBlob, liveDeps(job, deps, (p) => depBlob(job.root, p))) === row.renderKey) return row;
  }
  return undefined;
}

export function placeFrame(db: DatabaseSync, at: Where, job: FrameJob, srcBlob: string, key: string | null, state: string) {
  const f = job.frame;
  db.prepare(
    `INSERT INTO snapshot_frames (repoId, treeSha, pageId, frameId, renderKey, src, srcBlob, x, y, w, h, title, section, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (repoId, treeSha, pageId, frameId) DO UPDATE SET renderKey = excluded.renderKey, src = excluded.src, srcBlob = excluded.srcBlob,
       x = excluded.x, y = excluded.y, w = excluded.w, h = excluded.h, title = excluded.title, section = excluded.section, state = excluded.state`,
  ).run(at.repoId, at.treeSha, job.pageId, f.id, key, f.src, srcBlob, f.x, f.y, f.w, f.h, f.title, f.section ?? null, state);
}

/**
 * Renders a frame of a repository's tree through the cache: the frame's row in snapshot_frames points at a renders row,
 * and the PNGs and snapshot live in the content store. A repeat (same commit, a later commit, another branch, at the same time) is a hit.
 */
export async function renderCached(db: DatabaseSync, cs: ContentStore, renderer: Renderer, job: FrameJob, at: Where): Promise<RenderResult> {
  const t0 = performance.now();
  const srcAbs = resolve(job.root, "pages", job.pageId, job.frame.src);
  // Outside the root or unreadable: the renderer reports the finding; nothing is cached.
  if (!realInside(job.root, srcAbs)) return (await renderer.renderFrame(job)).result;
  const srcBlob = blobSha(readFileSync(srcAbs));
  const engine = (await renderer.engineId()) + scriptSuffix(job.frame);
  return locked(`${engine}|${job.frame.w}x${job.frame.h}|${srcBlob}`, async () => {
    const hit = lookup(db, job, engine, srcBlob);
    if (hit) {
      placeFrame(db, at, job, srcBlob, hit.renderKey, "ok");
      db.prepare("UPDATE renders SET openedAt = ? WHERE renderKey = ?").run(now(), hit.renderKey);
      return {
        artifact: job.artifact, page: job.pageId, frameId: job.frame.id, status: "ok", renderKey: hit.renderKey, engine,
        png: hit.png, png1x: hit.png1x, ...(hit.png05x ? { png05x: hit.png05x } : {}), ...(hit.png025x ? { png025x: hit.png025x } : {}), thumb: hit.thumb, snapshot: hit.snapshot, width: job.frame.w, height: job.frame.h,
        diagnostics: JSON.parse(hit.diagnostics), ...(hit.variants ? { variants: JSON.parse(hit.variants) } : {}), findings: [], cached: true, ms: Math.round(performance.now() - t0),
      };
    }
    const r = await renderer.renderFrame(job);
    const res = await renderer.store(r, cs);
    if (res.status !== "ok" || !res.renderKey || !r.deps) {
      placeFrame(db, at, job, srcBlob, null, "failed");
      return res;
    }
    const text = (r.snap?.nodes ?? []).map((n) => n.text).filter(Boolean).join("\n");
    tx(db, () => {
      db.prepare(
        `INSERT INTO renders (renderKey, repoId, engine, w, h, state, png, png1x, png05x, png025x, thumb, snapshot, deps, diagnostics, variants, ms, openedAt) VALUES (?, ?, ?, ?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (renderKey) DO UPDATE SET state = 'ok', png = excluded.png, png1x = excluded.png1x, png05x = excluded.png05x, png025x = excluded.png025x, thumb = excluded.thumb, snapshot = excluded.snapshot,
           deps = excluded.deps, diagnostics = excluded.diagnostics, variants = excluded.variants, ms = excluded.ms, openedAt = excluded.openedAt`,
      ).run(res.renderKey!, at.repoId, res.engine, res.width, res.height, res.png!, res.png1x!, res.png05x ?? null, res.png025x ?? null, res.thumb!, res.snapshot!, JSON.stringify(r.deps), JSON.stringify(res.diagnostics), res.variants ? JSON.stringify(res.variants) : null, res.ms, now());
      db.prepare("DELETE FROM frame_text WHERE renderKey = ?").run(res.renderKey!);
      db.prepare("INSERT INTO frame_text (renderKey, title, text) VALUES (?, ?, ?)").run(res.renderKey!, job.frame.title, text);
      placeFrame(db, at, job, srcBlob, res.renderKey!, "ok");
    });
    return res;
  });
}
