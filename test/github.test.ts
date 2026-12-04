// Issue #8 "done when": two-account test, bad-signature test, uninstall test. GitHub is a fake fetch; the App key is generated here; the "remote" is a local bare repo.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildServerApp, COOKIE, IDLE_S } from "../src/server/github/app.ts";
import type { ServerStudio } from "../src/server/github/app.ts";
import type { GithubConfig } from "../src/server/github/config.ts";
import { openDb } from "../src/core/db/db.ts";
import { loadConfig } from "../src/server/github/config.ts";
import { open, seal, sha256 } from "../src/server/github/tokens.ts";
import { signature } from "../src/server/github/webhook.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-gh-"));
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
const slash = (p: string) => p.replaceAll("\\", "/");

// ---- fake GitHub ------------------------------------------------------------------------------------------------------------------
const people: Record<string, { id: number; login: string; name: string }> = {
  tokA: { id: 1, login: "alice", name: "Alice Archer" },
  tokB: { id: 2, login: "bob", name: "Bob" },
};
const codes: Record<string, string> = { codeA: "tokA", codeB: "tokB" };
const repo = { id: 100, full_name: "alice/art", name: "art", owner: { login: "alice" }, private: true, default_branch: "main" };
const gh = { readers: new Set(["tokA"]), down: false, refreshed: 0, accessTokenExpiresIn: 28800, repoReply: null as (() => Response) | null, repoId: 100, bSees: false, viewers: new Set<string>(), roleDown: false, roleCalls: 0 };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const logLines: string[] = [];
const fakeFetch: typeof fetch = async (input, init) => {
  const u = new URL(String(input));
  if (gh.down) return json({}, 502);
  const tok = /^Bearer (.+)$/.exec(String((init?.headers as Record<string, string> | undefined)?.authorization ?? ""))?.[1] ?? "";
  if (u.pathname === "/login/oauth/access_token") {
    const b = JSON.parse(String(init?.body));
    if (b.grant_type === "refresh_token") {
      gh.refreshed++;
      return json(b.refresh_token === "rA" ? { access_token: "tokA", refresh_token: "rA", expires_in: 28800 } : { error: "bad_refresh_token" });
    }
    const t = codes[b.code];
    return json(t ? { access_token: t, refresh_token: "rA", expires_in: gh.accessTokenExpiresIn } : { error: "bad_verification_code" });
  }
  if (u.pathname === "/user") return people[tok] ? json({ ...people[tok], avatar_url: null }) : json({}, 401);
  if (u.pathname === "/user/installations") return json({ installations: tok === "tokA" || (tok === "tokB" && gh.bSees) ? [{ id: 7, account: { login: "alice", type: "User" } }] : [] });
  if (u.pathname === "/user/installations/7/repositories") return json({ repositories: [repo] });
  if (u.pathname === "/repos/alice/art") return gh.repoReply ? gh.repoReply() : gh.readers.has(tok) ? json({ ...repo, id: gh.repoId }) : json({ message: "Not Found" }, 404);
  const who = /^\/repos\/alice\/art\/collaborators\/([^/]+)\/permission$/.exec(u.pathname)?.[1];
  if (who) {
    gh.roleCalls++;
    if (gh.roleDown) return json({ message: "Resource not accessible by integration" }, 403);
    return json({ permission: "read", user: { login: who, permissions: gh.viewers.has(who) ? { pull: true, triage: false, push: false } : { pull: true, triage: true, push: true } } });
  }
  if (u.pathname === "/app/installations/7/access_tokens") return json({ token: "inst-token", expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
  return json({}, 404);
};

// ---- fixtures ---------------------------------------------------------------------------------------------------------------------
let cfg: GithubConfig;
let srv: ServerStudio;
let origin: string;
const hook = { secret: "whsec-test" };

beforeAll(async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  mkdirSync(join(tmp, "remote/alice"), { recursive: true });
  const work = join(tmp, "work");
  mkdirSync(work);
  git(work, "init", "-b", "main");
  writeFileSync(join(work, "a.txt"), "one");
  cpSync("test/fixtures/valid", work, { recursive: true }); // an artifact for the hosted viewer
  git(work, "add", ".");
  git(work, "commit", "-m", "one");
  origin = slash(join(tmp, "remote/alice/art.git"));
  git(tmp, "clone", "--bare", slash(work), origin);
  cfg = {
    appId: "123", clientId: "Iv1.test", clientSecret: "cs", webhookSecret: hook.secret, privateKey, tokenKey: Buffer.alloc(32, 7),
    publicUrl: "https://studio.test", apiBase: "https://api.test", webBase: "https://gh.test", gitBase: slash(join(tmp, "remote")), webhooks: true,
  };
  srv = await buildServerApp({ data: join(tmp, "data"), cfg, fetch: fakeFetch, background: true, log: (l) => logLines.push(l) });
});
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
  gh.down = false;
  gh.repoReply = null;
  gh.repoId = 100;
  gh.readers = new Set(["tokA"]);
  gh.viewers = new Set();
  gh.roleDown = false;
  gh.roleCalls = 0;
});

