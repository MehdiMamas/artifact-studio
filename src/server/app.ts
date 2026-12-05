// Local-mode HTTP server: one Fastify app for the JSON API, images, render events and the built viewer.
// Local mode has no sign-in: owner is "local", the repository is the folder name, the only ref is WORKTREE.
import { availableParallelism } from "node:os";
import { EventEmitter } from "node:events";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { createGunzip } from "node:zlib";
import { createHmac, randomBytes } from "node:crypto";
import fastifyStatic from "@fastify/static";
import { subscribe as watchDir } from "@parcel/watcher";
import Fastify from "fastify";
import type { FastifyInstance, FastifyReply } from "fastify";
import { diskState, diskUsed } from "./disk.ts";
import { handleError, newRequestId, sendError } from "./errors.ts";
import type { ErrorCode } from "./errors.ts";
import { EventLog, toWire } from "./events.ts";
import { logger, logRequests } from "./log.ts";
import type { Sink } from "./log.ts";
import { closePool } from "../core/compare/compare.ts";
import { ExportAborted, ExportBusy, ExportTooLarge, FORMATS, runExport } from "../core/export/run.ts";
import type { ExportRun, Format } from "../core/export/run.ts";
import { resolveCommit } from "../core/compare/git.ts";
import type { Ctx } from "./compare.ts";
import { guard, registerCompare } from "./compare.ts";
import { registerReviews } from "./reviews.ts";
import type { Run } from "../core/git/repo.ts";
import { registerCanvases } from "./canvases.ts";
import { AppData } from "../mcp/appdata.ts";
import { registerApps } from "./apps.ts";
import { listApps } from "../mcp/apps.ts";
import { hasOrigin } from "../core/git/repo.ts";
import { now, openDb, tx } from "../core/db/db.ts";
import { gc } from "../core/db/gc.ts";
import { enqueue, MAX_ATTEMPTS, MAX_RENDERS, startWorker } from "../core/db/jobs.ts";
import type { Priority } from "../core/db/jobs.ts";
import { forked, inProcess } from "../core/render/backend.ts";
import { placeFrame } from "../core/render/cache.ts";
import { HubPlanner } from "../core/render/hub-plan.ts";
import { linksOf } from "../core/render/links.ts";
import type { LinkRow } from "../core/render/links.ts";
import type { Snapshot } from "../core/render/snapshot.ts";
import type { Plan } from "../core/render/jobs.ts";
import { blobSha, CSP, depBlob, ENGINE_VERSION, engineFits, liveDeps, readDep, scriptCsp, renderKey, SCRIPT_TYPES, TYPES, variantHashes } from "../core/render/keys.ts";
import type { Variants } from "../core/render/keys.ts";
import type { Renderer } from "../core/render/render.ts";
import type { Dep, FrameJob, RenderResult } from "../core/render/render.ts";
import { ContentStore } from "../core/store/store.ts";
import { realInside } from "../core/format/scan.ts";
import { LOGO_TYPES, logoOf, usable } from "./logo.ts";
import type { ArtifactRow, FrameDetail, Health, FrameRow, RenderInfo, SearchHit, SearchResponse, ServerEvent, SnapshotResponse, SourceResponse } from "./types.ts";

/** No canvas folders yet (a fresh hub), or at least one is a repository of its own. */
function hubFolders(dir: string): boolean {
  const subs = existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith(".") && existsSync(join(dir, n, "artifact.json"))) : [];
  return !subs.length || subs.some((n) => existsSync(join(dir, n, ".git")));
}

export interface ServeOptions {
  /** Folder that holds the artifact(s). */
  dir: string;
  /** Data folder: studio.db and store/. */
  data: string;
  /** Web app build; without it only the API answers. */
  webDir?: string;
  renderer?: Renderer;
  /** Hosted mode: the repository this folder is the checkout of; local mode serves "local/<folder>" as repository 1. */
  repo?: { id: number; owner: string; name: string };
  /** Fraction of the data disk in use; tests set it. */
  disk?: () => number;
  /** Where the request and job log lines go (one JSON line each); none by default, because the local MCP server speaks on stdout. */
  log?: Sink;
  /** Extra host names served besides loopback, e.g. a Tailscale Serve name that proxies to this server. */
  allowHosts?: string[];
  /** Port of the script-frames origin (default: any free one); a test sets one that is taken to see the failure path. */
  framesPort?: number;
  /** false: read-only beside a serve of the same folder (an MCP client); no job worker, no gc, so it never claims or resets that serve's jobs. */
  worker?: boolean;
  /** Queue every frame in the background at start (`studio serve`), so a page is rendered before it is opened. */
  prerender?: boolean;
  /** `studio serve`: listen at once and plan the canvases in the background. A canvas's routes wait for that canvas's plan only; the list shows what is planned so far, and a `reset` event tells the viewer when the first pass is done. */
  background?: boolean;
  /** `studio serve`: a canvas folder that is its own git repository but has no origin is not planned until it is linked (#59). */
  requireOrigin?: boolean;
  /** git and gh runner for the canvas routes; tests stub it. */
  run?: Run;
}

export const REPO_ID = 1;
export const TREE = "WORKTREE";
export const LOCAL_RENDERS = Math.max(2, Math.floor(availableParallelism() / 2));
const SIZES = { thumb: "thumb", "0.25x": "png025x", "0.5x": "png05x", "1x": "png1x", "2x": "png" } as const;
/** A counting semaphore: `acquire` waits while `n` holders are in. */
class Slots {
  private free: number;
  private waiting: (() => void)[] = [];
  constructor(n: number) {
    this.free = n;
  }
  async acquire() {
    if (this.free > 0) this.free--;
    else await new Promise<void>((r) => this.waiting.push(r)); // the slot passes straight to the waiter
  }
  release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.free++;
  }
}
/** Stored levels smallest to largest: a render made before a level existed has it NULL, and the next larger one answers. */
const LEVELS = ["thumb", "png025x", "png05x", "png1x", "png"] as const;
const strip = (h: string | null | undefined) => h?.replace(/^sha256:/, "");
const kindOf = (src: string) => src.slice(src.lastIndexOf(".") + 1);
const str = (maxLength = 200) => ({ type: "string", maxLength });
const params = (extra: object = {}) => ({ type: "object", properties: { owner: str(), repo: str(), ...extra } });
const query = { type: "object", properties: { ref: str(100), page: str() } };

const STALL_MS = 100;
const ms = (ns: number) => Math.round(ns / 1e4) / 100; // nanoseconds -> milliseconds, 2 decimals
const LOOPBACK = String.raw`(127\.0\.0\.1|localhost|\[::1\])(:\d+)?`;

interface Row {
  frameId: string;
  srcBlob: string;
  state: string | null;
  renderKey: string | null;
  engine: string | null;
  deps: string | null;
  png: string | null;
  variants: string | null;
  snapshot: string | null;
  rstate: string | null;
}

export type ExportResult = { run: ExportRun; format: Format; name: string } | { error: [ErrorCode, string, string?] } | { aborted: true };
/** Streams a finished export to the client (the file is never held in memory) and removes it once sent or the client is gone. */
export function sendExport(reply: FastifyReply, r: ExportResult) {
  if ("aborted" in r) return reply.code(499).send(); // the client went away: nobody reads this, and it is not a server error
  if ("error" in r) return sendError(reply, r.error[0], r.error[1], r.error[2] ? { hint: r.error[2] } : {});
  const stream = createReadStream(r.run.file);
  stream.on("close", r.run.done);
  return reply.header("content-type", FORMATS[r.format]).header("content-length", r.run.bytes).header("content-disposition", `attachment; filename="${r.name}.${r.format}"`).send(stream);
}

export interface Studio {
  app: FastifyInstance;
  /** Starts an export of one page for `viewer`; see sendExport. */
  exportFile: (artifact: string, page: string, format: string | undefined, viewer: string, signal?: AbortSignal) => Promise<ExportResult>;
  close: () => Promise<void>;
  /** Data of the apps (documents and uploaded files), shared by the bridge routes and the MCP db tools. */
  appData: AppData;
  db: ReturnType<typeof openDb>;
  cs: ContentStore;
  /** The working tree's plan as the routes see it now (the canvases planned so far). */
  plan: () => Plan;
  /** Plans again what changed and resolves with the plan: with an artifact id, once that canvas is planned (no other canvas is waited for); with none, once every canvas is. */
  replan: (artifactId?: string) => Promise<Plan>;
  /** Resolves when every canvas has a plan. */
  ready: () => Promise<void>;
  planner: HubPlanner;
  /** Listens to the render events from now on; returns the way to stop. */
  subscribe: (fn: (e: ServerEvent) => void) => () => void;
}

