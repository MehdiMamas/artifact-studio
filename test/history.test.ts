// History (issue #4): the timeline, branches, merge parents, merge base and commits no branch holds.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/server/app.ts";
import type { BranchesResponse, CommitsResponse, CompareResponse } from "../src/server/types.ts";
import { buildFixtureRepo } from "./fixtures/build-repo.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-history-"));
const host = { host: "127.0.0.1:7420" };
const A = "/api/repos/local/fixture/artifacts/fixture";
let tags: Record<string, string>;
let orphan: string;
let srv: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  const repo = join(tmp, "fixture");
  tags = buildFixtureRepo(repo);
  const git = (...a: string[]) =>
    execFileSync("git", a, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "f@example.invalid", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "f@example.invalid" } }).trim();
  const page = join(repo, "design/pages/p1/page.json");
  const move = () => writeFileSync(page, readFileSync(page, "utf8").replace(/"x": (\d+)/, (_, x) => `"x": ${Number(x) + 10}`));
  // checkout-v2 leaves main at c8 with one commit of its own: 1 ahead, 3 behind (b1, c9, c10).
  git("checkout", "-q", "-b", "checkout-v2", tags.c8!);
  move();
  git("commit", "-qam", "move a frame on checkout-v2");
  // no-art deletes the artifact.
  git("checkout", "-q", "-b", "no-art", tags.c10!);
  git("rm", "-rq", "design");
  git("commit", "-qm", "drop the design folder");
  // bad breaks the manifest's schema.
  git("checkout", "-q", "-b", "bad", tags.c10!);
  const man = join(repo, "design/artifact.json");
  writeFileSync(man, readFileSync(man, "utf8").replace('"schemaVersion": 1,', '"schemaVersion": 1, "extra": 1,'));
  git("commit", "-qam", "break the manifest");
  // A commit no branch holds, as a force-push leaves behind.
  git("checkout", "-q", "--detach", tags.c10!);
  move();
  git("commit", "-qam", "pushed, then force-pushed away");
  orphan = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  srv = await buildApp({ dir: repo, data: join(tmp, "data") });
}, 60_000);
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

const get = (url: string) => srv.app.inject({ method: "GET", url, headers: host });
const ok = async <T>(url: string): Promise<T> => {
  const res = await get(url);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<T>();
};
async function until(url: string): Promise<CompareResponse> {
  for (let i = 0; i < 300; i++) {
    const body = await ok<CompareResponse>(url);
    if (body.status === "complete") return body;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("still pending after 60 s");
}
const subjects = (r: CommitsResponse) => r.commits.map((c) => c.subject.split(":")[0]);

describe("timeline", () => {
  it("lists the first-parent line with kinds, authors and frame counts", async () => {
    const r = await ok<CommitsResponse>(`${A}/commits`);
    expect(subjects(r)).toEqual(["c10", "c9", "c8", "c7", "c6", "c5", "c4", "c3", "c2", "c1"]);
    const [c10] = r.commits;
    expect(c10!.kind).toBe("merge");
    expect(r.commits.at(-1)).toMatchObject({ kind: "first", frames: 6, author: "Fixture" });
    expect(r.commits.filter((c) => c.kind)).toHaveLength(2);
    expect(c10!.frames).toBe(7);
    expect(r.commits.some((c) => c.side)).toBe(false);
  }, 60_000);

  it("all commits adds the branch commit, marked as off the line", async () => {
    const r = await ok<CommitsResponse>(`${A}/commits?all=true`);
    expect(r.commits).toHaveLength(11);
    expect(r.commits.filter((c) => c.side).map((c) => c.subject.split(":")[0])).toEqual(["b1"]);
  });

  it("follows another branch, and marks an invalid manifest", async () => {
    expect(subjects(await ok<CommitsResponse>(`${A}/commits?ref=feature`)).slice(0, 2)).toEqual(["b1", "c8"]);
    const bad = await ok<CommitsResponse>(`${A}/commits?ref=bad`);
    expect(bad.commits[0]).toMatchObject({ subject: "break the manifest", kind: "invalid" });
  });

  it("shows how many frames changed once the comparison has been made", async () => {
    const before = await ok<CommitsResponse>(`${A}/commits`);
    expect(before.commits.find((c) => c.sha === tags.c9)!.changed).toBeNull();
    await until(`${A}/compare?base=${tags.c8}&head=${tags.c9}&page=p1`);
    const after = await ok<CommitsResponse>(`${A}/commits`);
    expect(after.commits.find((c) => c.sha === tags.c9)!.changed).toBe(1);
  }, 120_000);

  it("a range is not a ref: history?ref=feature...HEAD lists nothing", async () => {
    expect((await ok<CommitsResponse>(`${A}/commits?ref=feature...HEAD`)).commits).toEqual([]);
  });

  it("refuses a ref that could be read as an option", async () => {
    expect((await get(`${A}/commits?ref=--all`)).statusCode).toBe(400);
  });
});

describe("branches", () => {
  it("lists each branch with ahead and behind against the checked-out one", async () => {
    const r = await ok<BranchesResponse>(`${A}/branches`);
    expect(r.current).toBe("main");
    expect(r.branches[0]).toMatchObject({ name: "main", sha: tags.c10, ahead: 0, behind: 0, hasArtifact: true });
    const by = Object.fromEntries(r.branches.map((b) => [b.name, b]));
    expect(by["checkout-v2"]).toMatchObject({ ahead: 1, behind: 3, hasArtifact: true });
    expect(by.feature).toMatchObject({ ahead: 0, behind: 2 });
    expect(by["no-art"]).toMatchObject({ ahead: 1, hasArtifact: false });
  });
});

describe("compare across history", () => {
  it("two branches: the merge base and how far B is ahead and behind A", async () => {
    const r = await until(`${A}/compare?base=main&head=checkout-v2&page=p1`);
    expect(r.mergeBase).toEqual({ sha: tags.c8, short: tags.c8!.slice(0, 7), ahead: 1, behind: 3 });
    // Tip against tip: f8 only exists on main, so it shows as removed.
    expect(r.frames.find((f) => f.id === "f8")?.class).toBe("removed");
  }, 120_000);

  it("a merge head names its parents for the Parent menu", async () => {
    const r = await until(`${A}/compare?base=${tags.c9}&head=${tags.c10}&page=p1`);
    expect(r.parents?.map((p) => p.sha)).toEqual([tags.c9, tags.b1]);
    expect(r.parents?.[1]?.name).toBe("feature");
    expect(r.mergeBase?.behind).toBe(0);
  }, 120_000);

  it("a commit on no branch is marked", async () => {
    const r = await until(`${A}/compare?base=${tags.c10}&head=${orphan}&page=p1`);
    expect(r.head.orphan).toBe(true);
    expect(r.base?.orphan).toBeUndefined();
  }, 120_000);

  it("a working-tree head has no merge base and no parents", async () => {
    const r = await until(`${A}/compare?base=${tags.c10}&head=WORKTREE&page=p1`);
    expect(r.mergeBase).toBeNull();
    expect(r.parents).toBeUndefined();
  }, 120_000);
});
