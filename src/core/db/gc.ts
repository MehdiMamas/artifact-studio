// `studio gc` (weekly): drops renders no kept frame uses (with their search text and comparisons), renders nobody opened for 30 days, store files nothing points at, and job and webhook rows over 7 days old.
// Under disk pressure (`used` given and at 80% or more) it also drops the least recently opened renders, a batch at a time, until the disk is below 80% again.
import type { DatabaseSync } from "node:sqlite";
import type { ContentStore } from "../store/store.ts";
import { tx } from "./db.ts";
import { prune } from "./jobs.ts";

/** Store files younger than this are kept even when nothing points at them yet: a render in flight writes files before its row. */
export const GRACE_MS = 3600_000;
/** A render nobody opened for this long is dropped; opening its frame renders it again. */
export const STALE_S = 30 * 24 * 3600;
const BATCH = 50;

export interface GcResult {
  renders: number;
  files: number;
  bytes: number;
  jobs: number;
}

export function gc(db: DatabaseSync, cs: ContentStore, nowMs = Date.now(), used?: () => number, batch = BATCH): GcResult {
  const t = Math.floor(nowMs / 1000);
  const orphans = () =>
    tx(db, () => {
      const n = Number(db.prepare("DELETE FROM renders WHERE NOT EXISTS (SELECT 1 FROM snapshot_frames s WHERE s.renderKey = renders.renderKey)").run().changes);
      // frame_text (FTS5) has no foreign key: this also catches renders a repository deletion cascaded away.
      db.prepare("DELETE FROM frame_text WHERE renderKey NOT IN (SELECT renderKey FROM renders)").run();
      // A comparison goes with either side's renders.
      const side = (col: string) => `NOT EXISTS (SELECT 1 FROM snapshot_frames s WHERE s.repoId = c.repoId AND s.pageId = c.pageId AND s.treeSha = c.${col} AND s.renderKey IS NOT NULL)`;
      db.prepare(`DELETE FROM comparisons AS c WHERE ${side("baseTree")} OR ${side("headTree")}`).run();
      db.prepare("DELETE FROM webhook_deliveries WHERE receivedAt < ?").run(t - 7 * 24 * 3600);
      return n;
    });
  const files = () => {
    const live = new Set(
      (
        db
          .prepare("SELECT png AS h FROM renders UNION SELECT png1x FROM renders UNION SELECT thumb FROM renders UNION SELECT snapshot FROM renders UNION SELECT png FROM review_frames")
          .all() as { h: string | null }[]
      ).map((r) => r.h),
    );
    let n = 0;
    let bytes = 0;
    for (const f of cs.list()) {
      if ((f.hash && live.has(f.hash)) || nowMs - f.mtimeMs < GRACE_MS) continue;
      bytes += f.size;
      cs.remove(f.file);
      n++;
    }
    return { n, bytes };
  };
  // A frame whose render is dropped here shows as not rendered and renders again when it is opened (its row keeps the frame, the foreign key clears the render).
  let renders = Number(db.prepare("DELETE FROM renders WHERE openedAt > 0 AND openedAt < ?").run(t - STALE_S).changes);
  renders += orphans();
  let r = files();
  let evicted = true;
  while (used && evicted && used() >= 0.8) {
    evicted = Number(db.prepare("DELETE FROM renders WHERE renderKey IN (SELECT renderKey FROM renders ORDER BY openedAt ASC LIMIT ?)").run(batch).changes) > 0;
    renders += orphans();
    const more = files();
    r = { n: r.n + more.n, bytes: r.bytes + more.bytes };
  }
  return { renders, files: r.n, bytes: r.bytes, jobs: prune(db, t) };
}
