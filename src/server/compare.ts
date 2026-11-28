// Compare routes: two commits (or the working tree) of one artifact page, and the source behind one frame.
import { readFileSync } from "node:fs";
import { posix, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { compare } from "../core/compare/compare.ts";
import type { SideFrame } from "../core/compare/compare.ts";
import { checkout, commitsFor, diff, dirty, gitRoot, REF, resolveCommit, treeAt, WORKTREE } from "../core/compare/git.ts";
import type { Commit } from "../core/compare/git.ts";
import type { Priority } from "../core/db/jobs.ts";
import type { Finding } from "../core/format/types.ts";
import type { Plan } from "../core/render/jobs.ts";
import { planRender } from "../core/render/jobs.ts";
import type { FrameJob } from "../core/render/render.ts";
import type { ContentStore } from "../core/store/store.ts";
import type { CommitInfo, CommitsResponse, CompareFrame, CompareResponse, RenderInfo, SourceDiffResponse } from "./types.ts";

export interface Ctx {
  app: FastifyInstance;
  db: DatabaseSync;
  cs: ContentStore;
  repoId: number;
  /** Folder served. */
  dir: string;
  /** Where trees are exported to. */
  checkouts: string;
  A: string;
  params: (extra?: object) => object;
  str: (max?: number) => object;
  artifactOf: (id: string) => Plan["manifests"][number] | undefined;
  replan: () => Plan;
  engine: () => Promise<string>;
  /** What the working tree's frames show now, from the existing render state. */
  worktree: (pageId: string, jobs: FrameJob[]) => Map<string, RenderInfo>;
  queue: (job: FrameJob, priority: Priority, tree: string) => void;
}

class Stop extends Error {
  code: number;
  body: object;
  constructor(code: number, body: object) {
    super("stop");
    this.code = code;
    this.body = body;
  }
}
const stop = (code: number, error: string, message: string, more: object = {}) => new Stop(code, { error, message, ...more });

interface Spec {
  info: CommitInfo;
  commit?: Commit;
}
interface Built {
  tree: string;
  plan: Plan;
  m?: Plan["manifests"][number];
  invalid?: Finding[];
}
type Reply = { code: (n: number) => { send: (b: object) => unknown } };

const fwd = (p: string) => p.split(sep).join("/");
const strip = (h: string | null | undefined) => h?.replace(/^sha256:/, "");
const infoOf = (c: Commit): CommitInfo => ({ sha: c.sha, short: c.short, date: c.date, subject: c.subject });
const WORK: CommitInfo = { sha: WORKTREE, short: WORKTREE, date: "", subject: "Working tree" };
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export function registerCompare(c: Ctx) {
  const { app, db, A } = c;
  let top: string | undefined;
  const plans = new Map<string, Plan>();
  // shortcut: checkouts and their plans are kept for the life of the data folder (a tree is a few files); delete <data>/checkouts to reclaim space, or sweep them with gc when it matters.
  const root = async (): Promise<string> => {
    top ??= await gitRoot(c.dir);
    if (!top) throw stop(409, "not_a_repository", "This folder is not inside a git repository, so there is nothing to compare.");
    return top;
  };

  const refOf = async (ref: string, allowWork: boolean): Promise<Spec> => {
    if (ref === WORKTREE) {
      if (!allowWork) throw stop(400, "bad_ref", "Only the newer side can be the working tree.");
      return { info: WORK };
    }
    const commit = await resolveCommit(await root(), ref);
    if (!commit) throw stop(404, "not_found", `No such commit: ${ref}`);
    return { info: infoOf(commit), commit };
  };

  const build = async (spec: Spec, artifactId: string, rel: string): Promise<Built | undefined> => {
    if (!spec.commit) {
      const plan = c.replan();
      const m = c.artifactOf(artifactId);
      return { tree: WORKTREE, plan, m, invalid: m && !m.valid ? plan.findings.filter((f) => f.severity === "error") : undefined };
    }
    const g = await root();
    const tree = await treeAt(g, spec.commit.sha, rel);
    if (!tree) return undefined;
    const co = resolve(await checkout(g, tree, c.checkouts));
    let plan = plans.get(tree);
    if (!plan) plans.set(tree, (plan = planRender(co)));
    const m = plan.manifests.find((x) => resolve(x.root) === co);
    return { tree, plan, m, invalid: m && !m.valid ? plan.findings.filter((f) => f.severity === "error") : undefined };
  };

  const rows = (tree: string, pageId: string) =>
    db
      .prepare(
        `SELECT s.frameId, s.state, s.renderKey, r.png, r.state AS rstate FROM snapshot_frames s LEFT JOIN renders r ON r.renderKey = s.renderKey
         WHERE s.repoId = ? AND s.treeSha = ? AND s.pageId = ?`,
      )
      .all(c.repoId, tree, pageId) as unknown as { frameId: string; state: string; renderKey: string | null; png: string | null; rstate: string | null }[];

  /** The page's frames as this side has them; frames still to render are queued at viewport priority. */
  const frames = (b: Built | undefined, pageId: string): { frames: SideFrame[]; missing: boolean; queued: number } => {
    const page = b?.m?.pages.find((p) => p.id === pageId);
    if (!b || !b.m || !page) return { frames: [], missing: true, queued: 0 };
    const jobs = b.plan.jobs.filter((j) => j.artifact === b.m!.art.id && j.pageId === pageId);
    const blocked = new Set(b.plan.blocked.filter((x) => x.artifact === b.m!.art.id && x.page === pageId).map((x) => x.frameId));
    const state = b.tree === WORKTREE ? c.worktree(pageId, jobs) : undefined;
    const row = new Map(b.tree === WORKTREE ? [] : rows(b.tree, pageId).map((r) => [r.frameId, r]));
    let queued = 0;
    const out = page.frames.map((f): SideFrame => {
      let status: SideFrame["status"] = "queued";
      let png: string | undefined;
      let key: string | undefined;
      if (blocked.has(f.id)) status = "failed";
      else if (state) {
        const s = state.get(f.id);
        status = s?.status ?? "queued";
        png = s?.png;
        key = s?.key;
      } else {
        const r = row.get(f.id);
        if (r?.state === "failed") status = "failed";
        else if (r?.rstate === "ok" && r.png) [status, png, key] = ["ok", strip(r.png), r.renderKey ?? undefined];
      }
      if (status === "queued") {
        queued++;
        const j = jobs.find((x) => x.frame.id === f.id);
        if (j) c.queue(j, 0, b.tree);
      }
      return { id: f.id, title: f.title, section: f.section, state: f.state, note: f.note, src: f.src, x: f.x, y: f.y, w: f.w, h: f.h, status, png, key };
    });
    return { frames: out, missing: false, queued };
  };

  /** Everything both routes need: the two sides and the page they are compared on. */
  async function open(q: { base: string; head: string; page?: string }, artifactId: string) {
    const m = c.artifactOf(artifactId);
    if (!m) throw stop(404, "not_found", "No such artifact.");
    const rel = fwd(relative(await root(), m.root));
    const head = await refOf(q.head, true);
    const base = q.base === "none" ? undefined : await refOf(q.base, false);
    const [bb, hb] = await Promise.all([base ? build(base, artifactId, rel) : undefined, build(head, artifactId, rel)]);
    if (bb?.invalid) throw stop(422, "invalid_artifact", `The manifest is invalid at ${base!.info.short}.`, { side: "base", findings: bb.invalid });
    if (hb?.invalid) throw stop(422, "invalid_artifact", `The manifest is invalid at ${head.info.short}.`, { side: "head", findings: hb.invalid });
    const pageId = q.page ?? hb?.m?.art.pages[0] ?? bb?.m?.art.pages[0];
    if (!pageId) throw stop(404, "not_found", "No such page.");
    return { rel, base, head, bb, hb, pageId };
  }

  const guard =
    <T>(fn: (req: T) => Promise<unknown>) =>
    async (req: T, reply: Reply) => {
      try {
        return await fn(req);
      } catch (e) {
        if (e instanceof Stop) return reply.code(e.code).send(e.body);
        throw e;
      }
    };
  const ref = { type: "string", pattern: REF.source, maxLength: 100 };

  app.get<{ Params: { artifact: string }; Querystring: { limit?: number } }>(
    `${A}/commits`,
    { schema: { params: c.params({ artifact: c.str() }), querystring: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 200 } } } } },
    guard(async (req) => {
      const m = c.artifactOf(req.params.artifact);
      if (!m) throw stop(404, "not_found", "No such artifact.");
      const g = await gitRoot(c.dir);
      if (!g) return { git: false, dirty: false, commits: [] } satisfies CommitsResponse;
      const rel = fwd(relative(g, m.root));
      const list = await commitsFor(g, rel, req.query.limit ?? 50);
      return { git: true, dirty: await dirty(g, rel), commits: list.map((x) => ({ ...infoOf(x), parents: x.parents })) } satisfies CommitsResponse;
    }),
  );

  app.get<{ Params: { artifact: string }; Querystring: { base: string; head: string; page?: string } }>(
    `${A}/compare`,
    { schema: { params: c.params({ artifact: c.str() }), querystring: { type: "object", required: ["base", "head"], properties: { base: ref, head: ref, page: c.str() } } } },
    guard(async (req) => {
      const { base, head, bb, hb, pageId } = await open(req.query, req.params.artifact);
      const engine = await c.engine();
      const a = frames(bb, pageId);
      const b = frames(hb, pageId);
      if (a.missing && b.missing) throw stop(404, "not_found", "No such page.");
      const pageTitle = (hb?.m ?? bb?.m)?.pages.find((p) => p.id === pageId)?.title ?? pageId;
      const cacheable = !!bb && !!hb && bb.tree !== WORKTREE && hb.tree !== WORKTREE;
      const hit = cacheable
        ? (db.prepare("SELECT result FROM comparisons WHERE repoId = ? AND pageId = ? AND baseTree = ? AND headTree = ? AND engine = ?").get(c.repoId, pageId, bb.tree, hb.tree, engine) as { result: string } | undefined)
        : undefined;
      const meta = { base: base?.info ?? null, head: head.info, page: { id: pageId, title: pageTitle }, mergeBase: null } as const;
      if (hit) return { ...meta, status: "complete", ...JSON.parse(hit.result) } satisfies CompareResponse;
      const r = await compare(a.frames, b.frames, (h) => (c.cs.has(`sha256:${h}`) ? readFileSync(c.cs.path(`sha256:${h}`)) : undefined));
      // A side that has no such page (or artifact): everything is added or removed, and the banner says why.
      const gap = base && a.missing ? base : b.missing ? head : undefined;
      const body = { summary: r.summary as CompareResponse["summary"], frames: r.frames as CompareFrame[], ...(gap ? { banner: `This page does not exist at ${gap.info.short}` } : {}) };
      const queued = a.queued + b.queued;
      if (queued) {
        const total = a.frames.length + b.frames.length;
        return { ...meta, status: "pending", pending: { done: total - queued, total }, ...body } satisfies CompareResponse;
      }
      if (cacheable) db.prepare("INSERT OR REPLACE INTO comparisons (repoId, pageId, baseTree, headTree, engine, result, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)").run(c.repoId, pageId, bb.tree, hb.tree, engine, JSON.stringify(body), Date.now());
      return { ...meta, status: "complete", ...body } satisfies CompareResponse;
    }),
  );

  app.get<{ Params: { artifact: string }; Querystring: { base: string; head: string; frame: string; page?: string } }>(
    `${A}/source-diff`,
    { schema: { params: c.params({ artifact: c.str() }), querystring: { type: "object", required: ["base", "head", "frame"], properties: { base: ref, head: ref, frame: c.str(), page: c.str() } } } },
    guard(async (req) => {
      const { base, head, bb, hb, pageId, rel } = await open(req.query, req.params.artifact);
      const find = (b: Built | undefined) => b?.m?.pages.find((p) => p.id === pageId)?.frames.find((f) => f.id === req.query.frame);
      const [fa, fb] = [find(bb), find(hb)];
      const one = fb ?? fa;
      if (!one) throw stop(404, "not_found", "No such frame.");
      const keyOf = (b: Built | undefined, f: typeof fa) => {
        if (!b || !f) return undefined;
        if (b.tree === WORKTREE) return c.worktree(pageId, b.plan.jobs.filter((j) => j.pageId === pageId && j.frame.id === f.id)).get(f.id)?.key;
        return rows(b.tree, pageId).find((r) => r.frameId === f.id)?.renderKey ?? undefined;
      };
      const deps = new Set<string>();
      for (const k of [keyOf(bb, fa), keyOf(hb, fb)]) {
        const d = k ? (db.prepare("SELECT deps FROM renders WHERE renderKey = ?").get(k) as { deps: string } | undefined) : undefined;
        for (const x of d ? (JSON.parse(d.deps) as { path: string; local?: boolean }[]) : []) if (x.local) deps.add(posix.normalize(x.path));
      }
      const frameFile = posix.join(rel, "pages", pageId, one.src);
      const all = [frameFile, ...[...deps].map((d) => posix.join(rel, d))];
      // Without a base the whole file is new: diff against git's empty tree.
      const text = await diff(await root(), base?.commit?.sha ?? EMPTY_TREE, head.commit?.sha ?? WORKTREE, all);
      const chunks = text.split(/^(?=diff --git )/m).filter(Boolean);
      const pathOf = (ch: string) => /^diff --git a\/(.+) b\//.exec(ch)?.[1] ?? "";
      const count = (ch: string, sign: string) => ch.split("\n").filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3))).length;
      const field = (f: typeof fa, name: string) => String((f as unknown as Record<string, unknown> | undefined)?.[name] ?? "");
      const depChunks = chunks.filter((ch) => pathOf(ch) !== frameFile);
      return {
        frame: req.query.frame,
        file: frameFile,
        fields: ["title", "section", "state", "note", "x", "y", "w", "h", "src"].map((name) => ({ name, a: field(fa, name), b: field(fb, name) })),
        diff: chunks.find((ch) => pathOf(ch) === frameFile) ?? "",
        deps: depChunks.map((ch) => ({ path: pathOf(ch), diff: ch, add: count(ch, "+"), del: count(ch, "-") })),
        unchangedDeps: Math.max(0, deps.size - depChunks.length),
      } satisfies SourceDiffResponse;
    }),
  );
}
