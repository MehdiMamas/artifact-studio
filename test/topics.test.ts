// Topic tags (issue #56): git tags `<artifact>/topic/<slug>/start|end` read as topics, listed on commits, compared by name.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagsOf } from "../src/core/compare/git.ts";
import { topicsOf } from "../src/core/compare/topics.ts";
import { buildApp } from "../src/server/app.ts";
import type { CommitsResponse, CompareResponse, TopicsResponse } from "../src/server/types.ts";
import { buildFixtureRepo } from "./fixtures/build-repo.ts";

const day = (n: number) => `2026-01-${String(n).padStart(2, "0")}T00:00:00Z`;
const tag = (name: string, n: number) => ({ name: `p/topic/${name}`, sha: String(n).padStart(40, "0"), date: day(n) });
const shaOf = (n: number) => String(n).padStart(40, "0");
// Stands in for `git rev-list`: the zero-padded shas order like their numbers.
const members = async (from: string, to: string) => [1, 2, 3, 4, 5, 6].map(shaOf).filter((x) => x >= from && (to === "HEAD" || x <= to));

describe("topicsOf", () => {
  it("E1: a start with no end is open and counts to the newest commit", async () => {
    const [t] = await topicsOf([tag("a/start", 2)], members);
    expect(t).toMatchObject({ slug: "a", state: "open", commits: 5, reopened: false });
    expect(t!.pairs[0]!.end).toBeUndefined();
  });

  it("a start and an end make a done topic that counts the commits between them", async () => {
    const [t] = await topicsOf([tag("a/start", 2), tag("a/end", 4)], members);
    expect(t).toMatchObject({ state: "done", commits: 3 });
    expect(t!.pairs[0]!.start.short).toBe("0".repeat(7));
  });

  it("E7: a reopened topic groups by slug and orders its pairs by number", async () => {
    const [t] = await topicsOf([tag("a/end-2", 6), tag("a/start-2", 5), tag("a/end", 2), tag("a/start", 1)], members);
    expect(t).toMatchObject({ slug: "a", reopened: true, state: "done", commits: 4 });
    expect(t!.pairs.map((p) => p.n)).toEqual([1, 2]);
  });

  it("an unknown date is not 0: it neither swaps a pair nor sorts first", async () => {
    const r = await topicsOf([{ ...tag("a/start", 3), date: "" }, tag("a/end", 4), tag("b/start", 1), tag("b/end", 2)], members);
    expect(r.map((t) => t.slug)).toEqual(["a", "b"]);
    expect(r[0]).toMatchObject({ state: "done", commits: 2 });
    expect(r[0]!.pairs[0]!.swapped).toBeUndefined();
    expect((await topicsOf([{ ...tag("c/start", 1), date: "" }], members))[0]!.date).toBe("");
  });

  it("E8: an end tag older than its start is flagged and its range counts the other way", async () => {
    const [t] = await topicsOf([tag("a/start", 4), tag("a/end", 2)], members);
    expect(t).toMatchObject({ state: "check", commits: 3 });
    expect(t!.pairs[0]!.swapped).toBe(true);
  });

  it("E10: topics that share commits name each other", async () => {
    const r = await topicsOf([tag("a/start", 1), tag("a/end", 3), tag("b/start", 3), tag("b/end", 5), tag("c/start", 6), tag("c/end", 6)], members);
    expect(r.find((t) => t.slug === "a")!.sharesWith).toEqual(["b"]);
    expect(r.find((t) => t.slug === "c")!.sharesWith).toEqual([]);
  });

  it("E5: a name that breaks the slug rule, and an end with no start, are ignored", async () => {
    expect(await topicsOf([{ ...tag("My Topic/start", 1) }, tag("Caps/start", 1), tag("a/end", 2)], members)).toEqual([]);
  });
});

