// #59 PR1 review fixes: the canvas routes with a stubbed gh and a bare folder standing in for GitHub; a hub is told apart from a single repository.
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Run } from "../src/core/git/repo.ts";
import { buildApp } from "../src/server/app.ts";

const exec = promisify(execFile);
const tmp = mkdtempSync(join(tmpdir(), "studio-canvases-"));
const host = { host: "127.0.0.1:7420" };
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, env }).toString();
const bare = (repo: string) => join(tmp, "remotes", `${repo}.git`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean | Promise<boolean>, ms = 9000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(150)) if (await f()) return true;
  return false;
}

/** A canvas on "GitHub": a bare repository holding the fixture canvas. */
function remote(repo: string, id = "shop-blueprint") {
  mkdirSync(bare(repo), { recursive: true });
  git(bare(repo), "init", "--bare", "-b", "main");
  const work = mkdtempSync(join(tmp, "work-"));
  cpSync("test/fixtures/valid", work, { recursive: true });
  writeFileSync(join(work, "artifact.json"), JSON.stringify({ schemaVersion: 1, id, title: id, pages: ["v2", "v1"] }));
  git(work, "init", "-b", "main");
  git(work, "add", "-A");
  git(work, "commit", "-m", "v1");
  git(work, "remote", "add", "origin", bare(repo));
  git(work, "push", "origin", "main");
}

const listed: { name: string; owner: { login: string }; isPrivate: boolean; pushedAt: string }[] = [];
const calls: string[] = [];
const stub: Run = async (cmd, args, cwd) => {
  calls.push(`${cmd} ${args.join(" ")}`);
  if (cmd === "gh") {
    if (args[0] === "api" && args[1] === "user") return "me\n";
    if (args[0] === "repo" && args[1] === "list") return JSON.stringify(listed);
    if (args[0] === "repo" && args[1] === "create") {
      if (existsSync(bare(args[2]!))) throw new Error("name already exists");
      mkdirSync(bare(args[2]!), { recursive: true });
      git(bare(args[2]!), "init", "--bare", "-b", "main");
      return "";
    }
    if (args[0] === "repo" && args[1] === "view") {
      if (!existsSync(bare(args[2]!))) throw new Error("not found");
      return "{}";
    }
    return "";
  }
  if (args[0] === "fetch") return ""; // the poller's fetch has its own tests (sync.test.ts); here it must not reach the real github.com
  const a = args.filter((x) => x !== "--filter=blob:none").map((x) => x.replace(/^https:\/\/github\.com\/(.+)\.git$/, join(tmp, "remotes", "$1.git")));
  return (await exec("git", a, { cwd, env })).stdout;
};

const hub = join(tmp, "hub");
let srv: Awaited<ReturnType<typeof buildApp>>;
const post = (url: string, payload: object) => srv.app.inject({ method: "POST", url, headers: host, payload });

