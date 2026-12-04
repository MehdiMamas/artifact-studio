// Fills a data folder with fake finished renders for a folder of frames, so the viewer can be driven at 5,000 frames without
// rendering them (E4 measures the canvas, not the renderer). Every frame gets its own three PNGs, so image URLs, requests and decoding are real.
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import sharp from "sharp";
import { openDb, tx } from "../src/core/db/db.ts";
import { planRender } from "../src/core/render/jobs.ts";
import { blobSha, renderKey } from "../src/core/render/render.ts";
import { ContentStore } from "../src/core/store/store.ts";

/** A wireframe PNG that differs per frame (colour and bar widths come from the index; distinct for fewer than 6,400 frames). */
const wire = (i: number, w: number, h: number, tag = 0) => {
  const raw = Buffer.alloc(w * h * 3, 255);
  if (tag) raw.set([tag & 255, (tag >> 8) & 255, 1], 0); // corner pixel only: every tag gives different PNG hashes, the same on both sides, so the diff is unchanged
  const c = [(i * 53) % 256, (i * 97) % 256, (i * 29) % 256];
  for (let k = 0; k < 6; k++) {
    const y0 = Math.round(h * (0.14 + k * 0.1));
    const bw = Math.round(w * (0.3 + ((i * 7 + k * 13) % 50) / 100));
    for (let y = y0; y < y0 + Math.round(h * 0.04); y++)
      for (let x = Math.round(w * 0.06); x < Math.round(w * 0.06) + Math.min(bw, w * 0.9); x++) raw.set(c, (y * w + x) * 3);
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
};

/** Marks every frame of the folder as rendered (or only those for which `only(index)` is true). Returns how many it faked. */
export async function seedStub(dir: string, data: string, only: (i: number) => boolean = () => true, salt = 0, tag = 0): Promise<number> {
  const root = resolve(dir);
  const db = openDb(join(data, "studio.db"));
  const cs = new ContentStore(join(data, "store"));
  db.prepare("INSERT OR IGNORE INTO repos (id, owner, name, defaultBranch, private, state) VALUES (1, 'local', ?, 'WORKTREE', 1, 'ready')").run(basename(root));
  const { jobs } = planRender(root);
  let n = 0;
  // Images first (async), then one transaction for the rows.
  const imgs = new Map<number, { thumb: string; png025x: string; png05x: string; png1x: string; png: string }>();
  for (let b = 0; b < jobs.length; b += 20) {
    await Promise.all(
      jobs.slice(b, b + 20).map(async (_, k) => {
        const i = b + k;
        if (!only(i)) return;
        const at = async (w: number) => cs.put(await wire(i + salt, w, Math.round(w * 0.65), tag));
        imgs.set(i, { thumb: await at(256), png025x: await at(160), png05x: await at(320), png1x: await at(640), png: await at(1280) });
      }),
    );
  }
  tx(db, () => {
    const ren = db.prepare("INSERT OR REPLACE INTO renders (renderKey, repoId, engine, w, h, state, png, png1x, thumb, png05x, png025x, snapshot, deps, diagnostics, ms) VALUES (?, 1, ?, ?, ?, 'ok', ?, ?, ?, ?, ?, NULL, '[]', '[]', 0)");
    const sf = db.prepare("INSERT OR REPLACE INTO snapshot_frames (repoId, treeSha, pageId, frameId, renderKey, src, srcBlob, x, y, w, h, title, section, state) VALUES (1, 'WORKTREE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok')");
    jobs.forEach((j, i) => {
      if (!only(i)) return;
      const f = j.frame;
      const p = imgs.get(i)!;
      const engine = `stub:${j.pageId}/${f.id}`; // one render row per frame even when two frames have the same source
      const src = blobSha(readFileSync(join(j.root, "pages", j.pageId, f.src)));
      const key = renderKey(engine, f.w, f.h, src, []); // the server only trusts a render whose key matches its source and dependencies
      ren.run(key, engine, f.w, f.h, p.png, p.png1x, p.thumb, p.png05x, p.png025x);
      sf.run(j.pageId, f.id, key, f.src, src, f.x, f.y, f.w, f.h, f.title, f.section ?? null);
      n++;
    });
  });
  db.close();
  return n;
}
