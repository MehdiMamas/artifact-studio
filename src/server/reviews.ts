// Reviews and comments (blueprint v2 Endpoints, ScreenComments, ScreenApprove): comments pinned to a frame of a commit, an approval or a change request for a commit, and the
// stale rule: an approval stays current while every frame still has the image it had when approved, so a push that changes no pixel keeps it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { firstParentLine, gitRoot, resolveCommit } from "../core/compare/git.ts";
import { now, tx } from "../core/db/db.ts";
import { FAILED, guard, stop } from "./compare.ts";
import type { Ctx } from "./compare.ts";
import { sendError } from "./errors.ts";
import type { ReviewStatus, ServerEvent } from "./types.ts";
import { registerWall } from "./wall.ts";

const WALL = "wall:";

type Hashes = (sha: string, artifactId: string, onlyPage?: string) => Promise<{ hashes: Map<string, string | null>; queued: number; pages: string[] }>;
interface Helpers {
  hashesAt: Hashes;
  refOf: (ref: string, allowWork: boolean, artifactId?: string) => Promise<{ info: { sha: string; short: string } }>;
  root: (artifactId?: string) => Promise<string>;
}

const SHA = /^[0-9a-f]{40}$/;
const POSTS_PER_MIN = 30;
const BODY_MAX = 4000;

interface ReviewRow {
  id: number;
  sha: string;
  verdict: "approved" | "changes_requested";
  body: string;
  createdAt: number;
  login: string;
  name: string | null;
}
interface CommentRow {
  id: number;
  sha: string;
  pageId: string;
  frameId: string;
  frameHash: string;
  elementPath: string | null;
  x: number | null;
  y: number | null;
  body: string;
  resolvedAt: number | null;
  resolvedSha: string | null;
  login: string;
  name: string | null;
}