const H = { host: "studio.test" };
const send = (method: string, url: string, o: { cookie?: string; csrf?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  srv.app.inject({ method: method as "GET", url, headers: { ...H, ...(o.cookie ? { cookie: o.cookie } : {}), ...(o.csrf ? { "x-studio-csrf": o.csrf } : {}), ...o.headers }, payload: o.body as object | undefined });

/** Runs the whole sign-in against the fake GitHub; returns the cookie header and the CSRF value. */
async function signIn(code: string) {
  const start = await send("GET", "/auth/github/start");
  expect(start.statusCode).toBe(302);
  expect(start.headers.location).toContain("https://gh.test/login/oauth/authorize");
  const state = /studio_state=([^;]+)/.exec(String(start.headers["set-cookie"]))![1]!;
  const cb = await send("GET", `/auth/github/callback?code=${code}&state=${state}`, { cookie: `studio_state=${state}` });
  expect(cb.statusCode).toBe(302);
  const set = ([] as string[]).concat(cb.headers["set-cookie"] as string[]).find((c) => c.startsWith(`${COOKIE}=`))!;
  const cookie = set.split(";")[0]!;
  const me = (await send("GET", "/api/me", { cookie })).json<{ csrf: string; login: string }>();
  return { cookie, csrf: me.csrf, set, login: me.login };
}
const until = async (f: () => boolean, ms = 15_000) => {
  for (const end = Date.now() + ms; !f(); ) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
};
const post = (event: string, payload: object, id: string, sig?: string | null) => {
  const body = JSON.stringify(payload);
  return srv.app.inject({
    method: "POST",
    url: "/webhooks/github",
    headers: { ...H, "content-type": "application/json", "x-github-event": event, "x-github-delivery": id, ...(sig === null ? {} : { "x-hub-signature-256": sig ?? signature(hook.secret, Buffer.from(body)) }) },
    payload: body,
  });
};

let A: Awaited<ReturnType<typeof signIn>>;
let B: Awaited<ReturnType<typeof signIn>>;

describe("sign-in", () => {
  it("sets a __Host- cookie that is Secure, HttpOnly and SameSite=Lax, and /api/me needs it", async () => {
    expect((await send("GET", "/api/me")).statusCode).toBe(401);
    A = await signIn("codeA");
    B = await signIn("codeB");
    expect(A.set).toMatch(/^__Host-studio=[\w-]{40,}; Path=\/; HttpOnly; SameSite=Lax; Secure/);
    expect(A.login).toBe("alice");
  });
  it("rejects a callback whose state does not match the cookie", async () => {
    const r = await send("GET", "/auth/github/callback?code=codeA&state=forged", { cookie: "studio_state=other" });
    expect(r.headers.location).toBe("/?auth=denied");
    expect(r.headers["set-cookie"]).not.toContain(COOKIE);
  });
  it("answers 421 for a host that is not this install", async () => {
    expect((await srv.app.inject({ method: "GET", url: "/healthz", headers: { host: "evil.example" } })).statusCode).toBe(421);
  });
  it("keeps user tokens encrypted at rest", () => {
    const row = srv.db.prepare("SELECT tokenEnc FROM users WHERE login = 'alice'").get() as { tokenEnc: Uint8Array };
    expect(Buffer.from(row.tokenEnc).includes("tokA")).toBe(false);
    expect(JSON.parse(open(cfg.tokenKey, row.tokenEnc)).access).toBe("tokA");
    const blob = seal(cfg.tokenKey, "x");
    blob[blob.length - 1] = blob[blob.length - 1]! ^ 1;
    expect(() => open(cfg.tokenKey, blob)).toThrow();
  });
  it("needs the CSRF header on writes", async () => {
    const r = await send("POST", "/api/repos", { cookie: A.cookie, body: { fullNames: [] } });
    expect([r.statusCode, r.json<{ error: { code: string; requestId: string } }>().error.code]).toEqual([403, "BAD_CSRF"]);
  });
});

describe("operations (#13)", () => {
  it("answers /healthz with the queue and the engine version", async () => {
    const r = await send("GET", "/healthz");
    const state = expect.stringMatching(/^(ok|warn|low|full)$/);
    // Signed out: the state only, not the exact fill level.
    expect(r.json()).toEqual({ ok: true, queue: { queued: expect.any(Number), running: expect.any(Number) }, engine: expect.any(String), disk: { state } });
    expect((await send("GET", "/healthz", { cookie: A.cookie })).json().disk).toEqual({ used: expect.any(Number), state });
  });

  it("answers 429 RATE_LIMITED with Retry-After after the session's requests per minute", async () => {
    const s = await buildServerApp({ data: join(tmp, "data-rl"), cfg, fetch: fakeFetch, rateLimit: 2 });
    try {
      const get = () => s.app.inject({ method: "GET", url: "/api/me", headers: H });
      await get();
      await get();
      const r = await get();
      expect([r.statusCode, r.json<{ error: { code: string } }>().error.code]).toEqual([429, "RATE_LIMITED"]);
      expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
    } finally {
      await s.close();
    }
  });

  it("counts a made-up cookie by address, so fresh cookies buy no fresh allowance; assets, images and the monitor are not counted", async () => {
    const s = await buildServerApp({ data: join(tmp, "data-rl2"), cfg, fetch: fakeFetch, rateLimit: 2 });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await s.app.inject({ method: "GET", url: "/api/me", headers: { ...H, cookie: `${COOKIE}=garbage${i}` } })).statusCode);
      expect(codes).toEqual([401, 401, 429, 429]);
      for (const url of ["/healthz", `/img/100/${"a".repeat(64)}`, "/assets/x.js", "/auth/github/callback?code=x&state=y"]) {
        for (let i = 0; i < 4; i++) expect((await s.app.inject({ method: "GET", url, headers: H })).statusCode, url).not.toBe(429);
      }
    } finally {
      await s.close();
    }
  });

  it("takes the address from X-Forwarded-For only when trustProxy is set", async () => {
    const hit = async (trustProxy: boolean) => {
      const s = await buildServerApp({ data: join(tmp, `data-tp${trustProxy}`), cfg, fetch: fakeFetch, rateLimit: 1, trustProxy });
      try {
        const codes: number[] = [];
        for (const ip of ["1.1.1.1", "2.2.2.2"]) codes.push((await s.app.inject({ method: "GET", url: "/api/me", headers: { ...H, "x-forwarded-for": ip } })).statusCode);
        return codes;
      } finally {
        await s.close();
      }
    };
    expect(await hit(false)).toEqual([401, 429]); // the header is ignored: one address
    expect(await hit(true)).toEqual([401, 401]); // two clients behind the proxy
  });

  it("warns and collects garbage at once when the disk is 80% full, and otherwise weekly", async () => {
    const lines: string[] = [];
    const s = await buildServerApp({ data: join(tmp, "data-disk"), cfg, fetch: fakeFetch, disk: () => 0.85, log: (l) => lines.push(l) });
    try {
      s.tick();
      expect(lines.join("\n")).toContain("disk is over 80% full");
      await vi.waitFor(() => expect(lines.join("\n")).toContain('"gc":"disk"')); // gc walks the store in the background
      expect(existsSync(join(tmp, "data-disk", "gc.stamp"))).toBe(true);
    } finally {
      await s.close();
    }
  });
});

