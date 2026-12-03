// Where a frame is rendered: in this process (tests, `studio render`, hosted) or in a forked child (`studio serve`), so Playwright, sharp and the
// result writes never run on the server's main thread (#74). The jobs table, priorities and retries stay with the caller; this only runs one frame.
import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { childEnv } from "../child-env.ts";
import type { DatabaseSync } from "node:sqlite";
import type { ContentStore } from "../store/store.ts";
import { renderCached } from "./cache.ts";
import type { Where } from "./cache.ts";
import type { FrameJob, Renderer, RenderResult } from "./render.ts";

export interface RenderBackend {
  engineId(): Promise<string>;
  render(job: FrameJob, at: Where): Promise<RenderResult>;
  close(): Promise<void>;
  /** The render process's id while one is running (the crash test kills it). */
  pid?(): number | undefined;
}

export const inProcess = (db: DatabaseSync, cs: ContentStore, renderer: Renderer, closeRenderer: boolean): RenderBackend => ({
  engineId: () => renderer.engineId(),
  render: (job, at) => renderCached(db, cs, renderer, job, at),
  close: async () => void (closeRenderer && (await renderer.close())),
});

type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

/** One render process, started on first use and again after it dies: the jobs it was running fail (the queue retries them), the next one gets a fresh process. */
export function forked(data: string, opts: { renderMs?: number; engineMs?: number } = {}): RenderBackend {
  const renderMs = opts.renderMs ?? 180_000; // the renderer retries a frame once itself, so a healthy call ends well inside this
  const engineMs = opts.engineMs ?? 60_000;
  let engine: Promise<string> | undefined;
  const url = new URL(import.meta.url.endsWith(".ts") ? "./render-child.ts" : "./render-child.js", import.meta.url);
  let child: ChildProcess | undefined;
  let seq = 0;
  const pending = new Map<number, { ok: (v: unknown) => void; err: (e: Error) => void }>();
  const start = (): ChildProcess => {
    // "advanced" serialization carries the Map in FrameJob and Buffers as they are.
    const c = fork(url, [data], { serialization: "advanced", env: childEnv(), stdio: ["ignore", "inherit", "inherit", "ipc"] });
    c.on("message", (m: Reply) => {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.ok) p?.ok(m.value);
      else p?.err(new Error(m.error));
    });
    const gone = (why: string) => {
      if (child === c) child = undefined;
      const err = new Error(`the render process ${why}`);
      for (const [id, p] of pending) (pending.delete(id), p.err(err));
    };
    c.on("exit", (code, sig) => gone(`exited (${sig ?? code})`));
    // A failed fork emits "error" and never "exit": without this the dead handle would stay in `child` for good.
    c.on("error", (e) => gone(`failed: ${e.message}`));
    return c;
  };
  const call = <T>(op: string, args: object, ms: number): Promise<T> =>
    new Promise<T>((ok, err) => {
      const c = (child ??= start());
      const id = ++seq;
      // A wedged process is killed: its exit rejects every waiting call, and the queue retries the jobs.
      const timer = setTimeout(() => c.kill("SIGKILL"), ms);
      const done = <A extends unknown[]>(f: (...a: A) => void) => (...a: A) => (clearTimeout(timer), f(...a));
      pending.set(id, { ok: done(ok as (v: unknown) => void), err: done(err) });
      c.send({ id, op, ...args }, (e) => {
        if (e) (pending.delete(id), clearTimeout(timer), err(e));
      });
    });
  return {
    pid: () => child?.pid,
    // Asked once and kept here, so /commits and /compare never wait on the render process (or on its restart).
    engineId: () => (engine ??= call<string>("engine", {}, engineMs).catch((e) => ((engine = undefined), Promise.reject(e)))),
    render: (job, at) => call<RenderResult>("render", { job, at }, renderMs),
    close: async () => {
      const c = child;
      if (!c) return;
      await new Promise<void>((res) => {
        c.once("exit", () => res());
        c.send({ id: 0, op: "close" }, () => {});
        setTimeout(() => (c.kill("SIGKILL"), res()), 10_000).unref();
      });
    },
  };
}
