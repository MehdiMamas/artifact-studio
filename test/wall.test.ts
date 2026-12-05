// The blueprint wall (#101 phase 2): missing tiles, approval kept across a restart, compare, and a pinned comment on a tile.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/server/app.ts";

const tmp = mkdtempSync(join(realpathSync(tmpdir()), "studio-wall-"));
const repo = join(tmp, "shop");
const data = join(tmp, "data");
const headers = { host: "127.0.0.1:7420" };
const A = "/api/repos/local/shop/artifacts/shop";
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8", env: gitEnv }).trim();
const put = (rel: string, text: string) => {
  const p = join(repo, "design", rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};
const sc = (id: string, then = "ok") => ({ id, label: id.toUpperCase(), trigger: "t", given: "g", when: "w", then, steps: [{ action: "click", target: "button" }] });
const scenarios = (page: string, journey: string, list: ReturnType<typeof sc>[]) => put(`blueprint/scenarios/${page}.scenarios.json`, JSON.stringify({ page, title: page, journey, scenarios: list }));
const index = (ids: string[]) => put("apps/wall/index.json", JSON.stringify({ v: 5, entries: Object.fromEntries(ids.map((i) => [i, { id: i, type: "story" }])) }));
const commit = (m: string) => {
  git("add", "-A");
  git("commit", "-q", "-m", m);
  return git("rev-parse", "HEAD");
};
let srv: Awaited<ReturnType<typeof buildApp>>;
let c1: string;
let c2: string;
const open = () => buildApp({ dir: repo, data });
const send = (method: "GET" | "POST", url: string, payload?: object) => srv.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const tiles = (w: any) => w.rows.flatMap((r: any) => r.tiles);
const tile = (w: any, page: string, id: string) => tiles(w).find((t: any) => t.page === page && t.id === id);

beforeAll(async () => {
  mkdirSync(repo, { recursive: true });
  put("artifact.json", `${JSON.stringify({ schemaVersion: 1, id: "shop", title: "Shop", pages: ["p1"] })}\n`);
  put("pages/p1/page.json", `${JSON.stringify({ id: "p1", title: "Page", frames: [] })}\n`);
  git("init", "-q", "-b", "main");
  scenarios("cart", "Buying", [sc("add"), sc("empty"), sc("coupon"), sc("remove")]);
  scenarios("checkout", "Paying", [sc("pay"), sc("fail")]);
  index(["cart--add", "checkout--pay"]); // 2 of 6 built
  c1 = commit("c1");
  scenarios("cart", "Buying", [sc("add", "changed"), sc("empty"), sc("coupon"), sc("extra")]); // add changed, remove gone, extra new
  c2 = commit("c2");
  srv = await open();
}, 60_000);
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the wall", () => {
  it("2 of 6 built shows 4 grey tiles, in one row per journey", async () => {
    const w = (await send("GET", `${A}/wall?ref=${c1}`)).json();
    expect(w.counts).toMatchObject({ total: 6, built: 2, missing: 4, approved: 0 });
    expect(w.rows.map((r: any) => r.journey)).toEqual(["Buying", "Paying"]);
    expect(tiles(w).filter((t: any) => t.state === "missing")).toHaveLength(4);
    expect(tile(w, "cart", "add").url).toContain("id=cart--add");
    expect(tile(w, "cart", "empty").url).toBeUndefined();
  });

  it("a canvas with no scenarios has no wall", async () => {
    const r = await send("GET", `${A}/wall?ref=HEAD~2`).catch(() => undefined);
    expect(r === undefined || r.statusCode >= 400).toBe(true);
  });

  it("approving a tile touches only that tile, and survives a server restart", async () => {
    expect((await send("POST", `${A}/wall/approve`, { page: "cart", scenario: "add", approved: true, ref: c1 })).statusCode).toBe(200);
    expect((await send("POST", `${A}/wall/approve`, { page: "cart", scenario: "empty", approved: true, ref: c1 })).statusCode).toBe(400);
    await srv.close();
    srv = await open();
    const w = (await send("GET", `${A}/wall?ref=${c1}`)).json();
    expect(w.counts.approved).toBe(1);
    expect(tile(w, "cart", "add").approval).toMatchObject({ stale: false });
    expect(tile(w, "checkout", "pay").approval).toBeNull();
    expect(tile(w, "cart", "empty").approval).toBeNull();
  });

  it("an approval goes stale when the tile changes, and can be withdrawn", async () => {
    const w = (await send("GET", `${A}/wall?ref=${c2}`)).json();
    expect(tile(w, "cart", "add").approval.stale).toBe(true);
    expect(w.counts.approved).toBe(0);
    await send("POST", `${A}/wall/approve`, { page: "cart", scenario: "add", approved: false });
    expect(tile((await send("GET", `${A}/wall?ref=${c2}`)).json(), "cart", "add").approval).toBeNull();
  });

  it("compare marks changed, new and removed tiles", async () => {
    const w = (await send("GET", `${A}/wall?ref=${c2}&base=${c1}`)).json();
    expect(w.changes).toEqual({ new: 1, changed: 1, removed: 1 });
    expect(tile(w, "cart", "add").change).toBe("changed");
    expect(tile(w, "cart", "extra").change).toBe("new");
    expect(tile(w, "cart", "remove").change).toBe("removed");
    expect(tile(w, "cart", "remove").url).toBeUndefined();
    expect(tile(w, "cart", "empty").change).toBe("same");
    expect(tile(w, "checkout", "pay").change).toBe("same");
  });

  it("a pinned comment lands on its tile only", async () => {
    const r = await send("POST", `${A}/comments`, { sha: c2, page: "wall:cart", frame: "empty", body: "Needs an empty state" });
    expect(r.statusCode, r.body).toBe(201);
    expect((await send("POST", `${A}/comments`, { sha: c2, page: "wall:cart", frame: "nope", body: "x" })).statusCode).toBe(404);
    const w = (await send("GET", `${A}/wall?ref=${c2}`)).json();
    expect(tile(w, "cart", "empty").comments).toEqual({ open: 1, resolved: 0 });
    expect(tile(w, "cart", "add").comments).toEqual({ open: 0, resolved: 0 });
    expect(tile(w, "checkout", "pay").comments.open).toBe(0);
    const list = (await send("GET", `${A}/comments?ref=${c2}&page=wall:cart&frame=empty`)).json();
    expect(list.comments).toHaveLength(1);
    expect(list.comments[0]).toMatchObject({ body: "Needs an empty state", frameChangedSince: false });
    // the canvas's own comment list and reviews.json do not carry wall comments
    expect((await send("GET", `${A}/comments?ref=${c2}`)).json().comments).toHaveLength(0);
    expect((await send("GET", `${A}/reviews.json`)).json().comments).toHaveLength(0);
  });

  it("a scenario with a bad field goes to problems and the rest of the wall still loads", async () => {
    scenarios("bad", "Broken", [sc("ok"), { ...sc("nolabel"), label: 5 } as never, { ...sc("nosteps"), steps: "click" } as never]);
    const c3 = commit("c3");
    const w = (await send("GET", `${A}/wall?ref=${c3}`)).json();
    expect(w.problems).toHaveLength(2);
    expect(w.problems.join()).toMatch(/nolabel.*label/);
    expect(w.problems.join()).toMatch(/nosteps.*steps/);
    expect(tile(w, "bad", "ok")).toBeDefined();
    expect(tile(w, "bad", "nolabel")).toBeUndefined();
  });

  it("framed scenarios (a frame and its blob sha) are built when the index lists their story, and the tile hash follows the frame sha", async () => {
    const framed = (sha: string) => put("blueprint/scenarios/home.scenarios.json", JSON.stringify({ page: "home", title: "Home", journey: "Start", scenarios: [{ ...sc("default"), frame: "pages/screens/frames/home-default.html", frameSha: sha }] }));
    index(["cart--add", "checkout--pay", "home--default"]);
    framed("a".repeat(40));
    const c4 = commit("c4");
    framed("b".repeat(40));
    const c5 = commit("c5");
    const w4 = (await send("GET", `${A}/wall?ref=${c4}`)).json();
    expect(tile(w4, "home", "default").state).not.toBe("missing");
    const w5 = (await send("GET", `${A}/wall?ref=${c5}`)).json();
    expect(tile(w5, "home", "default").hash).not.toBe(tile(w4, "home", "default").hash);
  });

  it("a framed tile's hash follows the frame and shared/ in git, not the stored frameSha", async () => {
    const stale = "c".repeat(40); // frameSha is left unchanged on purpose
    put("blueprint/scenarios/home.scenarios.json", JSON.stringify({ page: "home", title: "Home", journey: "Start", scenarios: [{ ...sc("default"), frame: "pages/screens/frames/home-default.html", frameSha: stale }] }));
    put("pages/screens/frames/home-default.html", "<p>one</p>");
    put("shared/s.css", "a{}");
    const f1 = commit("f1");
    put("pages/screens/frames/home-default.html", "<p>two</p>");
    const f2 = commit("f2");
    put("shared/s.css", "b{}");
    const f3 = commit("f3");
    const h = async (r: string) => tile((await send("GET", `${A}/wall?ref=${r}`)).json(), "home", "default").hash;
    const [h1, h2, h3] = [await h(f1), await h(f2), await h(f3)];
    expect(h2).not.toBe(h1); // frame changed
    expect(h3).not.toBe(h2); // shared/ changed
    expect(await h(f3)).toBe(h3);
  });

  it("hosted: withdrawing an approval needs a signed-in user", async () => {
    const hosted = await buildApp({ dir: repo, data: join(tmp, "hosted"), repo: { id: 1, owner: "local", name: "shop" } });
    try {
      const go = (h: Record<string, string>) => hosted.app.inject({ method: "POST", url: `${A}/wall/approve`, headers: { ...headers, ...h }, payload: { page: "cart", scenario: "add", approved: false } });
      expect((await go({})).statusCode).toBe(401);
      expect((await go({ "x-studio-user": JSON.stringify({ githubId: 5, login: "u" }) })).statusCode).toBe(200);
    } finally {
      await hosted.close();
    }
  });
});
