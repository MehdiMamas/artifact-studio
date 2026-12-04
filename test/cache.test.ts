import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/core/db/db.ts";
import { gc, GRACE_MS } from "../src/core/db/gc.ts";
import { renderCached } from "../src/core/render/cache.ts";
import { Renderer } from "../src/core/render/render.ts";
import type { FrameJob } from "../src/core/render/render.ts";
import { ContentStore } from "../src/core/store/store.ts";

const tmps: string[] = [];
const r = new Renderer({ concurrency: 2 });
afterAll(async () => {
  await r.close();
  tmps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});
const tmp = () => {
  const t = mkdtempSync(join(tmpdir(), "studio-cache-"));
  tmps.push(t);
  return t;
};
function art(files: Record<string, string>) {
  const root = join(tmp(), "art");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const job = (root: string, id = "f"): FrameJob => ({ root, pageId: "p", frame: { id, title: id, src: "f.html", x: 0, y: 0, w: 400, h: 300 } });
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><link rel="stylesheet" href="s.css"></head><body><h1>Hello</h1></body></html>`;

function setup() {
  const data = tmp();
  const db = openDb(join(data, "studio.db"));
  db.prepare("INSERT INTO repos (id, owner, name, defaultBranch, private, state) VALUES (1, 'o', 'r', 'main', 0, 'ready')").run();
  return { db, cs: new ContentStore(join(data, "store")) };
}

describe("render cache", () => {
  it("never renders the same render key twice: a later commit, another checkout and a concurrent request all hit", async () => {
    const { db, cs } = setup();
    const spy = vi.spyOn(r, "renderFrame");
    const files = { "pages/p/f.html": PAGE, "pages/p/s.css": "h1{color:red}" };
    const a = art(files);
    const b = art(files); // same blobs, another checkout (a later commit or another branch)

    const first = await renderCached(db, cs, r, job(a), { repoId: 1, treeSha: "t1" });
    expect(first).toMatchObject({ status: "ok" });
    expect(first.cached).toBeFalsy();
    const [again, other, same] = await Promise.all([
      renderCached(db, cs, r, job(a), { repoId: 1, treeSha: "t1" }),
      renderCached(db, cs, r, job(b), { repoId: 1, treeSha: "t2" }),
      renderCached(db, cs, r, job(b), { repoId: 1, treeSha: "t3" }),
    ]);
    for (const x of [again, other, same]) expect(x).toMatchObject({ status: "ok", cached: true, renderKey: first.renderKey, png: first.png });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM renders").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT treeSha, renderKey FROM snapshot_frames ORDER BY treeSha").all()).toEqual(
      ["t1", "t2", "t3"].map((treeSha) => ({ treeSha, renderKey: first.renderKey })),
    );
    expect(cs.has(first.png!)).toBe(true);
    expect(db.prepare("SELECT text FROM frame_text WHERE frame_text MATCH 'Hello'").all()).toEqual([{ text: "Hello" }]);

    // Two renders of a key nobody has yet, at once: one render, the other waits and hits.
    const c = art({ ...files, "pages/p/s.css": "h1{color:green}" });
    const [n1, n2] = await Promise.all([
      renderCached(db, cs, r, job(c), { repoId: 1, treeSha: "t4" }),
      renderCached(db, cs, r, job(c, "g"), { repoId: 1, treeSha: "t4" }),
    ]);
    expect(n1.renderKey).toBe(n2.renderKey);
    expect(n1.renderKey).not.toBe(first.renderKey); // a changed stylesheet is a new key
    expect([n1.cached, n2.cached].filter(Boolean)).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
    db.close();
  });

  it("gc drops renders no frame uses and store files nothing points at, keeping young files", async () => {
    const { db, cs } = setup();
    const a = art({ "pages/p/f.html": PAGE, "pages/p/s.css": "h1{color:blue}" });
    const res = await renderCached(db, cs, r, job(a), { repoId: 1, treeSha: "t1" });
    const stray = cs.put(Buffer.from("orphan"));
    const young = cs.put(Buffer.from("in flight"));
    const old = new Date(Date.now() - 2 * GRACE_MS);
    for (const f of cs.list()) if (f.hash !== young) utimesSync(f.file, old, old);

    expect(await gc(db, cs)).toMatchObject({ renders: 0, files: 1 }); // only the orphan: the render is in use
    expect(cs.has(stray)).toBe(false);
    expect(cs.has(young)).toBe(true);
    expect(cs.has(res.png!)).toBe(true);

    db.prepare("DELETE FROM snapshot_frames").run();
    const after = await gc(db, cs);
    expect(after.renders).toBe(1);
    expect(after.files).toBe(5); // png, png1x, png05x, thumb, snapshot
    expect(cs.has(res.png!)).toBe(false);
    expect(db.prepare("SELECT COUNT(*) AS n FROM frame_text").get()).toEqual({ n: 0 });
    db.close();
  });
});
