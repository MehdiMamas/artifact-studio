// #59 part 4: the one-repository hub is split into one repository per canvas. Bare folders stand in for GitHub; the dry run writes nothing.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { apply, plan, refusal, render } from "../src/core/git/migrate.ts";
import type { Run } from "../src/core/git/repo.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-migrate-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, env }).toString();
let n = 0;

/**
 * Canvases a (2 commits) and b (1 commit). Tags: b/old on a commit from before b/ existed, a/v1, b/v1,
 * a/v2 on a commit that changed nothing in a/, and a/v3, an annotated tag on that same commit.
 */
function makeHub(branch = "main") {
  const hub = join(tmp, `hub-${++n}`);
  mkdirSync(join(hub, "a"), { recursive: true });
  mkdirSync(join(hub, "b"));
  mkdirSync(join(hub, "notes"));
  git(hub, "init", "-q", "-b", branch);
  const commit = (f: string, text: string, msg: string) => {
    writeFileSync(join(hub, f), text);
    git(hub, "add", "-A");
    git(hub, "commit", "-q", "-m", msg);
  };
  commit("notes/x.txt", "x", "start");
  git(hub, "tag", "b/old");
  commit("a/artifact.json", "{}", "a one");
  git(hub, "tag", "a/v1");
  commit("b/artifact.json", "{}", "b one");
  git(hub, "tag", "b/v1");
  commit("a/page.html", "<p>hi</p>", "a two");
  commit("notes/x.txt", "y", "notes only");
  git(hub, "tag", "a/v2");
  git(hub, "tag", "-a", "a/v3", "-m", "annotated");
  return hub;
}

/** A fake GitHub: repositories by name with their topics; `failPush` makes the push of a ref containing that text fail once. */
function fakeGh(existing: Record<string, string[]> = {}) {
  const repos = new Map(Object.entries(existing));
  const created: string[] = [];
  const state = { failPush: "", failMsg: "remote: denied", viewError: "" };
  const dir = `remote-${++n}`;
  const bare = (repo: string) => join(tmp, dir, `${repo}.git`);
  for (const repo of repos.keys()) execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare(repo)], { env });
  const r: Run = async (cmd, args, cwd) => {
    if (cmd === "git") {
      if (args.includes("push") && state.failPush && args.at(-1)!.includes(state.failPush)) {
        state.failPush = "";
        throw new Error(state.failMsg);
      }
      return execFileSync("git", args, { cwd, env }).toString();
    }
    const repo = args[2]!;
    if (args[1] === "view") {
      if (state.viewError) throw new Error(state.viewError);
      if (!repos.has(repo)) throw new Error("Could not resolve to a Repository");
      return JSON.stringify({ name: repo, repositoryTopics: repos.get(repo)!.map((name) => ({ name })) });
    }
    if (args[1] === "create") {
      created.push(repo);
      repos.set(repo, []);
      execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare(repo)], { env });
    }
    if (args[1] === "edit") repos.get(repo)!.push(args[4]!);
    return "";
  };
  return { r, created, repos, url: bare, state };
}

