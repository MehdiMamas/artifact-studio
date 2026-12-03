// PR #35 review fixes (issue #13): disk pressure end to end (store_full recovery, the 90% step, local gc and healthz), gc order, redaction, the forwarded request id.
import { cpSync, existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/core/db/db.ts";
import { gc } from "../src/core/db/gc.ts";
import { redact } from "../src/core/git/mirror.ts";
import { ContentStore } from "../src/core/store/store.ts";
import { buildApp } from "../src/server/app.ts";
import type { FrameRow, SnapshotResponse } from "../src/server/types.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-ops-"));
const R = "/api/repos/local/shop";
const A = `${R}/artifacts/shop-blueprint`;
const host = { host: "127.0.0.1:7420" };
const fresh = (name: string) => {
  const d = join(tmp, name);
  cpSync("test/fixtures/valid", join(d, "shop"), { recursive: true });
  return { dir: join(d, "shop"), data: join(d, "data") };
};
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

type Srv = Awaited<ReturnType<typeof buildApp>>;
const snap = async (s: Srv) => (await s.app.inject({ method: "GET", url: `${A}/snapshot`, headers: host })).json<SnapshotResponse>().frames;
const render = (s: Srv, payload: object) => s.app.inject({ method: "POST", url: `${A}/render`, headers: host, payload });
const until = async (s: Srv, ok: (f: FrameRow[]) => boolean) => {
  let f = await snap(s);
  for (const end = Date.now() + 30_000; !ok(f) && Date.now() < end; f = await snap(s)) await new Promise((r) => setTimeout(r, 100));
  return f;
};

describe("disk pressure", () => {
  let used = 0.96;
  let s: Srv;
  const lines: string[] = [];
  beforeAll(async () => {
    s = await buildApp({ ...fresh("press"), disk: () => used, log: (l) => lines.push(l) });
  });
  afterAll(() => s.close());

  it("at 95% frames end as failed/store_full and a retry after space is freed renders them (they are not cached as failed)", async () => {
    await render(s, { priority: "viewport" });
    const full = await until(s, (f) => f.every((x) => x.render.status === "failed"));
    expect(full.map((x) => x.render.reason)).toEqual(full.map(() => "store_full"));
    used = 0.5;
    expect((await snap(s)).map((x) => [x.render.status, x.render.reason])).toEqual(full.map(() => ["queued", undefined])); // not failed once space is free
    const ids = full.map((x) => x.id);
    await render(s, { frames: ids }); // an explicit retry of exactly those frames
    const after = await until(s, (f) => f.every((x) => x.render.status === "ok"));
    expect(after.every((x) => x.render.status === "ok")).toBe(true);
  }, 120_000);

  it("at 90% background renders wait with a visible reason and the next request renders them", async () => {
    const t = fresh("low");
    const low = await buildApp({ ...t, disk: () => used });
    try {
      used = 0.92;
      await render(low, { priority: "all" });
      const f = await snap(low);
      expect(f.map((x) => [x.render.status, x.render.reason])).toEqual(f.map(() => ["queued", "storage_low"]));
      used = 0.85; // below 90% the reason is gone: the frames are plainly queued again
      expect((await snap(low)).map((x) => [x.render.status, x.render.reason])).toEqual(f.map(() => ["queued", undefined]));
      used = 0.5;
      await render(low, { priority: "all" });
      expect((await until(low, (g) => g.every((x) => x.render.status === "ok"))).every((x) => x.render.status === "ok")).toBe(true);
    } finally {
      await low.close();
    }
  }, 120_000);

  it("/healthz says how full the disk is", async () => {
    used = 0.92;
    expect((await s.app.inject({ method: "GET", url: "/healthz", headers: host })).json()).toMatchObject({ ok: true, disk: { used: 0.92, state: "low" } });
    used = 0.5;
    expect((await s.app.inject({ method: "GET", url: "/healthz", headers: host })).json()).toMatchObject({ disk: { state: "ok" } });
  });
});

describe("local mode collects garbage on its own", () => {
  it("at 80% it warns and runs gc at once, and leaves a stamp", async () => {
    const lines: string[] = [];
    const t = fresh("tick");
    const s = await buildApp({ ...t, disk: () => 0.85, log: (l) => lines.push(l) });
    try {
      await vi.waitFor(() => expect(lines.join("\n")).toContain('"gc":"disk"')); // after the startup plan
      expect(lines.join("\n")).toContain("disk is over 80% full");
      expect(existsSync(join(t.data, "gc.stamp"))).toBe(true);
    } finally {
      await s.close();
    }
  });
});

