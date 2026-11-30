// Search, element snapshot and source routes (issue #9).
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Snapshot } from "../src/core/render/snapshot.ts";
import { buildApp } from "../src/server/app.ts";
import type { SearchResponse, SnapshotResponse, SourceResponse } from "../src/server/types.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-inspect-"));
const R = "/api/repos/local/shop";
const A = `${R}/artifacts/shop-blueprint`;
const host = { host: "127.0.0.1:7420" };

describe("search, snapshot and source", () => {
  const dir = join(tmp, "a", "shop");
  let srv: Awaited<ReturnType<typeof buildApp>>;
  const get = (url: string) => srv.app.inject({ method: "GET", url, headers: host });
  const search = async (q: string) => (await get(`${A}/search?q=${encodeURIComponent(q)}`)).json<SearchResponse>();

  beforeAll(async () => {
    cpSync("test/fixtures/valid", dir, { recursive: true });
    srv = await buildApp({ dir, data: join(tmp, "a", "data") });
    await srv.app.inject({ method: "POST", url: `${A}/render`, headers: host, payload: { frames: ["cart"] } });
    for (let i = 0; i < 300; i++) {
      if ((await get(`${A}/snapshot`)).json<SnapshotResponse>().frames.find((f) => f.id === "cart")?.render.status === "ok") break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 60_000);
  afterAll(() => srv.close());

  it("finds frames by title, id and section, ranked in that order, with a Server-Timing header", async () => {
    const res = await get(`${A}/search?q=cart`);
    expect(res.headers["server-timing"]).toMatch(/^search;dur=\d+(\.\d)?$/);
    const r = res.json<SearchResponse>();
    expect(r.total).toBe(5);
    expect(r.frames.map((f) => [f.id, f.field])).toEqual([["cart", "title"], ["cart-empty", "title"]]);
    expect((await search("requirements")).frames).toMatchObject([{ id: "cover", field: "section" }]);
    expect((await search("er-orders")).frames).toMatchObject([{ id: "er-orders", field: "id" }]);
  });

  it("finds a rendered frame by its text, with a plain-text snippet", async () => {
    const r = await search("remove every");
    expect(r.frames).toMatchObject([{ id: "cart", field: "text" }]);
    expect(r.frames[0]!.snippet).toContain("Remove everything");
  });

  it("treats the query as words, never as FTS syntax, and validates its length", async () => {
    for (const q of ['"', "cart OR", "title:cart", "NEAR(a b)", "*", "(("]) expect((await get(`${A}/search?q=${encodeURIComponent(q)}`)).statusCode, q).toBe(200);
    for (const q of ["", "x".repeat(101)]) expect((await get(`${A}/search?q=${q}`)).statusCode).toBe(400);
    expect((await get(`${A}/search`)).statusCode).toBe(400);
    expect((await get(`${A}/search?q=a&page=zz`)).statusCode).toBe(404);
  });

  it("serves a rendered frame's element snapshot with its links resolved to frames", async () => {
    const res = await get(`${A}/frames/cart/snapshot`);
    expect(res.statusCode).toBe(200);
    const s = res.json<Snapshot>();
    expect(s.nodes.find((n) => n.tag === "h1")).toMatchObject({ text: "Your cart", src: { file: "pages/v2/frames/cart.html", line: 12 } });
    expect(s.links).toMatchObject([{ href: "cart-empty.html", frame: "v2/cart-empty" }]);
    expect((await get(`${A}/frames/cover/snapshot`)).statusCode).toBe(404);
  });

  it("serves the frame file and the local files its render used, as text", async () => {
    const s = (await get(`${A}/frames/cart/source`)).json<SourceResponse>();
    expect(s).toMatchObject({ path: "pages/v2/frames/cart.html", binary: false, ref: "WORKTREE" });
    expect(s.blob).toMatch(/^[0-9a-f]{40}$/);
    expect(s.text).toContain("<h1>Your cart</h1>");
    expect(s.files).toEqual(expect.arrayContaining(["pages/v2/frames/cart.html", "shared/tokens.css", "shared/base.css"]));
    const css = (await get(`${A}/frames/cart/source?file=shared/tokens.css`)).json<SourceResponse>();
    expect(css.path).toBe("shared/tokens.css");
    // Only the frame's own files: nothing else under the root, nothing outside it.
    for (const f of ["artifact.json", "../../secret", "pages/v2/page.json", "pages/v2/frames/../../../artifact.json"])
      expect((await get(`${A}/frames/cart/source?file=${encodeURIComponent(f)}`)).statusCode, f).toBe(404);
    // A frame never rendered still shows its own file.
    expect((await get(`${A}/frames/cover/source`)).json<SourceResponse>().files).toEqual(["pages/v2/frames/cover.md"]);
  });

  it("refuses a source file over 2 MB", async () => {
    writeFileSync(join(dir, "pages", "v2", "frames", "cover.md"), "# Big\n" + "x".repeat(2 * 1024 * 1024 + 10));
    expect((await get(`${A}/frames/cover/source`)).statusCode).toBe(413);
  });
});

describe("search at 1,000 frames", () => {
  const dir = join(tmp, "b", "shop");
  const N = 1000;
  let srv: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    mkdirSync(join(dir, "pages", "v1", "frames"), { recursive: true });
    writeFileSync(join(dir, "artifact.json"), JSON.stringify({ schemaVersion: 1, id: "shop-blueprint", title: "Big", pages: ["v1"] }));
    const words = ["order", "cart", "payment", "invoice", "shipping", "refund", "account", "profile", "search", "filter", "export", "report"];
    const frames = Array.from({ length: N }, (_, i) => ({ id: `f${i}`, title: `Screen ${i} ${words[i % words.length]}`, src: `frames/f${i}.md`, x: (i % 40) * 1000, y: Math.floor(i / 40) * 1000, w: 960, h: 900, section: `s${i % 10}` }));
    writeFileSync(join(dir, "pages", "v1", "page.json"), JSON.stringify({ id: "v1", title: "v1", sections: Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, title: `Section ${i}` })), frames }));
    for (const f of frames) writeFileSync(join(dir, "pages", "v1", f.src), `# ${f.title}\n`);
    srv = await buildApp({ dir, data: join(tmp, "b", "data") });
    // Every frame indexed with about 300 words of rendered text, as if all were rendered.
    const db = new DatabaseSync(join(tmp, "b", "data", "studio.db"), { timeout: 5000 });
    db.exec("PRAGMA foreign_keys = OFF"); // rows stand in for renders that never ran
    const sf = db.prepare("INSERT INTO snapshot_frames (repoId, treeSha, pageId, frameId, renderKey, src, srcBlob, x, y, w, h, title, section, state) VALUES (1, 'WORKTREE', 'v1', ?, ?, ?, 'b', 0, 0, 960, 900, ?, ?, NULL)");
    const ft = db.prepare("INSERT INTO frame_text (renderKey, title, text) VALUES (?, ?, ?)");
    db.exec("BEGIN");
    for (const [i, f] of frames.entries()) {
      sf.run(f.id, `k${i}`, f.src, f.title, f.section);
      ft.run(`k${i}`, f.title, Array.from({ length: 300 }, (_, j) => words[(i * 7 + j * 13) % words.length] + (j % 50)).join(" "));
    }
    db.exec("COMMIT");
    db.close();
  }, 60_000);
  afterAll(() => srv.close());

  it("answers each query in under 100 ms of server time", async () => {
    for (const q of ["cart", "pay", "refund report", "screen 99", "section 3", "zzz", "export1"]) {
      // best of 3: one slow answer on a busy shared CI runner is noise, not the search
      let ms = Infinity;
      let res!: Awaited<ReturnType<typeof srv.app.inject>>;
      for (let i = 0; i < 3; i++) {
        res = await srv.app.inject({ method: "GET", url: `${A}/search?q=${encodeURIComponent(q)}&page=v1`, headers: host });
        expect(res.statusCode, q).toBe(200);
        ms = Math.min(ms, Number(/dur=([\d.]+)/.exec(String(res.headers["server-timing"]))![1]));
      }
      expect(ms, q).toBeLessThan(100 * Number(process.env.STUDIO_PERF_SLACK ?? 1));
      if (q === "export1") expect(res.json<SearchResponse>().frames.length).toBeGreaterThan(0);
    }
  });
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));
