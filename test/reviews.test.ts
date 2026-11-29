import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/server/app.ts";
import type { ServerEvent } from "../src/server/types.ts";
import { buildFixtureRepo } from "./fixtures/build-repo.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-reviews-"));
const headers = { host: "127.0.0.1:7420" };
let tags: Record<string, string>;
let srv: Awaited<ReturnType<typeof buildApp>>;
const A = "/api/repos/local/fixture/artifacts/fixture";
const events: ServerEvent[] = [];

const send = (method: "GET" | "POST" | "PATCH", url: string, payload?: object) => srv.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
/** Retries a write while the commit still renders (RENDER_PENDING is the contract: the call never waits). */
async function settled(url: string, payload: object) {
  for (let i = 0; i < 300; i++) {
    const r = await send("POST", url, payload);
    if (r.statusCode !== 409 || r.json().error.code !== "RENDER_PENDING") return r;
    await new Promise((x) => setTimeout(x, 200));
  }
  throw new Error("still rendering after 60 s");
}
const review = (sha: string, verdict = "approved") => settled(`${A}/reviews`, { sha, verdict, note: "ok" });
const status = async (ref: string) => {
  for (let i = 0; i < 300; i++) {
    const s = (await send("GET", `${A}/reviews?ref=${ref}`)).json();
    if (!s.pending) return s;
    await new Promise((x) => setTimeout(x, 200));
  }
  throw new Error("still rendering after 60 s");
};

beforeAll(async () => {
  const repo = join(tmp, "fixture");
  tags = buildFixtureRepo(repo);
  srv = await buildApp({ dir: repo, data: join(tmp, "data") });
  srv.subscribe((e) => events.push(e));
}, 60_000);
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("approvals", () => {
  it("none before any review; the first call on an unrendered commit says RENDER_PENDING", async () => {
    expect((await status(tags.c5!)).status).toBe("none");
    const first = await send("POST", `${A}/reviews`, { sha: tags.c5!, verdict: "approved" });
    expect([201, 409]).toContain(first.statusCode);
    if (first.statusCode === 409) expect(first.json().error.code).toBe("RENDER_PENDING");
  }, 120_000);

  it("approve c5 keeps the approval current on the same commit, and stale after a pixel change (c6)", async () => {
    const r = await review(tags.c5!);
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().frames.length).toBeGreaterThan(0);
    expect((await status(tags.c5!)).status).toBe("approved");
    const c6 = await status(tags.c6!);
    expect(c6.status).toBe("stale");
    expect(c6.changedFrames.length).toBe(2);
  }, 120_000);

  it("a later commit with no pixel change keeps the approval current (c6 to c7 is a source-only change)", async () => {
    const r = await review(tags.c6!);
    expect(r.statusCode, r.body).toBe(201);
    const s = await status(tags.c7!);
    expect(s.status).toBe("approved");
    expect(s.review.short).toBe(tags.c6!.slice(0, 7));
  }, 120_000);

  it("a change request is the status until a newer approval; review.changed was emitted", async () => {
    const r = await review(tags.c7!, "changes_requested");
    expect(r.statusCode, r.body).toBe(201);
    expect((await status(tags.c7!)).status).toBe("changes_requested");
    expect((await status(tags.c6!)).status).toBe("approved");
    expect(events.some((e) => e.type === "review" && e.status === "changes_requested")).toBe(true);
  }, 120_000);

  it("a frame that turns from rendered to failed is a change; an older approval's stored null equals failed", async () => {
    expect((await review(tags.c8!)).statusCode).toBe(201);
    const s9 = await status(tags.c9!); // c9 adds a script to f1, so f1 fails
    expect([s9.status, s9.changedFrames]).toEqual(["stale", ["p1/f1"]]);
    const r = await review(tags.c9!);
    expect(r.statusCode, r.body).toBe(201);
    expect((await status(tags.c9!)).status).toBe("approved"); // failed now, failed then
    srv.db.prepare("UPDATE review_frames SET png = NULL WHERE reviewId = ? AND png = 'failed'").run(r.json().review.id);
    expect((await status(tags.c9!)).status).toBe("approved"); // approvals made before failed frames were recorded stored null
  }, 120_000);

  it("the export lists reviews with frame hashes and comments", async () => {
    const j = (await send("GET", `${A}/reviews.json`)).json();
    expect(j.reviews.length).toBeGreaterThanOrEqual(3);
    expect(j.reviews[0].frames.length).toBeGreaterThan(0);
  });
});

