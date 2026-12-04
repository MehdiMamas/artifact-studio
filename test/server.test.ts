import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Renderer } from "../src/core/render/render.ts";
import { buildApp } from "../src/server/app.ts";
import type { ArtifactRow, FrameDetail, SnapshotResponse } from "../src/server/types.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-server-"));
const dir = join(tmp, "shop");
const R = "/api/repos/local/shop";
const A = `${R}/artifacts/shop-blueprint`;
const host = { host: "127.0.0.1:7420" };
let srv: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  cpSync("test/fixtures/valid", dir, { recursive: true });
  srv = await buildApp({ dir, data: join(tmp, "data") });
});
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});
const get = (url: string) => srv.app.inject({ method: "GET", url, headers: host });

describe("local server", () => {
  it("lists artifacts and serves a snapshot with frames queued before any render", async () => {
    const list = (await get(`${R}/artifacts`)).json<{ artifacts: ArtifactRow[] }>();
    expect(list.artifacts[0]).toMatchObject({ id: "shop-blueprint", frameCount: 6, valid: true });
    const snap = (await get(`${A}/snapshot`)).json<SnapshotResponse>();
    expect(snap.page.id).toBe("v2");
    expect(snap.frames).toHaveLength(5);
    expect(snap.frames.every((f) => f.render.status === "queued")).toBe(true);
    expect((await get(`${A}/snapshot?page=v1`)).json<SnapshotResponse>().frames).toHaveLength(1);
  });

  it("the live route serves an artifact file with the render CSP, and refuses paths outside the artifact", async () => {
    const ok = await get("/local/a/shop-blueprint/live/pages/v2/frames/cart.html");
    expect(ok.statusCode).toBe(200);
    const csp = String(ok.headers["content-security-policy"]);
    expect(csp).toContain("script-src 'none'");
    // A remote image, font, stylesheet or beacon is refused by the browser: nothing but the canvas's own files and data: loads.
    for (const d of ["default-src 'none'", "img-src 'self' data:", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:", "media-src 'self' data:"]) expect(csp).toContain(d);
    expect(csp).not.toMatch(/https?:/);
    writeFileSync(join(dir, "pages/v2/frames/refresh.html"), `<html><head><META http-equiv="refresh" content="0;url=https://example.com"></head><body><img src="https://example.com/x.png"></body></html>`);
    const ref = await get("/local/a/shop-blueprint/live/pages/v2/frames/refresh.html");
    expect(ref.body).not.toMatch(/refresh/i); // the iframe cannot be navigated away
    expect(ref.body).toContain("<img");
    writeFileSync(join(dir, "pages/v2/frames/refresh2.html"), `<meta content=">" http-equiv='Refresh'><meta charset="utf-8"><p>x</p>`);
    expect((await get("/local/a/shop-blueprint/live/pages/v2/frames/refresh2.html")).body).toBe(`<meta charset="utf-8"><p>x</p>`); // a ">" inside a quoted value does not end the tag early
    // CORS only for a font the browser asks for as a font: no website can read the canvas's pages or data through the live route.
    writeFileSync(join(dir, "pages/v2/frames/f.woff2"), "font");
    writeFileSync(join(dir, "pages/v2/frames/d.json"), "{}");
    const L = "/local/a/shop-blueprint/live/pages/v2/frames/";
    const fetchAs = (f: string, dest?: string) => srv.app.inject({ method: "GET", url: L + f, headers: { ...host, ...(dest ? { "sec-fetch-dest": dest } : {}) } });
    for (const [f, dest] of [["cart.html", "iframe"], ["d.json", "empty"], ["d.json", undefined], ["f.woff2", "empty"], ["f.woff2", undefined]] as const) expect((await fetchAs(f, dest)).headers["access-control-allow-origin"]).toBeUndefined();
    const font = await fetchAs("f.woff2", "font");
    expect(font.headers["access-control-allow-origin"]).toBe("*");
    expect(font.headers.vary).toContain("Sec-Fetch-Dest");
    expect(ok.headers["content-type"]).toContain("text/html");
    for (const bad of ["/local/a/shop-blueprint/live/..%2f..%2fpackage.json", "/local/a/shop-blueprint/live/%2e%2e/%2e%2e/package.json", "/local/a/shop-blueprint/live/pages/v2/frames/none.html", "/local/a/other/live/pages/v2/frames/cart.html"]) {
      const r = await get(bad);
      expect([r.statusCode, bad]).toEqual([404, bad]);
    }
  });

  it("a permanent link names its artifact, so a hub with several canvases opens the right one", async () => {
    const r = await get(`/local/a/shop-blueprint/c/${"a".repeat(40)}?page=v1`);
    expect(r.statusCode).toBe(302);
    const q = new URLSearchParams(r.headers.location!.split("?")[1]);
    expect(q.get("artifact")).toBe("shop-blueprint");
    expect(q.get("commit")).toBe("a".repeat(40)); // the canvas as it was then, not the compare screen
    expect(q.has("compare")).toBe(false);
  });

  it("a compare link keeps opening the compare screen", async () => {
    const r = await get(`/local/a/shop-blueprint/compare/${"a".repeat(40)}...${"b".repeat(40)}`);
    const q = new URLSearchParams(r.headers.location!.split("?")[1]);
    expect([q.get("compare"), q.get("a"), q.get("b"), q.has("commit")]).toEqual(["1", "a".repeat(40), "b".repeat(40), false]);
  });

  it("a short commit link is made whole, and an unknown one answers 404 with a message", async () => {
    const repo = join(realpathSync(tmp), "gitshop"); // git reports real paths (macOS tmp is a symlink)
    cpSync("test/fixtures/valid", join(repo, "shop"), { recursive: true });
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "first");
    const full = git("rev-parse", "HEAD");
    const s2 = await buildApp({ dir: repo, data: join(tmp, "data2") });
    try {
      const get2 = (url: string) => s2.app.inject({ method: "GET", url, headers: host });
      const ok = await get2(`/local/a/shop-blueprint/c/${full.slice(0, 7)}`);
      expect(new URLSearchParams(ok.headers.location!.split("?")[1]).get("commit")).toBe(full);
      const bad = await get2("/local/a/shop-blueprint/c/1234567");
      expect(bad.statusCode).toBe(404);
      expect(bad.json<{ error: { message: string } }>().error.message).toContain("No commit starts with 1234567");
      // The snapshot at that commit is the canvas then: its page list and frames, read through the compare machinery.
      const snap = (await get2(`/api/repos/local/gitshop/artifacts/shop-blueprint/snapshot?ref=${full}`)).json<SnapshotResponse>();
      expect(snap.commit.sha).toBe(full);
      expect(snap.frames.length).toBeGreaterThan(0);
    } finally {
      await s2.close();
    }
  });

  it("answers 404 for another repository, artifact, page, frame or ref", async () => {
    for (const url of ["/api/repos/other/shop/artifacts", "/api/repos/local/nope/artifacts", `${R}/artifacts/x/snapshot`, `${A}/snapshot?page=zz`, `${A}/snapshot?ref=main`, `${A}/frames/zz`])
      expect((await get(url)).statusCode, url).toBe(404);
  });

  it("rejects traversal and malformed image parameters", async () => {
    const h = "0".repeat(64);
    for (const url of ["/img/1/..%2F..%2Fsecret", "/img/1/not-a-hash", `/img/../${h}`, `/img/1/${h}?size=huge`, `/img/x/${h}`, `${A}/frames/..%2F..%2Fx`]) {
      const res = await get(url);
      expect(res.statusCode, url).toBeGreaterThanOrEqual(400);
      expect(res.statusCode, url).toBeLessThan(500);
    }
  });

  it("answers 404 for a hash that was never rendered", async () => {
    expect((await get(`/img/1/${"a".repeat(64)}?size=thumb`)).statusCode).toBe(404);
  });

  it("refuses a request whose Host is not loopback", async () => {
    const res = await srv.app.inject({ method: "GET", url: `${R}/artifacts`, headers: { host: "evil.example" } });
    expect(res.statusCode).toBe(421);
  });

  it("exports a page: POST only, right headers, 400 on a bad format, 404 on an unknown artifact or page", async () => {
    const url = `${A}/pages/v2/export?format=zip`;
    expect((await get(url)).statusCode).toBeGreaterThanOrEqual(400); // GET is no longer an export
    expect((await srv.app.inject({ method: "POST", url: `${A}/pages/v2/export?format=exe`, headers: host })).statusCode).toBe(400);
    expect((await srv.app.inject({ method: "POST", url: `${A}/pages/v2/export?format=__proto__`, headers: host })).statusCode).toBe(400);
    expect((await srv.app.inject({ method: "POST", url: `${A}/pages/nope/export?format=zip`, headers: host })).statusCode).toBe(404);
    expect((await srv.app.inject({ method: "POST", url: `${R}/artifacts/nope/pages/v2/export?format=zip`, headers: host })).statusCode).toBe(404);
    expect((await srv.app.inject({ method: "POST", url, headers: { host: "127.0.0.1:7420", origin: "http://evil.example" } })).statusCode).toBe(403);
    const ok = await srv.app.inject({ method: "POST", url, headers: host });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["content-type"]).toBe("application/zip");
    expect(ok.headers["content-disposition"]).toMatch(/attachment; filename=.*\.zip/);
    expect(Number(ok.headers["content-length"])).toBe(ok.rawPayload.length);
  }, 120_000);

  it("renders the frames asked for, then serves their images immutably at three sizes", async () => {
    const res = await srv.app.inject({ method: "POST", url: `${A}/render`, headers: host, payload: { frames: ["cart"] } });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ queued: 1, cached: 0 });
    let png: string | undefined;
    for (let i = 0; i < 300 && !png; i++) {
      await new Promise((r) => setTimeout(r, 100));
      png = (await get(`${A}/snapshot`)).json<SnapshotResponse>().frames.find((f) => f.id === "cart")?.render.png;
    }
    expect(png).toMatch(/^[0-9a-f]{64}$/);
    for (const size of ["thumb", "0.25x", "0.5x", "1x", "2x"]) {
      const img = await get(`/img/1/${png}?size=${size}`);
      expect(img.statusCode, size).toBe(200);
      expect(img.headers["content-type"]).toBe("image/png");
      expect(img.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
      expect(img.rawPayload.subarray(1, 4).toString()).toBe("PNG");
    }
    // Levels: 0.5x is half the 1x; 0.25x does not exist for a frame this narrow, so the next larger one (0.5x) answers.
    const wid = async (size: string) => (await get(`/img/1/${png}?size=${size}`)).rawPayload.readUInt32BE(16);
    expect(await wid("0.5x")).toBe(Math.round((await wid("1x")) / 2));
    expect(await wid("0.25x")).toBe(await wid("0.5x"));
    // ?w= is the 2x resized to that width (sharp's Lanczos, so zoomed-out frames stay sharp); wider than the 2x gives the 2x.
    const two = (await get(`/img/1/${png}?size=2x`)).rawPayload;
    const sized = await get(`/img/1/${png}?w=300`);
    expect(sized.statusCode).toBe(200);
    expect(sized.rawPayload.readUInt32BE(16)).toBe(300);
    expect((await get(`/img/1/${png}?w=300`)).rawPayload.equals(sized.rawPayload)).toBe(true);
    expect((await get(`/img/1/${png}?w=8000`)).rawPayload.equals(two)).toBe(true);
    expect((await get(`/img/1/${png}?w=5`)).statusCode).toBe(400);
    const detail = (await get(`${A}/frames/cart`)).json<FrameDetail>();
    expect(detail.render.status).toBe("ok");
    // The page's links (#57): cart's one link is to cart-empty, on the same page.
    const links = (await get(`${A}/pages/v2/links`)).json<{ links: { from: string; to: string; kind: string }[] }>().links;
    expect(links.map((l) => [l.from, l.to, l.kind])).toEqual([["cart", "cart-empty", "frame"]]);
    expect((await get(`${A}/pages/zz/links`)).statusCode).toBe(404);
    // Asking again finds it cached instead of queueing a second render.
    const again = await srv.app.inject({ method: "POST", url: `${A}/render`, headers: host, payload: { frames: ["cart"] } });
    expect(again.json()).toEqual({ queued: 0, cached: 1 });
    // A shared stylesheet the frame uses changes, the frame's own file does not: the picture is stale and queues again.
    appendFileSync(join(dir, "shared", "tokens.css"), " /* edited */ ");
    const queued = (await get(`${A}/snapshot`)).json<SnapshotResponse>().frames;
    expect(queued.find((f) => f.id === "cart")?.render).toMatchObject({ status: "queued", prev: { png } });
    expect(queued.find((f) => f.id === "cart")?.render.png).toBeUndefined(); // drawing only: the render is not current
    expect(queued.find((f) => f.id === "cart-empty")?.render.prev).toBeUndefined(); // never rendered: nothing to show
    expect((await get(`${A}/frames/cart`)).json<FrameDetail>().render.prev).toBeUndefined();
    const stale = await srv.app.inject({ method: "POST", url: `${A}/render`, headers: host, payload: { frames: ["cart"] } });
    expect(stale.json()).toEqual({ queued: 1, cached: 0 });
  }, 60_000);

  it("a frame that fails keeps its last good image as prev", async () => {
    const d = join(tmp, "keep");
    cpSync("test/fixtures/valid", d, { recursive: true });
    const s2 = await buildApp({ dir: d, data: join(tmp, "data3") });
    const B = "/api/repos/local/keep/artifacts/shop-blueprint";
    const snap = async () => (await s2.app.inject({ method: "GET", url: `${B}/snapshot?page=v1`, headers: host })).json<SnapshotResponse>().frames.find((f) => f.id === "cover")!.render;
    try {
      await s2.app.inject({ method: "POST", url: `${B}/render`, headers: host, payload: { page: "v1" } });
      let ok = await snap();
      for (let i = 0; i < 300 && ok.status !== "ok"; i++) {
        await new Promise((r) => setTimeout(r, 100));
        ok = await snap();
      }
      expect(ok.png).toMatch(/^[0-9a-f]{64}$/);
      appendFileSync(join(d, "pages", "v1", "frames", "cover.md"), "\n[Gone](nope.html)\n");
      await s2.app.inject({ method: "POST", url: `${B}/render`, headers: host, payload: { page: "v1" } });
      const bad = await snap();
      expect(bad).toMatchObject({ status: "failed", prev: { png: ok.png } });
      expect(bad.png).toBeUndefined();
    } finally {
      await s2.close();
    }
  }, 60_000);

  it("the links route names a link to another page's frame, and answers 404 for an unknown artifact", async () => {
    const d = join(tmp, "cross");
    cpSync("test/fixtures/valid", d, { recursive: true });
    const page = join(d, "pages", "v1", "page.json");
    writeFileSync(page, readFileSync(page, "utf8").replace("]\n}", `, { "id": "x", "title": "X", "src": "frames/x.html", "x": 1000, "y": 0, "w": 400, "h": 300 }]\n}`));
    writeFileSync(join(d, "pages", "v1", "frames", "x.html"), "<!doctype html><title>X</title><p>x</p>");
    const empty = join(d, "pages", "v2", "frames", "cart-empty.html");
    writeFileSync(empty, readFileSync(empty, "utf8").replace("</main>", '<a href="../../v1/frames/x.html">elsewhere</a></main>'));
    const s2 = await buildApp({ dir: d, data: join(tmp, "data2") });
    try {
      const B = "/api/repos/local/cross/artifacts/shop-blueprint";
      await s2.app.inject({ method: "POST", url: `${B}/render`, headers: host, payload: { frames: ["cart-empty"] } });
      let rows: { from: string; to: string; page: string; kind: string }[] = [];
      for (let i = 0; i < 300 && !rows.length; i++) {
        await new Promise((r) => setTimeout(r, 100));
        rows = (await s2.app.inject({ method: "GET", url: `${B}/pages/v2/links`, headers: host })).json<{ links: typeof rows }>().links;
      }
      expect(rows.map((l) => [l.from, l.page, l.to, l.kind])).toContainEqual(["cart-empty", "v1", "x", "page"]);
      expect((await s2.app.inject({ method: "GET", url: "/api/repos/local/cross/artifacts/nope/pages/v2/links", headers: host })).statusCode).toBe(404);
    } finally {
      await s2.close();
    }
  }, 60_000);

  it("sees a same-size edit that only changes the file's mtime", async () => {
    const file = join(dir, "pages", "v2", "frames", "cart-empty.html");
    const status = async () => (await get(`${A}/snapshot`)).json<SnapshotResponse>().frames.find((f) => f.id === "cart-empty")?.render.status;
    await srv.app.inject({ method: "POST", url: `${A}/render`, headers: host, payload: { frames: ["cart-empty"] } });
    for (let i = 0; i < 300 && (await status()) !== "ok"; i++) await new Promise((r) => setTimeout(r, 100));
    expect(await status()).toBe("ok");
    const text = readFileSync(file, "utf8");
    writeFileSync(file, text.replace(/[a-y](?=[^<>]*<)/, (c) => String.fromCharCode(c.charCodeAt(0) + 1)));
    const t = new Date(Date.now() + 60_000);
    utimesSync(file, t, t);
    expect(await status()).toBe("queued");
  }, 60_000);

  it("shows a frame with a broken link as failed, with its V016", async () => {
    appendFileSync(join(dir, "pages", "v1", "frames", "cover.md"), "\n[Gone](nope.html)\n");
    // "Render all" is when the server reads the folder again.
    await srv.app.inject({ method: "POST", url: `${A}/render`, headers: host, payload: { page: "v1" } });
    const detail = (await get(`${A}/frames/cover?page=v1`)).json<FrameDetail>();
    expect(detail.render.status).toBe("failed");
    expect(detail.findings.map((f) => [f.code, f.message])).toEqual([["V016", expect.stringContaining("nope.html")]]);
  });

  it("refuses a POST whose Origin is not loopback", async () => {
    const post = (origin: string) => srv.app.inject({ method: "POST", url: `${A}/render`, headers: { ...host, origin }, payload: { frames: [] } });
    expect((await post("https://evil.example")).statusCode).toBe(403);
    expect((await post("null")).statusCode).toBe(403);
    expect((await post("http://localhost:5173")).statusCode).toBe(202);
  });

  it("streams render progress as server-sent events", async () => {
    await srv.app.listen({ host: "127.0.0.1", port: 0 });
    const port = (srv.app.server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}${R}/events`);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain("event: render.progress");
    await reader.cancel();
  });
});

describe("render progress events", () => {
  it("end with a reset to 0 of 0 even when every render fails", async () => {
    const data = join(tmp, "data-fail");
    // A renderer that always fails: every queued frame still counts as finished, so the chip clears.
    const broken = { engineId: async () => "x", renderFrame: async () => { throw new Error("no engine"); }, close: async () => {} } as unknown as Renderer;
    const s = await buildApp({ dir, data, renderer: broken });
    // The queue waits 10 s and 20 s before a retry; skip the wait so all three attempts run inside the test.
    const side = new DatabaseSync(join(data, "studio.db"), { timeout: 5000 });
    const skip = setInterval(() => side.exec("UPDATE jobs SET runAfter = 0 WHERE state = 'queued'"), 100);
    try {
      await s.app.listen({ host: "127.0.0.1", port: 0 });
      const base = `http://127.0.0.1:${(s.app.server.address() as { port: number }).port}`;
      const res = await fetch(`${base}${R}/events`);
      const reader = res.body!.getReader();
      await fetch(`${base}${A}/render`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const seen: { done: number; total: number }[] = [];
      let text = "";
      const end = Date.now() + 20_000;
      while (Date.now() < end && !(seen.some((e) => e.total > 0) && seen.at(-1)?.total === 0)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
        seen.splice(0, seen.length, ...[...text.matchAll(/^event: render\.progress\ndata: (.*)$/gm)].map((m) => JSON.parse(m[1]!)));
      }
      await reader.cancel();
      expect(seen.some((e) => e.total > 0)).toBe(true);
      expect(seen.at(-1)).toMatchObject({ done: 0, total: 0, failed: 0 });
    } finally {
      clearInterval(skip);
      side.close();
      await s.close();
    }
  }, 30_000);
});
