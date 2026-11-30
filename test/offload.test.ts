// #59 PR3: a canvas not opened for a while is removed from this laptop, but only when that loses nothing. Bare folders stand in for GitHub.
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Run } from "../src/core/git/repo.ts";
import { buildApp } from "../src/server/app.ts";
import type { CanvasRow } from "../src/server/canvases.ts";

const exec = promisify(execFile);
const tmp = mkdtempSync(join(tmpdir(), "studio-offload-"));
const host = { host: "127.0.0.1:7420" };
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, env }).toString();
const bare = (repo: string) => join(tmp, "remotes", `${repo}.git`);
const DAY = 86_400_000;

const listed: { name: string; owner: { login: string }; isPrivate: boolean; pushedAt: string }[] = [];
const toBare = (url: string) => url.replace(/^https:\/\/github\.com\/(.+)\.git$/, join(tmp, "remotes", "$1.git"));
const stub: Run = async (cmd, args, cwd) => {
  if (cmd === "gh") {
    if (args[0] === "api" && args[1] === "user") return "me\n";
    if (args[0] === "repo" && args[1] === "list") return JSON.stringify(listed);
    return "";
  }
  if (args[0] === "clone") return (await exec("git", ["-c", `url.${toBare(args.at(-2)!)}.insteadOf=${args.at(-2)}`, ...args], { cwd, env })).stdout; // origin stays the GitHub address
  // `insteadOf` would change what `git remote get-url` answers, so the network commands get it for that one call only.
  let a = args;
  if (cwd && ["fetch", "push", "ls-remote"].includes(args[0]!)) {
    const url = (await exec("git", ["remote", "get-url", "origin"], { cwd, env })).stdout.trim();
    a = ["-c", `url.${toBare(url)}.insteadOf=${url}`, ...args];
  }
  return (await exec("git", a, { cwd, env })).stdout;
};