describe("migrate plan (dry run)", () => {
  it("splits history per folder, carries tags (also on a commit with no folder change, and annotated) and leaves behind a tag from before the folder existed", async () => {
    const g = fakeGh();
    const p = await plan(makeHub(), "me", g.r, g.url);
    expect(p.rows.map((x) => [x.id, x.repo, x.commits, x.tags, x.skippedTags.map((t) => t.tag)])).toEqual([
      ["a", "me/a-canvas", 2, ["a/v1", "a/v2", "a/v3"], []],
      ["b", "me/b-canvas", 1, ["b/v1"], ["b/old"]],
    ]);
    expect(p.rows[0]!.bytes).toBe(2 + 9);
    const text = render(p, false);
    expect(text).toContain("tag b/old left behind: b/ did not exist at that commit");
    expect(text).toContain("Dry run: nothing created");
  });

  it("an existing complete repository is skipped; an existing empty one is to be completed", async () => {
    const g = fakeGh({ "me/b-canvas": ["studio-canvas"], "me/a-canvas": [] });
    const hub = makeHub();
    // make b complete: main and its tag are there
    const first = await plan(hub, "me", g.r, g.url);
    expect(first.rows[1]).toMatchObject({ id: "b", exists: true, hasMain: false });
    await apply(hub, { ...first, rows: [first.rows[1]!] }, g.r, g.url);
    const p = await plan(hub, "me", g.r, g.url);
    expect(p.rows[1]).toMatchObject({ id: "b", skip: "already complete on GitHub" });
    expect(p.rows[0]).toMatchObject({ id: "a", exists: true, hasMain: false, hasTopic: false, missingTags: ["a/v1", "a/v2", "a/v3"] });
    expect(p.rows[0]!.skip).toBeUndefined();
  });

  it("creates nothing and leaves the old hub untouched", async () => {
    const hub = makeHub();
    const g = fakeGh();
    const before = git(hub, "count-objects", "-v") + git(hub, "rev-parse", "HEAD") + git(hub, "branch", "-a");
    await plan(hub, "me", g.r, g.url);
    expect(g.created).toEqual([]);
    expect(git(hub, "count-objects", "-v") + git(hub, "rev-parse", "HEAD") + git(hub, "branch", "-a")).toBe(before);
  });

  it("warns about a dirty hub and refuses to apply; refuses off main", async () => {
    const hub = makeHub();
    const g = fakeGh();
    writeFileSync(join(hub, "a", "new.txt"), "wip");
    const p = await plan(hub, "me", g.r, g.url);
    expect(p.dirty).toBe(1);
    expect(render(p, false)).toContain("warning: the hub has 1 uncommitted file");
    await expect(apply(hub, p, g.r, g.url)).rejects.toThrow(/1 uncommitted file/);
    rmSync(join(hub, "a", "new.txt"));
    git(hub, "checkout", "-q", "-b", "other");
    const q = await plan(hub, "me", g.r, g.url);
    expect(refusal(q)).toMatch(/"other"; only main or master/);
    await expect(apply(hub, q, g.r, g.url)).rejects.toThrow(/only main or master/);
    expect(g.created).toEqual([]);
  });
});

describe("errors are not mistaken for missing things", () => {
  it("a tag push that fails with Authentication failed stops the run, is not reported as left behind, and the topic is not set", async () => {
    const hub = makeHub();
    const g = fakeGh();
    const p = await plan(hub, "me", g.r, g.url);
    g.state.failPush = ":refs/tags/a/v1";
    g.state.failMsg = "fatal: Authentication failed for 'https://github.com/me/a-canvas.git'";
    await expect(apply(hub, p, g.r, g.url)).rejects.toThrow(/Authentication failed[\s\S]*incomplete: me\/a-canvas/);
  });

  it("a refused branch push never sets the topic", async () => {
    const hub = makeHub();
    const g = fakeGh();
    const p = await plan(hub, "me", g.r, g.url);
    g.state.failPush = "refs/heads/main";
    await expect(apply(hub, p, g.r, g.url)).rejects.toThrow(/denied/);
    expect(g.repos.get("me/a-canvas")).toEqual([]);
  });

  it("gh repo view failing for any reason but not-found stops the plan", async () => {
    const g = fakeGh();
    g.state.viewError = "HTTP 401: Bad credentials";
    await expect(plan(makeHub(), "me", g.r, g.url)).rejects.toThrow(/Bad credentials/);
  });

  it("an existing repo whose branch is neither main nor master is refused", async () => {
    const hub = makeHub();
    const g = fakeGh({ "me/a-canvas": [] });
    const seed = join(tmp, `seed-${++n}`);
    mkdirSync(seed);
    git(seed, "init", "-q", "-b", "dev");
    git(seed, "commit", "-q", "--allow-empty", "-m", "old");
    git(seed, "push", "-q", g.url("me/a-canvas"), "dev");
    const p = await plan(hub, "me", g.r, g.url);
    expect(p.rows[0]!.skip).toMatch(/its branch is dev, not main or master; refused/);
    const res = await apply(hub, p, g.r, g.url);
    expect(res.done).toEqual(["me/b-canvas"]);
    expect(git(g.url("me/a-canvas"), "branch", "-a").trim()).toBe("dev");
  });

  it("OS junk files do not make the hub dirty", async () => {
    const hub = makeHub();
    const g = fakeGh();
    for (const f of [".DS_Store", "a/.DS_Store", "Thumbs.db", "desktop.ini"]) writeFileSync(join(hub, f), "");
    expect((await plan(hub, "me", g.r, g.url)).dirty).toBe(0);
  });
});