describe("two accounts (Security frame)", () => {
  it("A adds a repo; it clones; B sees the same 404 as for a repo that does not exist", async () => {
    const inst = (await send("GET", "/api/installations", { cookie: A.cookie })).json<{ repos: { fullName: string }[] }[]>();
    expect(inst[0]!.repos[0]!.fullName).toBe("alice/art");
    expect((await send("GET", "/api/installations", { cookie: B.cookie })).json()).toEqual([]);

    const add = await send("POST", "/api/repos", { cookie: A.cookie, csrf: A.csrf, body: { fullNames: ["alice/art", "carol/never-installed"] } });
    expect(add.statusCode).toBe(201);
    expect(add.json<{ repos: unknown[] }>().repos).toHaveLength(1); // the name outside the installation is skipped
    await until(() => (srv.db.prepare("SELECT state FROM repos WHERE id = 100").get() as { state: string }).state === "ready");
    expect(git(join(tmp, "data/repos/100.git"), "rev-parse", "main")).toMatch(/^[0-9a-f]{40}$/);

    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(200);
    const hash = "a".repeat(64);
    for (const url of ["/api/repos/alice/art", "/api/repos/alice/art/events", `/img/100/${hash}`, "/api/repos/nobody/nothing", `/img/999/${hash}`]) {
      const r = await send("GET", url, { cookie: B.cookie });
      expect([url, r.statusCode, r.json<{ error: { code: string } }>().error.code]).toEqual([url, 404, "PROJECT_NOT_FOUND"]);
    }
    expect((await send("GET", "/api/repos", { cookie: B.cookie })).json()).toEqual({ repos: [] });
    expect((await send("GET", "/api/repos", { cookie: A.cookie })).json<{ repos: unknown[] }>().repos).toHaveLength(1);
    expect((await send("POST", "/api/tokens", { cookie: B.cookie, csrf: B.csrf, body: { name: "x", repoIds: [100] } })).statusCode).toBe(404);
    expect((await send("DELETE", "/api/repos/100", { cookie: B.cookie, csrf: B.csrf })).statusCode).toBe(404);
    expect((await send("GET", "/api/repos/alice/art")).statusCode).toBe(401); // no session: 401, not 404
  });

  it("loses access within a minute when GitHub says the user can no longer read it, and says 503 when GitHub is down", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    gh.readers.delete("tokA");
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(200); // still inside the 60 s cache
    vi.setSystemTime(Date.now() + 61_000);
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(404);
    gh.readers.add("tokA");
    vi.setSystemTime(Date.now() + 61_000);
    gh.down = true;
    const down = await send("GET", "/api/repos/alice/art", { cookie: A.cookie });
    expect([down.statusCode, down.json<{ error: { code: string } }>().error.code]).toEqual([503, "GITHUB_UNAVAILABLE"]);
  });

  it("refreshes an expiring user token and ends the session when GitHub refuses the refresh", async () => {
    srv.db.prepare("UPDATE users SET tokenEnc = ? WHERE login = 'alice'").run(seal(cfg.tokenKey, JSON.stringify({ access: "old", refresh: "rA", expiresAt: 1 })));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 200_000);
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(200);
    expect(gh.refreshed).toBe(1);
    srv.db.prepare("UPDATE users SET tokenEnc = ? WHERE login = 'alice'").run(seal(cfg.tokenKey, JSON.stringify({ access: "old", refresh: "dead", expiresAt: 1 })));
    vi.setSystemTime(Date.now() + 61_000);
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(404);
    expect((await send("GET", "/api/me", { cookie: A.cookie })).statusCode).toBe(401); // sessions were deleted
    A = await signIn("codeA"); // sign in again for the tests below
  });
});

