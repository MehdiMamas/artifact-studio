// #59 part 4: the one-repository hub is split into one repository per canvas. Bare folders stand in for GitHub; the dry run writes nothing.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { apply, plan, render } from "../src/core/git/migrate.ts";
import type { Run } from "../src/core/git/repo.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-migrate-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, env }).toString();

/** A hub with canvases `a` (2 commits, tag a/v1 on the first) and `b` (1 commit, tag b/v1), plus a folder that is not a canvas. */
function makeHub() {
  const hub = join(tmp, `hub-${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(hub, "a"), { recursive: true });
  mkdirSync(join(hub, "b"));
  mkdirSync(join(hub, "notes"));
  git(hub, "init", "-q", "-b", "main");
  const commit = (f: string, text: string, msg: string) => {
    writeFileSync(join(hub, f), text);
    git(hub, "add", "-A");
    git(hub, "commit", "-q", "-m", msg);
  };
  commit("a/artifact.json", "{}", "a one");
  git(hub, "tag", "a/v1");
  commit("b/artifact.json", "{}", "b one");
  git(hub, "tag", "b/v1");
  commit("a/page.html", "<p>hi</p>", "a two");
  commit("notes/x.txt", "x", "not a canvas");
  return hub;
}

const ghStub = (existing: string[], created: string[] = []): Run => async (cmd, args, cwd) => {
  if (cmd === "git") return execFileSync("git", args, { cwd, env }).toString();
  if (args[1] === "view") {
    if (existing.includes(args[2]!)) return "{}";
    throw new Error("Could not resolve to a Repository");
  }
  if (args[1] === "create") {
    created.push(args[2]!);
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(tmp, "remote", `${args[2]}.git`)], { env });
  }
  return "";
};

describe("migrate plan (dry run)", () => {
  it("splits history per folder and carries each canvas's tags", async () => {
    const rows = await plan(makeHub(), "me", ghStub([]));
    expect(rows.map((p) => [p.id, p.repo, p.commits, p.tags, p.exists])).toEqual([
      ["a", "me/a-canvas", 2, ["a/v1"], false],
      ["b", "me/b-canvas", 1, ["b/v1"], false],
    ]);
    expect(rows[0]!.bytes).toBe(2 + 9);
    expect(render(rows, false)).toContain("Dry run: nothing created");
  });

  it("skips a canvas whose repository already exists on GitHub", async () => {
    const rows = await plan(makeHub(), "me", ghStub(["me/b-canvas"]));
    expect(rows[1]).toMatchObject({ id: "b", exists: true, skip: "me/b-canvas already exists on GitHub" });
    expect(rows[0]!.skip).toBeUndefined();
  });

  it("creates nothing and leaves the old hub untouched", async () => {
    const hub = makeHub();
    const created: string[] = [];
    const before = git(hub, "rev-parse", "HEAD") + git(hub, "status", "--porcelain");
    await plan(hub, "me", ghStub([], created));
    expect(created).toEqual([]);
    expect(git(hub, "rev-parse", "HEAD") + git(hub, "status", "--porcelain")).toBe(before);
  });
});

describe("migrate apply", () => {
  it("makes one private repo per canvas with its own history and tags, skips existing ones, and leaves the hub alone", async () => {
    mkdirSync(join(tmp, "remote", "me"), { recursive: true });
    const hub = makeHub();
    const created: string[] = [];
    const r = ghStub(["me/b-canvas"], created);
    const rows = await plan(hub, "me", r);
    const before = git(hub, "rev-parse", "HEAD");
    const done = await apply(hub, rows, r, (repo) => join(tmp, "remote", `${repo}.git`));
    expect(done).toEqual(["me/a-canvas"]);
    expect(created).toEqual(["me/a-canvas"]);
    const remote = join(tmp, "remote", "me", "a-canvas.git");
    expect(git(remote, "rev-list", "--count", "main").trim()).toBe("2");
    expect(git(remote, "tag", "-l").trim()).toBe("a/v1");
    expect(git(remote, "ls-tree", "-r", "--name-only", "a/v1").trim()).toBe("artifact.json"); // the tag is the split commit, folder at the root
    expect(git(hub, "rev-parse", "HEAD")).toBe(before);
  });
});
