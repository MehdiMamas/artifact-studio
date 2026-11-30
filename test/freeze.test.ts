import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { scanCacheStats } from "../src/core/format/scan.ts";
import { validate } from "../src/core/format/validate.ts";

vi.mock("../src/core/render/jobs.ts", async (orig) => {
  const m = await orig<typeof import("../src/core/render/jobs.ts")>();
  return { ...m, planRender: vi.fn(m.planRender) };
});
const { planRender } = await import("../src/core/render/jobs.ts");
const { buildApp } = await import("../src/server/app.ts");

const tmp = mkdtempSync(join(tmpdir(), "studio-freeze-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => vi.useRealTimers());

const art = () => {
  const d = mkdtempSync(join(tmp, "a-"));
  cpSync(resolve(import.meta.dirname, "fixtures/valid"), d, { recursive: true });
  return d;
};

describe("validation cache", () => {
  it("parses an unchanged frame once, parses again when the mtime changes, and forgets removed files", () => {
    const d = art();
    validate(d);
    const first = scanCacheStats.parses;
    expect(first).toBeGreaterThan(0);
    validate(d);
    expect(scanCacheStats.parses).toBe(first); // cache hit: nothing parsed
    const dir = join(d, "pages");
    for (const f of readdirSync(dir, { recursive: true, encoding: "utf8" }))
      if (/\.(html|svg|md|puml)$/.test(f)) utimesSync(join(dir, f), new Date(), new Date(Date.now() + 5000));
    validate(d);
    expect(scanCacheStats.parses).toBeGreaterThan(first); // changed mtime: parsed again
    const size = scanCacheStats.size();
    rmSync(d, { recursive: true, force: true });
    validate(tmp);
    expect(scanCacheStats.size()).toBeLessThan(size);
  });
});

const sh = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, stdio: "ignore" });
const until = async (ok: () => boolean, ms = 15_000) => {
  for (const t = Date.now(); !ok() && Date.now() - t < ms; ) await new Promise((r) => setTimeout(r, 100));
  return ok();
};
const frames = (s: { plan: () => { manifests: { pages: { frames: unknown[] }[] }[] } }) => s.plan().manifests.flatMap((m) => m.pages.flatMap((p) => p.frames)).length;

describe("commit watcher", () => {
  it("does not replan per tick, and a read-only process has no watcher", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const rw = await buildApp({ dir: art(), data: join(tmp, "d1") });
    (planRender as ReturnType<typeof vi.fn>).mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(planRender).not.toHaveBeenCalled();
    await rw.close();
    vi.clearAllTimers();
    // the watcher is the only 2 s interval this app starts: count the 2000 ms intervals through a spy
    const spy = vi.spyOn(globalThis, "setInterval");
    const ro = await buildApp({ dir: art(), data: join(tmp, "d2"), worker: false });
    expect(spy.mock.calls.filter((c) => c[1] === 2000)).toHaveLength(0);
    await ro.close();
    spy.mockClear();
    const rw2 = await buildApp({ dir: art(), data: join(tmp, "d3") });
    expect(spy.mock.calls.filter((c) => c[1] === 2000)).toHaveLength(1);
    await rw2.close();
    spy.mockRestore();
  });

  it("a commit that adds a frame reaches the plan and emits commit; a new canvas folder is picked up", async () => {
    const hub = mkdtempSync(join(tmp, "hub-"));
    const a = join(hub, "a");
    cpSync(resolve(import.meta.dirname, "fixtures/valid"), a, { recursive: true });
    sh(a, "init", "-q", "-b", "main");
    sh(a, "add", "-A");
    sh(a, "commit", "-q", "-m", "one");
    const srv = await buildApp({ dir: hub, data: join(tmp, "d4") });
    const events: string[] = [];
    srv.subscribe((e) => e.type === "commit" && events.push(e.sha));
    const before = frames(srv);
    await new Promise((r) => setTimeout(r, 2500)); // the watcher records the first head
    const pj = join(a, "pages/v1/page.json");
    const p = JSON.parse(readFileSync(pj, "utf8"));
    p.frames.push({ id: "extra", title: "Extra", src: "frames/extra.md", x: 1000, y: 0, w: 400, h: 300 });
    writeFileSync(pj, JSON.stringify(p));
    writeFileSync(join(a, "pages/v1/frames/extra.md"), "# extra\n");
    sh(a, "add", "-A");
    sh(a, "commit", "-q", "-m", "two");
    expect(await until(() => events.length === 1)).toBe(true);
    expect(frames(srv)).toBe(before + 1);
    const b = join(hub, "b");
    cpSync(resolve(import.meta.dirname, "fixtures/valid"), b, { recursive: true });
    writeFileSync(join(b, "artifact.json"), readFileSync(join(b, "artifact.json"), "utf8").replace("shop-blueprint", "second"));
    expect(await until(() => srv.plan().manifests.length === 2)).toBe(true);
    await srv.close();
  });
});
