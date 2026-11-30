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
const stub: Run = async (cmd, args, cwd) => {
  calls.push(`${cmd} ${args.join(" ")}`);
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
const sync = async (n: string) => (await post(`/api/canvases/${n}/sync`)).json<{ result: string; message?: string }>();

beforeAll(async () => {
  mkdirSync(hub);
  for (const n of ["alpha", "beta", "gamma", "delta", "eps"]) canvas(n);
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
    expect(calls.filter((c) => c.startsWith("git fetch")).length).toBeGreaterThanOrEqual(5); // one per canvas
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
    expect(git(bare("me/gamma-canvas"), "tag", "-l").trim()).toBe("gamma/v2");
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

  it("is off when the folder is not a hub", async () => {
    const before = calls.length;
    const s = await buildApp({ dir: dir("alpha"), data: join(tmp, "d2"), log: () => {}, run: stub });
    expect((await s.app.inject({ method: "POST", url: "/api/canvases/alpha/sync", headers: host, payload: {} })).statusCode).toBe(404);
    await wait(300);
    expect(calls.slice(before).filter((c) => c.startsWith("git fetch"))).toEqual([]);
    await s.close();
  });
});