describe("hosted viewer (#29)", () => {
  const R = "/api/repos/alice/art/artifacts";
  it("serves the artifact list and snapshot from the clone to a user who can read the repo", async () => {
    const list = await send("GET", R, { cookie: A.cookie });
    expect(list.statusCode).toBe(200);
    expect(list.json<{ artifacts: { id: string; frameCount: number; valid: boolean }[] }>().artifacts[0]).toMatchObject({ id: "shop-blueprint", frameCount: 6, valid: true });
    const snap = await send("GET", `${R}/shop-blueprint/snapshot`, { cookie: A.cookie });
    expect(snap.statusCode).toBe(200);
    expect(snap.json<{ repo: { id: number } }>().repo.id).toBe(100);
  });
  it("answers the history tab's branches call with the hosted-mode not_a_repository message (the tab shows it in an alert)", async () => {
    const r = await send("GET", `${R}/shop-blueprint/branches`, { cookie: A.cookie });
    expect([r.statusCode, r.json<{ error: { code: string; message: string } }>().error]).toEqual([404, expect.objectContaining({ code: "REF_NOT_FOUND", message: expect.stringContaining("not available for projects opened from GitHub") })]);
  });
  it("a forwarded viewer error carries the outer request id, which the outer log line has too (#13)", async () => {
    const r = await send("GET", `${R}/shop-blueprint/snapshot?page=zz`, { cookie: A.cookie });
    const id = r.json<{ error: { requestId: string } }>().error.requestId;
    expect(r.statusCode).toBe(404);
    expect(logLines.map((l) => JSON.parse(l) as { requestId?: string; status?: number }).some((l) => l.requestId === id && l.status === 404)).toBe(true);
  });
  it("answers B and a signed-out request like a repo that does not exist", async () => {
    const r = await send("GET", R, { cookie: B.cookie });
    expect([r.statusCode, r.json<{ error: { code: string } }>().error.code]).toEqual([404, "PROJECT_NOT_FOUND"]);
    expect((await send("GET", `${R}/shop-blueprint/snapshot`, { cookie: B.cookie })).statusCode).toBe(404);
    expect((await send("POST", `${R}/shop-blueprint/render`, { cookie: B.cookie, csrf: B.csrf, body: {} })).statusCode).toBe(404);
    expect((await send("GET", R)).statusCode).toBe(401);
  });
});