describe("gc by last opened", () => {
  const rendered = async (name: string) => {
    const t = fresh(name);
    const s = await buildApp({ ...t, disk: () => 0.5 });
    await render(s, { priority: "viewport" });
    await until(s, (f) => f.every((x) => x.render.status === "ok"));
    await s.close();
    return { db: openDb(join(t.data, "studio.db")), cs: new ContentStore(join(t.data, "store")) };
  };
  const count = (db: ReturnType<typeof openDb>, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  it("drops a render not opened for 30 days only from 90% disk use, keeps its frame and the other renders", async () => {
    const { db, cs } = await rendered("gc-stale");
    try {
      const keys = (db.prepare("SELECT renderKey FROM renders").all() as { renderKey: string }[]).map((r) => r.renderKey);
      expect(keys.length).toBeGreaterThanOrEqual(2);
      db.prepare("UPDATE renders SET openedAt = ? WHERE renderKey = ?").run(Math.floor(Date.now() / 1000) - 31 * 86400, keys[0]!);
      const frames = count(db, "snapshot_frames");
      expect((await gc(db, cs, Date.now(), () => 0.85)).renders).toBe(0);
      expect((await gc(db, cs, Date.now(), () => 0.9)).renders).toBe(1);
      expect(db.prepare("SELECT renderKey FROM renders WHERE renderKey = ?").get(keys[0]!)).toBeUndefined();
      expect(count(db, "renders")).toBe(keys.length - 1);
      expect(count(db, "snapshot_frames")).toBe(frames);
    } finally {
      db.close();
    }
  }, 120_000);

  it("never empties the cache because the disk is full: recently opened renders and their files stay", async () => {
    const { db, cs } = await rendered("gc-full");
    try {
      const old = new Date(Date.now() - 2 * 3600_000);
      for (const f of cs.list()) utimesSync(f.file, old, old);
      const before = [count(db, "renders"), [...cs.list()].length];
      for (let i = 0; i < 2; i++) await gc(db, cs, Date.now(), () => 0.99);
      expect([count(db, "renders"), [...cs.list()].length]).toEqual(before);
    } finally {
      db.close();
    }
  }, 120_000);
});

describe("redact", () => {
  it.each([
    ["Authorization: Bearer abcdefghijklmnop", "abcdefghijklmnop"],
    ["got token ghp_abcdefghijklmnopqrstuvwx", "ghp_abcdefghijklmnopqrstuvwx"],
    ["github_pat_11ABCDEFG0abcdefghijklmnop_x", "github_pat_11ABCDEFG0abcdefghijklmnop_x"],
    ["Cookie: __Host-studio=s3cr3tcookievalue; Path=/", "s3cr3tcookievalue"],
    ["https://x-access-token:ghs_abcdefghijklmnopqrstuvwx@github.com", "ghs_abcdefghijklmnopqrstuvwx"],
  ])("hides the secret in %s", (text, secret) => {
    expect(redact(text)).not.toContain(secret);
  });

  it("leaves plain prose and short words after token alone, hides token= and long digit-bearing values", () => {
    for (const t of ["invalid token signature", "Bearer tokens are not accepted here", "the token expired yesterday", "missing token parameter"]) expect(redact(t)).toBe(t);
    expect(redact("fetch https://h/x?token=abcd1234efgh&y=1")).toBe("fetch https://h/x?token=***&y=1");
    expect(redact("sent token a1b2c3d4e5f6a7b8c9d0e1f2")).toBe("sent token ***");
    expect(redact("GET /cb?access_token=gho_x1y2z3w4&a=1")).toBe("GET /cb?access_token=***&a=1");
    expect(redact("https://h/r?refresh_token=ghr_abcdefgh12 failed")).toBe("https://h/r?refresh_token=*** failed");
  });

  it("a 4xx whose message carries a token is answered without it", async () => {
    const s = await buildApp({ ...fresh("redact"), disk: () => 0.5 });
    try {
      s.app.post("/boom", async () => {
        throw Object.assign(new Error("bad header Authorization: Bearer abcdefghijklmnop"), { statusCode: 400 });
      });
      const r = await s.app.inject({ method: "POST", url: "/boom", headers: host });
      expect(r.statusCode).toBe(400);
      expect(r.body).not.toContain("abcdefghijklmnop");
    } finally {
      await s.close();
    }
  });
});

describe("hosted viewer logs under the outer request id", () => {
  it("trusts x-request-id only for a viewer (repo option), and logs INTERNAL with its stack through the given sink", async () => {
    const lines: string[] = [];
    const id = "req_0123456789abcdef";
    const inner = await buildApp({ ...fresh("inner"), disk: () => 0.5, repo: { id: 7, owner: "alice", name: "shop" }, log: (l) => lines.push(l) });
    const local = await buildApp({ ...fresh("outer"), disk: () => 0.5 });
    try {
      inner.app.get("/boom", async () => {
        throw new Error("kaput");
      });
      const r = await inner.app.inject({ method: "GET", url: "/boom", headers: { host: "127.0.0.1", "x-request-id": id } });
      expect(r.json<{ error: { requestId: string } }>().error.requestId).toBe(id);
      const line = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.requestId === id);
      expect(line).toMatchObject({ level: "error", code: "INTERNAL", message: "kaput", stack: expect.stringContaining("kaput") });
      // a local server never takes an id from the client
      const l = await local.app.inject({ method: "GET", url: `${R}/nope`, headers: { ...host, "x-request-id": id } });
      expect(l.json<{ error: { requestId: string } }>().error.requestId).not.toBe(id);
    } finally {
      await inner.close();
      await local.close();
    }
  });
});
