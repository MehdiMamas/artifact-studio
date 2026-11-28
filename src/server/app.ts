// Local-mode HTTP server: one Fastify app for the JSON API, images, render events and the built viewer.
// Local mode has no sign-in: owner is "local", the repository is the folder name, the only ref is WORKTREE.
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { openDb } from "../core/db/db.ts";
import { enqueue, startWorker } from "../core/db/jobs.ts";
import { renderCached } from "../core/render/cache.ts";
import { planRender } from "../core/render/jobs.ts";
import type { Plan } from "../core/render/jobs.ts";
import { blobSha, Renderer } from "../core/render/render.ts";
import type { FrameJob, RenderResult } from "../core/render/render.ts";
import { ContentStore } from "../core/store/store.ts";
import type { ArtifactRow, FrameDetail, FrameRow, RenderInfo, ServerEvent, SnapshotResponse } from "./types.ts";

export interface ServeOptions {
  /** Folder that holds the artifact(s). */
  dir: string;
  /** Data folder: studio.db and store/. */
  data: string;
  /** Web app build; without it only the API answers. */
  webDir?: string;
  renderer?: Renderer;
}

export const REPO_ID = 1;
export const TREE = "WORKTREE";
const SIZES = { thumb: "thumb", "1x": "png1x", "2x": "png" } as const;
const strip = (h: string | null | undefined) => h?.replace(/^sha256:/, "");
const kindOf = (src: string) => src.slice(src.lastIndexOf(".") + 1);
const str = (maxLength = 200) => ({ type: "string", maxLength });
const params = (extra: object = {}) => ({ type: "object", properties: { owner: str(), repo: str(), ...extra } });
const query = { type: "object", properties: { ref: str(100), page: str() } };

interface Row {
  frameId: string;
  srcBlob: string;
  state: string | null;
  png: string | null;
  snapshot: string | null;
  rstate: string | null;
}

