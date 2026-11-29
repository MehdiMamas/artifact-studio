// Hosted viewer internals (PR #31 review): one build per repo, swap with drain, subscribe across a swap, idle eviction, drop, symlinks, token redaction, ref names.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkout, validRef } from "../src/core/compare/git.ts";
import { authEnv, redact } from "../src/core/git/mirror.ts";
import { buildApp } from "../src/server/app.ts";
import { viewers } from "../src/server/github/viewer.ts";
import type { ServerEvent } from "../src/server/types.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-view-"));
const work = join(tmp, "work");
const mirror = join(tmp, "m.git");
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", env }).trim();
const commit = (name: string) => {
  writeFileSync(join(work, name), name);
  git(work, "add", ".");
  git(work, "commit", "-m", name);
  git(work, "push", "--quiet", mirror, "main");
};
const treeDirs = (data: string, id = 1) => (existsSync(join(data, "view", String(id), "tree")) ? readdirSync(join(data, "view", String(id), "tree")) : []);
const repo = { id: 1, owner: "alice", name: "art", defaultBranch: "main" };
const token = async () => "SECRET-TOKEN";
const fresh = () => mkdtempSync(join(tmp, "d-"));
const list = { method: "GET" as const, url: "/api/repos/alice/art/artifacts", headers: { host: "127.0.0.1" } };

