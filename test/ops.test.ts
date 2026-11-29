// PR #35 review fixes (issue #13): disk pressure end to end (store_full recovery, the 90% step, local gc and healthz), gc order, redaction, the forwarded request id.
import { cpSync, existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    const ids = full.map((x) => x.id);
    await render(s, { frames: ids }); // an explicit retry of exactly those frames
    const after = await until(s, (f) => f.every((x) => x.render.status === "ok"));
    expect(after.every((x) => x.render.status === "ok")).toBe(true);
  });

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
  });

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
      expect(lines.join("\n")).toContain("disk is over 80% full");
      expect(lines.join("\n")).toContain('"gc":"disk"');
      expect(existsSync(join(t.data, "gc.stamp"))).toBe(true);
    } finally {
      await s.close();
    }
  });
});

describe("gc by last opened", () => {
  it("drops renders not opened for 30 days, keeps the frame, and under pressure evicts the least recently opened first", async () => {
    const t = fresh("gc");
    const s = await buildApp({ ...t, disk: () => 0.5 });
    await render(s, { priority: "viewport" });
    await until(s, (f) => f.every((x) => x.render.status === "ok"));
    await s.close();
    const db = openDb(join(t.data, "studio.db"));
    try {
      const cs = new ContentStore(join(t.data, "store"));
      const keys = (db.prepare("SELECT renderKey FROM renders").all() as { renderKey: string }[]).map((r) => r.renderKey);
      expect(keys.length).toBeGreaterThanOrEqual(3);
      const day = 86400;
      const t0 = Math.floor(Date.now() / 1000);
      keys.forEach((k, i) => db.prepare("UPDATE renders SET openedAt = ? WHERE renderKey = ?").run(i === 0 ? t0 - 31 * day : t0 - (keys.length - i) * 60, k));
      const frames = (db.prepare("SELECT COUNT(*) AS n FROM snapshot_frames").get() as { n: number }).n;
      expect(gc(db, cs).renders).toBe(1);
      expect((db.prepare("SELECT renderKey FROM renders WHERE renderKey = ?").get(keys[0]!))).toBeUndefined();
      expect((db.prepare("SELECT COUNT(*) AS n FROM snapshot_frames").get() as { n: number }).n).toBe(frames);

      const left = () => (db.prepare("SELECT COUNT(*) AS n FROM renders").get() as { n: number }).n;
      const old = new Date(Date.now() - 2 * 3600_000);
      for (const f of cs.list()) utimesSync(f.file, old, old);
      gc(db, cs, Date.now(), () => (left() > keys.length - 2 ? 0.85 : 0.5), 1); // one at a time until two are gone in all (the stale one counts)
      expect(db.prepare("SELECT renderKey FROM renders ORDER BY openedAt").all().map((r) => (r as { renderKey: string }).renderKey)).toEqual(keys.slice(2));
    } finally {
      db.close();
    }
  });

  it("when the disk stays full of other things the cache is not wiped: nothing freed keeps the renders, and at most half the store goes", async () => {
    const t = fresh("evict-cap");
    const s = await buildApp({ ...t, disk: () => 0.5 });
    await render(s, { priority: "viewport" });
    await until(s, (f) => f.every((x) => x.render.status === "ok"));
    await s.close();
    const db = openDb(join(t.data, "studio.db"));
    try {
      const cs = new ContentStore(join(t.data, "store"));
      const n = () => (db.prepare("SELECT COUNT(*) AS n FROM renders").get() as { n: number }).n;
      const before = n();
      gc(db, cs, Date.now(), () => 0.85, 1000); // files are younger than the grace period: a round frees no bytes
      expect(n()).toBe(before);
      const old = new Date(Date.now() - 2 * 3600_000);
      const total = [...cs.list()].reduce((a, f) => a + f.size, 0);
      for (const f of cs.list()) utimesSync(f.file, old, old);
      const freed = gc(db, cs, Date.now(), () => 0.85, 1).bytes; // used() never drops
      expect(n()).toBeGreaterThan(0);
      expect(freed).toBeLessThan(total);
    } finally {
      db.close();
    }
  });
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
