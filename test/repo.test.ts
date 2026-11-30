// #59 PR1: the repository model against real git on temp folders (a bare repository stands in for GitHub) and a stubbed gh.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checks, classify, cloneCanvas, createCanvas, folderFor, gitOk, hasOrigin, listCanvases, nameOk, onOrigin, originOf, push, repoOfUrl, unpushed } from "../src/core/git/repo.ts";
import type { Run } from "../src/core/git/repo.ts";

const exec = promisify(execFile);
const tmp = realTmp();
function realTmp() {
  return mkdtempSync(join(tmpdir(), "studio-repo-"));
}
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const git = async (cwd: string, ...args: string[]) => (await exec("git", args, { cwd, env: ENV })).stdout;

/** git is real; GitHub is the folder `remotes/<owner>/<name>.git`; gh answers from `calls`. */
function fake(opts: { ghOut?: Record<string, string>; fail?: (args: string[]) => string | undefined } = {}) {
  const calls: string[] = [];
  const r: Run = async (cmd, args, cwd) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    const bad = opts.fail?.(args);
    if (bad) throw new Error(bad);
    if (cmd === "gh") {
      if (args[0] === "repo" && args[1] === "create") {
        const bare = join(tmp, "remotes", `${args[2]}.git`);
        mkdirSync(bare, { recursive: true });
        await git(bare, "init", "--bare", "-b", "main");
        return "";
      }
      return opts.ghOut?.[args.join(" ")] ?? "";
    }
    // A clone of "https://github.com/o/n.git" reads the bare folder; blobless filters need server config, so they are dropped here.
    const a = args.filter((x) => x !== "--filter=blob:none").map((x) => x.replace(/^https:\/\/github\.com\/(.+)\.git$/, join(tmp, "remotes", "$1.git")));
    return (await exec("git", a, { cwd, env: ENV })).stdout;
  };
  return { r, calls };
}

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("pure helpers", () => {
  it("classifies git failures", () => {
    expect(classify("fatal: unable to access 'https://github.com/x': Could not resolve host: github.com")).toBe("offline");
    expect(classify("! [rejected] main -> main (non-fast-forward)")).toBe("not-fast-forward");
    expect(classify("remote: Permission to x denied")).toBe("refused");
    expect(classify("fatal: unable to access 'https://github.com/x/': The requested URL returned error: 403")).toBe("refused");
    expect(classify("git@github.com: Permission denied (publickey).")).toBe("refused");
    expect(classify("remote: HTTP 401")).toBe("refused");
  });
  it("accepts lowercase names with single dashes only", () => {
    for (const ok of ["a", "claude-node", "v8-1"]) expect(nameOk(ok)).toBe(true);
    for (const bad of ["", "A", "a--b", "-a", "a b", "a/b", "x".repeat(61)]) expect(nameOk(bad)).toBe(false);
  });
  it("needs git 2.25", () => {
    expect(gitOk("git version 2.25.0")).toBe(true);
    expect(gitOk("git version 2.24.9")).toBe(false);
    expect(gitOk("git version 3.0.1")).toBe(true);
  });
  it("names the folder after the canvas, and after owner-name when another owner has the same name", () => {
    const all = [{ owner: "me", name: "menu" }, { owner: "sam", name: "menu" }, { owner: "sam", name: "kiosk" }];
    expect(folderFor(all[0]!, all, "me")).toBe("menu");
    expect(folderFor(all[1]!, all, "me")).toBe("sam-menu");
    expect(folderFor(all[2]!, all, "me")).toBe("kiosk");
  });
  it("reads owner/repo from https and ssh urls", () => {
    expect(repoOfUrl("https://github.com/me/x-canvas.git")).toBe("me/x-canvas");
    expect(repoOfUrl("git@github.com:me/x-canvas.git")).toBe("me/x-canvas");
    expect(repoOfUrl("/tmp/bare.git")).toBeUndefined();
  });
});