describe("tags in a repository", () => {
  const tmp = mkdtempSync(join(tmpdir(), "studio-topics-"));
  const repo = join(tmp, "fixture");
  let shas: Record<string, string>;
  let srv: Awaited<ReturnType<typeof buildApp>>;
  let outside: string;
  const git = (...a: string[]) =>
    execFileSync("git", a, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "F", GIT_AUTHOR_EMAIL: "f@example.invalid", GIT_COMMITTER_NAME: "F", GIT_COMMITTER_EMAIL: "f@example.invalid" } }).trim();
  const host = { host: "127.0.0.1:7420" };
  const A = "/api/repos/local/fixture/artifacts/fixture";
  const get = (url: string) => srv.app.inject({ method: "GET", url, headers: host });

  beforeAll(async () => {
    shas = buildFixtureRepo(repo);
    git("tag", "-a", "-m", "start", "fixture/topic/change-view/start", shas.c3!); // annotated
    git("tag", "fixture/topic/change-view/end", shas.c6!); // lightweight
    // A commit that touches nothing of the canvas, tagged as the start of another topic.
    writeFileSync(join(repo, "README.md"), "outside\n");
    git("add", "README.md");
    git("commit", "-qm", "outside the canvas");
    outside = git("rev-parse", "HEAD");
    git("tag", "-a", "-m", "tour", "fixture/topic/tour/start", outside);
    // An orphan: tagged, then no branch holds it.
    git("checkout", "-q", "--detach", shas.c10!);
    writeFileSync(join(repo, "README.md"), "orphan\n");
    git("add", "README.md");
    git("commit", "-qm", "orphan");
    git("tag", "fixture/topic/lost/start", "HEAD");
    git("checkout", "-q", "main");
    git("tag", "someone-else/topic/x/start", shas.c1!);
    git("tag", "fixture/topic/old/start", shas.c1!); // a canvas commit far past a short window
    // A tag of a tag, made with mktag (git tag would peel it); for-each-ref peels it all the way to the commit.
    const inner = git("rev-parse", "refs/tags/fixture/topic/change-view/start");
    const outer = execFileSync("git", ["mktag"], { cwd: repo, encoding: "utf8", input: `object ${inner}\ntype tag\ntag nested\ntagger F <f@example.invalid> 1767225600 +0000\n\nnested\n` }).trim();
    git("update-ref", "refs/tags/fixture/topic/nested/start", outer);
    git("tag", `fixture/topic/${"a".repeat(90)}/end`, shas.c2!); // a name past the ref limit
    srv = await buildApp({ dir: repo, data: join(tmp, "data") });
  }, 60_000);
  afterAll(async () => {
    await srv.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("tagsOf follows annotated tags to their commit, keeps lightweight and orphan tags, and ignores other prefixes", async () => {
    const t = Object.fromEntries((await tagsOf(repo, "fixture")).map((x) => [x.name, x.sha]));
    expect(t["fixture/topic/change-view/start"]).toBe(shas.c3);
    expect(t["fixture/topic/change-view/end"]).toBe(shas.c6);
    expect(t["fixture/topic/lost/start"]).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(t).some((n) => n.startsWith("someone-else"))).toBe(false);
    expect(await tagsOf(repo, "bad id;")).toEqual([]);
  });

  it("tagsOf reads each date from the same listing, follows a tag of a tag all the way, skips names past the ref limit, and can keep only a ref's history", async () => {
    const all = await tagsOf(repo, "fixture");
    const names = all.map((x) => x.name);
    expect(all.find((x) => x.name === "fixture/topic/nested/start")!.sha).toBe(shas.c3);
    expect(names.some((n) => n.length > 100)).toBe(false);
    for (const x of all) expect(Date.parse(x.date)).toBeGreaterThan(0);
    const upToC5 = (await tagsOf(repo, "fixture", shas.c5!)).map((x) => x.name);
    expect(upToC5).toContain("fixture/topic/change-view/start");
    expect(upToC5).not.toContain("fixture/topic/change-view/end"); // on c6
    expect(upToC5).not.toContain("fixture/topic/tour/start"); // after c10
  });

  it("the commits route carries each commit's tags and lists a tagged commit that does not touch the canvas, flagged", async () => {
    const r = (await get(`${A}/commits`)).json<CommitsResponse>();
    const by = (sha: string) => r.commits.find((c) => c.sha === sha);
    expect(by(shas.c3!)!.tags!.sort()).toEqual(["fixture/topic/change-view/start", "fixture/topic/nested/start"]);
    expect(by(shas.c3!)!.tagOnly).toBeUndefined();
    expect(by(shas.c4!)!.tags).toBeUndefined();
    expect(by(outside)).toMatchObject({ tagOnly: true, tags: ["fixture/topic/tour/start"], frames: 0, changed: null });
    expect(r.commits.filter((c) => !c.tagOnly).map((c) => c.subject.split(":")[0])).toEqual(["c10", "c9", "c8", "c7", "c6", "c5", "c4", "c3", "c2", "c1"]);
  });

  it("a tagged canvas commit past the limit is a normal row, not tag-only; tags only show on the history of ref", async () => {
    const r = (await get(`${A}/commits?limit=3`)).json<CommitsResponse>();
    const old = r.commits.find((c) => c.sha === shas.c1)!;
    expect(old.tags).toEqual(["fixture/topic/old/start"]);
    expect(old.tagOnly).toBeUndefined();
    expect(old.frames).toBeGreaterThan(0);
    expect(r.commits.find((c) => c.sha === outside)!.tagOnly).toBe(true); // still touches nothing here
    const at = (await get(`${A}/commits?ref=${shas.c5}`)).json<CommitsResponse>();
    expect(at.commits.flatMap((c) => c.tags ?? []).sort()).toEqual(["fixture/topic/change-view/start", "fixture/topic/nested/start", "fixture/topic/old/start"]);
  });

  it("the topics route groups the tags", async () => {
    const r = (await get(`${A}/topics`)).json<TopicsResponse>();
    expect(r.topics.map((t) => t.slug).sort()).toEqual(["change-view", "lost", "nested", "old", "tour"]);
    const cv = r.topics.find((t) => t.slug === "change-view")!;
    expect(cv).toMatchObject({ state: "done", commits: 4 });
    expect(cv.pairs[0]!.start.tag).toBe("fixture/topic/change-view/start");
    expect(r.topics.find((t) => t.slug === "lost")!.state).toBe("open");
  });

  it("compare takes tag names as refs, an annotated tag too", async () => {
    let r: CompareResponse;
    for (let i = 0; ; i++) {
      r = (await get(`${A}/compare?${new URLSearchParams({ base: "fixture/topic/change-view/start", head: "fixture/topic/change-view/end" })}`)).json<CompareResponse>();
      if (r.status === "complete" || i > 100) break;
      await new Promise((x) => setTimeout(x, 200));
    }
    expect(r.base!.sha).toBe(shas.c3);
    expect(r.head.sha).toBe(shas.c6);
  }, 60_000);

  it("E4: a deleted tag is REF_NOT_FOUND; E6: a tag name past the limit is INVALID_ARGUMENT", async () => {
    const q = (b: string) => get(`${A}/compare?${new URLSearchParams({ base: b, head: "HEAD" })}`);
    const gone = await q("fixture/topic/old-thing/end");
    expect(gone.statusCode).toBe(404);
    expect(gone.json().error.code).toBe("REF_NOT_FOUND");
    const long = await q(`fixture/topic/${"a".repeat(90)}/end`);
    expect(long.statusCode).toBe(400);
    expect(long.json().error.code).toBe("INVALID_ARGUMENT");
  });
});