describe("hosted viewer review fixes (PR #31)", () => {
  const R = "/api/repos/alice/art/artifacts";
  const work = () => join(tmp, "work");
  const mirrorDir = () => join(tmp, "data/repos/100.git");
  /** Pushes a commit to the remote and waits until the mirror has it. */
  const pushCommit = async (name: string) => {
    writeFileSync(join(work(), name), name);
    git(work(), "add", ".");
    git(work(), "commit", "-m", name);
    git(work(), "push", "--quiet", origin, "main");
    const head = git(work(), "rev-parse", "HEAD");
    expect((await post("push", { repository: { full_name: "alice/art" }, installation: { id: 7 } }, `rf-${name}`)).statusCode).toBe(202);
    await until(() => git(mirrorDir(), "rev-parse", "main") === head);
    await until(() => (srv.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state IN ('queued', 'running')").get() as { n: number }).n === 0);
    srv.db.prepare("DELETE FROM webhook_deliveries WHERE id LIKE 'rf-%'").run(); // the webhook tests below count deliveries
  };
  const trees = () => (existsSync(join(tmp, "data/view/100/tree")) ? readdirSync(join(tmp, "data/view/100/tree")) : []);

  it("forwards a no-cache header on viewer answers (snapshot URLs are not content-addressed)", async () => {
    const r = await send("GET", R, { cookie: A.cookie });
    expect([r.statusCode, r.headers["cache-control"]]).toEqual([200, "private, no-cache"]);
    const snap = await send("GET", `${R}/shop-blueprint/snapshot`, { cookie: A.cookie });
    expect(snap.headers["cache-control"]).toBe("private, no-cache");
  });

  it("accepts POST /render from an authorised user with the CSRF header and refuses it without", async () => {
    const ok = await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, csrf: A.csrf, body: { frames: [] } });
    expect(ok.statusCode).toBeLessThan(300);
    expect((await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, body: { frames: [] } })).statusCode).toBe(403);
  });

  it("export: 404 for a user who cannot read the repo, a signed-out 401, and a zip for the reader with CSRF", async () => {
    const U = `${R}/shop-blueprint/pages/v2/export?format=zip`;
    expect((await send("POST", U, { cookie: B.cookie, csrf: B.csrf })).statusCode).toBe(404);
    expect((await send("POST", U)).statusCode).toBe(401);
    expect((await send("POST", U, { cookie: A.cookie })).statusCode).toBe(403);
    const ok = await send("POST", U, { cookie: A.cookie, csrf: A.csrf });
    expect([ok.statusCode, ok.headers["content-type"]]).toEqual([200, "application/zip"]);
    expect(String(ok.headers["content-disposition"])).toContain("attachment");
  }, 120_000);

  it("a read-only collaborator reads but cannot comment, review or render; a commenter can (#85)", async () => {
    srv.roles.clear();
    gh.viewers = new Set(["alice"]);
    expect((await send("GET", R, { cookie: A.cookie })).statusCode).toBe(200);
    const no = await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, csrf: A.csrf, body: { frames: [] } });
    expect([no.statusCode, no.json<{ error: { code: string } }>().error.code]).toEqual([403, "FORBIDDEN"]);
    const calls = gh.roleCalls;
    await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, csrf: A.csrf, body: { frames: [] } });
    expect(gh.roleCalls).toBe(calls); // cached for a minute
    srv.roles.clear();
  });

  it("a viewer-role export starts nothing: no temp dir, no held lock (a roleGate that returns the thenable reply let it run on)", async () => {
    const mine = mkdtempSync(join(tmpdir(), "studio-gh-tmp-")); // a private TMPDIR, so a parallel test file's export dirs do not count
    const oldTmp = process.env.TMPDIR;
    process.env.TMPDIR = mine;
    try {
      const exportDirs = () => readdirSync(mine).filter((n) => n.startsWith("studio-export-"));
      const U = `${R}/shop-blueprint/pages/v2/export?format=zip`;
      srv.roles.clear();
      gh.viewers = new Set(["alice"]);
      const before = new Set(exportDirs());
      expect((await send("POST", U, { cookie: A.cookie, csrf: A.csrf })).statusCode).toBe(403);
      const seen = new Set<string>();
      for (let i = 0; i < 100; i++) (exportDirs().forEach((n) => before.has(n) || seen.add(n)), await new Promise((r) => setTimeout(r, 20))); // 2 s: a leaked run makes its temp dir within that
      expect([...seen]).toEqual([]);
      gh.viewers = new Set();
      srv.roles.clear();
      expect((await send("POST", U, { cookie: A.cookie, csrf: A.csrf })).statusCode).toBe(200); // not 429: the denied one holds no lock
    } finally {
      if (oldTmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = oldTmp;
      rmSync(mine, { recursive: true, force: true });
    }
  }, 120_000);

  it("a viewer-role PATCH on a comment is refused and changes nothing", async () => {
    await send("GET", R, { cookie: A.cookie });
    const db = openDb(join(tmp, "data/view/100/data/studio.db"));
    try {
      const other = Number(db.prepare("INSERT INTO users (githubId, login, name, createdAt) VALUES (98, 'dave', 'Dave', 1)").run().lastInsertRowid);
      const id = Number(db.prepare("INSERT INTO comments (repoId, artifactId, sha, pageId, frameId, frameHash, x, y, authorId, body) VALUES (100, 'shop-blueprint', ?, 'p', 'f', 'h', 1, 2, ?, 'hi')").run("a".repeat(40), other).lastInsertRowid);
      srv.roles.clear();
      gh.viewers = new Set(["alice"]);
      const no = await send("PATCH", `/api/repos/alice/art/comments/${id}`, { cookie: A.cookie, csrf: A.csrf, body: { state: "resolved" } });
      expect(no.statusCode).toBe(403);
      await new Promise((r) => setTimeout(r, 100));
      expect((db.prepare("SELECT resolvedAt FROM comments WHERE id = ?").get(id) as { resolvedAt: number | null }).resolvedAt).toBeNull();
    } finally {
      db.close();
      gh.viewers = new Set();
      srv.roles.clear();
    }
  });

  it("refuses the write with 503 and Retry-After when GitHub cannot say and nothing is known (fail closed)", async () => {
    srv.roles.clear();
    gh.roleDown = true;
    const no = await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, csrf: A.csrf, body: { frames: [] } });
    expect([no.statusCode, no.json<{ error: { code: string } }>().error.code, no.headers["retry-after"]]).toEqual([503, "GITHUB_UNAVAILABLE", "10"]);
    expect(logLines.some((l) => /role check failed/.test(JSON.stringify(l)))).toBe(true);
    const calls = gh.roleCalls;
    await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, csrf: A.csrf, body: { frames: [] } });
    expect(gh.roleCalls).toBe(calls); // the failure is cached for 10 s
    expect((await send("GET", R, { cookie: A.cookie })).statusCode).toBe(200); // reads stay open
    srv.roles.clear();
  });

  it("keeps the last answer for 10 minutes when GitHub then fails (stale-if-error), not longer", async () => {
    srv.roles.clear();
    gh.viewers = new Set(["alice"]);
    gh.roleDown = false;
    expect((await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, csrf: A.csrf, body: { frames: [] } })).statusCode).toBe(403);
    gh.roleDown = true;
    for (const e of srv.roles.values()) (e.until = 0, e.at -= 120_000); // 2 minutes old: stale but inside the grace
    expect((await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, csrf: A.csrf, body: { frames: [] } })).statusCode).toBe(403); // the old answer (viewer), not open
    gh.viewers = new Set();
    gh.roleDown = false;
    srv.roles.clear();
    expect((await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, csrf: A.csrf, body: { frames: [] } })).statusCode).toBeLessThan(300);
    gh.roleDown = true;
    for (const e of srv.roles.values()) (e.until = 0, e.at -= 120_000);
    expect((await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, csrf: A.csrf, body: { frames: [] } })).statusCode).toBeLessThan(300); // allowed within 10 min
    for (const e of srv.roles.values()) (e.until = 0, e.at -= 600_000);
    expect((await send("POST", `${R}/shop-blueprint/render`, { cookie: A.cookie, csrf: A.csrf, body: { frames: [] } })).statusCode).toBe(503); // too old
    srv.roles.clear();
  });

  it("forwards PATCH on a comment to the repo Studio and records the signed-in user, not a local one (M6)", async () => {
    await send("GET", R, { cookie: A.cookie }); // opens the repo Studio, so its database exists
    const db = openDb(join(tmp, "data/view/100/data/studio.db"));
    try {
      const other = Number(db.prepare("INSERT INTO users (githubId, login, name, createdAt) VALUES (99, 'carol', 'Carol', 1)").run().lastInsertRowid);
      const id = Number(db.prepare("INSERT INTO comments (repoId, artifactId, sha, pageId, frameId, frameHash, x, y, authorId, body) VALUES (100, 'shop-blueprint', ?, 'p', 'f', 'h', 1, 2, ?, 'hi')").run("a".repeat(40), other).lastInsertRowid);
      const url = `/api/repos/alice/art/comments/${id}`;
      expect((await send("PATCH", url, { cookie: A.cookie, body: { state: "resolved" } })).statusCode).toBe(403); // no CSRF header
      expect((await send("PATCH", url, { cookie: B.cookie, csrf: B.csrf, body: { state: "resolved" } })).statusCode).toBe(404); // not a reader
      const r = await send("PATCH", url, { cookie: A.cookie, csrf: A.csrf, body: { state: "resolved", expectedState: "open" } });
      expect([r.statusCode, r.json<{ state: string }>().state]).toEqual([200, "resolved"]);
      expect(r.json<{ resolvedSha: string }>().resolvedSha).toBe(git(mirrorDir(), "rev-parse", "main")); // HEAD of the mirror, not the comment's own sha
      const row = db.prepare("SELECT u.login, u.githubId FROM comments c JOIN users u ON u.id = c.resolvedBy WHERE c.id = ?").get(id) as { login: string; githubId: number };
      expect({ ...row }).toEqual({ login: "alice", githubId: 1 });
      const again = await send("PATCH", url, { cookie: A.cookie, csrf: A.csrf, body: { state: "resolved", expectedState: "open" } });
      expect([again.statusCode, again.json<{ error: { code: string } }>().error.code]).toEqual([409, "CONFLICT"]);
    } finally {
      db.close();
    }
  });

  it("answers an image request by repo and hash without opening a tree (404 for an unknown hash)", async () => {
    const r = await send("GET", `/img/100/${"b".repeat(64)}`, { cookie: A.cookie });
    expect([r.statusCode, r.headers["cache-control"] ?? ""]).toEqual([404, expect.not.stringContaining("immutable")]);
  });

  it("answers 409 NOT_READY while the repo is still being copied", async () => {
    srv.db.prepare("UPDATE repos SET state = 'cloning' WHERE id = 100").run();
    try {
      for (const url of [R, `${R}/shop-blueprint/snapshot`]) {
        const r = await send("GET", url, { cookie: A.cookie });
        expect([url, r.statusCode, r.json<{ error: { code: string } }>().error.code]).toEqual([url, 409, "REPO_SYNCING"]);
      }
    } finally {
      srv.db.prepare("UPDATE repos SET state = 'ready' WHERE id = 100").run();
    }
  });

  it("follows a push: parallel requests build one new tree and the old folder is removed", async () => {
    await send("GET", R, { cookie: A.cookie });
    const before = trees();
    expect(before).toHaveLength(1);
    await pushCommit("swap-1.txt");
    const rs = await Promise.all(Array.from({ length: 5 }, () => send("GET", R, { cookie: A.cookie })));
    expect(rs.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    const after = trees();
    expect(after).toHaveLength(1);
    expect(after[0]).not.toBe(before[0]);
  });

  it("never puts the installation token in a 500 body or the log when the export fails", async () => {
    await send("GET", R, { cookie: A.cookie });
    await pushCommit("leak-1.txt");
    // A smudge filter that must succeed and never does: the export (git read-tree / checkout-index, run with the token) fails with the command line in its message.
    const attrs = join(mirrorDir(), "info/attributes");
    mkdirSync(join(mirrorDir(), "info"), { recursive: true });
    writeFileSync(attrs, "* filter=boom\n");
    git(mirrorDir(), "config", "filter.boom.smudge", "false");
    git(mirrorDir(), "config", "filter.boom.required", "true");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const r = await send("GET", R, { cookie: A.cookie });
      expect(r.statusCode).toBe(500);
      expect(r.json<{ error: { code: string; requestId: string } }>().error.code).toBe("INTERNAL");
      const logged = logLines.join("\n");
      for (const text of [r.body, logged]) {
        expect(text).not.toContain("Basic ");
        expect(text).not.toContain(Buffer.from("x-access-token:inst-token").toString("base64"));
        expect(text).not.toContain("extraheader=Authorization");
      }
      expect(logged).toContain(r.json<{ error: { requestId: string } }>().error.requestId); // logged with the id the body carries, redacted
    } finally {
      log.mockRestore();
      rmSync(attrs);
    }
    expect((await send("GET", R, { cookie: A.cookie })).statusCode).toBe(200); // and it recovers
  });

  it("streams the viewer's events across a swap and sends reload to a watcher", async () => {
    if (!srv.app.server.listening) await srv.app.listen({ port: 0, host: "127.0.0.1" });
    const port = (srv.app.server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/repos/alice/art/events`, { headers: { cookie: A.cookie } });
    const reader = res.body!.getReader();
    let text = "";
    void (async () => {
      for (let x = await reader.read(); !x.done; x = await reader.read()) text += new TextDecoder().decode(x.value);
    })().catch(() => undefined);
    await until(() => text.includes("event: repo.sync"));
    await send("GET", R, { cookie: A.cookie });
    await pushCommit("sse-1.txt");
    await until(() => text.includes("event: reload"));
    await reader.cancel();
  });
});

describe("review fixes (M5)", () => {
  /** Jump the clock far ahead so no cached access answer from an earlier test is still fresh. */
  const jump = (minutes: number) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + minutes * 60_000);
  };
  const feed = (r: ReadableStreamDefaultReader<Uint8Array>) => {
    const got = { text: "", closed: false };
    void (async () => {
      for (let x = await r.read(); !x.done; x = await r.read()) got.text += new TextDecoder().decode(x.value);
      got.closed = true;
    })().catch(() => (got.closed = true));
    return got;
  };
  const quiet = () => new Promise((ok) => setTimeout(ok, 300));

  it("closes an event stream only for the user whose access failed", async () => {
    if (!srv.app.server.listening) await srv.app.listen({ port: 0, host: "127.0.0.1" });
    const port = (srv.app.server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/repos/alice/art/events`, { headers: { cookie: A.cookie } });
    const reader = res.body!.getReader();
    const got = feed(reader);
    await until(() => got.text.includes("event: repo.sync"));
    jump(2);
    expect((await send("GET", "/api/repos/alice/art", { cookie: B.cookie })).statusCode).toBe(404); // B's failed check
    await quiet();
    expect(got.closed).toBe(false); // A stream is untouched
    gh.readers.delete("tokA");
    jump(2);
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(404);
    await until(() => got.closed);
    expect(got.text).toContain("access.revoked"); // A's own failed check closes A's stream
  });

  it("refreshes a token once when requests arrive in parallel (refresh tokens are single use)", async () => {
    srv.db.prepare("UPDATE users SET tokenEnc = ? WHERE login = 'alice'").run(seal(cfg.tokenKey, JSON.stringify({ access: "old", refresh: "rA", expiresAt: 1 })));
    const before = gh.refreshed;
    const rs = await Promise.all([1, 2, 3].map(() => send("GET", "/api/installations", { cookie: A.cookie })));
    expect(rs.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(gh.refreshed - before).toBe(1);
  });

  it("answers 503 for a rate-limit 403 without caching it, and 404 for a plain 403", async () => {
    jump(10);
    gh.repoReply = () => json({ message: "You have exceeded a secondary rate limit." }, 403);
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(503);
    gh.repoReply = null;
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(200); // nothing was cached
    jump(5);
    gh.repoReply = () => json({ message: "Forbidden" }, 403);
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(404);
  });

  it("denies a repo whose id changed (deleted and recreated under the same name)", async () => {
    jump(30);
    gh.repoId = 999;
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(404);
  });

  it("only the user who added a repo may delete it", async () => {
    jump(60);
    gh.readers.add("tokB"); // B can read it, but did not add it
    const r = await send("DELETE", "/api/repos/100", { cookie: B.cookie, csrf: B.csrf });
    expect([r.statusCode, r.json<{ error: { code: string } }>().error.code]).toEqual([403, "FORBIDDEN"]);
    expect(srv.db.prepare("SELECT COUNT(*) AS n FROM repos WHERE id = 100").get()).toEqual({ n: 1 });
  });

  it("answers 401 and ends the sessions when GitHub rejects the token during an access check", async () => {
    jump(90);
    gh.repoReply = () => json({}, 401);
    const r = await send("GET", "/api/repos/alice/art", { cookie: A.cookie });
    expect([r.statusCode, r.json<{ error: { code: string } }>().error.code]).toEqual([401, "UNAUTHENTICATED"]);
    expect((await send("GET", "/api/me", { cookie: A.cookie })).statusCode).toBe(401);
    gh.repoReply = null;
    A = await signIn("codeA");
  });
});