describe("first-run checks", () => {
  const run = (o: Record<string, string | Error>): Run => async (cmd, args) => {
    const v = o[`${cmd} ${args.join(" ")}`];
    if (v === undefined || v instanceof Error) throw v ?? new Error("command not found");
    return v;
  };
  const good = { "git --version": "git version 2.51.0", "gh --version": "gh version 2.80.0\nx", "gh auth status": "Logged in to github.com\n - Token scopes: 'gist', 'repo'", "git config --get-regexp ^credential\\..*helper$": "credential.https://github.com.helper !/usr/bin/gh auth git-credential", "git config user.name": "T", "git config user.email": "t@t" };
  it("passes when everything is there", async () => {
    expect((await checks(run(good))).map((c) => c.ok)).toEqual([true, true, true, true, true]);
  });
  it("passes a fine-grained token (no scopes line) when it can list repos, and asks for a name and email", async () => {
    const fine = { ...good, "gh auth status": "Logged in to github.com", "gh api user/repos?per_page=1 --jq length": "1" };
    expect((await checks(run(fine))).find((x) => x.id === "auth")!.ok).toBe(true);
    expect((await checks(run({ ...fine, "gh api user/repos?per_page=1 --jq length": new Error("403") }))).find((x) => x.id === "auth")!.ok).toBe(false);
    expect((await checks(run({ ...good, "git config user.email": new Error("unset") }))).find((x) => x.id === "identity")).toMatchObject({ ok: false });
  });
  it("names the command for a missing gh and skips the sign-in check", async () => {
    const c = await checks(run({ ...good, "gh --version": new Error("x") }));
    expect(c.find((x) => x.id === "gh")).toMatchObject({ ok: false });
    expect(c.find((x) => x.id === "gh")!.fix[0]).toMatch(/brew install gh|winget install --id GitHub.cli --scope user/);
    expect(c.find((x) => x.id === "auth")!.ok).toBe(false);
  });
  it("asks for the repo scope when the token has none", async () => {
    const c = await checks(run({ ...good, "gh auth status": "Logged in to github.com\n - Token scopes: 'gist'" }));
    expect(c.find((x) => x.id === "auth")).toMatchObject({ ok: false, fix: ["gh auth refresh -s repo"] });
  });
  it("offers gh auth login when signed out, and setup-git when git has no helper", async () => {
    const c = await checks(run({ ...good, "gh auth status": new Error("not logged in"), "git config --get-regexp ^credential\\..*helper$": "" }));
    expect(c.find((x) => x.id === "auth")!.fix).toEqual(["gh auth login"]);
    expect(c.find((x) => x.id === "helper")).toMatchObject({ ok: false, fix: ["gh auth setup-git"] });
  });
  it("refuses a git older than 2.25", async () => {
    expect((await checks(run({ ...good, "git --version": "git version 2.20.1" }))).find((x) => x.id === "git")!.ok).toBe(false);
  });
});

describe("the canvas list", () => {
  it("joins own repos and shared ones, keeping only <name>-canvas", async () => {
    const own = JSON.stringify([{ name: "a-canvas", owner: { login: "me" }, isPrivate: true, pushedAt: "2026-11-30T10:00:00Z" }, { name: "other", owner: { login: "me" } }]);
    const shared = JSON.stringify({ name: "menu-canvas", owner: "sam", private: true, pushed_at: "2026-11-29T10:00:00Z" });
    const { r } = fake({ ghOut: { "repo list me --topic studio-canvas -L 200 --json name,owner,isPrivate,pushedAt": own } });
    const seen: string[] = [];
    const run: Run = async (cmd, args, cwd) => {
      seen.push(args.join(" "));
      if (args[0] === "api") return shared;
      return r(cmd, args, cwd);
    };
    const list = await listCanvases("me", run).catch((e: Error) => e);
    // The exact gh arguments are the module's choice; what matters is the shape that comes out or an error that names the call.
    if (list instanceof Error) throw new Error(`${list.message}\n${seen.join("\n")}`);
    expect(list.map((c) => c.repo).sort()).toEqual(["me/a-canvas", "sam/menu-canvas"]);
    expect(list.find((c) => c.repo === "sam/menu-canvas")!.mine).toBe(false);
  });
});