describe("an existing branch", () => {
  const first = async () => {
    const hub = makeHub();
    const g = fakeGh();
    await apply(hub, await plan(hub, "me", g.r, g.url), g.r, g.url);
    return { hub, g, a: g.url("me/a-canvas") };
  };

  it("ahead of our split: the branch is left alone and a missing tag is still completed", async () => {
    const { hub, g, a } = await first();
    const w = join(tmp, `w-${++n}`);
    git(tmp, "clone", "-q", a, w);
    git(w, "commit", "-q", "--allow-empty", "-m", "theirs");
    git(w, "push", "-q", "origin", "main");
    const tip = git(a, "rev-parse", "main").trim();
    git(a, "tag", "-d", "a/v2");
    const res = await apply(hub, await plan(hub, "me", g.r, g.url), g.r, g.url);
    expect(res.refused).toEqual([]);
    expect(git(a, "rev-parse", "main").trim()).toBe(tip);
    expect(git(a, "tag", "-l").trim().split("\n")).toEqual(["a/v1", "a/v2", "a/v3"]);
  });

  it("behind our split: it is fast-forwarded", async () => {
    const { hub, g, a } = await first();
    git(a, "update-ref", "refs/heads/main", "main~1");
    git(a, "tag", "-d", "a/v3"); // a repository with every tag counts as complete, so one tag is missing here
    expect(git(a, "rev-list", "--count", "main").trim()).toBe("1");
    await apply(hub, await plan(hub, "me", g.r, g.url), g.r, g.url);
    expect(git(a, "rev-list", "--count", "main").trim()).toBe("2");
  });

  it("unrelated history: the row is refused, no topic is set, no tag is pushed, the branch is untouched", async () => {
    const hub = makeHub();
    const g = fakeGh({ "me/a-canvas": [] });
    const a = g.url("me/a-canvas");
    const seed = join(tmp, `seed-${++n}`);
    mkdirSync(seed);
    git(seed, "init", "-q", "-b", "main");
    git(seed, "commit", "-q", "--allow-empty", "-m", "someone else's");
    git(seed, "push", "-q", a, "main");
    const tip = git(a, "rev-parse", "main").trim();
    const res = await apply(hub, await plan(hub, "me", g.r, g.url), g.r, g.url);
    expect(res.done).toEqual(["me/b-canvas"]);
    expect(res.refused).toHaveLength(1);
    expect(res.refused[0]).toMatch(new RegExp(`^me/a-canvas: its main \\(${tip.slice(0, 7)}\\) does not share history with this canvas's split \\(\\w{7}\\); not ours or diverged\\. Nothing changed; rename or fix by hand\\.$`));
    expect(g.repos.get("me/a-canvas")).toEqual([]);
    expect(git(a, "tag", "-l").trim()).toBe("");
    expect(git(a, "rev-parse", "main").trim()).toBe(tip);
  });

  it("splitting the same folder twice gives the same commit", () => {
    const w = join(tmp, `w-${++n}`);
    git(tmp, "clone", "-q", makeHub(), w);
    const one = git(w, "subtree", "split", "--prefix=a", "-b", "s1").trim();
    const two = git(w, "subtree", "split", "--prefix=a", "-b", "s2").trim();
    expect(one).toBe(two);
  });
});