export async function buildApp(opts: ServeOptions): Promise<{ app: FastifyInstance; close: () => Promise<void> }> {
  const dir = resolve(opts.dir);
  const repo = basename(dir);
  const db = openDb(join(opts.data, "studio.db"));
  const cs = new ContentStore(join(opts.data, "store"));
  db.prepare("INSERT OR IGNORE INTO repos (id, owner, name, defaultBranch, private, state) VALUES (?, 'local', ?, ?, 1, 'ready')").run(REPO_ID, repo, TREE);
  const renderer = opts.renderer ?? new Renderer();
  const events = new EventEmitter().setMaxListeners(0);
  const emit = (e: ServerEvent) => events.emit("e", e);

  // shortcut: the folder is read at start and again on each "render all" request, so edits made while the server runs show after the next one or a restart; add a file watcher if that is too slow to notice.
  let plan: Plan = planRender(dir);
  const byKey = new Map<string, FrameJob>();
  const waiting = new Set<string>();
  let done = 0;
  let total = 0;

  const srcBlobOf = (j: FrameJob) => {
    try {
      return blobSha(readFileSync(join(j.root, "pages", j.pageId, j.frame.src)));
    } catch {
      return "";
    }
  };
  // The source blob is in the key: an edited frame is a new job, a finished one is never run twice.
  const keyOf = (j: FrameJob) => `render:${j.artifact}/${j.pageId}/${j.frame.id}:${srcBlobOf(j)}`;
  const info = (r: RenderResult): RenderInfo => ({ status: r.status, png: strip(r.png), snapshot: strip(r.snapshot) });

  const worker = startWorker(
    db,
    {
      render: async (job) => {
        const fj = byKey.get(job.key);
        if (!fj) throw new Error("this frame is no longer in the folder");
        const res = await renderCached(db, cs, renderer, fj, { repoId: REPO_ID, treeSha: TREE });
        waiting.delete(job.key);
        done++;
        emit({ type: "frame", artifact: fj.artifact ?? "", page: fj.pageId, frameId: fj.frame.id, render: info(res) });
        emit({ type: "progress", done, total });
        if (done >= total) done = total = 0;
      },
    },
    { slots: 2 },
  );

  /** What each frame of a page shows now: a render counts only while the source file still has the blob it was rendered from. */
  function renderState(pageId: string, jobs: FrameJob[]): Map<string, RenderInfo> {
    const rows = db
      .prepare(
        `SELECT s.frameId, s.srcBlob, s.state, r.png, r.snapshot, r.state AS rstate FROM snapshot_frames s LEFT JOIN renders r ON r.renderKey = s.renderKey
         WHERE s.repoId = ? AND s.treeSha = ? AND s.pageId = ?`,
      )
      .all(REPO_ID, TREE, pageId) as unknown as Row[];
    const rowOf = new Map(rows.map((r) => [r.frameId, r]));
    const out = new Map<string, RenderInfo>();
    for (const j of jobs) {
      const r = rowOf.get(j.frame.id);
      const same = r !== undefined && r.srcBlob === srcBlobOf(j);
      if (same && r.rstate === "ok") out.set(j.frame.id, { status: "ok", png: strip(r.png), snapshot: strip(r.snapshot) });
      else out.set(j.frame.id, { status: same && r.state === "failed" ? "failed" : "queued" });
    }
    return out;
  }

  const app = Fastify({ logger: false, bodyLimit: 1_000_000 });
  const streams = new Set<() => void>();
  app.addHook("onClose", async () => {
    for (const end of [...streams]) end();
    await worker.stop();
    if (!opts.renderer) await renderer.close();
    db.close();
  });
  // A page on another site must not reach this server by pointing its own name at 127.0.0.1: only loopback names are served.
  app.addHook("onRequest", async (req, reply) => {
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? "")) return reply.code(403).send({ error: "forbidden", message: "Open this server at http://127.0.0.1." });
  });
  app.addHook("onSend", async (_req, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
  });
  app.addHook("preHandler", async (req, reply) => {
    const p = req.params as { owner?: string; repo?: string };
    if (p.owner !== undefined && (p.owner !== "local" || p.repo !== repo)) return reply.code(404).send(gone("No such repository."));
  });
  const gone = (message: string) => ({ error: "not_found", message });
  const refOk = (ref?: string) => ref === undefined || ref === TREE;
  const artifactOf = (id: string) => plan.manifests.find((m) => m.art.id === id);
  const R = "/api/repos/:owner/:repo";
  const A = `${R}/artifacts/:artifact`;

  app.get(`${R}/artifacts`, { schema: { params: params() } }, async (): Promise<{ sha: string; artifacts: ArtifactRow[] }> => ({
    sha: TREE,
    artifacts: plan.manifests.map((m) => ({
      id: m.art.id,
      root: basename(m.root),
      title: m.art.title,
      pages: m.pages.map((p) => ({ id: p.id, title: p.title })),
      frameCount: m.pages.reduce((n, p) => n + (p.frames?.length ?? 0), 0),
      valid: m.valid,
    })),
  }));

  app.get<{ Params: { artifact: string }; Querystring: { ref?: string; page?: string } }>(
    `${A}/snapshot`,
    { schema: { params: params({ artifact: str() }), querystring: query } },
    async (req, reply) => {
      const m = artifactOf(req.params.artifact);
      if (!m || !refOk(req.query.ref)) return reply.code(404).send(gone("No such artifact or ref."));
      if (!m.valid) return reply.code(422).send({ error: "invalid_artifact", message: "The manifest is invalid.", findings: plan.findings.filter((f) => f.severity === "error") });
      const page = m.pages.find((p) => p.id === (req.query.page ?? m.art.pages[0]));
      if (!page) return reply.code(404).send(gone("No such page."));
      const jobs = plan.jobs.filter((j) => j.artifact === m.art.id && j.pageId === page.id);
      const state = renderState(page.id, jobs);
      const stopped = new Set(plan.blocked.filter((b) => b.artifact === m.art.id && b.page === page.id).map((b) => b.frameId));
      const frames: FrameRow[] = page.frames.map((f) => ({
        id: f.id, title: f.title, kind: kindOf(f.src), src: f.src, x: f.x, y: f.y, w: f.w, h: f.h, section: f.section,
        render: stopped.has(f.id) ? { status: "failed" } : (state.get(f.id) ?? { status: "queued" }),
      }));
      return {
        repo: { id: REPO_ID, fullName: `local/${repo}` },
        artifact: { id: m.art.id, root: basename(m.root), title: m.art.title, pages: m.art.pages },
        commit: { sha: TREE, short: TREE, date: new Date().toISOString(), message: "Working tree" },
        page: { id: page.id, title: page.title, sections: page.sections ?? [] },
        frames,
        findings: [],
      } satisfies SnapshotResponse;
    },
  );

  app.get<{ Params: { artifact: string; frameId: string }; Querystring: { ref?: string; page?: string } }>(
    `${A}/frames/:frameId`,
    { schema: { params: params({ artifact: str(), frameId: str() }), querystring: query } },
    async (req, reply) => {
      const m = artifactOf(req.params.artifact);
      const page = m?.pages.find((p) => p.id === (req.query.page ?? m.art.pages[0]));
      const f = page?.frames.find((x) => x.id === req.params.frameId);
      if (!m || !page || !f || !refOk(req.query.ref)) return reply.code(404).send(gone("No such frame."));
      const job = plan.jobs.find((j) => j.artifact === m.art.id && j.pageId === page.id && j.frame.id === f.id);
      const blocked = plan.blocked.find((b) => b.artifact === m.art.id && b.page === page.id && b.frameId === f.id);
      const render: RenderInfo = (job && renderState(page.id, [job]).get(f.id)) || { status: "failed" };
      let diagnostics: FrameDetail["render"]["diagnostics"] = [];
      if (render.png) {
        const row = db.prepare("SELECT diagnostics FROM renders WHERE repoId = ? AND png = ?").get(REPO_ID, `sha256:${render.png}`) as { diagnostics: string } | undefined;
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

  app.get<{ Params: { repoId: string; hash: string }; Querystring: { size?: keyof typeof SIZES } }>(
    "/img/:repoId/:hash",
    {
      schema: {
        params: { type: "object", properties: { repoId: { type: "string", pattern: "^\\d{1,9}$" }, hash: { type: "string", pattern: "^[0-9a-f]{64}$" } } },
        querystring: { type: "object", properties: { size: { type: "string", enum: Object.keys(SIZES) } } },
      },
    },
    async (req, reply) => {
      const col = SIZES[req.query.size ?? "2x"];
      const row = db.prepare(`SELECT ${col} AS h FROM renders WHERE repoId = ? AND png = ? LIMIT 1`).get(Number(req.params.repoId), `sha256:${req.params.hash}`) as { h: string | null } | undefined;
      if (!row?.h || !cs.has(row.h)) return reply.code(404).send(gone("This image is not rendered."));
      return reply.header("Cache-Control", "private, max-age=31536000, immutable").type("image/png").send(cs.get(row.h));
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
      if (!artifactOf(req.params.artifact)?.valid) return reply.code(404).send(gone("No such artifact."));
      // Asking for everything is the moment to read the folder again.
      if (!body.frames) plan = planRender(dir);
      const want = body.frames ? new Set(body.frames) : undefined;
      const priority = body.priority === "viewport" || want ? 0 : 3;
      let queued = 0;
      let cached = 0;
      for (const [pageId, jobs] of Map.groupBy(plan.jobs.filter((j) => j.artifact === req.params.artifact && (!body.page || j.pageId === body.page)), (j) => j.pageId)) {
        const state = renderState(pageId, jobs);
        for (const j of jobs) {
          if (want && !want.has(j.frame.id)) continue;
          if (state.get(j.frame.id)?.status !== "queued") {
            cached++; // rendered, or failed for this exact source: a failure repeats until the file changes
            continue;
          }
          const key = keyOf(j);
          byKey.set(key, j);
          // A frame that is already waiting only moves up; it is not counted twice.
          if (!waiting.has(key)) {
            waiting.add(key);
            total++;
            queued++;
          }
          enqueue(db, { kind: "render", key, repoId: REPO_ID, priority });
        }
      }
      worker.wake();
      emit({ type: "progress", done, total });
      return reply.code(202).send({ queued, cached });
    },
  );

  // The viewer does not know the folder name it was served from.
  app.get("/api/local", async () => ({ owner: "local", repo, repoId: REPO_ID }));

  app.get(`${R}/events`, { schema: { params: params() } }, (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
    const send = (e: ServerEvent) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    send({ type: "progress", done, total });
    events.on("e", send);
    const beat = setInterval(() => res.write(": keep-alive\n\n"), 25_000);
    const end = () => {
      clearInterval(beat);
      events.off("e", send);
      streams.delete(end);
      res.end();
    };
    streams.add(end);
    req.raw.on("close", end);
  });

  if (opts.webDir && existsSync(opts.webDir)) await app.register(fastifyStatic, { root: resolve(opts.webDir), wildcard: false });

  return { app, close: () => app.close() };
}
