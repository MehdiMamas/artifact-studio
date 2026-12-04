// `studio gc` (weekly): drops renders no kept frame uses (with their search text and comparisons), store files nothing points at, and job and webhook rows over 7 days old.
// Under disk pressure (`used` given and at 90% or more) it also drops renders nobody opened for 30 days; opening such a frame renders it again.
import { existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ContentStore } from "../store/store.ts";
import { tx } from "./db.ts";
import { prune } from "./jobs.ts";

/** Store files younger than this are kept even when nothing points at them yet: a render in flight writes files before its row. */
export const GRACE_MS = 3600_000;
/** A render nobody opened for this long is dropped; opening its frame renders it again. */
export const STALE_S = 30 * 24 * 3600;

export interface GcResult {
  renders: number;
  files: number;
  bytes: number;
  jobs: number;
}

export async function gc(db: DatabaseSync, cs: ContentStore, nowMs = Date.now(), used?: () => number): Promise<GcResult> {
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
  const files = async () => {
    const live = new Set(
      (
        db
          .prepare("SELECT png AS h FROM renders UNION SELECT png1x FROM renders UNION SELECT png05x FROM renders UNION SELECT png025x FROM renders UNION SELECT thumb FROM renders UNION SELECT snapshot FROM renders UNION SELECT png FROM review_frames")
          .all() as { h: string | null }[]
      ).map((r) => r.h),
    );
    // Animation variants keep their images inside one JSON column.
    for (const { v } of db.prepare("SELECT variants AS v FROM renders WHERE variants IS NOT NULL").all() as { v: string }[])
      for (const x of Object.values(JSON.parse(v) as Record<string, Record<string, string>>)) for (const h of Object.values(x)) live.add(h);
    let n = 0;
    let bytes = 0;
    let i = 0;
    for (const f of cs.list()) {
      if (++i % 500 === 0) await new Promise((r) => setImmediate(r)); // a store of 100k files is ~1 s of stat calls: let requests in between
      if ((f.hash && live.has(f.hash)) || nowMs - f.mtimeMs < GRACE_MS) continue;
      bytes += f.size;
      cs.remove(f.file);
      n++;
    }
    return { n, bytes };
  };
  // A frame whose render is dropped here shows as not rendered and renders again when it is opened (its row keeps the frame, the foreign key clears the render).
  // Only under disk pressure (90% or more): a render nobody opened for 30 days goes, then what nothing points at any more.
  let renders = used && used() >= 0.9 ? Number(db.prepare("DELETE FROM renders WHERE openedAt > 0 AND openedAt < ?").run(t - STALE_S).changes) : 0;
  renders += orphans();
  const jobs = prune(db, t); // every database step before the first yield: the server may close the database while the store is walked
  const r = await files();
  // Resized copies made for ?w= (kept beside the store, named by image and width): a week unused and they go.
  const sized = join(cs.dir, "sized");
  if (existsSync(sized)) for (const n of readdirSync(sized)) if (nowMs - statSync(join(sized, n)).mtimeMs > 7 * 24 * 3600_000) unlinkSync(join(sized, n));
  return { renders, files: r.n, bytes: r.bytes, jobs };
}
