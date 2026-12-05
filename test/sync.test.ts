// #59 PR2: the fetch poller (ahead/behind on My canvases) and the Sync action, against bare folders standing in for GitHub.
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Run } from "../src/core/git/repo.ts";
import { buildApp } from "../src/server/app.ts";
import type { CanvasRow } from "../src/server/canvases.ts";

const exec = promisify(execFile);
const tmp = mkdtempSync(join(tmpdir(), "studio-sync-"));
const host = { host: "127.0.0.1:7420" };
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, env }).toString();
const bare = (repo: string) => join(tmp, "remotes", `${repo}.git`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean | Promise<boolean>, ms = 9000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(150)) if (await f()) return true;
  return false;
}

const listed: { name: string; owner: { login: string }; isPrivate: boolean; pushedAt: string }[] = [];
const calls: string[] = [];
let slowFetch: string | undefined; // a folder whose fetch takes a while, to make two fetches meet
const fetching = new Map<string, number>();
let overlap = false;
const stub: Run = async (cmd, args, cwd) => {
  calls.push(`${cmd} ${args.join(" ")}`);
  if (cmd === "git" && args[0] === "fetch" && cwd) {
    const n = (fetching.get(cwd) ?? 0) + 1;
    fetching.set(cwd, n);
    if (n > 1) overlap = true;
    try {
      if (cwd === slowFetch) await wait(1500);
      return await real(cmd, args, cwd);
    } finally {
      fetching.set(cwd, fetching.get(cwd)! - 1);
    }
  }
  return real(cmd, args, cwd);
};
const real: Run = async (cmd, args, cwd) => {
  if (cmd === "gh") {
    if (args[0] === "api" && args[1] === "user") return "me\n";
    if (args[0] === "repo" && args[1] === "list") return JSON.stringify(listed);
    return "";
  }
  // `insteadOf` would change what `git remote get-url` answers, so the network commands get it for that one call only.
  let a = args;
  if (cwd && ["fetch", "push"].includes(args[0]!)) {
    const url = (await exec("git", ["remote", "get-url", "origin"], { cwd, env })).stdout.trim();
    a = ["-c", `url.${url.replace(/^https:\/\/github\.com\/(.+)\.git$/, join(tmp, "remotes", "$1.git"))}.insteadOf=${url}`, ...args];
  }
  return (await exec("git", a, { cwd, env })).stdout;
};

const hub = join(tmp, "hub");
const dir = (n: string) => join(hub, n);

/** A canvas on "GitHub" (a bare repository) and a clone of it in the hub. */
function canvas(n: string) {
  const repo = `me/${n}-canvas`;
  mkdirSync(bare(repo), { recursive: true });
  git(bare(repo), "init", "--bare", "-b", "main");
  const work = mkdtempSync(join(tmp, "work-"));
  cpSync("test/fixtures/valid", work, { recursive: true });
  writeFileSync(join(work, "artifact.json"), JSON.stringify({ schemaVersion: 1, id: n, title: n, pages: ["v2", "v1"] }));
  writeFileSync(join(work, "shared.txt"), "one\n");
  git(work, "init", "-b", "main");
  git(work, "add", "-A");
  git(work, "commit", "-m", "v1");
  git(work, "remote", "add", "origin", bare(repo));
  git(work, "push", "origin", "main");
  git(hub, "clone", bare(repo), n);
  git(dir(n), "remote", "set-url", "origin", `https://github.com/${repo}.git`);
  listed.push({ name: `${n}-canvas`, owner: { login: "me" }, isPrivate: true, pushedAt: "2026-11-30T10:00:00Z" });
}
/** Someone else's commit on GitHub. */
function theirs(n: string, file: string, text: string) {
  const w = mkdtempSync(join(tmp, "theirs-"));
  git(w, "clone", bare(`me/${n}-canvas`), "c");
  writeFileSync(join(w, "c", file), text);
  git(join(w, "c"), "add", "-A");
  git(join(w, "c"), "commit", "-m", `theirs ${file}`);
  git(join(w, "c"), "push", "origin", "HEAD:main");
}
function mine(n: string, file: string, text: string, msg = `mine ${file}`) {
  writeFileSync(join(dir(n), file), text);
  git(dir(n), "add", "-A");
  git(dir(n), "commit", "-m", msg);
}

let srv: Awaited<ReturnType<typeof buildApp>>;
const post = (url: string, payload: object = {}) => srv.app.inject({ method: "POST", url, headers: host, payload });
const row = async (n: string) => (await srv.app.inject({ method: "GET", url: "/api/canvases", headers: host })).json<{ canvases: CanvasRow[] }>().canvases.find((x) => x.folder === n)!;
// A commit made by the test is pushed in the background; Sync answers 409 while that push runs, so ask again until it is done.
const sync = async (n: string) => {
  for (const end = Date.now() + 20000; ; await wait(100)) {
    const res = await post(`/api/canvases/${n}/sync`);
    if (res.statusCode !== 409 || Date.now() > end) return res.json<{ result: string; message?: string }>();
  }
};