/** Returns a function that stops the commit.new poll. */
export function registerReviews(c: Ctx, h: Helpers, emit: (e: ServerEvent) => void, watch = true): () => void {
  const { app, db, A } = c;
  const posts: number[] = [];

  // Local mode has no sign-in: every comment and review is by one local user, created on first use. A hosted repo's Studio is reached only through the hosted app, which
  // sends the signed-in GitHub user in x-studio-user (it builds those headers itself, so a browser cannot set it); without it a hosted write is refused.
  const me = (req: { headers: Record<string, string | string[] | undefined> }): number => {
    let who = { githubId: 0, login: "local", name: "You" as string | null };
    if (c.hosted) {
      try {
        const u = JSON.parse(String(req.headers["x-studio-user"])) as typeof who;
        if (!Number.isInteger(u.githubId) || u.githubId <= 0 || typeof u.login !== "string") throw new Error("bad user");
        who = { githubId: u.githubId, login: u.login, name: typeof u.name === "string" ? u.name : null };
      } catch {
        throw stop("UNAUTHENTICATED", "Sign in to comment or review.");
      }
    }
    const r = db.prepare("SELECT id FROM users WHERE githubId = ?").get(who.githubId) as { id: number } | undefined;
    return r?.id ?? Number(db.prepare("INSERT INTO users (githubId, login, name, createdAt) VALUES (?, ?, ?, ?)").run(who.githubId, who.login, who.name, now()).lastInsertRowid);
  };

  const wall = registerWall(c, h, me);

  // A review or comment counts for a commit only when it was made on that commit's first-parent line, not on a branch merged into it.
  const lines = new Map<string, Promise<Set<string>>>();
  const within = async (a: string, b: string, g: string) => {
    if (a === b) return true;
    if (!lines.has(b)) lines.set(b, firstParentLine(g, b));
    if (lines.size > 20) lines.delete(lines.keys().next().value!);
    return (await lines.get(b)!).has(a);
  };

  const reviewsOf = (artifact: string) =>
    db
      .prepare(
        `SELECT r.id, r.sha, r.verdict, r.body, r.createdAt, u.login, u.name FROM reviews r JOIN users u ON u.id = r.authorId
         WHERE r.repoId = ? AND r.artifactId = ? ORDER BY r.id DESC`,
      )
      .all(c.repoId, artifact) as unknown as ReviewRow[];

  /** The review state at `ref`: the newest review made at or before it; an approval is stale when frames now have other images. */
  const statusAt = async (artifact: string, ref: string) => {
    const spec = await h.refOf(ref, false, artifact);
    const g = await h.root(artifact);
    let last: ReviewRow | undefined;
    for (const r of reviewsOf(artifact)) {
      if (await within(r.sha, spec.info.sha, g)) {
        last = r;
        break;
      }
    }
    const base = { sha: spec.info.sha, short: spec.info.short };
    if (!last) return { ...base, status: "none" as ReviewStatus, past: reviewsOf(artifact) };
    if (last.verdict === "changes_requested") return { ...base, status: "changes_requested" as ReviewStatus, review: last, past: reviewsOf(artifact) };
    const was = new Map(
      (db.prepare("SELECT pageId, frameId, png FROM review_frames WHERE reviewId = ?").all(last.id) as unknown as { pageId: string; frameId: string; png: string | null }[]).map((f) => [`${f.pageId}/${f.frameId}`, f.png]),
    );
    const now_ = await h.hashesAt(spec.info.sha, artifact);
    const changed: string[] = [];
    for (const [k, v] of now_.hashes) if (v !== null && (!was.has(k) || (was.get(k) ?? FAILED) !== v)) changed.push(k); // null: still rendering, counted as pending; a stored null is an older approval of a failed frame
    for (const k of was.keys()) if (!now_.hashes.has(k)) changed.push(k);
    return { ...base, status: (changed.length ? "stale" : "approved") as ReviewStatus, review: last, ...(changed.length ? { changedFrames: changed } : {}), ...(now_.queued ? { pending: now_.queued } : {}), past: reviewsOf(artifact) };
  };

  const who = (r: { login: string; name: string | null }) => ({ login: r.login, name: r.name ?? r.login });
  const reviewOut = (r: ReviewRow) => ({ id: r.id, sha: r.sha, short: r.sha.slice(0, 7), verdict: r.verdict, note: r.body, createdAt: r.createdAt, author: who(r) });

  /** Tells every open page that the review state moved. */
  const announce = async (artifact: string, ref: string) => {
    const s = await statusAt(artifact, ref).catch(() => undefined);
    emit({ type: "review", artifact, sha: s?.sha ?? ref, status: s?.status ?? "none" });
  };

  const commentRows = (artifact: string) =>
    db
      .prepare(
        `SELECT c.id, c.sha, c.pageId, c.frameId, c.frameHash, c.elementPath, c.x, c.y, c.body, c.resolvedAt, c.resolvedSha, u.login, u.name
         FROM comments c JOIN users u ON u.id = c.authorId WHERE c.repoId = ? AND c.artifactId = ? AND c.parentId IS NULL ORDER BY c.id`,
      )
      .all(c.repoId, artifact) as unknown as CommentRow[];

  const sha = { type: "string", pattern: "^[0-9a-f]{40}$" };
  const q = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._/@^~-]{0,99}$", maxLength: 100 };

  app.get<{ Params: { artifact: string }; Querystring: { ref?: string; frame?: string; page?: string; state?: "open" | "resolved" | "all" } }>(
    `${A}/comments`,
    { schema: { params: c.params({ artifact: c.str() }), querystring: { type: "object", properties: { ref: q, frame: c.str(), page: c.str(), state: { enum: ["open", "resolved", "all"] } } } } },
    guard(async (req) => {
      if (!c.artifactOf(req.params.artifact)) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
      const g = await h.root(req.params.artifact);
      const at = (await h.refOf(req.query.ref ?? "HEAD", false, req.params.artifact)).info;
      const { state = "all" } = req.query;
      const rows = commentRows(req.params.artifact);
      const seen = new Map<string, boolean>();
      const visible = async (s: string) => seen.get(s) ?? (seen.set(s, await within(s, at.sha, g)), seen.get(s)!);
      let now_: Awaited<ReturnType<Hashes>> | undefined;
      const out = [];
      for (const r of rows) {
        if (!(await visible(r.sha))) continue;
        if (req.query.frame && r.frameId !== req.query.frame) continue;
        if (req.query.page && r.pageId !== req.query.page) continue;
        if (!req.query.page?.startsWith(WALL) && r.pageId.startsWith(WALL)) continue; // wall comments are the wall's: not in the canvas counts
        out.push(r);
      }
      const open = out.filter((r) => r.resolvedAt === null).length;
      const comments = [];
      for (const r of out) {
        if ((state === "open" && r.resolvedAt !== null) || (state === "resolved" && r.resolvedAt === null)) continue;
        if (!r.pageId.startsWith(WALL)) now_ ??= await h.hashesAt(at.sha, req.params.artifact).catch(() => undefined);
        const cur = r.pageId.startsWith(WALL) ? await wall.tileHash(req.params.artifact, at.sha, r.pageId.slice(WALL.length), r.frameId) : now_?.hashes.get(`${r.pageId}/${r.frameId}`);
        comments.push({
          id: r.id,
          sha: r.sha,
          short: r.sha.slice(0, 7),
          page: r.pageId,
          frame: r.frameId,
          anchor: r.elementPath ? { elementPath: r.elementPath } : { x: r.x, y: r.y },
          body: r.body,
          author: who(r),
          state: r.resolvedAt === null ? "open" : "resolved",
          ...(r.resolvedSha ? { resolvedSha: r.resolvedSha } : {}),
          /** null: the image at this ref is not known (still rendering or failed). */
          frameChangedSince: cur === undefined || cur === null ? null : cur !== r.frameHash,
        });
      }
      return { ref: at, open, resolved: out.length - open, comments };
    }),
  );

  app.post<{ Params: { artifact: string }; Body: { sha: string; page: string; frame: string; body: string; elementPath?: string; x?: number; y?: number } }>(
    `${A}/comments`,
    {
      schema: {
        params: c.params({ artifact: c.str() }),
        body: { type: "object", required: ["sha", "page", "frame", "body"], additionalProperties: false, properties: { sha, page: c.str(), frame: c.str(), body: { type: "string", minLength: 1 }, elementPath: c.str(500), x: { type: "number" }, y: { type: "number" } } },
      },
    },
    async (req, reply) => {
      const t = Date.now();
      while (posts.length && posts[0]! < t - 60_000) posts.shift();
      if (posts.length >= POSTS_PER_MIN) {
        reply.header("Retry-After", Math.max(1, Math.ceil((posts[0]! + 60_000 - t) / 1000)));
        return sendError(reply, "RATE_LIMITED", "Too many comments in a minute.", { hint: "Wait a moment and post again." });
      }
      return guard(async (r: typeof req) => {
        const b = r.body;
        if (b.body.length > BODY_MAX) throw stop("TOO_LARGE", `A comment is at most ${BODY_MAX} characters.`);
        if (!c.artifactOf(r.params.artifact)) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
        // A pinned comment on a wall tile is a comment on page `wall:<page>`, frame `<scenario>`; the tile's hash stands in for the frame hash.
        let hash: string | null;
        if (b.page.startsWith(WALL)) {
          const th = await wall.tileHash(r.params.artifact, b.sha, b.page.slice(WALL.length), b.frame);
          if (th === undefined) throw stop("FRAME_NOT_FOUND", "No such tile at that commit.");
          hash = th;
        } else {
          const at = await h.hashesAt(b.sha, r.params.artifact, b.page);
          if (!at.hashes.has(`${b.page}/${b.frame}`)) throw stop("FRAME_NOT_FOUND", "No such frame at that commit.");
          hash = at.hashes.get(`${b.page}/${b.frame}`) ?? null;
        }
        if (hash === null) throw stop("RENDER_PENDING", "The frame is still rendering.", { hint: "Try again in a moment." });
        const id = Number(
          db
            .prepare("INSERT INTO comments (repoId, artifactId, sha, pageId, frameId, frameHash, elementPath, x, y, authorId, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .run(c.repoId, r.params.artifact, b.sha, b.page, b.frame, hash, b.elementPath ?? null, b.elementPath ? null : (b.x ?? null), b.elementPath ? null : (b.y ?? null), me(r), b.body).lastInsertRowid,
        );
        posts.push(t);
        void announce(r.params.artifact, b.sha);
        reply.code(201);
        return { id, sha: b.sha, page: b.page, frame: b.frame, state: "open" };
      })(req, reply);
    },
  );

  type Patch = { params: { id: string }; body: { state: "open" | "resolved"; expectedState?: "open" | "resolved"; sha?: string }; headers: Record<string, string | string[] | undefined> };
  const patchSchema = {
    params: { type: "object", properties: { id: { type: "string", pattern: "^\\d{1,9}$" } } },
    body: { type: "object", required: ["state"], additionalProperties: false, properties: { state: { enum: ["open", "resolved"] }, expectedState: { enum: ["open", "resolved"] }, sha } },
  };
  // Two paths, one handler: the spec's /api/comments/:id, and the repository's own (the one a hosted app can route to the right repository).
  for (const url of ["/api/comments/:id", `${A.replace("/artifacts/:artifact", "")}/comments/:id`]) app.patch<{ Params: { id: string }; Body: Patch["body"] }>(
    url,
    { schema: { ...patchSchema, ...(url.includes(":owner") ? { params: c.params({ id: { type: "string", pattern: "^\\d{1,9}$" } }) } : {}) } },
    guard(async (req: Patch) => {
      const row = db.prepare("SELECT id, artifactId, sha, resolvedAt FROM comments WHERE id = ? AND repoId = ?").get(Number(req.params.id), c.repoId) as { id: number; artifactId: string; sha: string; resolvedAt: number | null } | undefined;
      if (!row) throw stop("NOT_FOUND", "No such comment.");
      const was = row.resolvedAt === null ? "open" : "resolved";
      if (req.body.expectedState && req.body.expectedState !== was) throw stop("CONFLICT", `The comment is already ${was}.`, { hint: "Reload the comments and try again.", details: { state: was } });
      // The sha it was resolved at is where the work is now (HEAD, or the commit the page asked for), not the commit the comment was made on.
      const at = req.body.sha ?? (req.body.state === "resolved" && !c.hosted ? (await h.refOf("HEAD", false, row.artifactId)).info.sha : row.sha);
      if (req.body.state === "resolved") db.prepare("UPDATE comments SET resolvedAt = ?, resolvedBy = ?, resolvedSha = ? WHERE id = ?").run(now(), me(req), at, row.id);
      else db.prepare("UPDATE comments SET resolvedAt = NULL, resolvedBy = NULL, resolvedSha = NULL WHERE id = ?").run(row.id);
      void announce(row.artifactId, at);
      return { id: row.id, state: req.body.state, ...(req.body.state === "resolved" ? { resolvedSha: at } : {}) };
    }),
  );

  app.get<{ Params: { artifact: string }; Querystring: { ref?: string } }>(
    `${A}/reviews`,
    { schema: { params: c.params({ artifact: c.str() }), querystring: { type: "object", properties: { ref: q } } } },
    guard(async (req) => {
      if (!c.artifactOf(req.params.artifact)) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
      const s = await statusAt(req.params.artifact, req.query.ref ?? "HEAD");
      const { review, past, ...rest } = s as typeof s & { review?: ReviewRow };
      return { ...rest, ...(review ? { review: reviewOut(review) } : {}), past: past.map(reviewOut) };
    }),
  );

  app.post<{ Params: { artifact: string }; Body: { sha: string; verdict: "approved" | "changes_requested"; note?: string } }>(
    `${A}/reviews`,
    {
      schema: {
        params: c.params({ artifact: c.str() }),
        body: { type: "object", required: ["sha", "verdict"], additionalProperties: false, properties: { sha, verdict: { enum: ["approved", "changes_requested"] }, note: { type: "string" } } },
      },
    },
    guard(async (req: { params: { artifact: string }; body: { sha: string; verdict: "approved" | "changes_requested"; note?: string }; headers: Record<string, string | string[] | undefined> }, reply) => {
      const b = req.body;
      if ((b.note ?? "").length > BODY_MAX) throw stop("TOO_LARGE", `A note is at most ${BODY_MAX} characters.`);
      if (!c.artifactOf(req.params.artifact)) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
      const at = await h.hashesAt(b.sha, req.params.artifact);
      if (at.queued) throw stop("RENDER_PENDING", `${at.queued} frame(s) are still rendering.`, { hint: "Try again when the commit has finished rendering.", details: { queued: at.queued } });
      const id = tx(db, () => {
        const rid = Number(db.prepare("INSERT INTO reviews (repoId, artifactId, sha, verdict, authorId, body, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)").run(c.repoId, req.params.artifact, b.sha, b.verdict, me(req), b.note ?? "", now()).lastInsertRowid);
        const ins = db.prepare("INSERT INTO review_frames (reviewId, pageId, frameId, png) VALUES (?, ?, ?, ?)");
        for (const [k, png] of at.hashes) {
          const i = k.indexOf("/");
          ins.run(rid, k.slice(0, i), k.slice(i + 1), png);
        }
        return rid;
      });
      void announce(req.params.artifact, b.sha);
      reply.code(201);
      return { review: { id, sha: b.sha, verdict: b.verdict, note: b.note ?? "" }, frames: [...at.hashes].map(([k, png]) => ({ frame: k, png })) };
    }),
  );
  app.get<{ Params: { artifact: string } }>(
    `${A}/reviews.json`,
    { schema: { params: c.params({ artifact: c.str() }) } },
    guard(async (req) => {
      if (!c.artifactOf(req.params.artifact)) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
      return {
        artifact: req.params.artifact,
        comments: commentRows(req.params.artifact).filter((r) => !r.pageId.startsWith(WALL)).map((r) => ({ id: r.id, sha: r.sha, page: r.pageId, frame: r.frameId, anchor: r.elementPath ? { elementPath: r.elementPath } : { x: r.x, y: r.y }, body: r.body, author: who(r), state: r.resolvedAt === null ? "open" : "resolved", resolvedSha: r.resolvedSha })),
        reviews: reviewsOf(req.params.artifact).map((r) => ({
          ...reviewOut(r),
          frames: (db.prepare("SELECT pageId, frameId, png FROM review_frames WHERE reviewId = ?").all(r.id) as unknown as { pageId: string; frameId: string; png: string | null }[]).map((f) => ({ page: f.pageId, frame: f.frameId, png: f.png })),
        })),
      };
    }),
  );

  // commit.new: the folder's git HEAD moved (a commit, a pull, a checkout). The first look only records HEAD. Hosted mode has no git.
  if (c.hosted || !watch) return () => {}; // a read-only process (an MCP client beside a serve) has no one to tell about a commit
  const heads = new Map<string, string>(); // one head per git root
  const sigs = new Map<string, string>();
  // A folder's git root is looked up once; a folder in no repository is looked at again after a minute (it may be `git init`ed).
  const rootCache = new Map<string, { g: string | undefined; at: number }>();
  const rootOf = async (dir: string) => {
    const c = rootCache.get(dir);
    if (c && (c.g || Date.now() - c.at < 60_000)) return c.g;
    const g = await gitRoot(dir);
    rootCache.set(dir, { g, at: Date.now() });
    return g;
  };
  // What HEAD points at, from the files git keeps it in (mtimes): undefined when .git is not a plain folder (a worktree, a submodule) or keeps refs in a reftable, and then git is asked every tick.
  const headSig = (g: string) => {
    try {
      if (existsSync(join(g, ".git", "reftable"))) return undefined;
      const head = readFileSync(join(g, ".git", "HEAD"), "utf8");
      const m = (p: string) => { try { return statSync(join(g, ".git", p)).mtimeMs; } catch { return 0; } };
      const ref = head.startsWith("ref: ") ? head.slice(5).trim() : "";
      return `${head}|${ref ? m(ref) : 0}|${m("packed-refs")}`;
    } catch {
      return undefined;
    }
  };
  let busy = false;
  const listing = () => readdirSync(c.dir).sort().join("\0"); // a canvas added from outside Studio is a new top-level folder
  let seen = listing();
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      // The plan is read from disk only when something changed, never per tick: replanning validates the whole hub and blocks the loop.
      const now = listing();
      if (now !== seen) (seen = now), await c.replan();
      const roots = new Set(c.plan().manifests.map((m) => m.root));
      if (!roots.size) roots.add(c.dir);
      const moved: { sha: string; root: string }[] = [];
      // Every canvas of a hub is usually in one repository: one git root, so one look at HEAD, not two git processes per canvas every tick.
      const gits = new Set<string>();
      for (const dir of roots) {
        const g = await rootOf(dir);
        if (g) gits.add(g);
      }
      for (const g of gits) {
        const sig = headSig(g);
        if (sig && sigs.get(g) === sig && heads.has(g)) continue; // HEAD and its ref file did not change: no git process
        const sha = (await resolveCommit(g, "HEAD"))?.sha;
        if (!sha) continue;
        if (sig) sigs.set(g, sig);
        const prev = heads.get(g);
        if (prev && sha !== prev) moved.push({ sha, root: g });
        heads.set(g, sha);
      }
      if (moved.length) {
        await Promise.all(moved.map((m) => c.replan(m.root))); // before the events, so a listener sees the new pages and frames
        for (const m of moved) emit({ type: "commit", ...m });
      }
    } catch {
      /* git busy or the folder is mid-checkout: look again next time */
    } finally {
      busy = false;
    }
  }, 2000);
  timer.unref();
  return () => clearInterval(timer);
}
