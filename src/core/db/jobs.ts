// Job queue in the jobs table (Performance frame): queued -> running -> done, back to queued with backoff on a retry, failed when attempts are used up.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { now, tx } from "./db.ts";

export type JobKind = "clone" | "fetch" | "index" | "render" | "compare" | "gc";
/** 0 viewport, 1 changed frames of a branch head, 2 rest of an opened commit, 3 background. */
export type Priority = 0 | 1 | 2 | 3;

export interface Job {
  id: number;
  kind: JobKind;
  key: string;
  repoId: number | null;
  priority: number;
  state: "queued" | "running" | "done" | "failed";
  attempts: number;
  runAfter: number;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
  error: string | null;
}

export const MAX_ATTEMPTS = 3;
export const MAX_RENDERS = 2;
export const KEEP_FINISHED_S = 7 * 24 * 3600;

/**
 * Adds a job, or joins the one with the same key: a queued, running or done job is kept (a waiting one moves up to the higher priority),
 * a failed one is queued again with fresh attempts. Returns the job's row.
 */
export function enqueue(db: DatabaseSync, j: { kind: JobKind; key: string; repoId?: number | null; priority: Priority }): Job {
  const t = now();
  db.prepare(
    `INSERT INTO jobs (kind, key, repoId, priority, state, attempts, runAfter, createdAt) VALUES (?, ?, ?, ?, 'queued', 0, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       priority = MIN(priority, excluded.priority),
       state = CASE WHEN state = 'failed' THEN 'queued' ELSE state END,
       attempts = CASE WHEN state = 'failed' THEN 0 ELSE attempts END,
       runAfter = CASE WHEN state = 'failed' THEN excluded.runAfter ELSE runAfter END,
       endedAt = CASE WHEN state = 'failed' THEN NULL ELSE endedAt END,
       error = CASE WHEN state = 'failed' THEN NULL ELSE error END`,
  ).run(j.kind, j.key, j.repoId ?? null, j.priority, t, t);
  return db.prepare("SELECT * FROM jobs WHERE key = ?").get(j.key) as unknown as Job;
}

/**
 * Takes the next job in one transaction: lowest priority number, oldest first; at most `maxRenders` (default MAX_RENDERS) render jobs at once,
 * and a repository that already has a running job waits while another repository's job is ready.
 */
