import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classify } from "../src/core/compare/compare.ts";
import type { SideFrame } from "../src/core/compare/compare.ts";
import { buildApp } from "../src/server/app.ts";
import type { CompareResponse, SourceDiffResponse } from "../src/server/types.ts";
import { buildFixtureRepo } from "./fixtures/build-repo.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-compare-"));
const host = { host: "127.0.0.1:7420" };
const R = "/api/repos/local";
let tags: Record<string, string>;
let srv: Awaited<ReturnType<typeof buildApp>>;
let A: string;

beforeAll(async () => {
  const repo = join(tmp, "fixture");
  tags = buildFixtureRepo(repo);
  srv = await buildApp({ dir: repo, data: join(tmp, "data") });
  A = `${R}/fixture/artifacts/fixture`;
}, 60_000);
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

type App = Awaited<ReturnType<typeof buildApp>>;
const get = (s: App, url: string) => s.app.inject({ method: "GET", url, headers: host });
/** Asks until every frame is rendered: the endpoint never waits for a render. */
async function until(s: App, url: string): Promise<CompareResponse> {
  for (let i = 0; i < 300; i++) {
    const res = await get(s, url);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<CompareResponse>();
    if (body.status === "complete") return body;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("still pending after 60 s");
}
const cmp = (base: string, head: string, page = "p1") => until(srv, `${A}/compare?base=${base}&head=${head}&page=${page}`);
const zero = { added: 0, removed: 0, modified: 0, resized: 0, moved: 0, sourceOnly: 0, failed: 0, unchanged: 0 };
const ids = (r: CompareResponse, c: string) => r.frames.filter((f) => f.class === c).map((f) => f.id);

describe("classification on the fixture repository", () => {
  it("c1 against no base: everything is added", async () => {
    expect((await cmp("none", tags.c1!)).summary).toEqual({ ...zero, added: 6 });
  }, 120_000);

  it.each([
    ["c1", "c2", { added: 1, unchanged: 6 }],
    ["c2", "c3", { removed: 1, unchanged: 6 }],
    ["c3", "c4", { moved: 1, unchanged: 5 }],
    ["c4", "c5", { resized: 1, unchanged: 5 }],
    ["c5", "c6", { modified: 2, unchanged: 4 }],
    ["c6", "c7", { sourceOnly: 1, unchanged: 5 }],
    ["c7", "c8", { added: 1, removed: 1, unchanged: 5 }],
    ["c8", "c9", { failed: 1, unchanged: 5 }],
  ])("%s to %s", async (a, b, want) => {
    expect((await cmp(tags[a]!, tags[b]!)).summary).toEqual({ ...zero, ...want });
  }, 120_000);

  it("c1 against c9 adds up to every frame on either side, and c10 against its first parent", async () => {
    const r = await cmp(tags.c1!, tags.c9!);
    expect(Object.values(r.summary).reduce((n, v) => n + v, 0)).toBe(r.frames.length);
    const last = await cmp(`${tags.c10}^1`, tags.c10!);
    expect(ids(last, "added")).toEqual(["f8"]);
  }, 120_000);

  it("the changed frames carry pixels and regions", async () => {
    const f = (await cmp(tags.c5!, tags.c6!)).frames.find((x) => x.id === "f1")!;
    expect(f.class).toBe("modified");
    expect(f.pixels!.changed).toBeGreaterThan(0);
    expect(f.pixels!.regions.length).toBeGreaterThan(0);
    expect(f.pixels!.regions.length).toBeLessThanOrEqual(20);
  });

  it("answers from the comparisons table the second time", async () => {
    await cmp(tags.c5!, tags.c6!);
    const db = new (await import("node:sqlite")).DatabaseSync(join(tmp, "data", "studio.db"));
    const n = () => (db.prepare("SELECT count(*) AS n FROM comparisons").get() as { n: number }).n;
    const before = n();
    expect(before).toBeGreaterThan(0);
    const again = await get(srv, `${A}/compare?base=${tags.c5}&head=${tags.c6}&page=p1`);
    expect(again.json<CompareResponse>().status).toBe("complete");
    expect(n()).toBe(before);
    db.close();
  });

  it("a page that is in neither side is 404", async () => {
    expect((await get(srv, `${A}/compare?base=${tags.c1}&head=${tags.c2}&page=nope`)).statusCode).toBe(404);
  });
});

describe("source diff", () => {
  it("shows the file diff, the manifest fields and the changed dependency", async () => {
    await cmp(tags.c5!, tags.c6!);
    const res = await get(srv, `${A}/source-diff?base=${tags.c5}&head=${tags.c6}&frame=f1&page=p1`);
    expect(res.statusCode, res.body).toBe(200);
    const d = res.json<SourceDiffResponse>();
    expect(d.file).toBe("design/pages/p1/frames/f1.html");
    expect(d.deps.map((x) => x.path)).toEqual(["design/shared/tokens.css"]);
    expect(d.deps[0]!.add).toBeGreaterThan(0);
  });
});

describe("params are checked at the boundary", () => {
  it.each([
    ["no head", "base=none"],
    ["an option-looking ref", "base=--output=x&head=HEAD"],
    ["shell characters", "base=none&head=a;rm"],
    ["a ref that is not there", "base=none&head=nope"],
    ["the working tree as the older side", "base=WORKTREE&head=WORKTREE"],
  ])("%s is refused", async (_n, q) => {
    expect([400, 404]).toContain((await get(srv, `${A}/compare?${q}&page=p1`)).statusCode);
    expect([400, 404]).toContain((await get(srv, `${A}/source-diff?${q}&frame=f1`)).statusCode);
  });

  it("an unknown artifact is 404", async () => {
    expect((await get(srv, `${R}/fixture/artifacts/zz/compare?base=none&head=HEAD`)).statusCode).toBe(404);
  });
});

describe("classify", () => {
  const f = (o: Partial<SideFrame> = {}): SideFrame => ({ id: "a", title: "A", src: "a.html", x: 0, y: 0, w: 10, h: 10, status: "ok", png: "p1", key: "k1", ...o });
  it("takes the first matching class", () => {
    expect(classify(f({ status: "failed" }), f({ w: 20 }))).toBe("failed");
    expect(classify(undefined, f())).toBe("added");
    expect(classify(f(), undefined)).toBe("removed");
    expect(classify(f(), f({ w: 20, png: "p2" }))).toBe("resized");
    expect(classify(f(), f({ png: "p2", x: 5 }))).toBe("modified");
    expect(classify(f(), f({ x: 5 }))).toBe("moved");
    expect(classify(f(), f({ key: "k2" }))).toBe("source-only");
    expect(classify(f(), f({ title: "B" }))).toBe("source-only");
    expect(classify(f(), f())).toBe("unchanged");
    expect(classify(f({ status: "queued" }), f())).toBe("pending");
  });
  it("treats a different PNG with no changed pixel as equal", () => {
    expect(classify(f(), f({ png: "p2" }), { changed: 0, ratio: 0, regions: [] })).toBe("unchanged");
  });
});

describe("the first proof", () => {
  it("one modified, one added, one removed, one unchanged, and the same hashes after a checkout", async () => {
    const repo = join(tmp, "proof");
    mkdirSync(join(repo, "pages/p/frames"), { recursive: true });
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: repo, encoding: "utf8" }).trim();
    const html = (t: string, c: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${t}</title><style>body{color:${c};margin:20px}</style></head><body><h1>${t}</h1></body></html>`;
    const frame = (id: string, i: number) => ({ id, title: id, src: `frames/${id}.html`, x: i * 500, y: 0, w: 400, h: 300 });
    const put = (n: string, t: string) => writeFileSync(join(repo, `pages/p/frames/${n}.html`), t);
    const manifest = (...names: string[]) => {
      writeFileSync(join(repo, "artifact.json"), JSON.stringify({ schemaVersion: 1, id: "proof", title: "Proof", pages: ["p"] }));
      writeFileSync(join(repo, "pages/p/page.json"), JSON.stringify({ id: "p", title: "P", frames: names.map(frame) }));
    };
    g("init", "-q");
    manifest("one", "two", "three");
    put("one", html("one", "#111"));
    put("two", html("two", "#222"));
    put("three", html("three", "#333"));
    g("add", "-A");
    g("commit", "-qm", "a");
    manifest("one", "two", "four");
    put("one", html("one changed", "#c00"));
    put("four", html("four", "#444"));
    rmSync(join(repo, "pages/p/frames/three.html"));
    g("add", "-A");
    g("commit", "-qm", "b");
    const [a, b] = [g("rev-parse", "HEAD~1"), g("rev-parse", "HEAD")];
    const s = await buildApp({ dir: repo, data: join(tmp, "data2") });
    try {
      const r = await until(s, `${R}/proof/artifacts/proof/compare?base=${a}&head=${b}&page=p`);
      expect(r.summary).toEqual({ ...zero, modified: 1, added: 1, removed: 1, unchanged: 1 });
      // Render A again from a fresh data folder after checking it out: the same PNG hashes.
      g("checkout", "-q", a);
      const s2 = await buildApp({ dir: repo, data: join(tmp, "data3") });
      try {
        const r2 = await until(s2, `${R}/proof/artifacts/proof/compare?base=none&head=${a}&page=p`);
        const before = new Map(r.frames.filter((f) => f.a).map((f) => [f.id, f.a!.png]));
        expect(r2.frames).toHaveLength(3);
        for (const f of r2.frames) expect(f.b!.png, f.id).toBe(before.get(f.id));
      } finally {
        await s2.close();
      }
    } finally {
      await s.close();
    }
  }, 180_000);
});