describe("hub branch", () => {
  it("a hub on master migrates, and the canvas repo gets main", async () => {
    const hub = makeHub("master");
    const g = fakeGh();
    const p = await plan(hub, "me", g.r, g.url);
    expect(p.branch).toBe("master");
    expect(refusal(p)).toBeUndefined();
    await apply(hub, p, g.r, g.url);
    expect(git(g.url("me/a-canvas"), "rev-list", "--count", "main").trim()).toBe("2");
  });

  it("an existing canvas repo whose default is master gets master, and the dry run says so; a detached HEAD is refused", async () => {
    const hub = makeHub();
    const g = fakeGh({ "me/a-canvas": ["studio-canvas"] });
    const seed = join(tmp, `seed-${++n}`);
    mkdirSync(seed);
    git(seed, "init", "-q", "-b", "master");
    git(seed, "commit", "-q", "--allow-empty", "-m", "old");
    git(seed, "push", "-q", g.url("me/a-canvas"), "master");
    const p = await plan(hub, "me", g.r, g.url);
    expect(p.rows[0]).toMatchObject({ id: "a", target: "master", hasMain: true });
    expect(p.rows[1]).toMatchObject({ id: "b", target: "main" });
    expect(render(p, false)).toContain("pushes to master, the existing default");
    git(hub, "checkout", "-q", "--detach");
    expect(refusal(await plan(hub, "me", g.r, g.url))).toMatch(/detached HEAD/);
  });
});

describe("migrate apply", () => {
  it("makes private repos with history, topic and tags (annotated too), leaves behind unsplittable tags, never touches the hub", async () => {
    const hub = makeHub();
    const g = fakeGh();
    const p = await plan(hub, "me", g.r, g.url);
    const before = git(hub, "rev-parse", "HEAD") + git(hub, "tag", "-l") + git(hub, "branch", "-a");
    const res = await apply(hub, p, g.r, g.url);
    expect(res.done).toEqual(["me/a-canvas", "me/b-canvas"]);
    expect(g.repos.get("me/a-canvas")).toEqual(["studio-canvas"]);
    const a = g.url("me/a-canvas");
    expect(git(a, "rev-list", "--count", "main").trim()).toBe("2");
    expect(git(a, "tag", "-l").trim().split("\n")).toEqual(["a/v1", "a/v2", "a/v3"]);
    expect(git(a, "ls-tree", "-r", "--name-only", "a/v1").trim()).toBe("artifact.json");
    expect(git(g.url("me/b-canvas"), "tag", "-l").trim()).toBe("b/v1"); // b/old was left behind
    expect(git(hub, "rev-parse", "HEAD") + git(hub, "tag", "-l") + git(hub, "branch", "-a")).toBe(before);
  });

  it("after a failure partway, names the finished and incomplete repositories, and a re-run completes it without a force push", async () => {
    const hub = makeHub();
    const g = fakeGh();
    const p = await plan(hub, "me", g.r, g.url);
    g.state.failPush = ":refs/tags/a/v2";
    await expect(apply(hub, p, g.r, g.url)).rejects.toThrow(/finished: none\nincomplete: me\/a-canvas/);
    expect(git(g.url("me/a-canvas"), "tag", "-l").trim()).toBe("a/v1"); // main and the first tag are there, the rest is not
    const again = await plan(hub, "me", g.r, g.url);
    expect(again.rows[0]).toMatchObject({ exists: true, hasMain: true, hasTopic: true, missingTags: ["a/v2", "a/v3"] });
    const res = await apply(hub, again, g.r, g.url);
    expect(res.done).toEqual(["me/a-canvas", "me/b-canvas"]);
    expect(g.created).toEqual(["me/a-canvas", "me/b-canvas"]); // a was not created twice
    expect(git(g.url("me/a-canvas"), "tag", "-l").trim().split("\n")).toEqual(["a/v1", "a/v2", "a/v3"]);
  });
});