export async function buildApp(opts: ServeOptions): Promise<Studio> {
  const dir = resolve(opts.dir);
  const repo = opts.repo?.name ?? basename(dir);
  const owner = opts.repo?.owner ?? "local";
  const repoId = opts.repo?.id ?? REPO_ID;
  const db = openDb(join(opts.data, "studio.db"));
  const cs = new ContentStore(join(opts.data, "store"));
  db.prepare("INSERT INTO repos (id, owner, name, defaultBranch, private, state) VALUES (?, ?, ?, ?, 1, 'ready') ON CONFLICT(id) DO UPDATE SET owner = excluded.owner, name = excluded.name").run(repoId, owner, repo, TREE);
  // `studio serve` renders in a forked process so Chromium and sharp never take the main thread (#74); a renderer passed in (tests, hosted) runs in this one.
  const backend = opts.renderer ? inProcess(db, cs, opts.renderer, false) : forked(opts.data);
  const events = new EventEmitter().setMaxListeners(0);
  const log = logger(opts.log);
  const disk = opts.disk ?? (() => diskUsed(opts.data));
  const evlog = new EventLog();
  let failed = 0;
  const emit = (e: ServerEvent) => {
    events.emit("e", e);
    evlog.add(toWire(e, TREE, failed));
  };

  // Each canvas folder is planned on its own in a worker thread and cached (HubPlanner); a file change plans that canvas again, so the main thread never plans the whole folder (#74).
  // A hub is a folder of canvas repositories (no repository of its own, no canvas at its root); `studio serve ~/proj` and the old one-repository hub are not, and behave as before.
  const isHub = !!opts.requireOrigin && !existsSync(join(dir, ".git")) && !existsSync(join(dir, "artifact.json")) && hubFolders(dir);
  const planner = new HubPlanner(dir, { noScripts: !!opts.repo, hidden: isHub ? (root) => existsSync(join(root, ".git")) && !hasOrigin(root) : undefined });
  const watching = !opts.repo && opts.worker !== false;
  // A watching server plans only what a file event or a path names (and picks up new folders); one without a watcher (a read-only MCP process, hosted) plans every canvas again.
  // With a path only that canvas is waited for. With none, a watching server just looks for new and removed folders and answers with the plan so far; a server with no watcher plans everything and waits.
  const replan = async (path?: string): Promise<Plan> => {
    if (path) {
      planner.invalidate(path);
      await planner.readyPath(path);
    } else if (watching) planner.refresh();
    else {
      planner.invalidateAll();
      await planner.ready();
    }
    return planner.plan();
  };
  if (!opts.background) await planner.ready();
  const plan = () => planner.plan();
  let unwatch: (() => Promise<void>) | undefined;
  if (watching) {
    // File events are gathered for 150 ms (a checkout touches hundreds of files), then each canvas that holds one is planned again.
    let pending = new Set<string>();
    let t: NodeJS.Timeout | undefined;
    // Inside .git only config matters (a canvas that gains an origin stops being hidden, #59); the rest is churn from every commit and fetch.
    const gitNoise = (p: string) => { const q = p.replaceAll("\\", "/"); return q.includes("/.git/") && !q.endsWith("/.git/config"); };
    let lost = false; // a watcher error: events may have been missed, so every canvas is looked at again
    let poll: NodeJS.Timeout | undefined;
    // Once the watcher fails, a slow poll stands in for it.
    const startPoll = () => { poll ??= setInterval(() => planner.invalidateAll(), 30_000).unref(); };
    const arm = () => {
      t ??= setTimeout(() => {
        t = undefined;
        if (lost) (lost = false), (pending = new Set()), planner.invalidateAll();
        else {
          const paths = [...pending];
          pending = new Set();
          planner.invalidate(paths);
        }
      }, 150);
    };
    try {
      const sub = await watchDir(dir, (err, events) => {
        if (err) {
          lost = true;
          startPoll();
          return arm(); // a burst of errors (EMFILE) is one replan
        }
        for (const e of events) if (!gitNoise(e.path)) pending.add(e.path);
        if (pending.size) arm();
      }, { ignore: ["**/.git/objects/**", "**/.git/logs/**", "**/.git/refs/**", "**/.git/hooks/**", "**/node_modules", "**/node_modules/**"] });
      unwatch = async () => { clearTimeout(t); clearInterval(poll); await sub.unsubscribe().catch((e) => log({ level: "debug", message: "unwatch failed", dir, error: (e as Error).message })); }; // throws when the folder was removed or moved already
    } catch (e) {
      // No watcher (the system's limit on watched files, say): serve anyway and look at every canvas again now and then.
      console.warn(`studio: cannot watch ${dir} (${(e as Error).message}); planning every canvas again every 30 s`);
      startPoll();
      unwatch = async () => clearInterval(poll);
    }
  }
  // shortcut: byKey, treeOf and the compare checkouts and plans are never trimmed (an entry is a job or a few files); restart the server or delete <data>/checkouts to reclaim them, and add an LRU when one session renders thousands of commits.
  const byKey = new Map<string, FrameJob>();
  const waiting = new Set<string>();
  // Background frames left out at 90% disk ("artifact/page/frame"); they show why, and the next render request takes them again.
  const skipped = new Set<string>();
  const skipKey = (j: FrameJob) => `${j.artifact}/${j.pageId}/${j.frame.id}`;
  let done = 0;
  let total = 0;

  // A file is read and hashed again only when its mtime or size changed (a same-size edit within one mtime tick is missed until the next change).
  const seen = new Map<string, { mtimeMs: number; size: number; sha: string }>();
  const blobAt = (abs: string, read: () => string) => {
    try {
      const st = statSync(abs);
      const c = seen.get(abs);
      if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.sha;
      const sha = read();
      seen.set(abs, { mtimeMs: st.mtimeMs, size: st.size, sha });
      return sha;
    } catch {
      seen.delete(abs);
      return "";
    }
  };
  const srcBlobOf = (j: FrameJob) => {
    const abs = join(j.root, "pages", j.pageId, j.frame.src);
    return blobAt(abs, () => blobSha(readFileSync(abs)));
  };
  const depBlobOf = (root: string, rel: string) => blobAt(resolve(root, ...rel.split("/")), () => depBlob(root, rel));
  // The source blob is in the key: an edited frame is a new job, a finished one is never run twice.
  const keyOf = (j: FrameJob, tree = TREE) => `render:${tree === TREE ? "" : `@${tree}:`}${j.artifact}/${j.pageId}/${j.frame.id}:${srcBlobOf(j)}`;
  // Jobs for a commit's tree (comparing) render into that tree's rows, not the working tree's.
  const treeOf = new Map<string, string>();
  const info = (r: RenderResult): RenderInfo => ({ status: r.status, png: strip(r.png), snapshot: strip(r.snapshot), ...(r.variants ? { variants: Object.fromEntries(Object.entries(r.variants).map(([k, v]) => [k, strip(v.png)!])) } : {}) });

  const worker = opts.worker === false ? { stop: async () => {}, wake: () => {} } : startWorker(
    db,
    {
      render: async (job) => {
        const fj = byKey.get(job.key);
        let ok = false;
        let bad = false;
        try {
          if (!fj) throw new Error("this frame is no longer in the folder");
          // At 95% the disk is full for new work: the frame ends as store_full (a failure that is not about its source), and the next render request for it tries again once there is space.
          if (disk() >= 0.95) {
            const at = { repoId, treeSha: treeOf.get(job.key) ?? TREE };
            const before = db.prepare("SELECT state FROM snapshot_frames WHERE repoId = ? AND treeSha = ? AND pageId = ? AND frameId = ?").get(at.repoId, at.treeSha, fj.pageId, fj.frame.id) as { state: string } | undefined;
            placeFrame(db, at, fj, srcBlobOf(fj), null, "store_full");
            // A comparison asks again when told; telling it again for a frame that was already store_full would loop while the disk stays full.
            if (treeOf.has(job.key) && before?.state === "store_full") {
              ok = bad = true;
              return;
            }
            emit(treeOf.has(job.key) ? { type: "compare", head: treeOf.get(job.key), page: fj.pageId } : { type: "frame", artifact: fj.artifact ?? "", page: fj.pageId, frameId: fj.frame.id, render: { status: "failed", reason: "store_full" } });
            ok = bad = true;
            return;
          }
          const res = await backend.render(fj, { repoId, treeSha: treeOf.get(job.key) ?? TREE });
          // A tree's frame is not the working tree's frame: the viewer only needs to ask the comparison again.
          if (treeOf.has(job.key)) emit({ type: "compare", head: treeOf.get(job.key), page: fj.pageId });
          else emit({ type: "frame", artifact: fj.artifact ?? "", page: fj.pageId, frameId: fj.frame.id, render: info(res) });
          ok = true;
          bad = res.status !== "ok";
          // A file it uses may have changed while it rendered; the key does not cover those, so look again. Once per chain, so a render that never compares fresh cannot loop.
          if (res.status === "ok" && !treeOf.has(job.key) && !job.key.endsWith(":again") && disk() < 0.9 && renderState(fj.pageId, [fj]).get(fj.frame.id)?.status === "queued") {
            const key = `${job.key}:again`;
            byKey.set(key, fj);
            db.prepare("DELETE FROM jobs WHERE key = ? AND state = 'done'").run(key);
            waiting.add(key);
            total++;
            enqueue(db, { kind: "render", key, repoId, priority: 3 });
          }
        } finally {
          // A frame is counted once it is finished: rendered, or failed on its last attempt (the queue retries it before that).
          if ((ok || job.attempts >= MAX_ATTEMPTS) && waiting.delete(job.key)) {
            done++;
            if (bad || !ok) failed++;
            emit({ type: "progress", done, total });
            if (done >= total) {
              done = total = failed = 0;
              emit({ type: "progress", done, total });
            }
          }
        }
      },
    },
    // The hosted cap (MAX_RENDERS = 2) is for a 2 GB container; on your own machine half the cores render, the rest keep the viewer responsive.
    { slots: opts.repo ? 2 : LOCAL_RENDERS, maxRenders: opts.repo ? MAX_RENDERS : LOCAL_RENDERS, onJob: (j, ms, error) => log({ level: error ? "warn" : "info", job: j.id, kind: j.kind, repoId: j.repoId, attempt: j.attempts, ms, ...(error ? { error: error.slice(0, 200) } : {}) }) },
  );

  /** What each frame of a page shows now: a render counts only while its source and every local file it used still have the blobs it was rendered from (the render cache's key). */
  function renderState(pageId: string, jobs: FrameJob[], withPrev = false): Map<string, RenderInfo> {
    const rows = db
      .prepare(
        `SELECT s.frameId, s.srcBlob, s.state, s.renderKey, r.engine, r.deps, r.png, r.variants, r.snapshot, r.state AS rstate FROM snapshot_frames s LEFT JOIN renders r ON r.renderKey = s.renderKey
         WHERE s.repoId = ? AND s.treeSha = ? AND s.pageId = ?`,
      )
      .all(repoId, TREE, pageId) as unknown as Row[];
    const rowOf = new Map(rows.map((r) => [r.frameId, r]));
    const out = new Map<string, RenderInfo>();
    for (const j of jobs) {
      const r = rowOf.get(j.frame.id);
      const src = r ? srcBlobOf(j) : "";
      const same = r !== undefined && r.srcBlob === src;
      const fresh = same && r.rstate === "ok" && r.deps !== null && engineFits(r.engine!, j.frame) && renderKey(r.engine!, j.frame.w, j.frame.h, src, liveDeps(j, JSON.parse(r.deps) as Dep[], (p) => depBlobOf(j.root, p))) === r.renderKey;
      if (fresh) out.set(j.frame.id, { status: "ok", png: strip(r.png), snapshot: strip(r.snapshot), key: r.renderKey!, ...(r.variants ? { variants: variantHashes(r.variants) } : {}) });
      else if (same && r.state === "failed") out.set(j.frame.id, ({ status: "failed" }));
      else if (same && r.state === "store_full" && disk() >= 0.95) out.set(j.frame.id, ({ status: "failed", reason: "store_full" }));
      else out.set(j.frame.id, (skipped.has(skipKey(j)) && disk() >= 0.9 ? { status: "queued", reason: "storage_low" } : { status: "queued" }));
    }
    // A frame that is not fresh also carries its last good image, for drawing only.
    if (withPrev && [...out.values()].some((i) => i.status !== "ok")) {
      const last = lastGood(pageId);
      for (const [id, i] of out) if (i.status !== "ok" && last.has(id)) out.set(id, { ...i, prev: last.get(id)! });
    }
    return out;
  }

  /** The newest ok render of each frame of a page (drawing only): this tree's own row first (its old renderKey, when that render is still ok), else the newest of an earlier tree. One indexed query (snapshot_frames_page). */
  function lastGood(pageId: string): Map<string, NonNullable<RenderInfo["prev"]>> {
    const rows = db
      .prepare(
        `SELECT s.frameId, r.renderKey, r.png, r.variants, max((s.treeSha = ?) * 1099511627776 + r.rowid) FROM snapshot_frames s JOIN renders r ON r.renderKey = s.renderKey
         WHERE s.repoId = ? AND s.pageId = ? AND r.state = 'ok' AND r.png IS NOT NULL GROUP BY s.frameId`,
      )
      .all(TREE, repoId, pageId) as { frameId: string; renderKey: string; png: string; variants: string | null }[];
    return new Map(rows.map((r) => [r.frameId, { png: strip(r.png)!, key: r.renderKey, ...(r.variants ? { variants: variantHashes(r.variants) } : {}) }]));
  }

  /** Queues the plan's frames that `pick` keeps and that are not rendered yet. */
  function queueFrames(pick: (j: FrameJob) => boolean, priority: Priority): { queued: number; cached: number } {
    let queued = 0;
    let cached = 0;
    // Only the frames asked for are looked at: a pan batch must not stat and compare all 5,000.
    for (const [pageId, jobs] of Map.groupBy(plan().jobs.filter(pick), (j) => j.pageId)) {
      const r = queuePage(pageId, jobs, priority);
      queued += r.queued;
      cached += r.cached;
    }
    worker.wake();
    emit({ type: "progress", done, total });
    return { queued, cached };
  }

  /** Queues one page's jobs that are not rendered yet. */
  function queuePage(pageId: string, jobs: FrameJob[], priority: Priority): { queued: number; cached: number } {
    let queued = 0;
    let cached = 0;
    const state = renderState(pageId, jobs);
    // One transaction per page: a thousand frames are one commit, not a thousand.
    tx(db, () => { for (const j of jobs) {
      const s = state.get(j.frame.id);
      if (s?.status !== "queued" && s?.reason !== "store_full") {
        cached++; // rendered, or failed for this exact source: a failure repeats until the file changes (a store_full one is tried again)
        continue;
      }
      // At 90% the disk keeps room for what is on screen: background (priority 3) renders wait for space, and the frame says so.
      if (priority === 3 && disk() >= 0.9) {
        skipped.add(skipKey(j));
        continue;
      }
      queued += enqueueJob(j, priority) ? 1 : 0;
    } });
    return { queued, cached };
  }

  /** Queues one frame (of the working tree, or of a commit's tree); returns whether it was not already waiting. */
  function enqueueJob(j: FrameJob, priority: Priority, tree = TREE): boolean {
    const key = keyOf(j, tree);
    byKey.set(key, j);
    if (tree !== TREE) treeOf.set(key, tree);
    skipped.delete(skipKey(j));
    const fresh = !waiting.has(key);
    // A frame that is already waiting only moves up; it is not counted twice.
    if (fresh) {
      // enqueue keeps a finished job with this key, but this frame is stale again (a dependency went back to a state it was rendered in before): run it again.
      db.prepare("DELETE FROM jobs WHERE key = ? AND state = 'done'").run(key);
      waiting.add(key);
      total++;
    }
    enqueue(db, { kind: "render", key, repoId, priority });
    worker.wake();
    return fresh;
  }

  // Hosted: the outer server forwards a request with its id, and this app uses it so one id follows the request through both logs; the outer one writes the request line.
  const forwardedId = (req: { headers: Record<string, string | string[] | undefined> }) => {
    const id = req.headers["x-request-id"];
    return opts.repo && typeof id === "string" && /^req_[0-9a-f]{16}$/.test(id) ? id : newRequestId();
  };
  const app = Fastify({ logger: false, bodyLimit: 1_000_000, genReqId: forwardedId });
  if (!opts.repo) logRequests(app, log);
  app.setErrorHandler((e, _req, reply) => handleError(e, reply, log));
  // The gate against freezes (#74): the event loop's delay, in /healthz over the last minute, and a warning line whenever it stalls over 100 ms.
  const loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();
  let tickAt = performance.now();
  let resetAt = tickAt;
  const stallTimer = setInterval(() => {
    const t = performance.now();
    if (t - tickAt - 50 > STALL_MS) log({ level: "warn", message: "event loop stalled", ms: Math.round(t - tickAt - 50) });
    tickAt = t;
    if (t - resetAt > 60_000) (loopDelay.reset(), (resetAt = t));
  }, 50).unref();
  const streams = new Set<() => void>();
  let stopReviews = () => {};
  app.addHook("onClose", async () => {
    for (const end of [...streams]) end();
    clearInterval(gcTimer);
    clearInterval(stallTimer);
    loopDelay.disable();
    await unwatch?.();
    planner.close();
    stopReviews();
    await worker.stop();
    await closePool();
    await backend.close();
    db.close();
  });
  // A page on another site must not reach this server by pointing its own name at 127.0.0.1: only loopback names are served.
  const hosts = `(${[LOOPBACK, ...(opts.allowHosts ?? []).map((h) => `${h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(:\\d+)?`)].join("|")})`;
  // Apps (#100): a request for <app>--<canvas>.apps.localhost is answered by this hook alone (before the host check, which would refuse it).
  const appData = new AppData(opts.data);
  app.addHook("onClose", async () => appData.close());
  registerApps(app, { planner, rootOf: (id) => artifactOf(id)?.root, hosted: !!opts.repo, data: appData });
  app.addHook("onRequest", async (req, reply) => {
    if (!new RegExp(`^${hosts}$`, "i").test(req.headers.host ?? "")) return sendError(reply, "BAD_HOST", "Open this server at http://127.0.0.1.");
    // A page on another site can post here without reading the answer; a browser says where it came from.
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.origin !== undefined && !new RegExp(`^https?://${hosts}$`, "i").test(req.headers.origin)) return sendError(reply, "FORBIDDEN", "Requests from other sites are refused.");
  });
  app.addHook("onSend", async (_req, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
  });
  app.addHook("preHandler", async (req, reply) => {
    const p = req.params as { owner?: string; repo?: string };
    if (p.owner !== undefined && (p.owner !== owner || p.repo !== repo)) return sendError(reply, "PROJECT_NOT_FOUND", "No such repository.");
    // A canvas's routes wait for that canvas's plan only (not for the other canvases still being planned).
    const art = (req.params as { artifact?: string }).artifact;
    if (art) {
      // A canvas that has been planned answers from its plan at once (a newer one is on the way); one never planned is waited for.
      await planner.ready(art, true);
      const why = planner.errorOf(art);
      if (why) return sendError(reply, "INTERNAL", `This canvas could not be planned: ${why}`);
      const warn = planner.warnOf(art); // its last plan is served, but a newer one failed
      if (warn) reply.header("X-Plan-Error", warn.replace(/[^\x20-\x7e]/g, " ").slice(0, 200));
    }
  });
  const refOk = (ref?: string) => ref === undefined || ref === TREE;
  let cmp!: ReturnType<typeof registerCompare>; // set below, once the compare routes exist
  const atCommit = (ref?: string) => ref !== undefined && ref !== TREE;
  const artifactOf = (id: string) => plan().manifests.find((m) => m.art.id === id);
  const R = "/api/repos/:owner/:repo";
  const A = `${R}/artifacts/:artifact`;

  const rows = (): ArtifactRow[] => plan().manifests.map((m) => ({
    id: m.art.id,
    root: basename(m.root),
    title: m.art.title,
    pages: m.pages.map((p) => ({ id: p.id, title: p.title })),
    frameCount: m.pages.reduce((n, p) => n + (p.frames?.length ?? 0), 0),
    valid: m.valid,
    logo: logoOf(m.root),
  }));
  // The page fetches the list once, so a list cut short while the canvases are still planned stays short: until the first
  // full plan, the list saved after the last one is served (fresh enough: canvases rarely change while the viewer is down).
  const listFile = join(opts.data, "artifacts.json");
  let planned = false, listClosed = false;
  let saved: ArtifactRow[] | undefined;
  try { saved = JSON.parse(readFileSync(listFile, "utf8")) as ArtifactRow[]; } catch { /* first run, or unreadable: wait for the plan */ }
  const saveList = () => {
    try { writeFileSync(listFile, JSON.stringify(rows())); } catch (e) { log({ level: "warn", message: "could not save the artifact list", error: String(e) }); }
  };
  const fullPlan = planner.ready().then(() => {
    if (listClosed) return; // a plan cut short by close is not the full list
    planned = true;
    saveList();
  });
  app.addHook("onClose", async () => { listClosed = true; if (planned) saveList(); });
  app.get(`${R}/artifacts`, { schema: { params: params() } }, async (): Promise<{ sha: string; artifacts: ArtifactRow[] }> => {
    if (!planned && saved) return { sha: TREE, artifacts: saved };
    await fullPlan;
    return { sha: TREE, artifacts: rows() };
  });

  // The logo file of a canvas in local mode, by the same lookup the list uses (logoOf checks the path stays inside the canvas and the size).
  app.get<{ Params: { artifact: string } }>(`${A}/logo`, { schema: { params: params({ artifact: str() }) } }, async (req, reply) => {
    const root = artifactOf(req.params.artifact)?.root;
    const l = root ? logoOf(root) : undefined;
    if (!root || l?.kind !== "file" || !usable(root, l.value)) return sendError(reply, "NOT_FOUND", "This canvas has no logo file.");
    const ext = l.value.slice(l.value.lastIndexOf(".")).toLowerCase();
    reply.header("Content-Type", LOGO_TYPES[ext]!).header("X-Content-Type-Options", "nosniff").header("Cache-Control", "private, max-age=60");
    if (ext === ".svg") reply.header("Content-Security-Policy", "sandbox");
    return readFileSync(join(root, l.value));
  });

  app.get<{ Params: { artifact: string }; Querystring: { ref?: string; page?: string } }>(
    `${A}/snapshot`,
    { schema: { params: params({ artifact: str() }), querystring: query } },
    guard(async (req, reply) => {
      // Any load of a canvas, by link, bookmark or MCP, is an open: offload counts from it.
      const root = artifactOf(req.params.artifact)?.root;
      if (root) canvases.opened(basename(root));
      // A commit: the canvas as it was then, from the same machinery as compare.
      if (atCommit(req.query.ref)) {
        const v = await cmp.view(req.query.ref!, req.params.artifact, req.query.page);
        return {
          repo: { id: repoId, fullName: `${owner}/${repo}` },
          artifact: { id: v.m.art.id, root: basename(artifactOf(req.params.artifact)!.root), title: v.m.art.title, pages: v.m.art.pages },
          commit: { sha: v.info.sha, short: v.info.short, date: v.info.date, message: v.info.subject },
          page: { id: v.page.id, title: v.page.title, sections: v.page.sections ?? [] },
          frames: v.frames.map((f): FrameRow => ({ id: f.id, title: f.title, kind: kindOf(f.src), src: f.src, x: f.x, y: f.y, w: f.w, h: f.h, section: f.section, render: { status: f.status, png: f.png, key: f.key, ...(f.variants ? { variants: f.variants } : {}), ...(f.reason ? { reason: f.reason } : {}) } })),
          findings: [],
        } satisfies SnapshotResponse;
      }
      const m = artifactOf(req.params.artifact);
      if (!m || !refOk(req.query.ref)) return sendError(reply, !m ? "ARTIFACT_NOT_FOUND" : "REF_NOT_FOUND", "No such artifact or ref.");
      if (!m.valid) return sendError(reply, "MANIFEST_INVALID", "The manifest is invalid.", { details: { findings: plan().findings.filter((f) => f.severity === "error") } });
      const page = m.pages.find((p) => p.id === (req.query.page ?? m.art.pages[0]));
      if (!page) return sendError(reply, "PAGE_NOT_FOUND", "No such page.");
      const jobs = plan().jobs.filter((j) => j.artifact === m.art.id && j.pageId === page.id);
      const state = renderState(page.id, jobs, true);
      const stopped = new Set(plan().blocked.filter((b) => b.artifact === m.art.id && b.page === page.id).map((b) => b.frameId));
      const last = stopped.size ? lastGood(page.id) : undefined;
      const frames: FrameRow[] = page.frames.map((f) => ({
        id: f.id, title: f.title, kind: kindOf(f.src), src: f.src, x: f.x, y: f.y, w: f.w, h: f.h, section: f.section,
        ...(jobs.find((j) => j.frame.id === f.id)?.frame.scripts ? { scripts: true } : {}),
        render: stopped.has(f.id) ? { status: "failed", ...(last?.has(f.id) ? { prev: last.get(f.id) } : {}) } : (state.get(f.id) ?? { status: "queued" }),
      }));
      return {
        repo: { id: repoId, fullName: `${owner}/${repo}` },
        artifact: { id: m.art.id, root: basename(m.root), title: m.art.title, pages: m.art.pages },
        commit: { sha: TREE, short: TREE, date: new Date().toISOString(), message: opts.repo ? "Default branch" : "Working tree" },
        page: { id: page.id, title: page.title, sections: page.sections ?? [] },
        frames,
        findings: [],
      } satisfies SnapshotResponse;
    }),
  );

  app.get<{ Params: { artifact: string; frameId: string }; Querystring: { ref?: string; page?: string } }>(
    `${A}/frames/:frameId`,
    { schema: { params: params({ artifact: str(), frameId: str() }), querystring: query } },
    async (req, reply) => {
      const m = artifactOf(req.params.artifact);
      const page = m?.pages.find((p) => p.id === (req.query.page ?? m.art.pages[0]));
      const f = page?.frames.find((x) => x.id === req.params.frameId);
      if (!m || !page || !f || !refOk(req.query.ref)) return sendError(reply, "FRAME_NOT_FOUND", "No such frame.");
      const job = plan().jobs.find((j) => j.artifact === m.art.id && j.pageId === page.id && j.frame.id === f.id);
      const blocked = plan().blocked.find((b) => b.artifact === m.art.id && b.page === page.id && b.frameId === f.id);
      const render: RenderInfo = (job && renderState(page.id, [job]).get(f.id)) || { status: "failed" };
      let diagnostics: FrameDetail["render"]["diagnostics"] = [];
      if (render.png) {
        const row = db.prepare("SELECT diagnostics FROM renders WHERE repoId = ? AND png = ?").get(repoId, `sha256:${render.png}`) as { diagnostics: string } | undefined;
        diagnostics = row ? JSON.parse(row.diagnostics) : [];
      }
      let lastChanged = "";
      try {
        lastChanged = statSync(join(m.root, "pages", page.id, f.src)).mtime.toISOString();
      } catch {
        /* the file is gone: the validator reports it */
      }
      return {
        frame: { id: f.id, title: f.title, kind: kindOf(f.src), src: f.src, x: f.x, y: f.y, w: f.w, h: f.h, section: f.section },
        render: { ...render, diagnostics },
        findings: blocked?.findings ?? [],
        lastChanged,
      } satisfies FrameDetail;
    },
  );

  const frameOf = (artifact: string, q: { ref?: string; page?: string }, frameId: string) => {
    const m = artifactOf(artifact);
    const page = m?.pages.find((p) => p.id === (q.page ?? m.art.pages[0]));
    const job = page && refOk(q.ref) ? plan().jobs.find((j) => j.artifact === m!.art.id && j.pageId === page.id && j.frame.id === frameId) : undefined;
    return { m, page, job, render: job && renderState(job.pageId, [job]).get(frameId) };
  };

  // Search: title, id and section from the manifest, rendered text from the FTS5 index; ranked title, id, section, text.
  app.get<{ Params: { artifact: string }; Querystring: { ref?: string; page?: string; q: string } }>(
    `${A}/search`,
    { schema: { params: params({ artifact: str() }), querystring: { type: "object", required: ["q"], properties: { ...query.properties, q: { type: "string", minLength: 1, maxLength: 100 } } } } },
    async (req, reply) => {
      const t0 = performance.now();
      const m = artifactOf(req.params.artifact);
      const page = m?.pages.find((p) => p.id === (req.query.page ?? m.art.pages[0]));
      if (!m || !page || !refOk(req.query.ref)) return sendError(reply, "ARTIFACT_NOT_FOUND", "No such artifact, page or ref.");
      const words = req.query.q.toLowerCase().split(/\s+/).filter(Boolean);
      const text = new Map<string, string>();
      if (words.length) {
        // Each word is a quoted prefix term, so the query language (AND, NEAR, column:) cannot be injected.
        const fts = words.map((w) => `"${w.replaceAll('"', '""')}"*`).join(" ");
        try {
          // FTS drives the loop and each hit finds its frame by renderKey; left to itself SQLite scans the page per hit.
          const rows = db
            .prepare(
              `SELECT s.frameId AS id, snippet(frame_text, 2, '', '', '…', 12) AS snip FROM frame_text CROSS JOIN snapshot_frames s INDEXED BY snapshot_frames_renderKey ON s.renderKey = frame_text.renderKey
               WHERE frame_text MATCH ? AND s.repoId = ? AND s.treeSha = ? AND s.pageId = ? ORDER BY rank`,
            )
            .all(fts, repoId, TREE, page.id) as { id: string; snip: string }[];
          for (const r of rows) if (!text.has(r.id)) text.set(r.id, r.snip);
        } catch {
          /* a query of punctuation only has no terms: no text matches */
        }
      }
      const secTitle = new Map((page.sections ?? []).map((s) => [s.id, s.title]));
      const textRank = new Map([...text.keys()].map((id, i) => [id, i]));
      const hits: (SearchHit & { rank: number })[] = [];
      page.frames.forEach((f, i) => {
        const has = (s: string) => words.every((w) => s.toLowerCase().includes(w));
        const sec = f.section ? `${secTitle.get(f.section) ?? ""} ${f.section}` : "";
        const field = !words.length ? undefined : has(f.title) ? "title" : has(f.id) ? "id" : has(sec) ? "section" : has(`${f.title} ${f.id} ${sec}`) ? "title" : text.has(f.id) ? "text" : undefined;
        if (!field) return;
        const rank = ({ title: 0, id: 1, section: 2, text: 3 } as const)[field] * 1e6 + (field === "text" ? textRank.get(f.id)! : i);
        hits.push({ id: f.id, title: f.title, section: f.section, w: f.w, h: f.h, field, ...(text.get(f.id) ? { snippet: text.get(f.id) } : {}), rank });
      });
      hits.sort((a, b) => a.rank - b.rank);
      reply.header("Server-Timing", `search;dur=${(performance.now() - t0).toFixed(1)}`);
      return { q: req.query.q, total: page.frames.length, frames: hits.map(({ rank: _, ...h }) => h) } satisfies SearchResponse;
    },
  );

  // The element tree of a frame's render: boxes, styles, text, links and source lines (the Inspect panel and Play read it).
  app.get<{ Params: { artifact: string; frameId: string }; Querystring: { ref?: string; page?: string } }>(
    `${A}/frames/:frameId/snapshot`,
    { schema: { params: params({ artifact: str(), frameId: str() }), querystring: query } },
    async (req, reply) => {
      const { render } = frameOf(req.params.artifact, req.query, req.params.frameId);
      const h = render?.snapshot && `sha256:${render.snapshot}`;
      if (!h || !cs.has(h)) return sendError(reply, "FRAME_NOT_FOUND", "This frame is not rendered yet.");
      return reply.header("Cache-Control", "private, max-age=31536000, immutable").type("application/json").send(cs.get(h).pipe(createGunzip()));
    },
  );

  // The links out of every rendered frame of a page (the arrow layer). Parsed once per snapshot, which never changes.
  // The cache holds the last LINK_CACHE snapshots read (least recently used goes first); a read in flight is shared, and a page's snapshots are read 16 at a time.
  // shortcut: reads every rendered snapshot of the page on the first call; fine for pages of tens of frames, index the links in SQLite if a page of thousands needs arrows.
  const LINK_CACHE = 2000;
  const linkCache = new Map<string, LinkRow[]>();
  const linkReads = new Map<string, Promise<LinkRow[]>>();
  const linksFor = (h: string, key: string, frameId: string, pageId: string): Promise<LinkRow[]> => {
    const hit = linkCache.get(key);
    if (hit) return linkCache.delete(key), linkCache.set(key, hit), Promise.resolve(hit);
    let p = linkReads.get(key);
    if (!p) {
      p = (async () => {
        const chunks: Buffer[] = [];
        for await (const c of cs.get(h).pipe(createGunzip())) chunks.push(c as Buffer);
        const rows = linksOf(frameId, pageId, (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Snapshot).links);
        linkCache.set(key, rows);
        if (linkCache.size > LINK_CACHE) linkCache.delete(linkCache.keys().next().value!);
        return rows;
      })().finally(() => linkReads.delete(key));
      linkReads.set(key, p);
    }
    return p;
  };
  app.get<{ Params: { artifact: string; page: string }; Querystring: { ref?: string } }>(
    `${A}/pages/:page/links`,
    { schema: { params: params({ artifact: str(), page: str() }), querystring: query } },
    async (req, reply) => {
      if (atCommit(req.query.ref)) return { links: [] }; // a commit has no stored snapshots: no arrows there
      const m = artifactOf(req.params.artifact);
      const page = m?.pages.find((p) => p.id === req.params.page);
      if (!m || !page) return sendError(reply, "PAGE_NOT_FOUND", "No such artifact or page.");
      const jobs = plan().jobs.filter((j) => j.artifact === m.art.id && j.pageId === page.id);
      const state = renderState(page.id, jobs);
      const reads: { h: string; id: string }[] = [];
      for (const j of jobs) {
        const snap = state.get(j.frame.id)?.snapshot;
        const h = snap && `sha256:${snap}`;
        if (h && cs.has(h)) reads.push({ h, id: j.frame.id }); // not rendered yet: its arrows appear when the render finishes
      }
      const links: LinkRow[] = [];
      for (let i = 0; i < reads.length; i += 16) {
        const rows = await Promise.all(reads.slice(i, i + 16).map(({ h, id }) => linksFor(h, `${h}/${page.id}/${id}`, id, page.id)));
        for (const r of rows) links.push(...r);
      }
      return { links };
    },
  );

  /** Starts an export of one page (the same for the local route and the hosted one, which calls it after its access check). `signal` aborts it when the client goes away. */
  const exportFile = async (artifact: string, pageId: string, format: string | undefined, viewer: string, signal?: AbortSignal): Promise<ExportResult> => {
    const m = artifactOf(artifact);
    const page = m?.pages.find((p) => p.id === pageId);
    if (!m || !page) return { error: ["PAGE_NOT_FOUND", "No such artifact or page."] };
    if (!format || !Object.hasOwn(FORMATS, format)) return { error: ["INVALID_ARGUMENT", "format must be pdf, zip or pptx."] };
    if (!page.frames.length) return { error: ["INVALID_ARGUMENT", "This page has no frames."] };
    try {
      const run = await runExport({ folder: m.root, artifact: m.art.id, page: page.id, format: format as Format, data: opts.data, frames: page.frames.length, viewer, db, maxRenders: opts.repo ? MAX_RENDERS : LOCAL_RENDERS, signal });
      return { run, format: format as Format, name: `${m.art.id}-${page.id}`.replace(/[^\w.-]/g, "_") };
    } catch (e) {
      if (e instanceof ExportAborted) return { aborted: true };
      if (e instanceof ExportBusy) return { error: ["RATE_LIMITED", e.message, "Try again in a moment."] };
      if (e instanceof ExportTooLarge) return { error: ["TOO_LARGE", e.message] };
      return { error: ["INTERNAL", `Export failed: ${e instanceof Error ? e.message : String(e)}`] };
    }
  };

  // Download one page as pdf, zip or pptx; the work runs in a child process (#84). A POST, so the Origin check above covers it and a link on another site cannot start one.
  app.post<{ Params: { artifact: string; page: string }; Querystring: { format?: string } }>(
    `${A}/pages/:page/export`,
    { schema: { params: params({ artifact: str(), page: str() }), querystring: { type: "object", properties: { format: str(10) } } } },
    async (req, reply) => {
      // Hosted: the signed-in user, set by the hosted app after its access check; local: the one person at this machine.
      let viewer = "local";
      try {
        const u = JSON.parse(String(req.headers["x-studio-user"])) as { githubId?: number };
        if (u.githubId !== undefined) viewer = `gh:${u.githubId}`;
      } catch {
        /* no header: local */
      }
      const ctl = new AbortController();
      reply.raw.on("close", () => !reply.raw.writableFinished && ctl.abort()); // the client went away: stop the export
      return sendExport(reply, await exportFile(req.params.artifact, req.params.page, req.query.format, viewer, ctl.signal));
    },
  );

  const MAX_SOURCE = 2 * 1024 * 1024;
  const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|pdf|zip|mp4|webm|mp3|wav)$/i;
  // A frame's source, or one local file its render used, as text (JSON): the viewer shows it escaped, never as markup.
  app.get<{ Params: { artifact: string; frameId: string }; Querystring: { ref?: string; page?: string; file?: string } }>(
    `${A}/frames/:frameId/source`,
    { schema: { params: params({ artifact: str(), frameId: str() }), querystring: { type: "object", properties: { ...query.properties, file: str(500) } } } },
    async (req, reply) => {
      const { m, page, job, render } = frameOf(req.params.artifact, req.query, req.params.frameId);
      if (!m || !page || !job) return sendError(reply, "FRAME_NOT_FOUND", "No such frame.");
      const main = `pages/${page.id}/${job.frame.src}`;
      const row = render?.key ? (db.prepare("SELECT deps FROM renders WHERE renderKey = ?").get(render.key) as { deps: string | null } | undefined) : undefined;
      const deps = row?.deps ? (JSON.parse(row.deps) as Dep[]).filter((d) => d.local && d.path !== main).map((d) => d.path) : [];
      const files = [main, ...new Set(deps)];
      const file = req.query.file ?? main;
      // Only the frame file and the files its render read can be asked for; a path is never taken from the request as is.
      const abs = files.includes(file) ? resolve(m.root, ...file.split("/")) : undefined;
      if (!abs || !existsSync(abs) || !realInside(m.root, abs)) return sendError(reply, "FRAME_NOT_FOUND", "No such file for this frame.");
      if (statSync(abs).size > MAX_SOURCE) return sendError(reply, "TOO_LARGE", "This file is over 2 MB and is not shown.");
      const buf = readFileSync(abs);
      const binary = BINARY.test(file) || buf.subarray(0, 8000).includes(0);
      return { path: file, blob: blobSha(buf), ref: TREE, binary, ...(binary ? {} : { text: buf.toString("utf8") }), files } satisfies SourceResponse;
    },
  );

  // Resized copies of the 2x PNG, made on request and kept in memory; the browser keeps each for a year anyway.
  const sized = new Map<string, Buffer>();
  const sizedDir = join(cs.dir, "sized"); // the same copies on disk, so a restart or a memory eviction does not resize again (gc drops them after a week)
  const resizeSlot = new Slots(2);
  let sizedFiles: number | undefined;
  let sizedBytes = 0;
  app.get<{ Params: { repoId: string; hash: string }; Querystring: { size?: keyof typeof SIZES; w?: number } }>(
    "/img/:repoId/:hash",
    {
      schema: {
        params: { type: "object", properties: { repoId: { type: "string", pattern: "^\\d{1,9}$" }, hash: { type: "string", pattern: "^[0-9a-f]{64}$" } } },
        querystring: { type: "object", properties: { size: { type: "string", enum: Object.keys(SIZES) }, w: { type: "integer", minimum: 16, maximum: 8192 } } },
      },
    },
    async (req, reply) => {
      const w = req.query.w;
      const col = SIZES[w ? "2x" : req.query.size ?? "2x"];
      const at = LEVELS.indexOf(col);
      const pick = (r: Partial<Record<(typeof LEVELS)[number], string | null>>) => {
        const c = LEVELS.slice(at).find((l) => r[l] && cs.has(r[l]!));
        return { h: c ? r[c]! : null };
      };
      const found = db.prepare("SELECT thumb, png025x, png05x, png1x, png FROM renders WHERE repoId = ? AND png = ? LIMIT 1").get(Number(req.params.repoId), `sha256:${req.params.hash}`) as Parameters<typeof pick>[0] | undefined;
      let row: { h: string | null } | undefined = found && pick(found);
      if (!row) {
        // An animation variant's image: it lives in the variants JSON of its render (1x and thumb only; the levels in between fall back to the 1x).
        const vs = db.prepare("SELECT variants AS v FROM renders WHERE repoId = ? AND variants LIKE ? LIMIT 1").get(Number(req.params.repoId), `%"sha256:${req.params.hash}"%`) as { v: string } | undefined;
        const e = vs && Object.values(JSON.parse(vs.v) as Variants).find((x) => x.png === `sha256:${req.params.hash}`);
        if (e) row = pick(e);
      }
      if (!row?.h || !cs.has(row.h)) return sendError(reply, "FRAME_NOT_FOUND", "This image is not rendered.");
      // "Last opened" for gc: at most once an hour per image, so a busy canvas does not write on every request.
      db.prepare("UPDATE renders SET openedAt = ? WHERE repoId = ? AND png = ? AND openedAt < ?").run(now(), Number(req.params.repoId), `sha256:${req.params.hash}`, now() - 3600);
      // A variant image has no png column to match, so its render is touched through the variants JSON; the scan runs at most once an hour per image.
      const vk = `${req.params.repoId}:${req.params.hash}`;
      if (variantSeen.get(vk) === undefined || variantSeen.get(vk)! < now() - 3600) {
        variantSeen.set(vk, now());
        if (variantSeen.size > 5000) variantSeen.clear();
        db.prepare("UPDATE renders SET openedAt = ? WHERE repoId = ? AND variants LIKE ? AND openedAt < ?").run(now(), Number(req.params.repoId), `%"sha256:${req.params.hash}"%`, now() - 3600);
      }
      let hit: Buffer | undefined;
      if (w) {
        const key = `${row.h}:${w}`;
        hit = sized.get(key);
        if (hit) sized.delete(key); // re-inserted below: the Map's order is the LRU order
        else {
          const file = join(sizedDir, `${row.h.slice(7)}-${w}.png`);
          if (existsSync(file)) hit = readFileSync(file);
          else {
            const { default: sharp } = await import("sharp"); // loaded on the first resize, not at startup (#74)
            const img = sharp(cs.path(row.h), { limitInputPixels: false });
            // Asked wider than the 2x: the 2x as it is.
            if (w < ((await img.metadata()).width ?? 0)) {
              await resizeSlot.acquire(); // at most 2 resizes at once, so plain image reads never wait behind them on the thread pool
              try {
                hit = await img.resize({ width: w, kernel: "lanczos3" }).png().toBuffer();
              } finally {
                resizeSlot.release();
              }
              mkdirSync(sizedDir, { recursive: true });
              sizedFiles ??= readdirSync(sizedDir).length;
              if (sizedFiles < 5000) { // shortcut: a count, not bytes; gc sweeps the folder weekly
                writeFileSync(`${file}.tmp`, hit); // renamed into place, so a crash never leaves a truncated PNG that is served as cached
                renameSync(`${file}.tmp`, file);
                sizedFiles++;
              }
            }
          }
          if (hit) {
            sizedBytes += hit.length;
            for (const [k, b] of sized) {
              if (sizedBytes <= 128 * 2 ** 20) break;
              sized.delete(k);
              sizedBytes -= b.length;
            }
          }
        }
        if (hit) sized.set(key, hit);
      }
      return reply.header("Cache-Control", "private, max-age=31536000, immutable").type("image/png").send(hit ?? cs.get(row.h));
    },
  );

  app.post<{ Params: { artifact: string }; Body: { page?: string; frames?: string[]; priority?: "viewport" | "all" } | null }>(
    `${A}/render`,
    {
      schema: {
        params: params({ artifact: str() }),
        body: { type: ["object", "null"], properties: { page: str(), frames: { type: "array", maxItems: 10000, items: str() }, priority: { type: "string", enum: ["viewport", "all"] } } },
      },
    },
    async (req, reply) => {
      const body = req.body ?? {};
      if (!artifactOf(req.params.artifact)?.valid) return sendError(reply, "ARTIFACT_NOT_FOUND", "No such artifact.");
      // Asking for everything is the moment to read the folder again.
      if (!body.frames) {
        await replan(artifactOf(req.params.artifact)!.root);
        for (const abs of seen.keys()) if (!existsSync(abs)) seen.delete(abs);
      }
      const want = body.frames ? new Set(body.frames) : undefined;
      const r = queueFrames((j) => j.artifact === req.params.artifact && (!body.page || j.pageId === body.page) && (!want || want.has(j.frame.id)), body.priority === "viewport" || want ? 0 : 3);
      return reply.code(202).send(r);
    },
  );

  const variantSeen = new Map<string, number>();
  const LIVE_CSP_BASE = "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; media-src 'self' data:;";
  const LIVE_CSP = `${LIVE_CSP_BASE} ${CSP}`;
  // Live view of an animated frame: the artifact's own files with the render's CSP (no scripts), shown by the viewer in a sandbox="" iframe.
  // Paths are confined to the artifact root like the renderer's file server; shortcut: absolute-path asset URLs in a frame do not resolve here.
  app.get<{ Params: { artifact: string; "*": string } }>("/local/a/:artifact/live/*", async (req, reply) => {
    const root = artifactOf(req.params.artifact)?.root;
    if (!root) return sendError(reply, "NOT_FOUND", "No such canvas.");
    let rel: string;
    try {
      rel = decodeURIComponent(req.params["*"]);
    } catch {
      return sendError(reply, "NOT_FOUND", "No such file.");
    }
    const d = rel.includes("\0") ? { status: "blocked" as const, body: undefined } : readDep(root, rel);
    if (!d.body) return sendError(reply, "NOT_FOUND", "No such file in this canvas.");
    const type = TYPES[extname(rel).toLowerCase()] ?? "application/octet-stream";
    // A meta refresh would navigate the iframe away (CSP does not govern navigation), so it is cut from pages here.
    const body = type.startsWith("text/html") ? Buffer.from(d.body.toString("utf8").replace(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, (m) => (/http-equiv\s*=\s*["']?\s*refresh/i.test(m) ? "" : m))) : d.body;
    return reply
      .headers({ "content-security-policy": LIVE_CSP, "cache-control": "no-store", "x-content-type-options": "nosniff", vary: "Sec-Fetch-Dest", ...(/^\.(woff2?|ttf|otf)$/i.test(extname(rel)) && req.headers["sec-fetch-dest"] === "font" ? { "access-control-allow-origin": "*" } : {}) })
      .type(type)
      .send(body);
  });

  // Script frames (#92) are served from a second loopback port: another origin than the viewer, so a frame cannot reach the app's cookies or /api even if the sandbox were lifted.
  // The path starts with a token that only /api/local tells the viewer, one per artifact (HMAC of its id), so a page on another site, or a frame of artifact A, cannot read the files of artifact B.
  // Hosted mode does not start it: script frames are not run there, they show their PNG (shortcut: hosted frames.<host> is a later phase).
  // The sandbox does not stop a frame navigating itself (location = ...): "no network" means fetch, XHR and WebSocket (connect-src), not navigation.
  const framesSecret = randomBytes(32);
  const framesToken = (artifact: string) => createHmac("sha256", framesSecret).update(artifact).digest("hex").slice(0, 32);
  let framesServer: { close: () => Promise<unknown> } | undefined;
  app.addHook("onClose", async () => { await framesServer?.close(); }); // registered now: a hook cannot be added once the app listens
  const startFrames = async () => {
    const fs = Fastify({ logger: false });
    const port = () => (fs.server.address() as { port: number }).port;
    fs.addHook("onRequest", async (req, reply) => {
      if (!new RegExp(`^(127\\.0\\.0\\.1|localhost|\\[::1\\]):${port()}$`, "i").test(req.headers.host ?? "")) return reply.code(400).send("Bad host");
    });
    fs.get<{ Params: { token: string; artifact: string; "*": string } }>("/:token/:artifact/*", async (req, reply) => {
      const root = req.params.token === framesToken(req.params.artifact) ? artifactOf(req.params.artifact)?.root : undefined;
      if (!root) return reply.code(404).send("Not found");
      let rel: string;
      try {
        rel = decodeURIComponent(req.params["*"]);
      } catch {
        return reply.code(404).send("Not found");
      }
      const d = rel.includes("\0") ? { body: undefined } : readDep(root, rel);
      if (!d.body) return reply.code(404).send("Not found");
      const type = SCRIPT_TYPES[extname(rel).toLowerCase()] ?? "application/octet-stream";
      const abs = resolve(root, ...rel.split("/"));
      const job = plan().jobs.find((j) => j.artifact === req.params.artifact && j.frame.scripts && resolve(j.root, "pages", j.pageId, j.frame.src) === abs);
      const csp = job ? `${LIVE_CSP_BASE} ${scriptCsp(job.frame)}; sandbox allow-scripts` : `${LIVE_CSP_BASE} ${CSP}`;
      // A sandboxed frame's module scripts and fonts ask with Origin: null (an opaque origin), so only that origin is answered; a page on another site gets no CORS header.
      return reply
        .headers({ "content-security-policy": csp, "cache-control": "no-store", "x-content-type-options": "nosniff", vary: "Origin", ...(req.headers.origin === "null" ? { "access-control-allow-origin": "null" } : {}) })
        .type(type)
        .send(d.body);
    });
    try {
      await fs.listen({ host: "127.0.0.1", port: opts.framesPort ?? 0 });
    } catch (e) {
      await fs.close().catch(() => {});
      throw e;
    }
    framesServer = fs;
    return { framesPort: port() };
  };
  let frames: ReturnType<typeof startFrames> | undefined;
  /** Started on the first request that has a script frame to show; a failed start is not kept, so the next request tries again, and /api/local answers without frames info meanwhile. */
  const framesOrigin = async (): Promise<{ framesPort?: number; framesTokens?: Record<string, string> }> => {
    const ids = new Set(plan().jobs.filter((j) => j.frame.scripts && j.artifact).map((j) => j.artifact!));
    if (opts.repo || !ids.size) return {};
    try {
      return { ...(await (frames ??= startFrames())), framesTokens: Object.fromEntries([...ids].map((id) => [id, framesToken(id)])) };
    } catch (e) {
      frames = undefined;
      log({ level: "warn", message: "frames origin did not start", error: (e as Error).message.slice(0, 200) });
      return {};
    }
  };

  // Permanent links (the IA frame's routes with /local for /p/:owner/:repo) open the viewer, which keeps its state in the query.
  // …/c/:sha opens the canvas as it was at that commit (a short sha of 7+ characters is made whole here); …/compare/:a...:b opens the compare screen.
  app.get<{ Params: { artifact: string; "*": string }; Querystring: { page?: string } }>("/local/a/:artifact/*", async (req, reply) => {
    const m = /^(?:c\/([0-9a-f]{7,40})|compare\/([0-9a-f]{40}|none)\.\.\.([0-9a-f]{40}))(?:\/f\/([^/]{1,200}))?$/.exec(req.params["*"]);
    if (!m) return sendError(reply, "NOT_FOUND", "No such link.");
    let [, sha, a, b, frame] = m;
    if (sha && sha.length < 40) {
      const c = await cmp.root(req.params.artifact).then((g) => resolveCommit(g, sha!), () => undefined);
      if (!c) return sendError(reply, "NOT_FOUND", `No commit starts with ${sha}. Use the full commit id from the link Studio gave.`);
      sha = c.sha;
    }
    const q = new URLSearchParams({ artifact: req.params.artifact, ...(req.query.page ? { page: req.query.page } : {}), ...(sha ? { commit: sha } : { compare: "1", ...(a ? { a } : {}), b: b! }), ...(frame ? { [sha ? "sel" : "frame"]: frame } : {}) });
    return reply.redirect(`/?${q}`);
  });

  // Liveness for a monitor and the storage state the viewer's notice reads.
  app.get("/healthz", async () => {
    const q = (state: string) => (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = ? AND key NOT LIKE 'export:%'").get(state) as { n: number }).n;
    const used = disk();
    return { ok: true, queue: { queued: q("queued"), running: q("running") }, engine: ENGINE_VERSION, disk: { used, state: diskState(used) }, ...(planner.errors().length ? { planErrors: planner.errors() } : {}), loop: { p50: ms(loopDelay.percentile(50)), p99: ms(loopDelay.percentile(99)), max: ms(loopDelay.max) } } satisfies Health;
  });

  // Local mode keeps its own store tidy like the hosted one: weekly, and hourly from 80% full (hosted runs this from its own timer, over every repo's folder).
  const gcStamp = join(opts.data, "gc.stamp");
  let gcBusy = false;
  const gcTick = () => {
    if (gcBusy) return;
    const used = disk();
    if (used >= 0.8) log({ level: "warn", message: "disk is over 80% full", used: Math.round(used * 100) });
    let last = 0;
    try {
      last = statSync(gcStamp).mtimeMs;
    } catch {
      /* never run */
    }
    if (Date.now() - last <= (used >= 0.8 ? 3600_000 : 7 * 86400_000)) return;
    gcBusy = true;
    writeFileSync(gcStamp, ""); // stamped first: a gc that throws is not retried every minute
    void gc(db, cs, Date.now(), disk)
      .then((r) => log({ gc: used >= 0.8 ? "disk" : "weekly", files: r.files, bytes: r.bytes }))
      .catch((e: unknown) => log({ level: "warn", message: "gc failed", error: String(e) }))
      .finally(() => (gcBusy = false));
  };
  let closed = false;
  app.addHook("onClose", async () => { closed = true; });
  const gc0 = !opts.repo && opts.worker !== false;
  const gcTimer = gc0 ? setInterval(gcTick, 60_000).unref() : undefined;
  // The first run waits for the startup plan: its store walk must not compete with the first requests (#74).
  if (gc0) void planner.ready().then(() => { if (!closed) gcTick(); });

  // The viewer does not know the folder name it was served from.
  // The apps of every canvas (the same rows as the list_apps tool); their own origins use this server's port.
  if (!opts.repo) app.get<{ Querystring: { canvas?: string } }>("/api/apps", async (req) => {
    const list = await listApps(plan().manifests.map((m) => ({ id: m.art.id, root: m.root })), /:(\d+)$/.exec(req.headers.host ?? "")?.[1]);
    return { apps: req.query.canvas ? list.filter((a) => a.canvas === req.query.canvas) : list };
  });
  app.get("/api/local", async () => ({ owner, repo, repoId, dir, hub: isHub, ...(await framesOrigin()) }));

  app.get(`${R}/events`, { schema: { params: params() } }, (req, reply) => {
    const stop = evlog.attach(reply, req.headers["last-event-id"] as string | undefined, toWire({ type: "progress", done, total }, TREE, failed));
    const end = () => {
      stop();
      streams.delete(end);
    };
    streams.add(end);
    req.raw.on("close", end);
  });

  const ctx: Ctx = {
    app, db, cs, repoId, dir, hosted: !!opts.repo, checkouts: join(opts.data, "checkouts"), A, params, str, artifactOf,
    replan,
    watching,
    plan,
    engine: () => backend.engineId(),
    worktree: (pageId, jobs) => renderState(pageId, jobs),
    diskFull: () => disk() >= 0.95,
    rendering: (root) => [...waiting].some((k) => { const j = byKey.get(k); return !!j?.artifact && artifactOf(j.artifact)?.root === root; }),
    queue: (j, priority, tree) => enqueueJob(j, priority, tree),
  };
  stopReviews = registerReviews(ctx, (cmp = registerCompare(ctx)), emit, opts.worker !== false);
  const canvases = registerCanvases(ctx, opts.run, isHub, opts.data);
  if (isHub) events.on("e", (e: ServerEvent) => e.type === "commit" && e.root && canvases.pushSoon(e.root));
  const stopReviewsOnly = stopReviews;
  stopReviews = () => (stopReviewsOnly(), canvases.close());

  if (opts.webDir && existsSync(opts.webDir)) await app.register(fastifyStatic, { root: resolve(opts.webDir), wildcard: false });

  // Background priority: anything on screen (priority 0) still goes first.
  // 100 frames at a time, yielding in between: reading and hashing every frame of the hub at once held the event loop for ~0.8 s.
  const prerender = async () => {
    if (!opts.prerender || opts.worker === false) return;
    for (const [pageId, jobs] of Map.groupBy(plan().jobs, (j) => j.pageId)) {
      for (let i = 0; i < jobs.length; i += 100) { // a page of a thousand frames is still many small steps
        if (closed) return;
        queuePage(pageId, jobs.slice(i, i + 100), 3);
        worker.wake();
        await new Promise((r) => setImmediate(r));
      }
    }
    emit({ type: "progress", done, total });
  };
  if (opts.background) void planner.ready().then(() => { if (!closed) (emit({ type: "reset" }), void prerender()); });
  else await prerender();
  return { app, exportFile, close: () => app.close(), appData, db, cs, plan, replan: async (artifactId) => {
    // The author just wrote files and asks at once, before the watcher's 150 ms: a one-repository folder is planned again (one canvas); in a hub only the canvas asked for, or new folders.
    const root = artifactId === undefined ? undefined : planner.planOf(artifactId).manifests.find((m) => m.art.id === artifactId)?.root;
    if (isHub && root) planner.invalidate(root);
    else planner.invalidateAll(); // no id, or one not known (a manifest just rewritten): look at every canvas
    await planner.ready(artifactId);
    return planner.plan();
  }, ready: () => planner.ready(), planner, subscribe: (fn) => (events.on("e", fn), () => events.off("e", fn)) };
}
