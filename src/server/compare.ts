// Compare routes: two commits (or the working tree) of one artifact page, and the source behind one frame.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyReply } from "fastify";
import { compare } from "../core/compare/compare.ts";
import type { SideFrame } from "../core/compare/compare.ts";
import { topicsOf } from "../core/compare/topics.ts";
import { aheadBehind, branches, branchNames, checkout, commitsFor, diff, dirty, gitRoot, isAncestor, membersOf, mergeBase, onBranch, REF, resolveCommit, tagsOf, touches, treeAt, WORKTREE } from "../core/compare/git.ts";
import type { Commit } from "../core/compare/git.ts";
import type { Priority } from "../core/db/jobs.ts";
import type { Finding } from "../core/format/types.ts";
import { variantHashes } from "../core/render/keys.ts";
import type { Plan } from "../core/render/jobs.ts";
import { planRender } from "../core/render/jobs.ts";
import type { FrameJob } from "../core/render/render.ts";
import type { ContentStore } from "../core/store/store.ts";
import { sendError } from "./errors.ts";
import type { ErrorCode, ErrorExtra } from "./errors.ts";
import type { BranchesResponse, CommitInfo, CommitsResponse, CompareFrame, CompareResponse, RenderInfo, SourceDiffResponse, TopicsResponse } from "./types.ts";

export interface Ctx {
  app: FastifyInstance;
  db: DatabaseSync;
  cs: ContentStore;
  repoId: number;
  /** Hosted viewer: the folder is an export of one tree with no .git, so history and compare are not offered (and no parent repository is ever searched). */
  hosted?: boolean;
  /** Folder served. */
  dir: string;
  /** Where trees are exported to. */
  checkouts: string;
  A: string;
  params: (extra?: object) => object;
  str: (max?: number) => object;
  artifactOf: (id: string) => Plan["manifests"][number] | undefined;
  /** Plans again what changed (every canvas with no path, else the one holding `path`) and resolves with the whole plan once done. */
  replan: (path?: string) => Promise<Plan>;
  /** True when a file watcher keeps the plan current, so a poll need not plan again. */
  watching: boolean;
  /** The last plan, without reading the folder. */
  plan: () => Plan;
  engine: () => Promise<string>;
  /** What the working tree's frames show now, from the existing render state. */
  worktree: (pageId: string, jobs: FrameJob[]) => Map<string, RenderInfo>;
  /** The data disk is at 95% or more: renders end as store_full until space is freed. */
  diskFull: () => boolean;
  /** A render job of this canvas folder is queued or running. */
  rendering: (root: string) => boolean;
  queue: (job: FrameJob, priority: Priority, tree: string) => void;
}

export class Stop extends Error {
  code: ErrorCode;
  msg: string;
  extra: ErrorExtra;
  constructor(code: ErrorCode, msg: string, extra: ErrorExtra) {
    super("stop");
    this.code = code;
    this.msg = msg;
    this.extra = extra;
  }
}
export const stop = (code: ErrorCode, message: string, extra: ErrorExtra = {}) => new Stop(code, message, extra);

/** Turns a Stop thrown inside a route into the shared error body. */
export const guard =
  <T>(fn: (req: T, reply: FastifyReply) => Promise<unknown>) =>
  async (req: T, reply: FastifyReply) => {
    try {
      return await fn(req, reply);
    } catch (e) {
      if (e instanceof Stop) return sendError(reply, e.code, e.msg, e.extra);
      throw e;
    }
  };

interface Spec {
  info: CommitInfo;
  commit?: Commit;
}
interface Built {
  /** The folder the plan was made from (the checkout, or the served folder), which the plan's finding paths are relative to. */
  dir: string;
  tree: string;
  plan: Plan;
  m?: Plan["manifests"][number];
  invalid?: Finding[];
}