beforeAll(async () => {
  mkdirSync(hub);
  remote("me/alpha-canvas", "alpha");
  listed.push({ name: "alpha-canvas", owner: { login: "me" }, isPrivate: true, pushedAt: "2026-11-30T10:00:00Z" });
  // A canvas already cloned, with a commit made while the server was down.
  git(hub, "clone", bare("me/alpha-canvas"), "alpha");
  git(join(hub, "alpha"), "remote", "set-url", "origin", "https://github.com/me/alpha-canvas.git");
  git(join(hub, "alpha"), "config", `url.${bare("me/alpha-canvas")}.pushInsteadOf`, "https://github.com/me/alpha-canvas.git");
  writeFileSync(join(hub, "alpha", "late.txt"), "made while down");
  git(join(hub, "alpha"), "add", "-A");
  git(join(hub, "alpha"), "commit", "-m", "alpha v2: late");
  srv = await buildApp({ dir: hub, data: join(tmp, "data"), log: () => {}, requireOrigin: true, run: stub });
});
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the canvas routes", () => {
  it("sends a commit made while the server was down, at start", async () => {
    expect(await until(() => git(bare("me/alpha-canvas"), "log", "--format=%s").includes("alpha v2: late"))).toBe(true);
  });

  it("two opens of one canvas share one clone, and a name that cannot be a folder is refused", async () => {
    remote("me/gamma-canvas", "gamma");
    remote("me/a..b-canvas", "dots");
    listed.push({ name: "gamma-canvas", owner: { login: "me" }, isPrivate: true, pushedAt: "2026-11-29T10:00:00Z" }, { name: "a..b-canvas", owner: { login: "me" }, isPrivate: true, pushedAt: "2026-11-28T10:00:00Z" });
    const before = calls.filter((c) => c.startsWith("git clone")).length;
    const [x, y] = await Promise.all([post("/api/canvases/open", { repo: "me/gamma-canvas" }), post("/api/canvases/open", { repo: "me/gamma-canvas" })]);
    expect([x.statusCode, y.statusCode]).toEqual([200, 200]);
    expect(calls.filter((c) => c.startsWith("git clone")).length - before).toBe(1);
    expect(existsSync(join(hub, "gamma", "artifact.json"))).toBe(true);
    const bad = await post("/api/canvases/open", { repo: "me/a..b-canvas" });
    expect(bad.statusCode).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(hub, "a..b"))).toBe(false);
    expect((await post("/api/canvases/open", { repo: "me/-x-canvas" })).statusCode).toBe(400);
  });

  it("creates a canvas through gh and pushes its first commit", async () => {
    const res = await post("/api/canvases", { name: "delta" });
    expect(res.statusCode).toBe(200);
    expect(calls).toContain("gh repo create me/delta-canvas --private");
    expect(git(bare("me/delta-canvas"), "log", "--format=%s")).toContain("delta v1 wip");
  });

  it("re-links to an existing repository (adding the topic) or creates one, and refuses a leading dash", async () => {
    for (const n of ["lost", "lost2"]) {
      mkdirSync(join(hub, n));
      git(join(hub, n), "init", "-b", "main");
      cpSync("test/fixtures/valid", join(hub, n), { recursive: true });
      writeFileSync(join(hub, n, "artifact.json"), JSON.stringify({ schemaVersion: 1, id: n, title: n, pages: ["v2", "v1"] }));
      git(join(hub, n), "add", "-A");
      git(join(hub, n), "commit", "-m", `${n} v1`);
      git(join(hub, n), "tag", `${n}/v1`);
      git(join(hub, n), "remote", "add", "origin", `https://github.com/me/${n}-gone.git`);
    }
    git(join(hub, "lost"), "config", `url.${bare("me/lost-canvas")}.pushInsteadOf`, "https://github.com/me/lost-canvas.git");
    // An empty repository the person made by hand.
    mkdirSync(bare("me/lost-canvas"), { recursive: true });
    git(bare("me/lost-canvas"), "init", "--bare", "-b", "main");
    const ok = await post("/api/canvases/lost/relink", { repo: "me/lost-canvas" });
    expect(ok.statusCode).toBe(200);
    expect(calls).toContain("gh repo edit me/lost-canvas --add-topic studio-canvas");
    expect(git(bare("me/lost-canvas"), "tag", "-l").trim()).toBe("lost/v1");
    expect((await post("/api/canvases/lost2/relink", { repo: "-x/y" })).statusCode).toBe(400);
    expect((await post("/api/canvases/..%2Fx/relink", { repo: "me/y" })).statusCode).toBeGreaterThanOrEqual(400);
    // Another repository with other history is refused, and nothing is forced.
    remote("me/busy-canvas", "busy");
    const other = await post("/api/canvases/lost2/relink", { repo: "me/busy-canvas" });
    expect(other.statusCode).toBe(409);
  });

  it("a rejected push shows, and clears once the next commit goes through; no absolute path reaches the page", async () => {
    const dir = join(hub, "alpha");
    await wait(4500); // the commit watcher's first look only records HEAD; a commit made before it is not an event
    const work = mkdtempSync(join(tmp, "theirs-"));
    git(work, "clone", bare("me/alpha-canvas"), "c");
    const c = join(work, "c");
    const base = git(bare("me/alpha-canvas"), "rev-parse", "main").trim();
    writeFileSync(join(c, "theirs.txt"), "z");
    git(c, "add", "-A");
    git(c, "commit", "-m", "theirs");
    git(c, "push", "origin", "HEAD:main");
    writeFileSync(join(dir, "mine.txt"), "m");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "mine");
    const row = async () => ((await srv.app.inject({ method: "GET", url: "/api/canvases", headers: host })).json<{ canvases: { folder: string; push?: string; pushError?: string }[] }>().canvases.find((x) => x.folder === "alpha"))!;
    await until(async () => (await row()).push === "rejected", 12000);
    expect((await row()).push).toBe("rejected");
    expect((await row()).pushError ?? "").not.toContain(hub);
    // GitHub goes back to what it had; the next commit is a plain fast-forward.
    git(bare("me/alpha-canvas"), "update-ref", "refs/heads/main", base);
    writeFileSync(join(dir, "mine2.txt"), "m2");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "mine again");
    expect(await until(async () => (await row()).push === undefined && git(bare("me/alpha-canvas"), "log", "--format=%s").includes("mine again"), 12000)).toBe(true);
  }, 30000);

  it("a detached HEAD never stops the server", async () => {
    const dir = join(hub, "gamma");
    git(dir, "checkout", "--detach");
    writeFileSync(join(dir, "x.txt"), "x");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "gamma on a detached head");
    await wait(4500);
    expect((await srv.app.inject({ method: "GET", url: "/api/canvases", headers: host })).statusCode).toBe(200);
    git(dir, "checkout", "main");
  }, 15000);
});

describe("hub or not", () => {
  const mk = async (dir: string, extra: { requireOrigin?: boolean } = { requireOrigin: true }) => buildApp({ dir, data: join(tmp, `d-${Math.random()}`), log: () => {}, run: stub, ...extra });
  const local = async (s: Awaited<ReturnType<typeof buildApp>>) => (await s.app.inject({ method: "GET", url: "/api/local", headers: host })).json<{ hub: boolean; owner: string; repo: string }>();
  const ids = async (s: Awaited<ReturnType<typeof buildApp>>) => {
    const { owner, repo } = await local(s);
    return JSON.stringify((await s.app.inject({ method: "GET", url: `/api/repos/${owner}/${repo}/artifacts`, headers: host })).json());
  };

  it("`studio serve ~/proj`, one repository with no remote, still shows its canvas", async () => {
    const dir = join(tmp, "proj");
    cpSync("test/fixtures/valid", dir, { recursive: true });
    git(dir, "init", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "v1");
    const s = await mk(dir);
    expect((await local(s)).hub).toBe(false);
    expect(await ids(s)).toContain("shop-blueprint");
    await s.close();
  });

  it("the old one-repository hub (canvas folders, one .git above them) behaves as before", async () => {
    const dir = join(tmp, "legacy");
    cpSync("test/fixtures/valid", join(dir, "one"), { recursive: true });
    git(mkdirSync(dir, { recursive: true }) ?? dir, "init", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "v1");
    const s = await mk(dir);
    expect((await local(s)).hub).toBe(false);
    expect(await ids(s)).toContain("shop-blueprint");
    await s.close();
  });
});
