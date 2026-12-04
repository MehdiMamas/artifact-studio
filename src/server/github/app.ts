// Server-mode HTTP app (Security, Sequence and Endpoints frames): GitHub sign-in, sessions, per-request access checks, webhooks, agent tokens.
// Local mode (../app.ts) is untouched. Every answer for "no such repo", "disconnected" and "you may not read it" is the same 404, so a stranger learns nothing.
import { EventEmitter } from "node:events";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { resolveCommit } from "../../core/compare/git.ts";
import { openDb, now } from "../../core/db/db.ts";
import { gc } from "../../core/db/gc.ts";
import { enqueue, startWorker } from "../../core/db/jobs.ts";
import type { Job } from "../../core/db/jobs.ts";
import { ENGINE_VERSION } from "../../core/render/keys.ts";
import { ContentStore } from "../../core/store/store.ts";
import { redact, removeMirror, sync } from "../../core/git/mirror.ts";
import { AuthorisationGone, GithubClient, GithubUnavailable } from "./client.ts";
import type { Fetch } from "./client.ts";
import type { GithubConfig } from "./config.ts";
import { csrfOf, open, random, same, seal, sha256 } from "./tokens.ts";
import { viewers } from "./viewer.ts";
import { TREE, sendExport } from "../app.ts";
import type { Studio } from "../app.ts";
import { diskState, diskUsed } from "../disk.ts";
import { handleError, newRequestId, sendError } from "../errors.ts";
import type { ErrorCode } from "../errors.ts";
import { EventLog, toWire } from "../events.ts";
import { logger, logRequests, stdout, whoOf } from "../log.ts";
import type { Sink } from "../log.ts";
import type { Health } from "../types.ts";
import { verifySignature } from "./webhook.ts";

export const COOKIE = "__Host-studio";
export const IDLE_S = 30 * 86400;
export const ABSOLUTE_S = 90 * 86400;
export const KEEP_DISCONNECTED_S = 30 * 86400;
const ACCESS_TTL_MS = 60_000;
const TOKEN_DAYS = 90;

export interface ServerOptions {
  data: string;
  cfg: GithubConfig;
  fetch?: Fetch;
  webDir?: string;
  /** Close a viewer nobody has used for this long (ms; default 10 minutes). */
  idleMs?: number;
  /** Start the job worker and the poll timer (tests drive both by hand). */
  background?: boolean;
  /** Release version: when it changes, the database is copied to studio.db.pre-v<version> before migrations. */
  version?: string;
  /** Where the JSON request and job lines go; standard output when the background work runs, nowhere otherwise. */
  log?: Sink;
  /** Fraction of the data disk in use (default: measured); tests set it. */
  disk?: () => number;
  /** Requests per minute per session (default 600). */
  rateLimit?: number;
  /** Behind a reverse proxy (Caddy, nginx): take the client address from X-Forwarded-For. Off by default, because a client could write that header itself. */
  trustProxy?: boolean;
}
interface User {
  id: number;
  githubId: number;
  login: string;
  name: string | null;
  tokenEnc: Uint8Array | null;
}
interface RepoRow {
  id: number;
  installationId: number | null;
  owner: string;
  name: string;
  defaultBranch: string;
  private: number;
  state: string;
  fetchedAt: number | null;
  addedBy: number | null;
}
interface Stored {
  access: string;
  refresh?: string;
  expiresAt?: number;
}
type Req = FastifyRequest;
const err = (r: FastifyReply, c: ErrorCode, message: string) => sendError(r, c, message);
const initials = (u: { login: string; name: string | null }) => (u.name ?? u.login).split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const cookieOf = (req: Req, name: string) => req.headers.cookie?.split(/;\s*/).map((c) => c.split("=")).find(([k]) => k === name)?.[1];
const lifetime = (days: number) => `; Max-Age=${days * 86400}`;

/** A cached commenter answer: good until `until`, and for stale-if-error until `at` + 10 min; `down` marks a failure with no earlier answer. */
interface Role { ok: boolean; until: number; at: number; down?: boolean }

export interface ServerStudio {
  app: FastifyInstance;
  db: ReturnType<typeof openDb>;
  gh: GithubClient;
  /** Fetch-poll and purge pass, run by a timer in production. */
  tick: () => number;
  /** The 60 s cache of commenter checks (cleared by tests). */
  roles: Map<string, Role>;
  /** Agent-token check for the hosted MCP endpoint: the token's repos the creating user can still read, or undefined. */
  agent: (authorization: string | undefined) => Promise<{ userId: number; repoIds: number[] } | undefined>;
  close: () => Promise<void>;
}