const fwd = (p: string) => p.split(sep).join("/");
const strip = (h: string | null | undefined) => h?.replace(/^sha256:/, "");
const infoOf = (c: Commit): CommitInfo => ({ sha: c.sha, short: c.short, date: c.date, subject: c.subject });
const WORK: CommitInfo = { sha: WORKTREE, short: WORKTREE, date: "", subject: "Working tree" };
export const FAILED = "failed";
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export function registerCompare(c: Ctx) {
  const { app, db, A } = c;
  const tops = new Map<string, string>();
  const plans = new Map<string, Plan>();
  // shortcut: checkouts are kept for the life of the data folder (a tree is a few files; delete <data>/checkouts to reclaim space) and the last 50 plans stay in memory; sweep checkouts with gc when it matters.
  let work: { at: number; plan: Plan } | undefined;
  /** The git root of one artifact (each canvas is its own repository; an old hub is one repository for all, found the same way). */
  const root = async (artifactId?: string): Promise<string> => {
    if (c.hosted) throw stop("REF_NOT_FOUND", "History and compare are not available for projects opened from GitHub yet.");
    const dir = (artifactId && c.artifactOf(artifactId)?.root) || c.dir;
    let top = tops.get(dir);
    if (!top) {
      top = await gitRoot(dir);
      if (top) tops.set(dir, top);
    }
    if (!top) throw stop("REF_NOT_FOUND", "This folder is not inside a git repository, so there is nothing to compare.");
    return top;
  };

  const refOf = async (ref: string, allowWork: boolean, artifactId?: string): Promise<Spec> => {
    if (ref === WORKTREE) {
      if (!allowWork) throw stop("INVALID_ARGUMENT", "Only the newer side can be the working tree.");
      return { info: WORK };
    }
    const g = await root(artifactId);
    const [commit, onB] = await Promise.all([resolveCommit(g, ref), onBranch(g, ref).catch(() => true)]); // the branch check takes the ref itself, so both run at once
    if (!commit) throw stop("REF_NOT_FOUND", `No such commit: ${ref}`);
    return { info: { ...infoOf(commit), ...(onB ? {} : { orphan: true }) }, commit };
  };

  const build = async (spec: Spec, artifactId: string, rel: string): Promise<Built | undefined> => {
    if (!spec.commit) {
      // shortcut: the working tree is planned again at most every 2 s, so a pending 1 s poll does not walk the folder each time; an edit shows within 2 s. Use a stat check on the manifests if that is too slow to notice.
      if (!work || Date.now() - work.at > 2000) work = { at: Date.now(), plan: c.watching ? c.plan() : await c.replan(c.artifactOf(artifactId)?.root) };
      const plan = work.plan;
      const m = c.artifactOf(artifactId);
      return { dir: c.dir, tree: WORKTREE, plan, m, invalid: m && !m.valid ? plan.findings.filter((f) => f.severity === "error") : undefined };
    }
    const g = await root(artifactId);
    const tree = await treeAt(g, spec.commit.sha, rel);
    if (!tree) return undefined;
    const co = resolve(await checkout(g, tree, c.checkouts));
    let plan = plans.get(tree);
    if (!plan) {
      plans.set(tree, (plan = planRender(co)));
      if (plans.size > 50) plans.delete(plans.keys().next().value!);
    }
    const m = plan.manifests.find((x) => resolve(x.root) === co);
    return { dir: co, tree, plan, m, invalid: m && !m.valid ? plan.findings.filter((f) => f.severity === "error") : undefined };
  };

  const rows = (tree: string, pageId: string) =>
    db
      .prepare(
        `SELECT s.frameId, s.state, s.renderKey, r.png, r.variants, r.state AS rstate FROM snapshot_frames s LEFT JOIN renders r ON r.renderKey = s.renderKey
         WHERE s.repoId = ? AND s.treeSha = ? AND s.pageId = ?`,
      )
      .all(c.repoId, tree, pageId) as unknown as { frameId: string; state: string; renderKey: string | null; png: string | null; variants: string | null; rstate: string | null }[];

  /** The page's frames as this side has them; frames still to render are queued at viewport priority. */
  const frames = (b: Built | undefined, pageId: string): { frames: SideFrame[]; missing: boolean; queued: number; fails: Map<string, Finding[]> } => {
    const page = b?.m?.pages.find((p) => p.id === pageId);
    const fails = new Map<string, Finding[]>();
    if (!b || !b.m || !page) return { frames: [], missing: true, queued: 0, fails };
    for (const x of b.plan.blocked) if (x.artifact === b.m.art.id && x.page === pageId) fails.set(x.frameId, x.findings);
    const jobs = b.plan.jobs.filter((j) => j.artifact === b.m!.art.id && j.pageId === pageId);
    const blocked = new Set(b.plan.blocked.filter((x) => x.artifact === b.m!.art.id && x.page === pageId).map((x) => x.frameId));
    const state = b.tree === WORKTREE ? c.worktree(pageId, jobs) : undefined;
    const row = new Map(b.tree === WORKTREE ? [] : rows(b.tree, pageId).map((r) => [r.frameId, r]));
    let queued = 0;
    const out = page.frames.map((f): SideFrame => {
      let status: SideFrame["status"] = "queued";
      let png: string | undefined;
      let variants: Record<string, string> | undefined;
      let key: string | undefined;
      let reason: string | undefined;
      if (blocked.has(f.id)) status = "failed";
      else if (state) {
        const s = state.get(f.id);
        status = s?.status ?? "queued";
        png = s?.png;
        variants = s?.variants;
        key = s?.key;
        reason = s?.reason;
      } else {
        const r = row.get(f.id);
        if (r?.state === "failed") status = "failed";
        else if (r?.state === "store_full" && c.diskFull()) [status, reason] = ["failed", "store_full"]; // retried once space is free
        else if (r?.rstate === "ok" && r.png) [status, png, key, variants] = ["ok", strip(r.png), r.renderKey ?? undefined, variantHashes(r.variants)];
      }
      if (status === "queued") {
        queued++;
        const j = jobs.find((x) => x.frame.id === f.id);
        if (j) c.queue(j, 0, b.tree);
      }
      return { id: f.id, title: f.title, section: f.section, state: f.state, note: f.note, src: f.src, x: f.x, y: f.y, w: f.w, h: f.h, status, png, key, ...(variants ? { variants } : {}), ...(reason ? { reason } : {}) };
    });
    return { frames: out, missing: false, queued, fails };
  };

  /** The validator warnings of this artifact's page on one side. */
  const warnings = (b: Built | undefined, pageId: string): Finding[] => {
    if (!b?.m) return [];
    const own = fwd(relative(b.dir, b.m.root));
    return b.plan.findings.filter((f) => f.severity === "warning" && (!f.page || f.page === pageId) && (!own || f.file === own || f.file.startsWith(`${own}/`)));
  };

  /** V018 between two sides: a frame added in B has the same source file as one removed from A, so it is probably a rename. */
  const renames = (bb: Built | undefined, hb: Built | undefined, pageId: string): Finding[] => {
    const [pa, pb] = [bb, hb].map((b) => b?.m?.pages.find((p) => p.id === pageId));
    if (!bb?.m || !hb?.m || !pa || !pb) return [];
    const hash = (b: Built, src: string) => {
      try {
        return createHash("sha1").update(readFileSync(join(b.m!.root, "pages", pageId, src))).digest("hex");
      } catch {
        return undefined;
      }
    };
    const gone = pa.frames.filter((f) => !pb.frames.some((x) => x.id === f.id));
    const file = posix.join(fwd(relative(hb.dir, hb.m.root)), "pages", pageId, "page.json");
    return pb.frames.flatMap((f) => {
      if (pa.frames.some((x) => x.id === f.id)) return [];
      const h = hash(hb, f.src);
      const twin = h && gone.find((g) => hash(bb, g.src) === h);
      return twin ? [{ code: "V018", severity: "warning", file, page: pageId, frameId: f.id, message: `Frame "${f.id}" has the same source as removed frame "${twin.id}"; if this is a rename, keep the old id so history stays joined.` } satisfies Finding] : [];
    });
  };

  /** Everything both routes need: the two sides and the page they are compared on. */
  async function open(q: { base: string; head: string; page?: string }, artifactId: string) {
    const m = c.artifactOf(artifactId);
    if (!m) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
    const rel = fwd(relative(await root(artifactId), m.root));
    const headP = refOf(q.head, true, artifactId);
    const baseP = q.base === "none" ? undefined : refOf(q.base, false, artifactId);
    baseP?.catch(() => {}); // a head error is reported first; this keeps the base's own failure from being unhandled
    const head = await headP;
    const base = await baseP;
    const [bb, hb] = await Promise.all([base ? build(base, artifactId, rel) : undefined, build(head, artifactId, rel)]);
    if (bb?.invalid) throw stop("MANIFEST_INVALID", `The manifest is invalid at ${base!.info.short}.`, { details: { side: "base", sha: base!.info.sha, findings: bb.invalid } });
    if (hb?.invalid) throw stop("MANIFEST_INVALID", `The manifest is invalid at ${head.info.short}.`, { details: { side: "head", sha: head.info.sha, findings: hb.invalid } });
    const pageId = q.page ?? hb?.m?.art.pages[0] ?? bb?.m?.art.pages[0];
    if (!pageId) throw stop("PAGE_NOT_FOUND", "No such page.");
    return { rel, base, head, bb, hb, pageId };
  }

  /** The merge base of two commits and, for a merge head, its parents with their branch names. */
  const history = async (base: Spec | undefined, head: Spec, artifactId: string): Promise<Pick<CompareResponse, "mergeBase" | "parents">> => {
    const g = await root(artifactId);
    const ps = head.commit && head.commit.parents.length > 1 ? head.commit.parents : [];
    const names = await branchNames(g, ps);
    const parents = ps.length ? { parents: ps.map((sha, i) => ({ sha, short: sha.slice(0, 7), name: names[i] ?? "" })) } : {};
    if (!base?.commit || !head.commit) return { mergeBase: null, ...parents };
    const [mb, { aOnly, bOnly }] = await Promise.all([mergeBase(g, base.commit.sha, head.commit.sha), aheadBehind(g, base.commit.sha, head.commit.sha)]);
    if (!mb) return { mergeBase: null, ...parents };
    return { mergeBase: { sha: mb, short: mb.slice(0, 7), ahead: bOnly, behind: aOnly }, ...parents };
  };

  /** The png hash of every frame of the artifact at a full commit sha, as "page/frame" keys (FAILED: the frame failed to render; null: still rendering, queued and counted). */
  const hashesAt = async (sha: string, artifactId: string, onlyPage?: string): Promise<{ hashes: Map<string, string | null>; queued: number; pages: string[] }> => {
    const m = c.artifactOf(artifactId);
    if (!m) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
    const g = await root(artifactId);
    const spec = await refOf(sha, false, artifactId);
    const b = await build(spec, artifactId, fwd(relative(g, m.root)));
    if (!b?.m) throw stop("ARTIFACT_NOT_FOUND", `The artifact does not exist at ${spec.info.short}.`);
    if (b.invalid) throw stop("MANIFEST_INVALID", `The manifest is invalid at ${spec.info.short}.`, { details: { sha: spec.info.sha, findings: b.invalid } });
    const pages = b.m.pages.map((p) => p.id);
    if (onlyPage && !pages.includes(onlyPage)) throw stop("PAGE_NOT_FOUND", "No such page.");
    const hashes = new Map<string, string | null>();
    let queued = 0;
    for (const p of onlyPage ? [onlyPage] : pages) {
      const r = frames(b, p);
      queued += r.queued;
      for (const f of r.frames) hashes.set(`${p}/${f.id}`, f.status === "ok" ? (f.png ?? null) : f.status === "failed" ? FAILED : null);
    }
    return { hashes, queued, pages };
  };

  /** The canvas as it was at one commit: the same plan and render state the compare screen reads, for the normal viewer. */
  const view = async (ref: string, artifactId: string, pageId?: string) => {
    const m = c.artifactOf(artifactId);
    if (!m) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
    const spec = await refOf(ref, false, artifactId);
    const b = await build(spec, artifactId, fwd(relative(await root(artifactId), m.root)));
    if (!b?.m) throw stop("ARTIFACT_NOT_FOUND", `The artifact does not exist at ${spec.info.short}.`);
    if (b.invalid) throw stop("MANIFEST_INVALID", `The manifest is invalid at ${spec.info.short}.`, { details: { sha: spec.info.sha, findings: b.invalid } });
    const page = b.m.pages.find((p) => p.id === (pageId ?? b.m!.art.pages[0]));
    if (!page) throw stop("PAGE_NOT_FOUND", "No such page.");
    return { info: spec.info, m: b.m, page, frames: frames(b, page.id).frames };
  };

  const ref = { type: "string", pattern: REF.source, maxLength: 100 };

  app.get<{ Params: { artifact: string }; Querystring: { limit?: number; ref?: string; all?: boolean; page?: string; light?: boolean } }>(
    `${A}/commits`,
    {
      schema: {
        params: c.params({ artifact: c.str() }),
        querystring: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 200 }, ref, all: { type: "boolean" }, page: c.str(), light: { type: "boolean" } } },
      },
    },
    guard(async (req) => {
      const m = c.artifactOf(req.params.artifact);
      if (!m) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
      const g = c.hosted ? undefined : await gitRoot(m.root);
      if (!g) return { git: false, dirty: false, commits: [] } satisfies CommitsResponse;
      const rel = fwd(relative(g, m.root));
      const { limit = 50, ref: at = "HEAD", all = false } = req.query;
      const list = await commitsFor(g, rel, limit, at, all);
      const tags = await tagsOf(g, m.art.id, all ? undefined : at, ""); // release and topic tags, only those on this history
      const line = all ? new Set((await commitsFor(g, rel, limit, at)).map((x) => x.sha)) : undefined;
      const pageId = req.query.page ?? m.art.pages[0] ?? "";
      const engine = await c.engine();
      const cached = db.prepare("SELECT result FROM comparisons WHERE repoId = ? AND pageId = ? AND baseTree = ? AND headTree = ? AND engine = ?");
      const out: CommitsResponse["commits"] = [];
      const tagged = new Map<string, string[]>();
      for (const t of tags) tagged.set(t.sha, [...(tagged.get(t.sha) ?? []), t.name]);
      // A tagged commit past the window that does change this canvas is a normal row; one that does not is listed below, flagged.
      const have = new Set(list.map((x) => x.sha));
      const tagOnly: Commit[] = [];
      for (const sha of tagged.keys()) {
        if (have.has(sha)) continue;
        const x = await resolveCommit(g, sha);
        if (!x) continue;
        if (await touches(g, rel, sha)) list.push(x);
        else tagOnly.push(x);
      }
      list.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
      // shortcut: every listed commit is checked out and planned once (both cached by tree) to count its frames and check its manifest; with long histories, do it per visible row.
      for (const x of list) {
        // light: a picker needs only sha, subject and tags; skip the checkout and plan (frames 0, changed unknown).
        if (req.query.light) {
          out.push({ ...infoOf(x), ...(tagged.has(x.sha) ? { tags: tagged.get(x.sha) } : {}), parents: x.parents, author: x.author, frames: 0, changed: null, ...(line && !line.has(x.sha) ? { side: true } : {}) });
          continue;
        }
        const b = await build({ info: infoOf(x), commit: x }, m.art.id, rel);
        const prev = x.parents[0] ? await treeAt(g, x.parents[0], rel) : undefined;
        const hit = b && prev ? (cached.get(c.repoId, pageId, prev, b.tree, engine) as { result: string } | undefined) : undefined;
        const sum = hit ? (JSON.parse(hit.result) as Pick<CompareResponse, "summary">).summary : undefined;
        const kind = b?.invalid ? "invalid" : x.parents.length > 1 ? "merge" : !prev ? "first" : undefined;
        out.push({
          ...infoOf(x),
          ...(tagged.has(x.sha) ? { tags: tagged.get(x.sha) } : {}),
          parents: x.parents,
          author: x.author,
          ...(kind ? { kind } : {}),
          frames: b?.m?.pages.find((p) => p.id === pageId)?.frames.length ?? 0,
          changed: sum ? Object.entries(sum).reduce((n, [k, v]) => (k === "unchanged" ? n : n + v), 0) : null,
          ...(line && !line.has(x.sha) ? { side: true } : {}),
        });
      }
      // A commit that carries a topic tag but touches nothing here is listed too, so a tag always has a row to show it.
      for (const x of tagOnly) out.push({ ...infoOf(x), tags: tagged.get(x.sha), parents: x.parents, author: x.author, frames: 0, changed: null, tagOnly: true });
      out.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
      return { git: true, dirty: await dirty(g, rel), commits: out } satisfies CommitsResponse;
    }),
  );

  app.get<{ Params: { artifact: string } }>(
    `${A}/topics`,
    { schema: { params: c.params({ artifact: c.str() }) } },
    guard(async (req) => {
      const m = c.artifactOf(req.params.artifact);
      if (!m) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
      const g = await root();
      const rel = fwd(relative(g, m.root));
      // An open topic runs to HEAD only when its start is on HEAD's history; an orphan start counts itself.
      const members = (from: string, to: string) => (to !== "HEAD" ? membersOf(g, rel, from, to) : isAncestor(g, from, "HEAD").then((ok) => membersOf(g, rel, from, ok ? "HEAD" : from)));
      return { topics: await topicsOf(await tagsOf(g, m.art.id), members) } satisfies TopicsResponse;
    }),
  );

  app.get<{ Params: { artifact: string } }>(
    `${A}/branches`,
    { schema: { params: c.params({ artifact: c.str() }) } },
    guard(async (req) => {
      const m = c.artifactOf(req.params.artifact);
      if (!m) throw stop("ARTIFACT_NOT_FOUND", "No such artifact.");
      const g = await root(req.params.artifact);
      const rel = fwd(relative(g, m.root));
      const { current, list } = await branches(g);
      // shortcut: one git call per branch for the counts; a repository with hundreds of branches wants a batched for-each-ref ahead-behind (git 2.41+).
      const out = await Promise.all(
        list.map(async (b) => {
          const tip = (await resolveCommit(g, b.sha))!;
          const { aOnly, bOnly } = current ? await aheadBehind(g, current, b.sha) : { aOnly: 0, bOnly: 0 };
          return { name: b.name, sha: b.sha, short: tip.short, date: tip.date, subject: tip.subject, ahead: bOnly, behind: aOnly, hasArtifact: !!(await treeAt(g, b.sha, rel)) };
        }),
      );
      // The checked-out branch first, then the newest.
      out.sort((x, y) => Number(y.name === current) - Number(x.name === current) || y.date.localeCompare(x.date));
      return { ...(current ? { current } : {}), branches: out } satisfies BranchesResponse;
    }),
  );

  app.get<{ Params: { artifact: string }; Querystring: { base: string; head: string; page?: string } }>(
    `${A}/compare`,
    { schema: { params: c.params({ artifact: c.str() }), querystring: { type: "object", required: ["base", "head"], properties: { base: ref, head: ref, page: c.str() } } } },
    guard(async (req) => {
      const { base, head, bb, hb, pageId } = await open(req.query, req.params.artifact);
      const histP = history(base, head, req.params.artifact); // git runs while the frames are read and diffed
      histP.catch(() => {}); // a throw below must not leave this one unhandled
      const engine = await c.engine();
      const a = frames(bb, pageId);
      const b = frames(hb, pageId);
      if (a.missing && b.missing) throw stop("PAGE_NOT_FOUND", "No such page.");
      const pageTitle = (hb?.m ?? bb?.m)?.pages.find((p) => p.id === pageId)?.title ?? pageId;
      const cacheable = !!bb && !!hb && bb.tree !== WORKTREE && hb.tree !== WORKTREE;
      const hit = cacheable
        ? (db.prepare("SELECT result FROM comparisons WHERE repoId = ? AND pageId = ? AND baseTree = ? AND headTree = ? AND engine = ?").get(c.repoId, pageId, bb.tree, hb.tree, engine) as { result: string } | undefined)
        : undefined;
      // A side that has no such page (or artifact): everything is added or removed, and the banner says why. Built here from this request's refs, because a cached body is shared by every commit with the same trees.
      const gap = base && a.missing ? base : b.missing ? head : undefined;
      const meta = { base: base?.info ?? null, head: head.info, page: { id: pageId, title: pageTitle }, ...(await histP), ...(gap ? { banner: `This page does not exist at ${gap.info.short}` } : {}) };
      if (hit) return { ...meta, status: "complete", ...JSON.parse(hit.result) } satisfies CompareResponse;
      const r = await compare(a.frames, b.frames, (h) => (c.cs.has(`sha256:${h}`) ? readFileSync(c.cs.path(`sha256:${h}`)) : undefined));
      const rows2 = (r.frames as CompareFrame[]).map((f) => {
        const why = f.class === "failed" ? (b.fails.get(f.id) ?? a.fails.get(f.id)) : undefined;
        return why ? { ...f, findings: why } : f;
      });
      const body = { summary: r.summary as CompareResponse["summary"], frames: rows2, findings: { base: warnings(bb, pageId), head: [...warnings(hb, pageId), ...renames(bb, hb, pageId)] } };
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
      if (!one) throw stop("FRAME_NOT_FOUND", "No such frame.");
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
      const text = await diff(await root(req.params.artifact), base?.commit?.sha ?? EMPTY_TREE, head.commit?.sha ?? WORKTREE, all);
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
  return { hashesAt, refOf, root, view };
}
