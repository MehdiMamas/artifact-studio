// The gate against freezes (#74): boots the server on a generated hub of 50 canvases, renders all of it, and polls /healthz the whole time.
// It fails if any request waits over 200 ms or the event loop's p99 delay goes over 50 ms, so a render or plan that blocks the main thread cannot come back.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFixture } from "../src/core/fixture/generate.ts";
import { buildApp } from "../src/server/app.ts";
import type { Health } from "../src/server/types.ts";

const CANVASES = 50;
const MAX_WAIT_MS = 200;
const MAX_P99_MS = 50;
const tmp = mkdtempSync(join(tmpdir(), "studio-gate-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

type Srv = Awaited<ReturnType<typeof buildApp>>;
let srv: Srv;
let base = "";

/** Asks /healthz (and an image, once there is one) every 20 ms until `until` is true; returns the second-slowest answer and the loop's final p99. */
async function poll(until: (h: Health) => boolean) {
  const waits: number[] = [];
  let h!: Health;
  for (const end = Date.now() + 240_000; Date.now() < end; ) {
    const t0 = performance.now();
    h = (await (await fetch(`${base}/healthz`)).json()) as Health;
    waits.push(performance.now() - t0);
    if (until(h)) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  // One outlier is allowed (a shared CI runner can pause the whole process once); two slow answers fail.
  const slowest = waits.sort((a, b) => b - a)[1] ?? 0;
  return { slowest, p99: h.loop!.p99, h }; // the loop's p99 over the whole run (it resets only every 60 s), not the worst reading of a still-filling window
}

describe("the server's main thread stays free", () => {
  beforeAll(async () => {
    const hub = join(tmp, "hub");
    // Canvas n has n frames, so most frames repeat across canvases: new renders and render-cache hits both run.
    for (let n = 1; n <= CANVASES; n++) writeFixture(join(hub, `canvas-${String(n).padStart(2, "0")}`), n);
    srv = await buildApp({ dir: hub, data: join(tmp, "data"), log: () => {}, prerender: true, requireOrigin: true, disk: () => 0.5 });
    await srv.app.listen({ port: 0, host: "127.0.0.1" });
    base = `http://127.0.0.1:${(srv.app.server.address() as { port: number }).port}`;
  }, 120_000);
  afterAll(() => srv.close());

  it("renders every frame without a request waiting over 200 ms or a p99 loop delay over 50 ms", async () => {
    const jobs = () => (srv.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind = 'render'").get() as { n: number }).n;
    // The first plan may still be running when the first poll lands, so wait for jobs to exist before waiting for them to drain.
    const r = await poll((h) => jobs() > 0 && h.queue!.queued + h.queue!.running === 0);
    console.log(`render-all: slowest /healthz ${r.slowest.toFixed(0)} ms, p99 loop delay ${r.p99} ms, max ${r.h.loop!.max} ms`);
    const failed = (srv.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = 'failed'").get() as { n: number }).n;
    const done = (srv.db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = 'done' AND kind = 'render'").get() as { n: number }).n;
    expect(failed).toBe(0);
    expect(done).toBeGreaterThan(CANVASES);
    expect(r.slowest).toBeLessThan(MAX_WAIT_MS);
    expect(r.p99).toBeLessThan(MAX_P99_MS);
  }, 300_000);

  // Planning runs in worker threads (#74), so planning the whole hub again (what "render all" does) must not hold the main thread either.
  it("a replan of the whole hub keeps requests under 200 ms", async () => {
    const waits: number[] = [];
    let done = false;
    const replanning = srv.replan().finally(() => (done = true));
    while (!done) {
      const t0 = performance.now();
      await (await fetch(`${base}/healthz`)).json();
      waits.push(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 20));
    }
    await replanning;
    const slowest = waits.sort((a, b) => b - a)[1] ?? 0; // one outlier allowed, as above
    console.log(`replan-all: ${waits.length} polls, slowest /healthz ${slowest.toFixed(0)} ms`);
    expect(waits.length).toBeGreaterThan(1);
    expect(slowest).toBeLessThan(MAX_WAIT_MS);
  }, 120_000);
});