describe("comments", () => {
  let id: number;
  const body = (extra: object = {}) => ({ sha: tags.c5!, page: "p1", frame: "f1", body: "Spacing is off", elementPath: "div.summary", ...extra });

  it("creates a comment pinned to an element, lists it, and reports whether the frame changed since", async () => {
    const r = await settled(`${A}/comments`, body());
    expect(r.statusCode, r.body).toBe(201);
    id = r.json().id;
    await settled(`${A}/comments`, body({ elementPath: undefined, x: 412, y: 220, body: "Point comment" }));
    const l = (await send("GET", `${A}/comments?ref=${tags.c5}`)).json();
    expect(l).toMatchObject({ open: 2, resolved: 0 });
    expect(l.comments[0]).toMatchObject({ frame: "f1", anchor: { elementPath: "div.summary" }, frameChangedSince: false });
    expect(l.comments[1].anchor).toEqual({ x: 412, y: 220 });
    // c6 changes f1 (accent colour)
    for (let i = 0; i < 300; i++) {
      const c = (await send("GET", `${A}/comments?ref=${tags.c6}&frame=f1`)).json();
      if (c.comments[0].frameChangedSince !== null) return expect(c.comments[0].frameChangedSince).toBe(true);
      await new Promise((x) => setTimeout(x, 200));
    }
    throw new Error("still rendering");
  }, 120_000);

  it("a comment is not shown at an older commit", async () => {
    expect((await send("GET", `${A}/comments?ref=${tags.c1}`)).json().comments).toHaveLength(0);
  });

  it("resolve sets resolvedSha; a stale expectedState is CONFLICT in the shared error body", async () => {
    const ok = await send("PATCH", `/api/comments/${id}`, { state: "resolved", expectedState: "open", sha: tags.c6 });
    expect(ok.statusCode, ok.body).toBe(200);
    const again = await send("PATCH", `/api/comments/${id}`, { state: "resolved", expectedState: "open" });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatchObject({ code: "CONFLICT", details: { state: "resolved" } });
    expect(again.json().error.requestId).toMatch(/^req_/);
    const l = (await send("GET", `${A}/comments?ref=${tags.c6}&state=resolved`)).json();
    expect(l.comments).toHaveLength(1);
    expect(l.comments[0].resolvedSha).toBe(tags.c6);
    expect((await send("PATCH", "/api/comments/9999", { state: "open" })).json().error.code).toBe("NOT_FOUND");
  });

  it("refuses an over-long body (TOO_LARGE), an unknown frame, a short sha", async () => {
    expect((await send("POST", `${A}/comments`, body({ body: "x".repeat(4001) }))).json().error.code).toBe("TOO_LARGE");
    expect((await send("POST", `${A}/comments`, body({ frame: "nope" }))).json().error.code).toBe("FRAME_NOT_FOUND");
    expect((await send("POST", `${A}/comments`, body({ sha: "c5" }))).json().error.code).toBe("INVALID_ARGUMENT");
  });

  it("resolving without a sha records the current HEAD, not the comment's own commit", async () => {
    const r = await settled(`${A}/comments`, body({ body: "Resolve me at HEAD" }));
    expect(r.statusCode, r.body).toBe(201);
    const ok = await send("PATCH", `/api/comments/${r.json().id}`, { state: "resolved" });
    expect(ok.statusCode, ok.body).toBe(200);
    const l = (await send("GET", `${A}/comments?ref=${tags.c10}&state=resolved`)).json();
    expect(l.comments.find((c: { id: number }) => c.id === r.json().id).resolvedSha).toBe(tags.c10);
  }, 120_000);

  it("a comment made on a merged-in branch commit does not follow the first-parent line (b1 is not shown at c10)", async () => {
    const r = await settled(`${A}/comments`, body({ sha: tags.b1!, frame: "f8", body: "On the branch", elementPath: undefined, x: 5, y: 6 }));
    expect(r.statusCode, r.body).toBe(201);
    expect((await send("GET", `${A}/comments?ref=${tags.b1}&frame=f8`)).json().comments).toHaveLength(1);
    expect((await send("GET", `${A}/comments?ref=${tags.c10}&frame=f8`)).json().comments).toHaveLength(0);
  }, 120_000);

  it("limits posts to 30 a minute with Retry-After", async () => {
    let last;
    for (let i = 0; i < 31; i++) last = await send("POST", `${A}/comments`, body({ body: `n${i}` }));
    expect(last!.statusCode).toBe(429);
    expect(last!.json().error.code).toBe("RATE_LIMITED");
    expect(Number(last!.headers["retry-after"])).toBeGreaterThan(0);
  });
});
