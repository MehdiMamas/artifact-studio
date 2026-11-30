// #59 PR3: a canvas not opened for a while is removed from this laptop, but only when that loses nothing. Bare folders stand in for GitHub.
// Every test builds its own hub, so none depends on another.
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { Run } from "../src/core/git/repo.ts";
import { buildApp } from "../src/server/app.ts";
import type { CanvasRow } from "../src/server/canvases.ts";

const exec = promisify(execFile);
const tmp = mkdtempSync(join(tmpdir(), "studio-offload-"));
const host = { host: "127.0.0.1:7420" };
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, env }).toString();
let count = 0; // each test has its own hub and its own "GitHub"
const bare = (repo: string) => join(tmp, "remotes", String(count), `${repo}.git`);
const DAY = 86_400_000;

const listed: { name: string; owner: { login: string }; isPrivate: boolean; pushedAt: string }[] = [];
const toBare = (url: string) => url.replace(/^https:\/\/github\.com\/(.+)\.git$/, join(tmp, "remotes", String(count), "$1.git"));
/** Runs before every command the server makes: a test uses it to act "while the check waits on GitHub". */
let hook: ((args: string[], cwd?: string) => void) | undefined;
const stub: Run = async (cmd, args, cwd) => {
  hook?.(args, cwd);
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

const dir = (c: string) => join(hub, c);
/** A canvas on "GitHub" (a bare repository) and a clone of it in the hub; `big` adds an incompressible file of about that many KB. */
function canvas(c: string, big = 0) {
  const repo = `me/${c}-canvas`;
  mkdirSync(bare(repo), { recursive: true });
  git(bare(repo), "init", "--bare", "-b", "main");
  const work = mkdtempSync(join(tmp, "work-"));
  cpSync("test/fixtures/valid", work, { recursive: true });
  writeFileSync(join(work, "artifact.json"), JSON.stringify({ schemaVersion: 1, id: c, title: c, pages: ["v2", "v1"] }));
  if (big) writeFileSync(join(work, "big.bin"), randomBytes(big * 1024));
  git(work, "init", "-b", "main");
  git(work, "add", "-A");
  git(work, "commit", "-m", "v1");
  git(work, "remote", "add", "origin", bare(repo));
  git(work, "push", "origin", "main");
  git(hub, "clone", bare(repo), c);
  git(dir(c), "remote", "set-url", "origin", `https://github.com/${repo}.git`);
  listed.push({ name: `${c}-canvas`, owner: { login: "me" }, isPrivate: true, pushedAt: "2026-11-30T10:00:00Z" });
}
/** From now on GitHub refuses every push to this canvas, so what is made here stays here. */
const refusePushes = (c: string) => writeFileSync(join(bare(`me/${c}-canvas`), "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

let srv: Awaited<ReturnType<typeof buildApp>> | undefined;
/** A fresh hub with these canvases (`prep` runs on them first) and a started server that has seen them once. */
async function setup(names: string[], prep: () => void = () => {}, big = 0) {
  hub = join(tmp, `hub${++count}`);
  data = join(tmp, `hub${count}-data`);
  mkdirSync(hub);
  listed.length = 0;
  for (const c of names) canvas(c, big);
  prep();
  srv = await buildApp({ dir: hub, data, log: () => {}, requireOrigin: true, run: stub });
  expect(await offload()).toEqual([]); // the start-up pass has recorded them as opened now
}
const post = (url: string, payload: object = {}) => srv!.app.inject({ method: "POST", url, headers: host, payload });
const put = (payload: object, headers: object = host) => srv!.app.inject({ method: "PUT", url: "/api/settings/offload", headers, payload });
const rows = async () => (await srv!.app.inject({ method: "GET", url: "/api/canvases", headers: host })).json<{ canvases: CanvasRow[] }>().canvases;
const row = async (c: string) => (await rows()).find((x) => x.folder === c)!;
const stateFile = () => join(data, "canvas-state.json");
const readState = () => JSON.parse(readFileSync(stateFile(), "utf8")) as { canvases: Record<string, { openedAt?: number; pinned: boolean }> };
/** Pretends a canvas was last opened `days` days ago. */
function openedAgo(c: string, days: number) {
  const f = readState();
  f.canvases[c]!.openedAt = Date.now() - days * DAY;
  writeFileSync(stateFile(), JSON.stringify(f));
}
const offload = async () => (await post("/api/canvases/offload")).json<{ offloaded: string[] }>().offloaded;
const dots = () => readdirSync(hub).filter((f) => f.startsWith("."));

afterEach(async () => {
  hook = undefined;
  await srv?.close();
  srv = undefined;
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const names = ["old", "recent", "pinned", "unpushed", "dirty", "tagged", "stashed"];
const prepMixed = () => {
  refusePushes("unpushed");
  refusePushes("tagged");
  writeFileSync(join(dir("unpushed"), "u.txt"), "u\n");
  git(dir("unpushed"), "add", "-A");
  git(dir("unpushed"), "commit", "-m", "not on GitHub");
  writeFileSync(join(dir("dirty"), "scratch.txt"), "mine, untracked");
  git(dir("tagged"), "tag", "tagged/v9");
  writeFileSync(join(dir("stashed"), "artifact.json"), "{}");
  git(dir("stashed"), "stash", "push");
};

describe("offload by days", { timeout: 120000 }, () => {
  it("a canvas first seen counts as opened now, so nothing goes the day this ships", async () => {
    await setup(["old"]);
    expect(await offload()).toEqual([]);
    expect(existsSync(dir("old"))).toBe(true);
    expect(Date.now() - readState().canvases.old!.openedAt!).toBeLessThan(60_000);
  });

  it("the settings have the defaults and refuse nonsense", async () => {
    await setup([]);
    expect((await srv!.app.inject({ method: "GET", url: "/api/settings/offload", headers: host })).json()).toEqual({ days: 14, capMb: 2048 });
    for (const bad of [{ days: 0, capMb: 5 }, { days: 1.5, capMb: 5 }, { days: 14 }]) expect((await put(bad)).statusCode).toBe(400);
    expect((await put({ days: 14, capMb: 2048 })).statusCode).toBe(200);
  });

  it("removes only the canvas that is old, unpinned, clean and fully on GitHub; the entry stays and opening clones it again", async () => {
    await setup(names, prepMixed);
    for (const c of names) openedAgo(c, c === "recent" ? 13 : 15);
    expect((await post("/api/canvases/pinned/pin", { pinned: true })).statusCode).toBe(200);
    expect((await row("pinned")).pinned).toBe(true);
    expect(await offload()).toEqual(["old"]);
    expect(existsSync(dir("old"))).toBe(false);
    expect(dots()).toEqual([]); // no half-removed folder is left
    for (const c of names.filter((x) => x !== "old")) expect(existsSync(dir(c)), c).toBe(true); // within 14 days, pinned, or work GitHub does not have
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
    await setup(["pinned", "recent"]);
    openedAgo("pinned", 15);
    openedAgo("recent", 13);
    await post("/api/canvases/pinned/pin", { pinned: true });
    expect(await offload()).toEqual([]);
    await post("/api/canvases/pinned/pin", { pinned: false });
    expect(await offload()).toEqual(["pinned"]);
    await put({ days: 10, capMb: 2048 });
    expect(await offload()).toEqual(["recent"]); // 13 days > 10
  });

  it("when GitHub does not answer, nothing is removed", async () => {
    await setup(["old"]);
    openedAgo("old", 30);
    git(dir("old"), "remote", "set-url", "origin", "https://github.com/me/not-there-canvas.git");
    expect(await offload()).toEqual([]);
    expect(existsSync(dir("old"))).toBe(true);
  });

  it("keeps a canvas that has an ignored file, which a plain status does not show", async () => {
    await setup(["ignored"]);
    writeFileSync(join(dir("ignored"), ".git", "info", "exclude"), "cache.tmp\n");
    writeFileSync(join(dir("ignored"), "cache.tmp"), "built, not on GitHub");
    openedAgo("ignored", 30);
    expect(await offload()).toEqual([]);
    expect(readFileSync(join(dir("ignored"), "cache.tmp"), "utf8")).toBe("built, not on GitHub");
  });

  it("keeps a canvas that gets a write while the check waits on GitHub, and puts the folder back", async () => {
    await setup(["busy"]);
    openedAgo("busy", 30);
    hook = (args, cwd) => {
      if (args[0] === "ls-remote" && cwd === dir("busy")) writeFileSync(join(cwd, "session.txt"), "written during the check");
    };
    expect(await offload()).toEqual([]);
    hook = undefined;
    expect(readFileSync(join(dir("busy"), "session.txt"), "utf8")).toBe("written during the check");
    expect(dots()).toEqual([]);
    expect((await row("busy")).local).toBe(true);
  });

  it("two passes at once share one run: the folder is checked and removed once", async () => {
    await setup(["old"]);
    openedAgo("old", 30);
    let asked = 0;
    hook = (args) => {
      if (args[0] === "ls-remote") asked++;
    };
    const both = await Promise.all([offload(), offload()]);
    expect(both).toEqual([["old"], ["old"]]);
    expect(asked).toBe(1);
  });

  it("a canvas loaded in a viewer counts as opened: the snapshot route records it, and the pass leaves it", async () => {
    await setup(["viewed", "idle"]);
    openedAgo("viewed", 30);
    openedAgo("idle", 30);
    const snap = await srv!.app.inject({ method: "GET", url: `/api/repos/local/${basename(hub)}/artifacts/viewed/snapshot`, headers: host });
    expect(snap.statusCode).toBe(200);
    expect(Date.now() - readState().canvases.viewed!.openedAt!).toBeLessThan(60_000);
    expect(readState().canvases.idle!.openedAt!).toBeLessThan(Date.now() - 29 * DAY); // only the one that was loaded moved
    expect(await offload()).toEqual(["idle"]);
  });

  it("listing the canvases writes nothing, and a folder made again by hand starts as opened now", async () => {
    await setup(["again"]);
    openedAgo("again", 30);
    const before = readFileSync(stateFile(), "utf8");
    await rows();
    expect(readFileSync(stateFile(), "utf8")).toBe(before);
    rmSync(dir("again"), { recursive: true });
    git(hub, "clone", bare("me/again-canvas"), "again");
    git(dir("again"), "remote", "set-url", "origin", "https://github.com/me/again-canvas.git");
    expect(await offload()).toEqual([]);
    expect(Date.now() - readState().canvases.again!.openedAt!).toBeLessThan(60_000);
  });

  it("a corrupt state file is left as it is: pins are not reset, nothing is offloaded, saving is refused", async () => {
    await setup(["old", "pinned"]);
    await post("/api/canvases/pinned/pin", { pinned: true });
    openedAgo("old", 30);
    openedAgo("pinned", 30);
    const broken = readFileSync(stateFile(), "utf8").slice(0, -5);
    writeFileSync(stateFile(), broken);
    expect(await offload()).toEqual([]);
    expect((await put({ days: 3, capMb: 5 })).statusCode).toBe(500);
    expect((await post("/api/canvases/pinned/pin", { pinned: false })).statusCode).toBe(500);
    expect((await srv!.app.inject({ method: "GET", url: "/api/canvases", headers: host })).statusCode).toBe(200);
    expect(readFileSync(stateFile(), "utf8")).toBe(broken);
    for (const c of ["old", "pinned"]) expect(existsSync(dir(c)), c).toBe(true);
  });

  it("refuses a PUT from another site, and a pin for a canvas that does not exist", async () => {
    await setup(["old"]);
    expect((await put({ days: 3, capMb: 5 }, { ...host, origin: "https://evil.example" })).statusCode).toBe(403);
    expect((await srv!.app.inject({ method: "GET", url: "/api/settings/offload", headers: host })).json()).toEqual({ days: 14, capMb: 2048 });
    expect((await post("/api/canvases/nothing-here/pin", { pinned: true })).statusCode).toBe(404);
    expect(readState().canvases["nothing-here"]).toBeUndefined();
  });
});

describe("offload by the size cap", { timeout: 120000 }, () => {
  it("removes the oldest unpinned canvases first, skips pinned and dirty ones, and stops once the total fits", async () => {
    await setup(["bigOldest", "bigMiddle", "bigNewest", "bigPinned", "bigDirty"], () => writeFileSync(join(dir("bigDirty"), "scratch.txt"), "mine"), 600); // about 1.2 MB each on disk: the file and its copy in .git
    await post("/api/canvases/bigPinned/pin", { pinned: true });
    openedAgo("bigPinned", 5);
    openedAgo("bigDirty", 4);
    openedAgo("bigOldest", 3);
    openedAgo("bigMiddle", 2);
    openedAgo("bigNewest", 1);
    await put({ days: 14, capMb: 4 });
    expect(await offload()).toEqual(["bigOldest", "bigMiddle"]); // 5 x 1.2 MB > 4 MB; after those two it is about 3.6 MB
    for (const c of ["bigNewest", "bigPinned", "bigDirty"]) expect(existsSync(dir(c)), c).toBe(true);
    expect((await row("bigOldest")).local).toBe(false);
  });

  it("never removes a canvas opened in the last 10 minutes, even over the cap", async () => {
    await setup(["bigOld", "bigNow"], () => {}, 600);
    openedAgo("bigOld", 2);
    const f = readState();
    f.canvases.bigNow!.openedAt = Date.now() - 60_000;
    writeFileSync(stateFile(), JSON.stringify(f));
    await put({ days: 14, capMb: 1 });
    expect(await offload()).toEqual(["bigOld"]);
    expect(existsSync(dir("bigNow"))).toBe(true);
  });
});
