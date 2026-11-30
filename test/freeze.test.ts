import { cpSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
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

describe("commit watcher", () => {
  it("does not replan, and a read-only process has no watcher", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const rw = await buildApp({ dir: art(), data: join(tmp, "d1") });
    const withWatcher = vi.getTimerCount();
    (planRender as ReturnType<typeof vi.fn>).mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(planRender).not.toHaveBeenCalled();
    await rw.close();
    vi.clearAllTimers();
    const ro = await buildApp({ dir: art(), data: join(tmp, "d2"), worker: false });
    expect(vi.getTimerCount()).toBeLessThan(withWatcher);
    await ro.close();
  });
});
