import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { writeFixture } from "../src/core/fixture/generate.ts";
import { HubPlanner } from "../src/core/render/hub-plan.ts";
import { buildApp } from "../src/server/app.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-hubplan-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A hub of canvases whose ids differ (fixture-<n>). */
const hub = (name: string, sizes: number[]) => {
  const dir = join(tmp, name);
  sizes.forEach((n) => writeFixture(join(dir, `c${n}`), n));
  return dir;
};
const frameCount = (p: { plan: () => { manifests: { pages: { frames: unknown[] }[] }[] } }) => p.plan().manifests.reduce((n, m) => n + m.pages.reduce((k, g) => k + g.frames.length, 0), 0);

describe("per-canvas plan", () => {
  it("editing one canvas plans only that canvas", async () => {
    const dir = hub("inval", [3, 4, 5]);
    const p = new HubPlanner(dir);
    await p.ready();
    expect(p.planned).toBe(3);
    expect(frameCount(p)).toBe(12);
    const before = p.plan();
    writeFileSync(join(dir, "c4", "pages/p1/frames/f1.md"), "# changed\n");
    p.invalidate(join(dir, "c4", "pages/p1/frames/f1.md"));
    await p.ready("fixture-4");
    expect(p.planned).toBe(4); // c3 and c5 were not planned again
    expect(p.plan().manifests.map((m) => m.art.id)).toEqual(before.manifests.map((m) => m.art.id));
    // the others keep the very same cached objects
    expect(p.planOf("fixture-3").manifests[0]).toBe(before.manifests.find((m) => m.art.id === "fixture-3"));
    p.close();
  });

  it("a canvas folder added later is planned alone", async () => {
    const dir = hub("added", [3]);
    const p = new HubPlanner(dir);
    await p.ready();
    writeFixture(join(dir, "c6"), 6);
    p.invalidate(join(dir, "c6"));
    await p.ready();
    expect(p.planned).toBe(2);
    expect(p.plan().manifests.map((m) => m.art.id).sort()).toEqual(["fixture-3", "fixture-6"]);
    p.close();
  });
});

describe("startup", () => {
  it("answers /healthz before the canvases are planned, and a canvas route waits for its own plan", async () => {
    const dir = hub("startup", [200, 201, 202, 203, 204, 205]);
    const srv = await buildApp({ dir, data: join(tmp, "data1"), background: true, worker: false });
    const h = await srv.app.inject({ method: "GET", url: "/healthz" });
    expect(h.statusCode).toBe(200);
    expect(srv.planner.planned).toBeLessThan(6); // buildApp returned without waiting for the plans
    const r = await srv.app.inject({ method: "GET", url: `/api/repos/local/${basename(dir)}/artifacts/fixture-205/snapshot?page=p1` });
    expect(r.statusCode).toBe(200); // waited for that canvas only
    await srv.ready();
    expect(srv.planner.planned).toBe(6);
    await srv.close();
  });
});

describe("a plan that hangs, and a canvas that is being planned again", () => {
  it("stops a hung plan, starts a new worker, tries once more, then marks the canvas errored; the other canvases are planned", async () => {
    const dir = hub("hang", [3, 4]);
    // A frame that is a named pipe: reading it never returns, so planning that canvas hangs.
    rmSync(join(dir, "c3", "shared/tokens.css"));
    expect(spawnSync("mkfifo", [join(dir, "c3", "shared/tokens.css")]).status).toBe(0);
    const errors: string[] = [];
    const p = new HubPlanner(dir, { timeoutMs: 400, onError: (n, m) => errors.push(`${n}: ${m}`) });
    await p.ready();
    expect(p.errorOf("fixture-3")).toMatch(/too long/);
    expect(errors).toHaveLength(1); // two tries, one report
    expect(p.planOf("fixture-4").manifests).toHaveLength(1); // the next canvas went to a new worker
    expect(p.errorOf("fixture-4")).toBeUndefined();
    p.close();
  }, 20_000);

  it("a canvas planned again answers from its plan at once (stale), and one never planned is waited for", async () => {
    const dir = hub("stale", [3, 4]);
    const p = new HubPlanner(dir);
    await p.ready("fixture-4", true);
    expect(p.planOf("fixture-4").manifests).toHaveLength(1);
    writeFileSync(join(dir, "c4", "pages/p1/frames/f1.md"), "# changed\n");
    p.invalidate(join(dir, "c4", "pages/p1/frames/f1.md"));
    let fresh = false;
    void p.ready("fixture-4").then(() => (fresh = true));
    await p.ready("fixture-4", true); // resolves without the new plan
    expect(fresh).toBe(false);
    await p.ready("fixture-4");
    expect(fresh).toBe(true);
    p.close();
  });

  it("readyPath waits for its own canvas, not the whole folder", async () => {
    const dir = hub("own", [3, 4, 205, 206, 207]);
    const p = new HubPlanner(dir);
    await p.readyPath(join(dir, "c207")); // the largest, last in the queue: it jumps it, and nothing else is waited for
    expect(p.planOf("fixture-207").manifests).toHaveLength(1);
    expect(p.planned).toBeLessThan(5);
    await p.ready();
    p.close();
  });

  it("a route answers from a cached plan while the canvas is planned again", async () => {
    const dir = hub("route", [3, 4]);
    const srv = await buildApp({ dir, data: join(tmp, "data2"), worker: false });
    const url = `/api/repos/local/${basename(dir)}/artifacts/fixture-4/snapshot?page=p1`;
    expect((await srv.app.inject({ method: "GET", url })).statusCode).toBe(200);
    srv.planner.invalidate(join(dir, "c4", "pages/p1/frames/f1.md"));
    expect((await srv.app.inject({ method: "GET", url })).statusCode).toBe(200);
    await srv.close();
  });
});
