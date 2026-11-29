// Issue #13: one error body for every failure ({ error: { code, message, requestId } }), the JSON log line of each request, the event stream with ids, and the disk-full rule.
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Renderer } from "../src/core/render/render.ts";
import { buildApp } from "../src/server/app.ts";
import { EventLog } from "../src/server/events.ts";
import type { SnapshotResponse } from "../src/server/types.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-errors-"));
const dir = join(tmp, "shop");
const R = "/api/repos/local/shop";
const A = `${R}/artifacts/shop-blueprint`;
const host = { host: "127.0.0.1:7420" };
const lines: string[] = [];
let srv: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  cpSync("test/fixtures/valid", dir, { recursive: true });
  srv = await buildApp({ dir, data: join(tmp, "data"), log: (l) => lines.push(l), allowHosts: ["studio.tail.ts.net"] });
});
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** The body every error has: the code, a message for people, and the id the log line of the request carries. */
const expectError = (res: { statusCode: number; json: <T>() => T }, status: number, code: string) => {
  const e = res.json<{ error: { code: string; message: string; requestId: string } }>().error;
  expect([res.statusCode, e.code]).toEqual([status, code]);
  expect(e.message).toEqual(expect.any(String));
  expect(e.requestId).toMatch(/^req_[0-9a-f]{16}$/);
  return e;
};
const get = (url: string, headers: Record<string, string> = host) => srv.app.inject({ method: "GET", url, headers });

describe("error codes of the local server", () => {
  it.each([
    ["PROJECT_NOT_FOUND", 404, "/api/repos/local/nope/artifacts"],
    ["ARTIFACT_NOT_FOUND", 404, `${R}/artifacts/x/snapshot`],
    ["PAGE_NOT_FOUND", 404, `${A}/snapshot?page=zz`],
    ["REF_NOT_FOUND", 404, `${A}/snapshot?ref=main`],
    ["FRAME_NOT_FOUND", 404, `${A}/frames/zz`],
  ])("%s", async (code, status, url) => {
    expectError(await get(url), status, code);
  });

  it("BAD_HOST for a Host that is not loopback, FORBIDDEN for a write from another site", async () => {
    expectError(await get(`${R}/artifacts`, { host: "evil.example" }), 421, "BAD_HOST");
    expectError(await srv.app.inject({ method: "POST", url: `${A}/render`, headers: { ...host, origin: "https://evil.example" }, payload: {} }), 403, "FORBIDDEN");
  });

  it("serves an allowed host name (a Tailscale Serve proxy), and only that exact name", async () => {
    expect((await get(`${R}/artifacts`, { host: "studio.tail.ts.net" })).statusCode).toBe(200);
    expectError(await get(`${R}/artifacts`, { host: "studioxtail.ts.net" }), 421, "BAD_HOST");
    expectError(await get(`${R}/artifacts`, { host: "evil.studio.tail.ts.net" }), 421, "BAD_HOST");
  });

  it("INVALID_ARGUMENT for a body that is not JSON, TOO_LARGE for one over the limit", async () => {
    const post = (payload: string) => srv.app.inject({ method: "POST", url: `${A}/render`, headers: { ...host, "content-type": "application/json" }, payload });
    expectError(await post("{nope"), 400, "INVALID_ARGUMENT");
    expectError(await post(JSON.stringify({ x: "a".repeat(1_100_000) })), 413, "TOO_LARGE");
  });

  it("writes one JSON line per request with the same id the error body carries, and never a query value", async () => {
    const e = expectError(await get(`${A}/snapshot?page=zz&secret=hunter2`), 404, "PAGE_NOT_FOUND");
    const line = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.requestId === e.requestId);
    expect(line).toMatchObject({ level: "info", status: 404, code: "PAGE_NOT_FOUND", ms: expect.any(Number), time: expect.any(String) });
    expect(JSON.stringify(line)).not.toContain("hunter2");
  });
});

describe("event stream", () => {
  const fake = () => {
    const out: string[] = [];
    const reply = { hijack() {}, raw: { writeHead() {}, write: (s: string) => out.push(s), end() {} } } as never;
    return { out, reply };
  };

  it("numbers events, sends a hello without id, and replays only what Last-Event-ID missed", () => {
    const log = new EventLog();
    const e = log.epoch;
    for (const n of [1, 2, 3]) log.add({ name: "render.progress", data: { n } });
    const fresh = fake();
    log.attach(fresh.reply, undefined, { name: "repo.sync", data: { state: "ready" } })();
    expect(fresh.out.join("")).toBe('event: repo.sync\ndata: {"state":"ready"}\n\n');
    const back = fake();
    log.attach(back.reply, `${e}:1`)();
    expect(back.out.join("")).toBe(`id: ${e}:2\nevent: render.progress\ndata: {"n":2}\n\nid: ${e}:3\nevent: render.progress\ndata: {"n":3}\n\n`);
  });

  it("keeps the last 500 events and sends reset to an id the buffer no longer holds (overflow)", () => {
    const log = new EventLog();
    for (let n = 1; n <= 600; n++) log.add({ name: "x", data: { n } });
    const r = fake();
    log.attach(r.reply, `${log.epoch}:100`)();
    expect(r.out).toHaveLength(500);
    expect(r.out[0]).toContain(`id: ${log.epoch}:101\n`);
    const stale = fake();
    log.attach(stale.reply, `${log.epoch}:99`)();
    expect(stale.out.join("")).toBe("event: reset\ndata: {}\n\n");
  });

  it("sends reset to an id from another server run (stale epoch) and to one from the future", () => {
    const log = new EventLog();
    log.add({ name: "x", data: {} });
    for (const id of ["deadbeef:1", `${log.epoch}:9`]) {
      const r = fake();
      log.attach(r.reply, id, { name: "repo.sync", data: {} })();
      expect(r.out.join("")).toBe("event: reset\ndata: {}\n\nevent: repo.sync\ndata: {}\n\n");
    }
  });
});

describe("disk full", () => {
  it("at 95% a render job ends failed with store_full, without calling the renderer", async () => {
    let called = false;
    const idle = { engineId: async () => "x", renderFrame: async () => ((called = true), { status: "ok" }), close: async () => {} } as unknown as Renderer;
    const s = await buildApp({ dir, data: join(tmp, "data-full"), renderer: idle, disk: () => 0.96 });
    try {
      await s.app.inject({ method: "POST", url: `${A}/render`, headers: host, payload: { priority: "viewport" } });
      const t = Date.now() + 15_000;
      let snap: SnapshotResponse;
      do {
        await new Promise((ok) => setTimeout(ok, 100));
        snap = (await s.app.inject({ method: "GET", url: `${A}/snapshot`, headers: host })).json<SnapshotResponse>();
      } while (Date.now() < t && !snap.frames.every((f) => f.render.status === "failed"));
      expect(snap.frames.map((f) => f.render.status)).toEqual(snap.frames.map(() => "failed"));
      expect(called).toBe(false);
    } finally {
      await s.close();
    }
  });
});