beforeAll(() => {
  mkdirSync(work);
  git(work, "init", "-b", "main");
  cpSync("test/fixtures/valid", work, { recursive: true });
  git(work, "add", ".");
  git(work, "commit", "-m", "one");
  git(tmp, "clone", "--bare", "--quiet", work, mirror);
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("token redaction", () => {
  it("hides the Authorization header in a failed checkout's message", async () => {
    const e = await checkout(mirror, "f".repeat(40), join(fresh(), "t"), authEnv("SECRET-TOKEN")).catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message).not.toContain(Buffer.from("x-access-token:SECRET-TOKEN").toString("base64"));
    expect((e as Error).message).not.toMatch(/Basic [A-Za-z0-9+/=]{8,}/);
  });
  it("redact() masks both spellings", () => {
    expect(redact("git -c http.extraheader=Authorization: Basic eC1hY2Nlc3M6dA== fetch")).not.toContain("eC1hY2Nlc3M6dA");
    expect(redact("Authorization: Basic abcDEF123==")).toBe("Authorization: Basic ***");
  });
});

describe("ref names", () => {
  it("accepts legal names git itself accepts and rejects the rest", async () => {
    for (const ok of ["refs/heads/main", "refs/heads/feat+x", "refs/heads/issue#5"]) expect(await validRef(ok), ok).toBe(true);
    for (const bad of ["", "refs/heads/a..b", "refs/heads/a b", "refs/heads/x\0y", "refs/heads/a\u0007"]) expect(await validRef(bad), JSON.stringify(bad)).toBe(false);
  });
});

describe("viewer", () => {
  it("builds one Studio for parallel requests", async () => {
    const data = fresh();
    const v = viewers({ data, mirror: () => mirror });
    const seen = new Set<unknown>();
    const rs = await Promise.all(Array.from({ length: 6 }, () => v.use(repo, token, async (s) => (seen.add(s), (await s.app.inject(list)).statusCode))));
    expect(rs).toEqual([200, 200, 200, 200, 200, 200]);
    expect(seen.size).toBe(1);
    expect(treeDirs(data)).toHaveLength(1);
    await v.close();
  });

  it("swaps on a new tree: waits for a request in flight, then closes the old Studio and deletes its folder; subscribers get reload", async () => {
    const data = fresh();
    const v = viewers({ data, mirror: () => mirror });
    const events: ServerEvent[] = [];
    const stop = v.subscribe(1, (e) => events.push(e)); // before any Studio exists
    let closed = false;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let leased!: () => void;
    const isLeased = new Promise<void>((r) => (leased = r));
    const inFlight = v.use(repo, token, async (s) => {
      const close = s.close;
      s.close = async () => ((closed = true), close());
      leased();
      await held;
      return 1;
    });
    await isLeased;
    const oldTrees = treeDirs(data);
    expect(oldTrees).toHaveLength(1);
    commit(`two-${Date.now()}.txt`);
    const changed = v.changed(repo, token); // someone is watching: it rebuilds at once, behind the request in flight
    await new Promise((r) => setTimeout(r, 500));
    expect(closed).toBe(false); // still leased
    release();
    expect(await inFlight).toBe(1);
    await changed;
    expect(closed).toBe(true);
    const now = treeDirs(data);
    expect(now).toHaveLength(1);
    expect(now[0]).not.toBe(oldTrees[0]);
    expect(events).toContainEqual({ type: "reload" });
    stop();
    await v.close();
  });

  it("evicts an idle Studio and its tree; the next request exports it again", async () => {
    const data = fresh();
    const v = viewers({ data, mirror: () => mirror, idleMs: 1000 });
    await v.use(repo, token, async () => 1);
    expect(treeDirs(data)).toHaveLength(1);
    await v.sweep(Date.now() + 5000);
    expect(treeDirs(data)).toHaveLength(0);
    expect(await v.use(repo, token, async (s) => (await s.app.inject(list)).statusCode)).toBe(200);
    expect(treeDirs(data)).toHaveLength(1);
    await v.close();
  });

  it("keeps a Studio that someone is subscribed to when sweeping", async () => {
    const data = fresh();
    const v = viewers({ data, mirror: () => mirror, idleMs: 1000 });
    const stop = v.subscribe(1, () => undefined);
    await v.use(repo, token, async () => 1);
    await v.sweep(Date.now() + 5000);
    expect(treeDirs(data)).toHaveLength(1);
    stop();
    await v.close();
  });

  it("drop() closes the Studio and deletes everything under data/view/<id>", async () => {
    const data = fresh();
    const v = viewers({ data, mirror: () => mirror });
    await v.use(repo, token, async () => 1);
    expect(existsSync(join(data, "view", "1"))).toBe(true);
    await v.drop(1);
    expect(existsSync(join(data, "view", "1"))).toBe(false);
    await v.close();
  });

  it("returns undefined for a branch with no tree", async () => {
    const v = viewers({ data: fresh(), mirror: () => mirror });
    expect(await v.use({ ...repo, defaultBranch: "nope" }, token, async () => 1)).toBeUndefined();
    await v.close();
  });

  it("removes symlinks from an exported tree", async () => {
    // A link blob made with plumbing so it works on any OS (on Windows git writes it as a plain file, which also passes).
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: work, input: "/etc/passwd", env, encoding: "utf8" }).trim();
    git(work, "update-index", "--add", "--cacheinfo", `120000,${blob},evil-link`);
    git(work, "commit", "-m", "link");
    git(work, "push", "--quiet", mirror, "main");
    const data = fresh();
    const v = viewers({ data, mirror: () => mirror });
    await v.use(repo, token, async () => 1);
    const link = join(data, "view", "1", "tree", treeDirs(data)[0]!, "evil-link");
    expect(!existsSync(link) || !lstatSync(link).isSymbolicLink()).toBe(true);
    await v.close();
  });
});

describe("repo rename", () => {
  it("updates owner and name in the inner repos row when the same repo id comes back under a new name", async () => {
    const data = fresh();
    const a = await buildApp({ dir: work, data, repo: { id: 7, owner: "alice", name: "art" } });
    await a.close();
    const b = await buildApp({ dir: work, data, repo: { id: 7, owner: "alice", name: "renamed" } });
    expect(b.db.prepare("SELECT owner, name FROM repos WHERE id = 7").get()).toMatchObject({ owner: "alice", name: "renamed" });
    await b.close();
  });
});