let hub = "";
let data = "";
const dir = (n: string) => join(hub, n);
/** A canvas on "GitHub" (a bare repository) and a clone of it in the hub; `big` adds an incompressible file of about that many KB. */
function canvas(n: string, big = 0) {
  const repo = `me/${n}-canvas`;
  mkdirSync(bare(repo), { recursive: true });
  git(bare(repo), "init", "--bare", "-b", "main");
  const work = mkdtempSync(join(tmp, "work-"));
  cpSync("test/fixtures/valid", work, { recursive: true });
  writeFileSync(join(work, "artifact.json"), JSON.stringify({ schemaVersion: 1, id: n, title: n, pages: ["v2", "v1"] }));
  if (big) writeFileSync(join(work, "big.bin"), randomBytes(big * 1024));
  git(work, "init", "-b", "main");
  git(work, "add", "-A");
  git(work, "commit", "-m", "v1");
  git(work, "remote", "add", "origin", bare(repo));
  git(work, "push", "origin", "main");
  git(hub, "clone", bare(repo), n);
  git(dir(n), "remote", "set-url", "origin", `https://github.com/${repo}.git`);
  listed.push({ name: `${n}-canvas`, owner: { login: "me" }, isPrivate: true, pushedAt: "2026-11-30T10:00:00Z" });
}
/** From now on GitHub refuses every push to this canvas, so what is made here stays here. */
const refusePushes = (n: string) => writeFileSync(join(bare(`me/${n}-canvas`), "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

let srv: Awaited<ReturnType<typeof buildApp>>;
const start = async (name: string) => {
  hub = join(tmp, name);
  data = join(tmp, `${name}-data`);
  mkdirSync(hub);
  listed.length = 0;
  return { make: () => buildApp({ dir: hub, data, log: () => {}, requireOrigin: true, run: stub }) };
};
const post = (url: string, payload: object = {}) => srv.app.inject({ method: "POST", url, headers: host, payload });
const rows = async () => (await srv.app.inject({ method: "GET", url: "/api/canvases", headers: host })).json<{ canvases: CanvasRow[] }>().canvases;
const row = async (n: string) => (await rows()).find((x) => x.folder === n)!;
const stateFile = () => join(data, "canvas-state.json");
/** Pretends a canvas was last opened `days` days ago. */
function openedAgo(n: string, days: number) {
  const f = JSON.parse(readFileSync(stateFile(), "utf8"));
  f.canvases[n].openedAt = Date.now() - days * DAY;
  writeFileSync(stateFile(), JSON.stringify(f));
}
const offload = async () => (await post("/api/canvases/offload")).json<{ offloaded: string[] }>().offloaded;
const names = ["old", "recent", "pinned", "unpushed", "dirty", "tagged", "stashed"];

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("offload by days", { timeout: 60000 }, () => {
  beforeAll(async () => {
    const s = await start("hub1");
    for (const n of names) canvas(n);
    refusePushes("unpushed");
    refusePushes("tagged");
    writeFileSync(join(dir("unpushed"), "u.txt"), "u\n");
    git(dir("unpushed"), "add", "-A");
    git(dir("unpushed"), "commit", "-m", "not on GitHub");
    writeFileSync(join(dir("dirty"), "scratch.txt"), "mine, untracked");
    git(dir("tagged"), "tag", "tagged/v9");
    writeFileSync(join(dir("stashed"), "artifact.json"), "{}");
    git(dir("stashed"), "stash", "push");
    srv = await s.make();
    await rows(); // a canvas seen for the first time counts as opened now
  }, 120000);
  afterAll(() => srv.close());

  it("a canvas first seen counts as opened now, so nothing goes the day this ships", async () => {
    expect(await offload()).toEqual([]);
    for (const n of names) expect(existsSync(dir(n))).toBe(true);
  });

  it("the settings have the defaults and refuse nonsense", async () => {
    expect((await srv.app.inject({ method: "GET", url: "/api/settings/offload", headers: host })).json()).toEqual({ days: 14, capMb: 2048 });
    for (const bad of [{ days: 0, capMb: 5 }, { days: 1.5, capMb: 5 }, { days: 14 }]) {
      expect((await srv.app.inject({ method: "PUT", url: "/api/settings/offload", headers: host, payload: bad })).statusCode).toBe(400);
    }
    const ok = await srv.app.inject({ method: "PUT", url: "/api/settings/offload", headers: host, payload: { days: 14, capMb: 2048 } });
    expect(ok.statusCode).toBe(200);
  });

  it("removes only the canvas that is old, unpinned, clean and fully on GitHub; the entry stays and opening clones it again", async () => {
    for (const n of names) openedAgo(n, n === "recent" ? 13 : 15);
    expect((await post("/api/canvases/pinned/pin", { pinned: true })).statusCode).toBe(200);
    expect((await row("pinned")).pinned).toBe(true);
    expect(await offload()).toEqual(["old"]);
    expect(existsSync(dir("old"))).toBe(false);
    for (const n of names.filter((x) => x !== "old")) expect(existsSync(dir(n)), n).toBe(true); // within 14 days, pinned, or work GitHub does not have
    expect(await row("old")).toMatchObject({ local: false });
    expect(git(dir("unpushed"), "log", "--format=%s", "-1").trim()).toBe("not on GitHub");
    expect(readFileSync(join(dir("dirty"), "scratch.txt"), "utf8")).toBe("mine, untracked");

    const again = await post("/api/canvases/open", { repo: "me/old-canvas" });
    expect(again.statusCode).toBe(200);
    expect(existsSync(join(dir("old"), "artifact.json"))).toBe(true);
    expect(await row("old")).toMatchObject({ local: true });
    expect(await offload()).toEqual([]); // opening counted: it is recent again
  });

  it("unpinning makes a pinned canvas eligible again, and the days setting is honoured", async () => {
    await post("/api/canvases/pinned/pin", { pinned: false });
    expect(await offload()).toEqual(["pinned"]);
    await srv.app.inject({ method: "PUT", url: "/api/settings/offload", headers: host, payload: { days: 10, capMb: 2048 } });
    expect(await offload()).toEqual(["recent"]); // 13 days > 10
  });

  it("when GitHub does not answer, nothing is removed", async () => {
    openedAgo("old", 30);
    git(dir("old"), "remote", "set-url", "origin", "https://github.com/me/not-there-canvas.git");
    expect(await offload()).toEqual([]);
    expect(existsSync(dir("old"))).toBe(true);
  });
});

describe("offload by the size cap", { timeout: 60000 }, () => {
  const big = ["bigOldest", "bigMiddle", "bigNewest", "bigPinned", "bigDirty"];
  beforeAll(async () => {
    const s = await start("hub2");
    for (const n of big) canvas(n, 600); // about 1.2 MB each on disk: the file and its copy in .git
    writeFileSync(join(dir("bigDirty"), "scratch.txt"), "mine");
    srv = await s.make();
    await rows();
    await post("/api/canvases/bigPinned/pin", { pinned: true });
    openedAgo("bigPinned", 5);
    openedAgo("bigDirty", 4);
    openedAgo("bigOldest", 3);
    openedAgo("bigMiddle", 2);
    openedAgo("bigNewest", 1);
    await srv.app.inject({ method: "PUT", url: "/api/settings/offload", headers: host, payload: { days: 14, capMb: 4 } });
  }, 120000);
  afterAll(() => srv.close());

  it("removes the oldest unpinned canvases first, skips pinned and dirty ones, and stops once the total fits", async () => {
    expect(await offload()).toEqual(["bigOldest", "bigMiddle"]); // 5 x 1.2 MB > 4 MB; after those two it is about 3.6 MB
    for (const n of ["bigNewest", "bigPinned", "bigDirty"]) expect(existsSync(dir(n)), n).toBe(true);
    expect((await row("bigOldest")).local).toBe(false);
  });
});