describe("sessions", () => {
  it("ends after 30 idle days and after 90 days in all, and signing out ends it at once", async () => {
    const x = await signIn("codeA");
    const hashOf = (c: { cookie: string }) => sha256(c.cookie.split("=")[1]!);
    srv.db.prepare("UPDATE sessions SET lastSeenAt = lastSeenAt - ? WHERE idHash = ?").run(IDLE_S + 10, hashOf(x));
    expect((await send("GET", "/api/me", { cookie: x.cookie })).statusCode).toBe(401);
    const y = await signIn("codeA");
    srv.db.prepare("UPDATE sessions SET createdAt = createdAt - ? WHERE idHash = ?").run(91 * 86400, hashOf(y));
    expect((await send("GET", "/api/me", { cookie: y.cookie })).statusCode).toBe(401);
    const z = await signIn("codeA");
    expect((await send("POST", "/auth/signout", { cookie: z.cookie, csrf: z.csrf })).statusCode).toBe(204);
    expect((await send("GET", "/api/me", { cookie: z.cookie })).statusCode).toBe(401);
  });
});

describe("webhooks (bad-signature test)", () => {
  const ping = { zen: "x" };
  it("rejects a missing, wrong or other-secret signature with 401 and never parses the body", async () => {
    expect((await post("ping", ping, "d-1", null)).statusCode).toBe(401);
    expect((await post("ping", ping, "d-2", "sha256=" + "0".repeat(64))).statusCode).toBe(401);
    expect((await post("ping", ping, "d-3", signature("other-secret", Buffer.from(JSON.stringify(ping))))).statusCode).toBe(401);
    const notJson = await srv.app.inject({ method: "POST", url: "/webhooks/github", headers: { ...H, "content-type": "application/json", "x-github-delivery": "d-4", "x-hub-signature-256": "sha256=bad" }, payload: "{not json" });
    expect(notJson.statusCode).toBe(401);
    expect(srv.db.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries").get()).toEqual({ n: 0 }); // nothing recorded for a failed signature
  });
  it("accepts a signed delivery with 202 and ignores a replay of the same delivery id", async () => {
    expect((await post("ping", ping, "d-5")).statusCode).toBe(202);
    expect((await post("ping", ping, "d-5")).statusCode).toBe(200);
  });
  it("records a delivery only after it was processed, so a failed one can be redelivered", async () => {
    expect((await post("push", null as unknown as object, "d-fail")).statusCode).toBe(500);
    expect(srv.db.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE id = 'd-fail'").get()).toEqual({ n: 0 });
  });
  it("caps the body at 1 MB", async () => {
    expect((await post("ping", { pad: "x".repeat(1_100_000) }, "d-6")).statusCode).toBe(413);
  });
  it("a push enqueues a fetch and the mirror gets the new commit", async () => {
    const work = join(tmp, "work");
    writeFileSync(join(work, "b.txt"), "two");
    git(work, "add", ".");
    git(work, "commit", "-m", "two");
    git(work, "push", origin, "main");
    const head = git(work, "rev-parse", "HEAD");
    expect((await post("push", { repository: { full_name: "alice/art" }, installation: { id: 7 } }, "d-push")).statusCode).toBe(202);
    await until(() => git(join(tmp, "data/repos/100.git"), "rev-parse", "main") === head);
  });
  it("the poll tick queues a fetch per ready repo, once per interval", () => {
    expect(srv.tick()).toBe(1);
    expect(srv.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE key LIKE 'poll:100:%'").get()).toEqual({ n: 1 });
    srv.tick();
    expect(srv.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE key LIKE 'poll:100:%'").get()).toEqual({ n: 1 });
  });
});

describe("agent tokens", () => {
  it("is shown once, stored hashed, read-only by scope, and dies with revoke, with the user's access, and with expiry", async () => {
    const res = await send("POST", "/api/tokens", { cookie: A.cookie, csrf: A.csrf, body: { name: "ci", repoIds: [100] } });
    expect(res.body).toContain("ast_");
    const made = res.json<{ id: number; token: string }>();
    expect(made.token).toMatch(/^ast_/);
    expect(JSON.stringify(srv.db.prepare("SELECT * FROM agent_tokens").all())).not.toContain(made.token);
    expect(await srv.agent(`Bearer ${made.token}`)).toMatchObject({ repoIds: [100] });
    expect(await srv.agent("Bearer ast_" + "x".repeat(43))).toBeUndefined();
    expect((await send("POST", "/mcp", { headers: { authorization: `Bearer ${made.token}` }, body: {} })).statusCode).toBe(501);
    expect((await send("POST", "/mcp", { body: {} })).statusCode).toBe(401);

    srv.db.prepare("UPDATE agent_tokens SET expiresAt = 1 WHERE id = ?").run(made.id);
    expect(await srv.agent(`Bearer ${made.token}`)).toBeUndefined();
    srv.db.prepare("UPDATE agent_tokens SET expiresAt = NULL WHERE id = ?").run(made.id);

    vi.useFakeTimers({ toFake: ["Date"] });
    gh.readers.delete("tokA");
    vi.setSystemTime(Date.now() + 61_000);
    expect(await srv.agent(`Bearer ${made.token}`)).toBeUndefined(); // the creator lost access
    gh.readers.add("tokA");
    vi.setSystemTime(Date.now() + 61_000);
    expect(await srv.agent(`Bearer ${made.token}`)).toBeDefined();
    expect((await send("DELETE", `/api/tokens/${made.id}`, { cookie: A.cookie, csrf: A.csrf })).statusCode).toBe(204);
    expect(await srv.agent(`Bearer ${made.token}`)).toBeUndefined();
  });
});

describe("uninstall test", () => {
  it("installation deleted -> repos disconnected (404 for the owner too), data kept; reinstall reconnects; 30 days later the data is deleted", async () => {
    const mirror = join(tmp, "data/repos/100.git");
    expect((await post("installation", { action: "deleted", installation: { id: 7 } }, "u-1")).statusCode).toBe(202);
    expect(srv.db.prepare("SELECT state FROM repos WHERE id = 100").get()).toEqual({ state: "disconnected" });
    const r = await send("GET", "/api/repos/alice/art", { cookie: A.cookie });
    expect([r.statusCode, r.json<{ error: { code: string } }>().error.code]).toEqual([404, "INSTALLATION_GONE"]);
    expect(existsSync(mirror)).toBe(true);

    expect((await post("installation", { action: "created", installation: { id: 7 } }, "u-2")).statusCode).toBe(202);
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(200);

    expect((await post("installation_repositories", { action: "removed", installation: { id: 7 }, repositories_removed: [{ full_name: "alice/art" }] }, "u-3")).statusCode).toBe(202);
    expect((await send("GET", "/api/repos/alice/art", { cookie: A.cookie })).statusCode).toBe(404);

    // B adds the disconnected repo again: B now owns it (so B can drop it)
    gh.bSees = true;
    expect((await send("POST", "/api/repos", { cookie: B.cookie, csrf: B.csrf, body: { fullNames: ["alice/art"] } })).statusCode).toBe(201);
    gh.bSees = false;
    expect(srv.db.prepare("SELECT addedBy FROM repos WHERE id = 100").get()).toEqual({ addedBy: 2 });
    await until(() => (srv.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state IN ('queued', 'running')").get() as { n: number }).n === 0);
    expect((await post("installation_repositories", { action: "removed", installation: { id: 7 }, repositories_removed: [{ full_name: "alice/art" }] }, "u-4")).statusCode).toBe(202);

    await until(() => (srv.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state IN ('queued', 'running')").get() as { n: number }).n === 0); // no git still working in the mirror
    srv.db.prepare("UPDATE repos SET fetchedAt = fetchedAt - ? WHERE id = 100").run(31 * 86400);
    srv.tick();
    expect(srv.db.prepare("SELECT COUNT(*) AS n FROM repos WHERE id = 100").get()).toEqual({ n: 0 });
    expect(existsSync(mirror)).toBe(false);
  });
});

describe("config", () => {
  it("reads secrets from the environment, refuses a short token key, and names what is missing", () => {
    const env = { GITHUB_APP_ID: "1", GITHUB_APP_CLIENT_ID: "c", GITHUB_APP_CLIENT_SECRET: "s", GITHUB_WEBHOOK_SECRET: "w", GITHUB_APP_PRIVATE_KEY: "line1\\nline2", STUDIO_TOKEN_KEY: "ab".repeat(32) };
    expect(loadConfig(env).privateKey).toBe("line1\nline2");
    expect(() => loadConfig({ ...env, STUDIO_TOKEN_KEY: "abcd" })).toThrow(/32 bytes/);
    expect(() => loadConfig({ ...env, GITHUB_APP_ID: "" })).toThrow(/GITHUB_APP_ID/);
  });
});