export function claim(db: DatabaseSync, t = now(), maxRenders = MAX_RENDERS): Job | undefined {
  return tx(db, () => {
    const renders = (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = 'running' AND kind = 'render'").get() as { n: number }).n;
    const job = db
      .prepare(
        `SELECT * FROM jobs j WHERE state = 'queued' AND runAfter <= ? AND (kind != 'render' OR ? < ?)
         ORDER BY (repoId IS NOT NULL AND EXISTS (SELECT 1 FROM jobs r WHERE r.state = 'running' AND r.repoId = j.repoId)), priority, createdAt, id
         LIMIT 1`,
      )
      .get(t, renders, maxRenders) as unknown as Job | undefined;
    if (!job) return undefined;
    db.prepare("UPDATE jobs SET state = 'running', attempts = attempts + 1, startedAt = ? WHERE id = ?").run(t, job.id);
    return { ...job, state: "running", attempts: job.attempts + 1, startedAt: t };
  });
}

/**
 * An export takes one of the render slots (a running 'render' row whose key starts with `export:`), so renders and exports share the cap
 * and claim() counts it. Undefined when every slot is taken. Release it with releaseExport.
 */
export function acquireExport(db: DatabaseSync, maxRenders = MAX_RENDERS): number | undefined {
  return tx(db, () => {
    const n = (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = 'running' AND kind = 'render'").get() as { n: number }).n;
    if (n >= maxRenders) return undefined;
    const t = now();
    return Number(db.prepare("INSERT INTO jobs (kind, key, priority, state, attempts, runAfter, createdAt, startedAt) VALUES ('render', ?, 0, 'running', 1, ?, ?, ?)").run(`export:${randomUUID()}`, t, t, t).lastInsertRowid);
  });
}

export function releaseExport(db: DatabaseSync, id: number): void {
  db.prepare("DELETE FROM jobs WHERE id = ? AND key LIKE 'export:%'").run(id);
}

export function finish(db: DatabaseSync, id: number): void {
  db.prepare("UPDATE jobs SET state = 'done', endedAt = ?, error = NULL WHERE id = ? AND state = 'running'").run(now(), id);
}

/** A failed run: back to the queue after a backoff, or failed for good once MAX_ATTEMPTS runs have failed. */
export function fail(db: DatabaseSync, id: number, error: string): void {
  const t = now();
  db.prepare(
    `UPDATE jobs SET error = ?,
       state = CASE WHEN attempts < ? THEN 'queued' ELSE 'failed' END,
       runAfter = CASE WHEN attempts < ? THEN ? + (5 << attempts) ELSE runAfter END, -- 10 s, 20 s backoff
       endedAt = CASE WHEN attempts < ? THEN NULL ELSE ? END
     WHERE id = ? AND state = 'running'`,
  ).run(error.slice(0, 2000), MAX_ATTEMPTS, MAX_ATTEMPTS, t, MAX_ATTEMPTS, t, id);
}

/** At start-up: rows left running by a process that died go back to the queue. The cut-short run still counts, so a job that kills the process every time ends failed. */
export function recover(db: DatabaseSync): number {
  db.prepare("DELETE FROM jobs WHERE key LIKE 'export:%'").run(); // an export slot held by a process that died
  return Number(db.prepare("UPDATE jobs SET state = CASE WHEN attempts < ? THEN 'queued' ELSE 'failed' END, endedAt = CASE WHEN attempts < ? THEN NULL ELSE ? END, error = CASE WHEN attempts < ? THEN error ELSE 'the process stopped during every attempt' END, startedAt = NULL WHERE state = 'running'").run(MAX_ATTEMPTS, MAX_ATTEMPTS, now(), MAX_ATTEMPTS).changes);
}

/** Deletes done and failed rows that ended over 7 days ago. */
export function prune(db: DatabaseSync, t = now()): number {
  return Number(db.prepare("DELETE FROM jobs WHERE state IN ('done', 'failed') AND endedAt < ?").run(t - KEEP_FINISHED_S).changes);
}

export type Handlers = Partial<Record<JobKind, (job: Job) => Promise<void>>>;

/**
 * One worker loop: recovers and prunes at start, then runs jobs with up to `slots` at once (render jobs are capped by claim()).
 * Stop it with the returned function; it resolves once running jobs end.
 */
export function startWorker(db: DatabaseSync, handlers: Handlers, opts: { slots?: number; maxRenders?: number; idleMs?: number; onJob?: (job: Job, ms: number, error?: string) => void } = {}): { stop: () => Promise<void>; wake: () => void } {
  const slots = opts.slots ?? 4;
  const idleMs = opts.idleMs ?? 500;
  recover(db);
  prune(db);
  let stopped = false;
  const running = new Set<Promise<void>>();
  let timer: NodeJS.Timeout | undefined;
  let wakeUp: (() => void) | undefined;

  const run = async (job: Job) => {
    const h = handlers[job.kind];
    let error: string | undefined;
    const t0 = performance.now();
    try {
      if (!h) throw new Error(`no handler for ${job.kind} jobs`);
      await h(job);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    opts.onJob?.(job, Math.round(performance.now() - t0), error);
    // Kept out of the handler's try: a database error here must not run the job again. The row stays running; recover() takes it at the next start.
    try {
      if (error === undefined) finish(db, job.id);
      else fail(db, job.id, error);
    } catch (e) {
      console.error(`studio: could not record the end of job ${job.id}: ${(e as Error).message}`);
    }
  };

  const loop = (async () => {
    while (!stopped) {
      let job: Job | undefined;
      while (running.size < slots && (job = claim(db, now(), opts.maxRenders))) {
        const p = run(job).finally(() => {
          running.delete(p);
          wakeUp?.();
        });
        running.add(p);
      }
      await new Promise<void>((res) => {
        wakeUp = res;
        timer = setTimeout(res, idleMs);
      });
      clearTimeout(timer);
    }
    await Promise.all(running);
  })();

  return {
    wake: () => wakeUp?.(),
    stop: async () => {
      stopped = true;
      wakeUp?.();
      await loop;
    },
  };
}