describe("clone, create and push against a bare remote", () => {
  const hub = join(tmp, "hub");
  const bare = (repo: string) => join(tmp, "remotes", `${repo}.git`);

  beforeAll(() => mkdirSync(hub, { recursive: true }));

  it("creates a canvas: repo, topic, clone, first commit, pushed", async () => {
    const { r, calls } = fake();
    const dir = await createCanvas(hub, "me", "alpha", [], r);
    expect(dir).toBe(join(hub, "alpha"));
    expect(calls).toContain("gh repo create me/alpha-canvas --private");
    expect(calls).toContain("gh repo edit me/alpha-canvas --add-topic studio-canvas");
    expect(existsSync(join(dir, "artifact.json"))).toBe(true);
    expect((await git(bare("me/alpha-canvas"), "log", "--format=%s")).trim()).toBe("alpha v1 wip: new canvas");
    expect(hasOrigin(dir)).toBe(true);
    expect((await unpushed(dir, r)).commits).toEqual([]);
  });

  it("refuses a name that exists on GitHub or on disk, before touching anything", async () => {
    const { r, calls } = fake();
    await expect(createCanvas(hub, "me", "beta", [{ repo: "me/beta-canvas", owner: "me", name: "beta", private: true, pushedAt: "", mine: true }], r)).rejects.toThrow(/already exists/);
    mkdirSync(join(hub, "plain"));
    await expect(createCanvas(hub, "me", "plain", [], r)).rejects.toThrow(/already exists/);
    await expect(createCanvas(hub, "me", "Bad Name", [], r)).rejects.toThrow(/lowercase/);
    expect(calls.filter((c) => c.startsWith("gh"))).toEqual([]);
  });

  it("a retry after a failed push finishes the canvas, reusing the empty repository it made", async () => {
    const first = fake({ fail: (a) => (a[0] === "push" ? "fatal: unable to access: Could not resolve host: github.com" : undefined) });
    await expect(createCanvas(hub, "me", "gamma", [], first.r)).rejects.toThrow(/resolve host/);
    // On a real laptop the clone's origin is the GitHub url; here it is pointed back at the bare folder.
    await git(join(hub, "gamma"), "config", `url.${bare("me/gamma-canvas")}.pushInsteadOf`, "https://github.com/me/gamma-canvas.git");
    await git(join(hub, "gamma"), "remote", "set-url", "origin", "https://github.com/me/gamma-canvas.git");
    const retry = fake({ fail: (a) => (a[0] === "repo" && a[1] === "create" ? "name already exists on this account" : a[0] === "api" ? "HTTP 409: Git Repository is empty" : undefined) });
    const dir = await createCanvas(hub, "me", "gamma", [], retry.r);
    expect(retry.calls).toContain("gh repo edit me/gamma-canvas --add-topic studio-canvas");
    expect((await unpushed(dir, retry.r)).commits).toEqual([]);
    expect((await git(bare("me/gamma-canvas"), "log", "--format=%s")).trim()).toBe("gamma v1 wip: new canvas");
  });

  it("an interrupted clone leaves no folder behind", async () => {
    const { r } = fake({ fail: (a) => (a[0] === "clone" ? "fatal: unable to access: Could not resolve host: github.com" : undefined) });
    await expect(cloneCanvas(hub, "me/gone-canvas", "gone", r)).rejects.toThrow(/resolve host/);
    expect(readdirSync(hub).filter((n) => n.includes("gone"))).toEqual([]);
  });

  it("clones into the folder and refuses one that exists", async () => {
    const { r } = fake();
    const other = join(tmp, "hub2");
    const dest = await cloneCanvas(other, "me/alpha-canvas", "alpha", r);
    expect(await originOf(dest, r)).toContain("remotes/me/alpha-canvas.git");
    await expect(cloneCanvas(other, "me/alpha-canvas", "alpha", r)).rejects.toThrow(/already exists/);
  });

  it("counts unpushed commits and the lightweight tags on them, and pushes both atomically", async () => {
    const { r } = fake();
    const dir = join(hub, "alpha");
    writeFileSync(join(dir, "note.txt"), "x");
    await git(dir, "add", "-A");
    await git(dir, "commit", "-m", "alpha v2: more");
    await git(dir, "tag", "alpha/v2");
    const u = await unpushed(dir, r);
    expect(u.commits).toHaveLength(1);
    expect(u.tags).toEqual(["alpha/v2"]);
    const sha = u.commits[0]!;
    expect(await onOrigin(dir, sha, r)).toBe("no");
    expect(await push(dir, r)).toEqual({ state: "pushed" });
    expect((await git(bare("me/alpha-canvas"), "tag", "-l")).trim()).toBe("alpha/v2");
    expect(await onOrigin(dir, sha, r)).toBe("yes");
    expect((await unpushed(dir, r)).commits).toEqual([]);
  });

  it("says queued with no network, and rejected (not-fast-forward) when GitHub is ahead", async () => {
    const dir = join(hub, "alpha");
    writeFileSync(join(dir, "n2.txt"), "y");
    await git(dir, "add", "-A");
    await git(dir, "commit", "-m", "local");
    const offline = fake({ fail: (a) => (a[0] === "push" ? "fatal: unable to access: Could not resolve host: github.com" : undefined) });
    expect(await push(dir, offline.r)).toMatchObject({ state: "queued" });
    // Someone else pushes first.
    const other = join(tmp, "other");
    await exec("git", ["clone", bare("me/alpha-canvas"), other], { env: ENV });
    writeFileSync(join(other, "theirs.txt"), "z");
    await git(other, "add", "-A");
    await git(other, "commit", "-m", "theirs");
    await git(other, "push", "origin", "HEAD");
    const { r } = fake();
    expect(await push(dir, r)).toMatchObject({ state: "rejected", notFastForward: true });
    // The local commit is still there: nothing was lost.
    expect(readFileSync(join(dir, "n2.txt"), "utf8")).toBe("y");
    expect((await unpushed(dir, r)).commits).toHaveLength(1);
  });

  it("a detached HEAD is skipped, never thrown", async () => {
    const dir = join(hub, "alpha");
    await git(dir, "checkout", "--detach");
    const { r } = fake();
    expect(await push(dir, r)).toEqual({ state: "detached" });
    await git(dir, "checkout", "main");
  });

  it("a folder with no origin says so and never reports unpushed work as pushed", async () => {
    const solo = join(tmp, "solo");
    mkdirSync(solo);
    await git(solo, "init", "-b", "main");
    expect(hasOrigin(solo)).toBe(false);
    expect(await originOf(solo)).toBeUndefined();
    expect(await onOrigin(solo, "0".repeat(40))).toBe("none");
  });
});