beforeAll(async () => {
  mkdirSync(hub);
  for (const n of ["alpha", "beta", "gamma", "delta", "eps", "zeta", "theta", "iota"]) canvas(n);
  theirs("alpha", "new.txt", "from github\n"); // GitHub moved on before Studio started
  srv = await buildApp({ dir: hub, data: join(tmp, "data"), log: () => {}, requireOrigin: true, run: stub });
}, 120000);
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("fetch poller and Sync", { timeout: 60000 }, () => {
  it("fetches at start, and the row says behind 1 without anyone pressing anything", async () => {
    expect(await until(async () => (await row("alpha")).behind === 1)).toBe(true);
    // The poller fetches the canvases one after another, so alpha can be done before the rest: wait for the count instead of reading it once.
    const fetches = () => calls.filter((c) => c.startsWith("git fetch")).length;
    expect(await until(() => fetches() >= 5)).toBe(true); // one per canvas
    expect(existsSync(join(dir("alpha"), "new.txt"))).toBe(false); // a fetch never touches the files
  });

  it("only behind: Sync fast-forwards", async () => {
    expect((await sync("alpha")).result).toBe("fast-forwarded");
    expect(readFileSync(join(dir("alpha"), "new.txt"), "utf8")).toBe("from github\n");
    expect(await row("alpha")).toMatchObject({ behind: 0, diverged: false });
    expect((await sync("alpha")).result).toBe("up-to-date");
  });

  it("only behind with a dirty tree: fast-forwards when the files do not overlap, waits when they do", async () => {
    theirs("beta", "b.txt", "b\n");
    writeFileSync(join(dir("beta"), "scratch.txt"), "mine, untracked");
    expect((await sync("beta")).result).toBe("fast-forwarded");
    expect(readFileSync(join(dir("beta"), "scratch.txt"), "utf8")).toBe("mine, untracked");
    theirs("beta", "shared.txt", "theirs\n");
    writeFileSync(join(dir("beta"), "shared.txt"), "my edit\n");
    const w = await sync("beta");
    expect(w.result).toBe("waiting");
    expect(w.message).toMatch(/Commit or discard/);
    expect(readFileSync(join(dir("beta"), "shared.txt"), "utf8")).toBe("my edit\n");
    expect((await row("beta")).sync?.result).toBe("waiting");
    expect((await row("beta")).behind).toBe(1);
  });

  it("diverged: the row says so, Sync rebases, moves the tag and sends the commit", async () => {
    mine("gamma", "g.txt", "g\n", "gamma v2");
    git(dir("gamma"), "tag", "gamma/v2");
    theirs("gamma", "other.txt", "o\n");
    expect((await sync("gamma")).result).toBe("rebased");
    expect(git(dir("gamma"), "rev-parse", "gamma/v2").trim()).toBe(git(dir("gamma"), "rev-parse", "HEAD").trim());
    expect(await until(() => git(bare("me/gamma-canvas"), "log", "--format=%s").includes("gamma v2"))).toBe(true);
    expect(await until(() => git(bare("me/gamma-canvas"), "tag", "-l").trim() === "gamma/v2", 30000)).toBe(true); // the tag follows the commit
    expect(git(bare("me/gamma-canvas"), "log", "--format=%s").split("\n")).toContain("theirs other.txt"); // theirs is kept: nothing was forced
    expect(calls.some((c) => /--force|\+refs|-f\b/.test(c) && c.startsWith("git push"))).toBe(false);
  });

  it("a rebase conflict is aborted and the folder is left as it was", async () => {
    mine("delta", "shared.txt", "mine\n", "delta mine");
    theirs("delta", "shared.txt", "theirs\n");
    const head = git(dir("delta"), "rev-parse", "HEAD").trim();
    const r = await sync("delta");
    expect(r.result).toBe("conflict");
    expect(r.message).toMatch(/left this folder as it was/);
    expect(git(dir("delta"), "rev-parse", "HEAD").trim()).toBe(head);
    expect(git(dir("delta"), "status", "--porcelain").trim()).toBe("");
    expect(existsSync(join(dir("delta"), ".git", "rebase-merge"))).toBe(false);
    expect(readFileSync(join(dir("delta"), "shared.txt"), "utf8")).toBe("mine\n");
    expect(git(bare("me/delta-canvas"), "log", "--format=%s")).not.toContain("delta mine");
    const rw = await row("delta");
    expect(rw.sync?.result).toBe("conflict");
    expect(rw.diverged).toBe(true);
  });

  it("a diverged folder with uncommitted edits waits instead of rebasing", async () => {
    mine("eps", "e.txt", "e\n", "eps mine");
    theirs("eps", "t.txt", "t\n");
    writeFileSync(join(dir("eps"), "scratch.txt"), "x");
    expect((await sync("eps")).result).toBe("waiting");
    expect(git(dir("eps"), "log", "--format=%s", "-1").trim()).toBe("eps mine");
  });

  it("a conflict message goes away once nothing is behind any more", async () => {
    git(dir("delta"), "reset", "--hard", "@{u}"); // the person resolved it by hand
    const rw = await row("delta");
    expect(rw.behind).toBe(0);
    expect(rw.sync).toBeUndefined();
  });

  it("a rejected push does not block the rebased commits: Sync clears it and they reach GitHub with their tags", async () => {
    await wait(4500); // the commit watcher's first look only records HEAD; a commit made before it is not an event
    mine("zeta", "z.txt", "z\n", "zeta v2");
    git(dir("zeta"), "tag", "zeta/v2");
    theirs("zeta", "t.txt", "t\n");
    expect(await until(async () => (await row("zeta")).push === "rejected", 20000)).toBe(true);
    expect((await sync("zeta")).result).toBe("rebased");
    expect(await until(() => git(bare("me/zeta-canvas"), "log", "--format=%s").includes("zeta v2"), 20000)).toBe(true);
    // The commit reaches GitHub first and its tag after, so wait for the tag too.
    const tagIsHead = () => git(bare("me/zeta-canvas"), "tag", "-l", "--points-at", git(dir("zeta"), "rev-parse", "HEAD").trim()).trim() === "zeta/v2";
    expect(await until(tagIsHead, 20000)).toBe(true);
    expect((await row("zeta")).push).not.toBe("rejected");
  });

  it("a rebase that fails for another reason says so with git's own words, not 'conflict'", async () => {
    mine("theta", "h.txt", "h\n", "theta mine");
    theirs("theta", "t.txt", "t\n");
    writeFileSync(join(dir("theta"), ".git", "hooks", "pre-rebase"), "#!/bin/sh\necho no rebasing today >&2\nexit 1\n", { mode: 0o755 });
    const r = await sync("theta");
    expect(r.result).toBe("failed");
    expect(r.message).toMatch(/rebase failed/i);
    expect(r.message).toMatch(/rebas/);
    expect(git(dir("theta"), "log", "--format=%s", "-1").trim()).toBe("theta mine");
    expect((await row("theta")).sync?.result).toBe("failed");
  });

  it("when the commit count changes the tags cannot follow: the result and the row say so", async () => {
    mine("iota", "same.txt", "same\n", "iota mine");
    git(dir("iota"), "tag", "iota/v2");
    theirs("iota", "same.txt", "same\n"); // the same change on GitHub: the rebase drops mine
    const r = await sync("iota");
    expect(r.result).toBe("rebased");
    expect(r.message).toMatch(/iota\/v2/);
    expect((await row("iota")).sync).toMatchObject({ result: "note" });
  });

  it("Sync waits for the poller's fetch of the same folder: two fetches never meet", async () => {
    theirs("alpha", "later.txt", "l\n");
    overlap = false;
    slowFetch = dir("alpha");
    const s = await buildApp({ dir: hub, data: join(tmp, "d3"), log: () => {}, requireOrigin: true, run: stub }); // its start-up poll fetches alpha slowly
    try {
      expect(await until(() => (fetching.get(dir("alpha")) ?? 0) > 0, 5000)).toBe(true);
      const r = (await s.app.inject({ method: "POST", url: "/api/canvases/alpha/sync", headers: host, payload: {} })).json<{ result: string }>();
      expect(r.result).toBe("fast-forwarded");
      expect(overlap).toBe(false);
    } finally {
      slowFetch = undefined;
      await s.close();
    }
  });

  it("is off when the folder is not a hub", async () => {
    // Its own recorder: the main server's poller keeps fetching into the shared `calls` and would be counted under load.
    const own: string[] = [];
    const s = await buildApp({ dir: dir("alpha"), data: join(tmp, "d2"), log: () => {}, run: (cmd, args, cwd) => (own.push(`${cmd} ${args.join(" ")}`), real(cmd, args, cwd)) });
    expect((await s.app.inject({ method: "POST", url: "/api/canvases/alpha/sync", headers: host, payload: {} })).statusCode).toBe(404);
    await wait(300);
    expect(own.filter((c) => c.startsWith("git fetch"))).toEqual([]);
    await s.close();
  });
});