export async function buildServerApp(opts: ServerOptions): Promise<ServerStudio> {
  const { cfg } = opts;
  const db = openDb(join(opts.data, "studio.db"), opts.version);
  const cs = new ContentStore(join(opts.data, "store"));
  const gh = new GithubClient(cfg, opts.fetch);
  const bus = new EventEmitter().setMaxListeners(0);
  const mirrorDir = (id: number) => join(opts.data, "repos", `${id}.git`);
  const secure = cfg.publicUrl.startsWith("https:");
  const host = new URL(cfg.publicUrl).host;
  const cookie = (v: string, extra = "") => `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Secure${extra}`;
  // Chrome and Firefox accept Secure cookies on loopback http; other plain-http hosts cannot sign in, which is why the docs say to use https.
  void secure;

  const sink = opts.log ?? (opts.background ? stdout : undefined);
  const log = logger(sink);
  const disk = opts.disk ?? (() => diskUsed(opts.data));
  const app = Fastify({ bodyLimit: 1024 * 1024, trustProxy: opts.trustProxy ?? false, genReqId: newRequestId, forceCloseConnections: true });
  logRequests(app, log);
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (req, body, done) => {
    if (req.url.startsWith("/webhooks/")) return done(null, body); // the signature is over the raw bytes
    try {
      done(null, body.length ? JSON.parse(body.toString("utf8")) : {});
    } catch {
      done(Object.assign(new Error("Invalid JSON"), { statusCode: 400 }), undefined);
    }
  });

  // A failure never shows its message: a git error can carry the command line, and nobody should read the server's internals.
  app.setErrorHandler((e, _req, reply) => handleError(e, reply, log));

  app.addHook("onRequest", async (req, reply) => {
    reply.header("Content-Security-Policy", "default-src 'self'; img-src 'self' blob:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "same-origin");
    if (!new RegExp(String.raw`^(${host.replace(/[.[\]]/g, "\\$&")}|127\.0\.0\.1(:\d+)?|localhost(:\d+)?)$`).test(req.headers.host ?? "")) return err(reply, "BAD_HOST", "Unknown host.");
  });
  // One session may make 600 requests a minute (blueprint v2 Security); the answer says when to come back.
  const hits = new Map<string, { at: number; n: number }>();
  const MAX_HITS = 20_000;
  app.addHook("onRequest", async (req, reply) => {
    // Only the API is counted: the page, its files, frame images, the sign-in return and the monitor are not.
    const path = req.url.split("?")[0]!;
    if (!/^\/(api|auth|mcp)(\/|$)/.test(path) || path === "/auth/github/callback") return;
    // A session has its own allowance only when the server knows it; a made-up cookie falls back to the address, so it cannot buy a fresh allowance per request.
    const c = cookieOf(req, COOKIE);
    const idHash = c ? sha256(c) : undefined;
    const known = idHash !== undefined && db.prepare("SELECT 1 FROM sessions WHERE idHash = ?").get(idHash) !== undefined;
    const k = known ? `s:${idHash}` : `ip:${req.ip}`;
    const t = Date.now();
    let h = hits.get(k);
    // The map is capped: when full, the oldest windows go first (a Map keeps insertion order).
    if (!h && hits.size >= MAX_HITS) for (const old of hits.keys()) if (hits.delete(old) && hits.size < MAX_HITS * 0.9) break;
    if (!h || t - h.at >= 60_000) hits.set(k, (h = { at: t, n: 0 }));
    if (++h.n <= (opts.rateLimit ?? 600)) return;
    reply.header("Retry-After", String(Math.max(1, Math.ceil((h.at + 60_000 - t) / 1000))));
    return err(reply, "RATE_LIMITED", "Too many requests; wait a moment.");
  });

  // ---- sessions -------------------------------------------------------------------------------------------------------------------
  interface Session {
    user: User;
    idHash: string;
  }
  const sessionOf = (req: Req): Session | undefined => {
    const id = cookieOf(req, COOKIE);
    if (!id) return undefined;
    const idHash = sha256(id);
    const row = db.prepare("SELECT u.id, u.githubId, u.login, u.name, u.tokenEnc, s.createdAt, s.lastSeenAt FROM sessions s JOIN users u ON u.id = s.userId WHERE s.idHash = ?").get(idHash) as unknown as (User & { createdAt: number; lastSeenAt: number }) | undefined;
    if (!row) return undefined;
    const t = now();
    if (t - row.lastSeenAt > IDLE_S || t - row.createdAt > ABSOLUTE_S) {
      db.prepare("DELETE FROM sessions WHERE idHash = ?").run(idHash);
      return undefined;
    }
    if (t - row.lastSeenAt > 3600) db.prepare("UPDATE sessions SET lastSeenAt = ? WHERE idHash = ?").run(t, idHash);
    return { user: { id: row.id, githubId: row.githubId, login: row.login, name: row.name, tokenEnc: row.tokenEnc }, idHash };
  };
  /** 401 unless signed in; for writes also 403 unless the CSRF header matches. */
  const needSession = (req: Req, reply: FastifyReply): Session | undefined => {
    const s = sessionOf(req);
    if (!s) return void err(reply, "UNAUTHENTICATED", "Sign in with GitHub.");
    whoOf.set(req, { userId: s.user.id });
    if (!["GET", "HEAD"].includes(req.method) && !same(String(req.headers["x-studio-csrf"] ?? ""), csrfOf(cfg.tokenKey, s.idHash))) return void err(reply, "BAD_CSRF", "Missing or wrong CSRF header.");
    return s;
  };

  const saveTokens = (userId: number, t: Stored) => db.prepare("UPDATE users SET tokenEnc = ?, tokenExpiresAt = ? WHERE id = ?").run(seal(cfg.tokenKey, JSON.stringify(t)), t.expiresAt ?? null, userId);
  // GitHub refresh tokens are single use: parallel requests near expiry must share one refresh.
  const refreshing = new Map<number, Promise<string | null>>();
  /** The user's GitHub token, refreshed when it is about to expire. Null when GitHub no longer honours it (then the sessions end). */
  const userToken = async (u: User): Promise<string | null> => {
    const fresh = db.prepare("SELECT tokenEnc FROM users WHERE id = ?").get(u.id) as { tokenEnc: Uint8Array | null };
    if (!fresh.tokenEnc) return null;
    const t = JSON.parse(open(cfg.tokenKey, fresh.tokenEnc)) as Stored;
    if (!(t.expiresAt && t.expiresAt - 60 < now())) return t.access;
    let p = refreshing.get(u.id);
    if (!p) {
      p = (async () => {
        try {
          if (!t.refresh) throw new AuthorisationGone("no refresh token");
          const n = await gh.refresh(t.refresh);
          saveTokens(u.id, { access: n.access, refresh: n.refresh ?? t.refresh, expiresAt: n.expiresAt });
          return n.access;
        } catch (e) {
          if (!(e instanceof AuthorisationGone)) throw e;
          db.prepare("DELETE FROM sessions WHERE userId = ?").run(u.id);
          return null;
        }
      })().finally(() => refreshing.delete(u.id));
      refreshing.set(u.id, p);
    }
    return p;
  };

  // ---- access check ---------------------------------------------------------------------------------------------------------------
  const cache = new Map<string, { ok: boolean; at: number }>();
  /** Can this user read this repo on GitHub right now (cached 60 s)? Throws GithubUnavailable when GitHub cannot say. */
  const canRead = async (u: User, r: RepoRow): Promise<boolean> => {
    const k = `${u.id}:${r.id}`;
    const hit = cache.get(k);
    const age = hit ? Date.now() - hit.at : -1;
    if (hit && age >= 0 && age < ACCESS_TTL_MS) return hit.ok; // a clock that moved back counts as expired
    const token = await userToken(u);
    const ok = token ? await gh.canRead(token, `${r.owner}/${r.name}`, r.id) : false;
    cache.set(k, { ok, at: Date.now() });
    if (!ok) bus.emit("revoked", r.id, u.id);
    return ok;
  };
  const connected = (id: number, any = false) => db.prepare(`SELECT * FROM repos WHERE id = ? ${any ? "" : "AND state != 'disconnected'"}`).get(id) as unknown as RepoRow | undefined;
  const byName = (owner: string, name: string, any = false) => db.prepare(`SELECT * FROM repos WHERE owner = ? AND name = ? ${any ? "" : "AND state != 'disconnected'"}`).get(owner, name) as unknown as RepoRow | undefined;
  const notFound = (r: FastifyReply) => err(r, "PROJECT_NOT_FOUND", "No such project.");
  /** Runs fn for a repo the user may read; every other case is the same 404 (503 when GitHub is down). */
  const withRepo = async (req: Req, reply: FastifyReply, find: () => RepoRow | undefined, fn: (s: Session, r: RepoRow) => unknown) => {
    const s = needSession(req, reply);
    if (!s) return reply;
    try {
      const r = find();
      if (!r || !(await canRead(s.user, r))) return notFound(reply);
      whoOf.set(req, { userId: s.user.id, repoId: r.id });
      // Someone who may read it on GitHub is told the App is gone; anyone else gets the same 404 as for a repo that never existed.
      if (r.state === "disconnected") return err(reply, "INSTALLATION_GONE", "The GitHub App no longer has access to this project; reinstall it to see it again.");
      return await fn(s, r);
    } catch (e) {
      if (e instanceof GithubUnavailable) return err(reply, "GITHUB_UNAVAILABLE", "GitHub is not answering; try again in a minute.");
      if (e instanceof AuthorisationGone) {
        db.prepare("DELETE FROM sessions WHERE userId = ?").run(s.user.id);
        return err(reply, "UNAUTHENTICATED", "GitHub no longer accepts your sign-in.");
      }
      throw e;
    }
  };

  // ---- sign-in --------------------------------------------------------------------------------------------------------------------
  app.get("/auth/github/start", async (_req, reply) => {
    const state = random(16);
    return reply.header("Set-Cookie", `studio_state=${state}; Path=/auth; HttpOnly; SameSite=Lax; Secure; Max-Age=600`).redirect(gh.authoriseUrl(state));
  });
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/auth/github/callback", async (req, reply) => {
    const { code, state } = req.query;
    const expected = cookieOf(req, "studio_state");
    reply.header("Set-Cookie", "studio_state=; Path=/auth; Max-Age=0");
    if (!code || !state || !expected || !same(state, expected)) return reply.redirect("/?auth=denied");
    try {
      const tokens = await gh.exchangeCode(code);
      const g = await gh.user(tokens.access);
      db.prepare(
        `INSERT INTO users (githubId, login, name, avatarUrl, createdAt) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(githubId) DO UPDATE SET login = excluded.login, name = excluded.name, avatarUrl = excluded.avatarUrl`,
      ).run(g.id, g.login, g.name, g.avatar_url, now());
      const u = db.prepare("SELECT id FROM users WHERE githubId = ?").get(g.id) as { id: number };
      saveTokens(u.id, { access: tokens.access, refresh: tokens.refresh, expiresAt: tokens.expiresAt });
      const id = random(32);
      db.prepare("INSERT INTO sessions (idHash, userId, createdAt, lastSeenAt) VALUES (?, ?, ?, ?)").run(sha256(id), u.id, now(), now());
      return reply.header("Set-Cookie", [cookie(id, lifetime(90)), "studio_state=; Path=/auth; Max-Age=0"]).redirect("/");
    } catch (e) {
      if (e instanceof GithubUnavailable) return reply.redirect("/?auth=unavailable");
      if (e instanceof AuthorisationGone) return reply.redirect("/?auth=denied");
      throw e;
    }
  });
  app.post("/auth/signout", async (req, reply) => {
    const s = needSession(req, reply);
    if (!s) return reply;
    db.prepare("DELETE FROM sessions WHERE idHash = ?").run(s.idHash);
    return reply.header("Set-Cookie", cookie("", "; Max-Age=0")).code(204).send();
  });
  app.get("/api/me", async (req, reply) => {
    const s = needSession(req, reply);
    if (!s) return reply;
    return { login: s.user.login, name: s.user.name, avatarInitials: initials(s.user), csrf: csrfOf(cfg.tokenKey, s.idHash), installUrl: cfg.appSlug ? `${cfg.webBase}/apps/${cfg.appSlug}/installations/new` : `${cfg.webBase}/settings/installations` };
  });

  // ---- repositories ---------------------------------------------------------------------------------------------------------------
  const repoJson = (r: RepoRow) => ({ id: r.id, owner: r.owner, name: r.name, defaultBranch: r.defaultBranch, private: !!r.private, state: r.state, fetchedAt: r.fetchedAt });
  const guarded = async <T>(reply: FastifyReply, fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof GithubUnavailable) return err(reply, "GITHUB_UNAVAILABLE", "GitHub is not answering; try again in a minute.");
      if (e instanceof AuthorisationGone) return err(reply, "UNAUTHENTICATED", "GitHub no longer accepts your sign-in.");
      throw e;
    }
  };
  app.get("/api/installations", async (req, reply) => {
    const s = needSession(req, reply);
    if (!s) return reply;
    return guarded(reply, async () => {
      const token = await userToken(s.user);
      if (!token) return err(reply, "UNAUTHENTICATED", "Sign in with GitHub.");
      const have = new Set((db.prepare("SELECT owner || '/' || name AS n FROM repos WHERE state != 'disconnected'").all() as { n: string }[]).map((x) => x.n));
      return (await gh.userInstallations(token)).map(({ installation, repos }) => ({
        id: installation.id,
        account: installation.account.login,
        type: installation.account.type,
        repos: repos.map((r) => ({ fullName: r.full_name, private: r.private, added: have.has(r.full_name) })),
      }));
    });
  });
  app.post<{ Body: { fullNames?: string[] } }>("/api/repos", { schema: { body: { type: "object", required: ["fullNames"], properties: { fullNames: { type: "array", maxItems: 50, items: { type: "string", maxLength: 200 } } } } } }, async (req, reply) => {
    const s = needSession(req, reply);
    if (!s) return reply;
    return guarded(reply, async () => {
      const token = await userToken(s.user);
      if (!token) return err(reply, "UNAUTHENTICATED", "Sign in with GitHub.");
      const allowed = new Map<string, { inst: number; type: "User" | "Organization"; login: string; repo: Awaited<ReturnType<typeof gh.userInstallations>>[number]["repos"][number] }>();
      for (const { installation, repos } of await gh.userInstallations(token)) for (const r of repos) allowed.set(r.full_name, { inst: installation.id, type: installation.account.type, login: installation.account.login, repo: r });
      const added: RepoRow[] = [];
      for (const n of req.body.fullNames!) {
        const a = allowed.get(n); // only repos the user can reach through this App: a name outside the list is simply skipped
        if (!a) continue;
        db.prepare("INSERT INTO installations (id, accountLogin, accountType) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET accountLogin = excluded.accountLogin, suspendedAt = NULL, deletedAt = NULL").run(a.inst, a.login, a.type);
        db.prepare(
          `INSERT INTO repos (id, installationId, owner, name, defaultBranch, private, state, addedBy) VALUES (?, ?, ?, ?, ?, ?, 'cloning', ?)
           ON CONFLICT(id) DO UPDATE SET installationId = excluded.installationId, defaultBranch = excluded.defaultBranch, private = excluded.private, addedBy = CASE WHEN state = 'disconnected' THEN excluded.addedBy ELSE addedBy END, state = CASE WHEN state = 'disconnected' THEN 'cloning' ELSE state END`,
        ).run(a.repo.id, a.inst, a.repo.owner.login, a.repo.name, a.repo.default_branch, a.repo.private ? 1 : 0, s.user.id);
        const row = db.prepare("SELECT * FROM repos WHERE id = ?").get(a.repo.id) as unknown as RepoRow;
        if (row.state === "cloning") enqueue(db, { kind: "clone", key: `clone:${row.id}:${now()}`, repoId: row.id, priority: 1 });
        added.push(row);
      }
      worker?.wake();
      return reply.code(201).send({ repos: added.map(repoJson) });
    });
  });
  app.get("/api/repos", async (req, reply) => {
    const s = needSession(req, reply);
    if (!s) return reply;
    return guarded(reply, async () => {
      const out = [];
      for (const r of db.prepare("SELECT * FROM repos WHERE state != 'disconnected' AND owner != 'local' ORDER BY owner, name").all() as unknown as RepoRow[]) if (await canRead(s.user, r)) out.push(repoJson(r));
      return { repos: out };
    });
  });
  app.get<{ Params: { owner: string; repo: string } }>("/api/repos/:owner/:repo", (req, reply) => withRepo(req, reply, () => byName(req.params.owner, req.params.repo, true), (_s, r) => repoJson(r)));
  app.delete<{ Params: { repoId: string } }>("/api/repos/:repoId", { schema: { params: { type: "object", properties: { repoId: { type: "string", pattern: "^\\d{1,12}$" } } } } }, (req, reply) =>
    withRepo(req, reply, () => connected(Number(req.params.repoId)), (s, r) => {
      if (r.addedBy !== s.user.id) return err(reply, "FORBIDDEN", "Only the person who added this project can remove it.");
      db.prepare("DELETE FROM repos WHERE id = ?").run(r.id);
      removeMirror(mirrorDir(r.id));
      return view.drop(r.id).then(() => reply.code(204).send());
    }),
  );
  // The viewer routes (artifacts, snapshots, renders, compare) are the local-mode ones: after the access check the request goes to the repo's own Studio.
  const view = viewers({ data: opts.data, mirror: mirrorDir, idleMs: opts.idleMs, disk, log: sink });
  // One event stream per repository, shared by everyone watching it: ids and the last 500 events for Last-Event-ID, and one subscription to the viewer that ends a minute after the last watcher.
  const hubs = new Map<number, { log: EventLog; n: number; stop?: () => void; timer?: NodeJS.Timeout }>();
  const streams = new Set<() => void>(); // every open event stream, ended at shutdown
  const hubOf = (id: number) => hubs.get(id) ?? hubs.set(id, { log: new EventLog(), n: 0 }).get(id)!;
  const repoSync = (id: number, state: "cloning" | "ready" | "error" | "disconnected") => hubs.get(id)?.log.add({ name: "repo.sync", data: { state } });
  const tokenOf = (r: RepoRow) => () => (r.installationId === null ? Promise.reject(new Error("repository has no installation")) : gh.installationToken(r.installationId));
  /** Runs fn with the repo's viewer; undefined when the repo is not ready or has no tree on its default branch yet. */
  const viewerOf = <T>(r: RepoRow, fn: (studio: Studio) => Promise<T>) => (r.state === "ready" && r.installationId !== null ? view.use(r, tokenOf(r), fn) : Promise.resolve(undefined));
  /** The commenter check, cached 60 s per repo and user. When GitHub cannot say, the last answer under 10 minutes old stands; with none, the write is refused ("down", fail closed). Either way the failure is remembered for 10 s so an outage is not hammered. */
  const roles = new Map<string, Role>();
  const mayComment = async (r: RepoRow, login: string): Promise<boolean | "down"> => {
    const key = `${r.id}:${login.toLowerCase()}`;
    const hit = roles.get(key);
    const now = Date.now();
    if (hit && hit.until > now) return hit.down ? "down" : hit.ok;
    try {
      const ok = r.installationId === null ? true : await gh.canComment(await gh.installationToken(r.installationId), `${r.owner}/${r.name}`, login);
      if (roles.size >= 5000) roles.delete(roles.keys().next().value!); // oldest first (insertion order)
      roles.delete(key);
      roles.set(key, { ok, until: now + 60_000, at: now });
      return ok;
    } catch (e) {
      log({ level: "warn", message: "role check failed", repoId: r.id, error: redact(String(e)).slice(0, 200) });
      const stale = hit && now - hit.at < 600_000 && !hit.down;
      roles.set(key, stale ? { ...hit, until: now + 10_000 } : { ok: false, down: true, until: now + 10_000, at: 0 });
      return stale ? hit.ok : "down";
    }
  };
  /** True when the user may not do what a POST does (the commenter role is needed) and the error is already sent. A boolean, never the reply: a Fastify reply is thenable, so awaiting it would resolve to undefined. */
  const roleGate = async (r: RepoRow, login: string, reply: FastifyReply): Promise<boolean> => {
    const may = await mayComment(r, login);
    if (may === "down") err(reply.header("Retry-After", "10"), "GITHUB_UNAVAILABLE", "GitHub is not answering, so Studio cannot check your role; try again in a minute.");
    else if (!may) err(reply, "FORBIDDEN", "Your role on this project is viewer: you can read it but not comment. Ask the owner for the commenter role.");
    return may === "down" || !may;
  };
  const forward = (req: Req, reply: FastifyReply) =>
    withRepo(req, reply, () => byName((req.params as { owner: string }).owner, (req.params as { repo: string }).repo, true), async (s, r) => {
      // Reading needs read access (checked above); a comment, review or render needs the commenter role (GitHub triage) or more.
      if (req.method !== "GET") {
        if (await roleGate(r, s.user.login, reply)) return reply;
      }
      const hasBody = req.method !== "GET" && req.body !== undefined;
      // A resolved comment records where the work is now: the default branch of the mirror (the repository Studio has no git of its own).
      let body = req.body as { state?: string; sha?: string } | undefined;
      if (req.method === "PATCH" && body?.state === "resolved" && !body.sha) body = { ...body, sha: (await resolveCommit(mirrorDir(r.id), `refs/heads/${r.defaultBranch}`))?.sha };
      // The signed-in user goes to the repo's Studio as the author of a comment or review; the headers are built here, so nothing a browser sends reaches it.
      const user = JSON.stringify({ githubId: s.user.githubId, login: s.user.login, name: s.user.name });
      const res = await viewerOf(r, (studio) => studio.app.inject({ method: req.method as "GET" | "POST" | "PATCH", url: req.url, headers: { host: "127.0.0.1", "x-request-id": req.id, "x-studio-user": user, ...(hasBody ? { "content-type": "application/json" } : {}) }, payload: hasBody ? JSON.stringify(body) : undefined }));
      if (!res) return err(reply, "REPO_SYNCING", "This project is still being copied from GitHub.");
      // The viewer's own cache-control (a year, immutable) belongs to snapshot URLs that are not content-addressed here: a new tree under the same URL must show.
      for (const h of ["content-type", "content-disposition", "server-timing"]) if (res.headers[h]) reply.header(h, res.headers[h] as string);
      return reply.header("Cache-Control", "private, no-cache").code(res.statusCode).send(res.rawPayload);
    });
  // Export streams from a file: after the access check, the repo's Studio makes the file and the outer app sends it (forward() would buffer it).
  app.post<{ Params: { owner: string; repo: string; artifact: string; page: string }; Querystring: { format?: string } }>("/api/repos/:owner/:repo/artifacts/:artifact/pages/:page/export", (req, reply) =>
    withRepo(req, reply, () => byName(req.params.owner, req.params.repo, true), async (s, r) => {
      if (await roleGate(r, s.user.login, reply)) return reply; // an export renders, so it takes the same role as a render
      const ctl = new AbortController();
      reply.raw.on("close", () => !reply.raw.writableFinished && ctl.abort());
      const res = await viewerOf(r, (studio) => studio.exportFile(req.params.artifact, req.params.page, req.query.format, `gh:${s.user.githubId}`, ctl.signal));
      if (!res) return err(reply, "REPO_SYNCING", "This project is still being copied from GitHub.");
      return sendExport(reply, res).header("Cache-Control", "private, no-cache");
    }));
  for (const method of ["GET", "POST"] as const) for (const path of ["/api/repos/:owner/:repo/artifacts", "/api/repos/:owner/:repo/artifacts/*"]) app.route({ method, url: path, handler: forward });
  // Resolving or reopening a comment is a PATCH on the repository's own comment path.
  app.route({ method: "PATCH", url: "/api/repos/:owner/:repo/comments/:id", handler: forward });
  app.get<{ Params: { owner: string; repo: string } }>("/api/repos/:owner/:repo/events", (req, reply) =>
    withRepo(req, reply, () => byName(req.params.owner, req.params.repo), async (s, r) => {
      const h = hubOf(r.id);
      clearTimeout(h.timer);
      h.n++;
      // Subscribed by repo, not by Studio: the stream keeps working across a swap and when the repo was still cloning at connect time.
      h.stop ??= view.subscribe(r.id, (e) => h.log.add(toWire(e, TREE)));
      const end = h.log.attach(reply, req.headers["last-event-id"] as string | undefined, { name: "repo.sync", data: { state: r.state === "ready" || r.state === "cloning" ? r.state : "error" } });
      const onRevoked = (id: number, userId?: number) => {
        if (id !== r.id || (userId !== undefined && userId !== s.user.id)) return; // a repo-wide revoke (uninstall) has no user id
        reply.raw.write(`event: access.revoked\ndata: ${JSON.stringify({ repoId: id })}\n\n`);
        end();
      };
      bus.on("revoked", onRevoked);
      streams.add(end);
      req.raw.on("close", () => {
        streams.delete(end);
        end();
        bus.off("revoked", onRevoked);
        if (--h.n === 0) h.timer = setTimeout(() => (h.stop?.(), (h.stop = undefined)), 60_000).unref();
      });
    }),
  );
  // A hash names its bytes, so the long cache header is safe here; no tree is looked at, only the repo's open viewer (and the shared store).
  app.get<{ Params: { repoId: string; hash: string } }>("/img/:repoId/:hash", { schema: { params: { type: "object", properties: { repoId: { type: "string", pattern: "^\\d{1,12}$" }, hash: { type: "string", pattern: "^[0-9a-f]{64}$" } } } } }, (req, reply) =>
    withRepo(req, reply, () => connected(Number(req.params.repoId)), async (_s, r) => {
      const inner = await viewerOf(r, (studio) => studio.app.inject({ method: "GET", url: req.url, headers: { host: "127.0.0.1", "x-request-id": req.id } })).catch(() => undefined); // the viewer's own renders live in its store
      if (inner?.statusCode === 200) return reply.header("Cache-Control", "private, max-age=31536000, immutable").type("image/png").send(inner.rawPayload);
      const row = db.prepare("SELECT png FROM renders WHERE repoId = ? AND png = ?").get(r.id, `sha256:${req.params.hash}`) as { png: string } | undefined;
      if (!row || !cs.has(row.png)) return notFound(reply);
      return reply.header("Cache-Control", "private, max-age=31536000, immutable").type("image/png").send(cs.get(row.png));
    }),
  );

  // ---- agent tokens ---------------------------------------------------------------------------------------------------------------
  app.get("/api/tokens", async (req, reply) => {
    const s = needSession(req, reply);
    if (!s) return reply;
    const rows = db.prepare("SELECT id, name, repoIds, expiresAt, lastUsedAt, revokedAt FROM agent_tokens WHERE userId = ? ORDER BY id").all(s.user.id) as { repoIds: string }[];
    return { tokens: rows.map((t) => ({ ...t, repoIds: JSON.parse(t.repoIds) as number[] })) };
  });
  app.post<{ Body: { name?: string; repoIds?: number[] } }>(
    "/api/tokens",
    { schema: { body: { type: "object", required: ["name", "repoIds"], properties: { name: { type: "string", minLength: 1, maxLength: 80 }, repoIds: { type: "array", minItems: 1, maxItems: 100, items: { type: "integer" } } } } } },
    async (req, reply) => {
      const s = needSession(req, reply);
      if (!s) return reply;
      return guarded(reply, async () => {
        for (const id of req.body.repoIds!) {
          const r = connected(id);
          if (!r || !(await canRead(s.user, r))) return notFound(reply);
        }
        const token = `ast_${random(32)}`;
        const info = db.prepare("INSERT INTO agent_tokens (userId, name, tokenHash, repoIds, expiresAt) VALUES (?, ?, ?, ?, ?)").run(s.user.id, req.body.name!, sha256(token), JSON.stringify(req.body.repoIds), now() + TOKEN_DAYS * 86400);
        return reply.code(201).send({ id: Number(info.lastInsertRowid), token }); // shown once; only its hash is stored
      });
    },
  );
  app.delete<{ Params: { id: string } }>("/api/tokens/:id", { schema: { params: { type: "object", properties: { id: { type: "string", pattern: "^\\d{1,12}$" } } } } }, async (req, reply) => {
    const s = needSession(req, reply);
    if (!s) return reply;
    const n = db.prepare("UPDATE agent_tokens SET revokedAt = ? WHERE id = ? AND userId = ? AND revokedAt IS NULL").run(now(), Number(req.params.id), s.user.id).changes;
    return n ? reply.code(204).send() : err(reply, "TOKEN_NOT_FOUND", "No such token.");
  });

  const agent: ServerStudio["agent"] = async (authorization) => {
    const m = /^Bearer (ast_[A-Za-z0-9_-]{20,100})$/.exec(authorization ?? "");
    if (!m) return undefined;
    const t = db.prepare("SELECT * FROM agent_tokens WHERE tokenHash = ?").get(sha256(m[1]!)) as { id: number; userId: number; repoIds: string; expiresAt: number | null; revokedAt: number | null } | undefined;
    if (!t || t.revokedAt || (t.expiresAt && t.expiresAt < now())) return undefined;
    const u = db.prepare("SELECT * FROM users WHERE id = ?").get(t.userId) as unknown as User;
    const repoIds: number[] = [];
    for (const id of JSON.parse(t.repoIds) as number[]) {
      const r = connected(id);
      if (r && (await canRead(u, r).catch(() => false))) repoIds.push(id); // valid only while the creating user can still read the repo
    }
    if (!repoIds.length) return undefined;
    db.prepare("UPDATE agent_tokens SET lastUsedAt = ? WHERE id = ?").run(now(), t.id);
    return { userId: t.userId, repoIds };
  };
  // Hosted mode must register the tools with createStudioMcp({ hosted: true, readOnly: true }) (it throws without readOnly): the write tools commit to a local working tree, so they never run behind this endpoint.
  // shortcut: the endpoint authenticates but serves no tools yet; wire the MCP tool set to the repos in `repoIds` before announcing it.
  app.post("/mcp", async (req, reply) => ((await agent(req.headers.authorization)) ? err(reply, "NOT_IMPLEMENTED", "Hosted MCP tools are not wired yet.") : err(reply, "UNAUTHENTICATED", "Send a valid agent token as a Bearer token.")));

  // ---- webhooks -------------------------------------------------------------------------------------------------------------------
  const disconnect = (where: string, ...args: (string | number)[]) => {
    const rows = db.prepare(`SELECT id FROM repos WHERE state != 'disconnected' AND ${where}`).all(...args) as { id: number }[];
    for (const { id } of rows) {
      db.prepare("UPDATE repos SET state = 'disconnected', fetchedAt = ? WHERE id = ?").run(now(), id);
      repoSync(id, "disconnected");
      bus.emit("revoked", id);
      void view.drop(id).catch((e: Error) => console.error(`studio: could not drop viewer ${id}: ${redact(e.message)}`));
    }
    cache.clear();
  };
  const reconnect = (installationId: number) => {
    for (const { id } of db.prepare("SELECT id FROM repos WHERE installationId = ? AND state = 'disconnected'").all(installationId) as { id: number }[]) {
      db.prepare("UPDATE repos SET state = 'ready' WHERE id = ?").run(id);
      repoSync(id, "cloning");
      enqueue(db, { kind: "fetch", key: `fetch:${id}:${now()}:re`, repoId: id, priority: 1 });
    }
  };
  app.post("/webhooks/github", async (req, reply) => {
    const raw = req.body;
    if (!Buffer.isBuffer(raw) || !verifySignature(cfg.webhookSecret, raw, req.headers["x-hub-signature-256"])) return err(reply, "BAD_SIGNATURE", "Signature does not match.");
    const delivery = String(req.headers["x-github-delivery"] ?? "");
    if (!delivery) return err(reply, "NO_DELIVERY", "Missing X-GitHub-Delivery.");
    if (db.prepare("SELECT 1 FROM webhook_deliveries WHERE id = ?").get(delivery)) return reply.code(200).send({ duplicate: true });
    let p: { action?: string; installation?: { id?: number }; repository?: { full_name?: string }; repositories_removed?: { full_name?: string }[] };
    try {
      p = JSON.parse(raw.toString("utf8"));
    } catch {
      return err(reply, "INVALID_ARGUMENT", "Body is not JSON.");
    }
    const event = req.headers["x-github-event"];
    const inst = p.installation?.id;
    if (event === "push" && p.repository?.full_name) {
      // The payload is only a hint to look the repo up; what the push contains is fetched from GitHub.
      const [owner, name] = p.repository.full_name.split("/");
      const r = owner && name ? byName(owner, name) : undefined;
      if (r) enqueue(db, { kind: "fetch", key: `fetch:${r.id}:${delivery}`, repoId: r.id, priority: 1 });
    } else if (event === "installation" && typeof inst === "number") {
      if (p.action === "deleted" || p.action === "suspend") {
        db.prepare(p.action === "deleted" ? "UPDATE installations SET deletedAt = ? WHERE id = ?" : "UPDATE installations SET suspendedAt = ? WHERE id = ?").run(now(), inst);
        disconnect("installationId = ?", inst);
        gh.forget(inst);
      } else if (p.action === "unsuspend" || p.action === "created") {
        db.prepare("UPDATE installations SET suspendedAt = NULL, deletedAt = NULL WHERE id = ?").run(inst);
        reconnect(inst);
      }
    } else if (event === "installation_repositories" && typeof inst === "number") {
      for (const x of p.repositories_removed ?? []) {
        const [owner, name] = (x.full_name ?? "").split("/");
        if (owner && name) disconnect("installationId = ? AND owner = ? AND name = ?", inst, owner, name);
      }
    }
    db.prepare("INSERT OR IGNORE INTO webhook_deliveries (id, receivedAt) VALUES (?, ?)").run(delivery, now()); // only after success, so a failed delivery can be redelivered
    worker?.wake();
    return reply.code(202).send();
  });

  app.get("/healthz", async (req) => {
    const q = (state: string) => (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = ? AND key NOT LIKE 'export:%'").get(state) as { n: number }).n;
    const used = disk();
    return { ok: true, queue: { queued: q("queued"), running: q("running") }, engine: ENGINE_VERSION, disk: sessionOf(req) ? { used, state: diskState(used) } : { state: diskState(used) } } satisfies Health;
  });

  // ---- background: clone and fetch jobs, poll, purge -------------------------------------------------------------------------------
  const syncRepo = async (job: Job) => {
    const r = db.prepare("SELECT * FROM repos WHERE id = ?").get(job.repoId) as unknown as RepoRow | undefined;
    if (!r || r.state === "disconnected" || r.installationId === null) return;
    try {
      await sync({ gitBase: cfg.gitBase, owner: r.owner, name: r.name, dir: mirrorDir(r.id), token: await gh.installationToken(r.installationId) });
    } catch (e) {
      if (e instanceof AuthorisationGone) return void disconnect("id = ?", r.id);
      throw e;
    }
    db.prepare("UPDATE repos SET state = 'ready', fetchedAt = ? WHERE id = ? AND state != 'disconnected'").run(now(), r.id);
    bus.emit("fetched", r.id);
    repoSync(r.id, "ready");
    const row = db.prepare("SELECT * FROM repos WHERE id = ?").get(r.id) as unknown as RepoRow;
    await view.changed(row, tokenOf(row)).catch((e: Error) => console.error(`studio: viewer refresh failed: ${redact(e.message)}`)); // an open viewer follows the branch at once; the others look at their next request
  };
  const worker = opts.background
    ? startWorker(db, { clone: syncRepo, fetch: syncRepo }, { onJob: (j, ms, error) => log({ level: error ? "warn" : "info", job: j.id, kind: j.kind, repoId: j.repoId, attempt: j.attempts, ms, ...(error ? { error: redact(error).slice(0, 200) } : {}) }) })
    : undefined;

  // Weekly, and at once from 80% full: drop renders and files nothing points at, in the shared store and in every repo's own data folder.
  const stamp = join(opts.data, "gc.stamp");
  const lastGc = () => {
    try {
      return statSync(stamp).mtimeMs;
    } catch {
      return 0;
    }
  };
  let gcBusy = false;
  const runGc = (why: string) => {
    if (gcBusy) return;
    gcBusy = true;
    writeFileSync(stamp, ""); // stamped first: a gc that throws is not retried every minute
    void (async () => {
      const r = await gc(db, cs, Date.now(), disk);
      log({ gc: why, files: r.files + (await view.gc()), bytes: r.bytes });
    })()
      .catch((e: unknown) => log({ level: "warn", message: "gc failed", error: String(e) }))
      .finally(() => (gcBusy = false));
  };

  /** Polls ready repos (every 60 s, or every 6 h when webhooks are on) and deletes repos disconnected over 30 days ago. Returns the number of fetches queued. */
  const tick = () => {
    const t = now();
    const every = cfg.webhooks ? 6 * 3600 : 60;
    let n = 0;
    for (const { id } of db.prepare("SELECT id FROM repos WHERE state = 'ready' AND owner != 'local'").all() as { id: number }[]) {
      enqueue(db, { kind: "fetch", key: `poll:${id}:${Math.floor(t / every)}`, repoId: id, priority: 3 });
      n++;
    }
    for (const { id } of db.prepare("SELECT id FROM repos WHERE state = 'disconnected' AND fetchedAt < ?").all(t - KEEP_DISCONNECTED_S) as { id: number }[]) {
      try {
        void view.drop(id).catch((e: Error) => console.error(`studio: could not drop viewer ${id}: ${redact(e.message)}`));
        removeMirror(mirrorDir(id)); // first the files, so a failure (a fetch still running) leaves the row and the next tick tries again
        db.prepare("DELETE FROM repos WHERE id = ?").run(id);
      } catch (e) {
        console.error(`studio: could not purge repo ${id}: ${redact((e as Error).message)}`);
      }
    }
    db.prepare("DELETE FROM webhook_deliveries WHERE receivedAt < ?").run(t - 7 * 86400);
    for (const [k, h] of hits) if (Date.now() - h.at >= 60_000) hits.delete(k);
    const used = disk();
    if (used >= 0.8) log({ level: "warn", message: "disk is over 80% full", used: Math.round(used * 100) });
    if (Date.now() - lastGc() > (used >= 0.8 ? 3600_000 : 7 * 86400_000)) runGc(used >= 0.8 ? "disk" : "weekly");
    worker?.wake();
    return n;
  };
  const timer = opts.background ? setInterval(tick, 60_000).unref() : undefined;

  if (opts.webDir) {
    const { default: fastifyStatic } = await import("@fastify/static");
    await app.register(fastifyStatic, { root: opts.webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => ((req.method === "GET" || req.method === "HEAD") && !req.url.startsWith("/api/") ? reply.sendFile("index.html") : err(reply, "NOT_FOUND", "Not found.")));
  }
  await app.ready();
  return {
    app,
    db,
    gh,
    tick,
    roles,
    agent,
    close: async () => {
      clearInterval(timer);
      for (const end of streams) end();
      for (const h of hubs.values()) (clearTimeout(h.timer), h.stop?.());
      await worker?.stop();
      await app.close();
      await view.close();
      db.close();
    },
  };
}
