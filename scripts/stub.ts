// Fills a data folder with fake finished renders for a folder of frames, so the viewer can be driven at 5,000 frames without
// rendering them (E4 measures the canvas, not the renderer). Twelve small wireframe PNGs, one per fixture template, stand in for every frame.
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import sharp from "sharp";
import { openDb, tx } from "../src/core/db/db.ts";
import { planRender } from "../src/core/render/jobs.ts";
import { blobSha } from "../src/core/render/render.ts";
import { ContentStore } from "../src/core/store/store.ts";

const wire = (seed: number, w: number, h: number) => {
  const bar = (k: number) => `<rect x="${w * 0.06}" y="${h * (0.14 + k * 0.1)}" width="${w * (0.3 + ((seed * 7 + k * 13) % 50) / 100)}" height="${h * 0.04}" fill="#DDDEDA"/>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#fff"/><rect width="${w}" height="${h * 0.06}" fill="#DDDEDA"/>${[0, 1, 2, 3, 4, 5].map(bar).join("")}<rect x="${w * 0.62}" y="${h * 0.14}" width="${w * 0.3}" height="${h * 0.5}" fill="#E9EDFC"/></svg>`);
};

/** Marks every frame of the folder as rendered (or only those for which `only(index)` is true). Returns how many it faked. */
export async function seedStub(dir: string, data: string, only: (i: number) => boolean = () => true): Promise<number> {
  const root = resolve(dir);
  const db = openDb(join(data, "studio.db"));
  const cs = new ContentStore(join(data, "store"));
  db.prepare("INSERT OR IGNORE INTO repos (id, owner, name, defaultBranch, private, state) VALUES (1, 'local', ?, 'WORKTREE', 1, 'ready')").run(basename(root));
  const pngs: { png: string; png1x: string; thumb: string }[] = [];
  for (let t = 0; t < 12; t++) {
    const at = async (w: number) => cs.put(await sharp(wire(t, w, Math.round(w * 0.65))).png().toBuffer());
    pngs.push({ thumb: await at(256), png1x: await at(640), png: await at(1280) });
  }
  const { jobs } = planRender(root);
  let n = 0;
  tx(db, () => {
    const ren = db.prepare("INSERT OR REPLACE INTO renders (renderKey, repoId, engine, w, h, state, png, png1x, thumb, snapshot, deps, diagnostics, ms) VALUES (?, 1, 'stub', ?, ?, 'ok', ?, ?, ?, NULL, '[]', '[]', 0)");
    const sf = db.prepare("INSERT OR REPLACE INTO snapshot_frames (repoId, treeSha, pageId, frameId, renderKey, src, srcBlob, x, y, w, h, title, section, state) VALUES (1, 'WORKTREE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok')");
    jobs.forEach((j, i) => {
      if (!only(i)) return;
      const f = j.frame;
      const key = `stub:${j.pageId}/${f.id}`;
      const p = pngs[i % 12]!;
      ren.run(key, f.w, f.h, p.png, p.png1x, p.thumb);
      sf.run(j.pageId, f.id, key, f.src, blobSha(readFileSync(join(j.root, "pages", j.pageId, f.src))), f.x, f.y, f.w, f.h, f.title, f.section ?? null);
      n++;
    });
  });
  db.close();
  return n;
}
