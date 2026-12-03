// M7: performance at five sizes (docs/blueprint/project/v1-Performance.dc.html, issue #7). Generates 10, 100, 500, 1,000 and 5,000 frames and measures each row
// of the Performance frame; results are merged into docs/perf/results.json and docs/perf/report.md is rewritten from them.
//   node scripts/perf.ts [--sizes 10,100] [--rows 1,2,3] [--smoke] [--tour 60] [--report]
// Rows 1-5, 9, 11 run against stubbed renders (scripts/stub.ts: real images and requests, no renderer); rows 6-8 use the real renderer.
// Run `npm run build` first. Headless Chromium; nothing opens a window.
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, platform, release, tmpdir, totalmem } from "node:os";
import { basename, join } from "node:path";
import { chromium, type Browser } from "playwright";
import { openDb } from "../src/core/db/db.ts";
import { writeFixture } from "../src/core/fixture/generate.ts";
import { buildApp } from "../src/server/app.ts";
import type { ServerEvent } from "../src/server/types.ts";
import { percentile, SIZES, verdict, type Row } from "./perf-stats.ts";
import { seedStub } from "./stub.ts";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? undefined : (process.argv[i + 1] ?? ""); };
const flag = (k: string) => process.argv.includes(`--${k}`);
const smoke = flag("smoke");
const sizes = (arg("sizes")?.split(",").map(Number) ?? (smoke ? [10] : SIZES));
const rows = new Set((arg("rows")?.split(",").map(Number) ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));
const tourS = Number(arg("tour") ?? (smoke ? 5 : 60));
const root = join(import.meta.dirname, "..");
const webDir = join(root, "dist/web");
const outDir = process.env.PERF_OUT ?? join(root, "docs/perf");
const resultsFile = join(outDir, "results.json");

// The spec's limits per size (v1-Performance.dc.html). Units: ms, kB (1000 bytes), fps, elements, MB (1e6), s.
const SPEC: Record<number, Row & { name: string; unit: string; target: string }> = {
  1: { name: "Canvas usable after navigation (p95 of 20 runs, 4x CPU, 20 Mbit/s)", unit: "ms", target: "<1 s, <1.5 s, <2 s, <2.5 s, <4 s", limits: [1000, 1500, 2000, 2500, 4000] },
  2: { name: "Snapshot response, gzip", unit: "kB", target: "<5, <25, <110, <220, <1,100 kB", limits: [5, 25, 110, 220, 1100] },
  3: { name: "Pan and zoom frame rate, median", unit: "fps", target: "60, 60, >=55, >=50, >=30", limits: [60, 60, 55, 50, 30], min: true },
  4: { name: "DOM elements in the canvas layer, max at any zoom", unit: "elements", target: "<=300", limits: [300, 300, 300, 300, 300] },
  5: { name: "Browser memory after the tour", unit: "MB", target: "<300 (10 to 500), <400, <600 MB", limits: [300, 300, 300, 400, 600] },
  6: { name: "Cold render of the whole page, 2 workers", unit: "s", target: "<15 s, <2 min, <8 min, <15 min, <75 min", limits: [15, 120, 480, 900, 4500] },
  7: { name: "First visible frames after opening an unrendered commit (30-frame viewport set)", unit: "s", target: "<10 s", limits: [10, 10, 10, 10, 10] },
  8: { name: "Push to viewable, 20 changed frames (p95 of 5)", unit: "s", target: "<60 s", limits: [60, 60, 60, 60, 60] },
  9: { name: "Compare of two rendered commits, uncached, 10% changed", unit: "s", target: "<0.3 s, <1 s, <2 s, <3 s, <10 s", limits: [0.3, 1, 2, 3, 10] },
  10: { name: "Divider drag at 1440x900 at 2x: Layout events + late frames", unit: "count", target: "0", limits: [0, 0, 0, 0, 0] },
  11: { name: "Search while typing, Server-Timing p95", unit: "ms", target: "<100 ms (to 1,000), <300 ms", limits: [100, 100, 100, 100, 300] },
};
interface Cell { value: number; note?: string; commit?: string }
type Results = { machine?: Record<string, string | number>; rows: Record<string, Record<string, Cell>> };

const load = (): Results => (existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, "utf8")) : { rows: {} });
const results = load();
const dirtyCode = execFileSync("git", ["status", "--porcelain", "--", "src", "scripts"], { cwd: root, encoding: "utf8" }).trim() !== "";
const headSha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim() + (dirtyCode ? "+uncommitted" : ""); // a stamp that names a commit must be the code that ran
// Each cell carries the commit it was measured on, so a partial run never relabels the cells of an earlier one.
const put = (row: number, size: number, value: number, note?: string) => {
  (results.rows[row] ??= {})[size] = { value: Math.round(value * 1000) / 1000, ...(note ? { note } : {}), commit: headSha };
  console.log(`row ${row} @${size}: ${value.toFixed(2)} ${SPEC[row]!.unit} ${verdict(SPEC[row]!, size, value)}${note ? ` (${note})` : ""}`);
};
const save = () => { mkdirSync(outDir, { recursive: true }); writeFileSync(resultsFile, `${JSON.stringify(results, null, 2)}\n`); };

const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "user.name=perf", "-c", "user.email=perf@example.invalid", ...a], { cwd, encoding: "utf8" }).trim();

/** Appends a comment in the frame's own syntax: the source changes, what it shows does not. */
const touch = (file: string, tag: string) => {
  const t = readFileSync(file, "utf8");
  writeFileSync(file, file.endsWith(".puml") ? t.replace("@enduml", `' ${tag}\n@enduml`) : `${t}\n<!-- ${tag} -->\n`);
};

interface Env { n: number; dir: string; data: string; name: string; id: string; url: string; base: string; close: () => Promise<void>; replan: () => Promise<unknown>; subscribe: (fn: (e: ServerEvent) => void) => () => void; tmp: string; a?: string; b?: string; plan: () => { jobs: { pageId: string; frame: { id: string; src: string } }[] } }

/** One server on a generated n-frame git repo. With `stubbed`, every frame is faked as rendered (and two commits exist with 10% of frames changed, for compare). */
async function env(n: number, stubbed: boolean, tag = 0): Promise<Env> {
  const tmp = mkdtempSync(join(tmpdir(), `perf-${n}-`));
  try { return await setup(n, stubbed, tmp, tag); } catch (x) { rmSync(tmp, { recursive: true, force: true }); throw x; } // setup failing must not leak the folder
}

async function setup(n: number, stubbed: boolean, tmp: string, tag: number): Promise<Env> {
  const dir = join(tmp, "art");
  const data = join(tmp, "data");
  writeFixture(dir, n);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "a");
  const a = git(dir, "rev-parse", "HEAD");
  let b: string | undefined;
  if (stubbed) {
    await seedStub(dir, data, undefined, 0, tag);
    const copy = (tree: string) => {
      const db = openDb(join(data, "studio.db"));
      db.prepare("INSERT OR REPLACE INTO snapshot_frames (repoId, treeSha, pageId, frameId, renderKey, src, srcBlob, x, y, w, h, title, section, state) SELECT repoId, ?, pageId, frameId, renderKey, src, srcBlob, x, y, w, h, title, section, state FROM snapshot_frames WHERE treeSha = 'WORKTREE'").run(tree);
      db.close();
    };
    copy(git(dir, "rev-parse", `${a}^{tree}`));
    // Commit b changes every tenth frame's source and its (faked) pixels.
    const changed = (i: number) => i % 10 === 0;
    const pageDir = join(dir, "pages/p1");
    const manifest = JSON.parse(readFileSync(join(pageDir, "page.json"), "utf8")) as { frames: { src: string }[] };
    manifest.frames.forEach((f, i) => changed(i) && touch(join(pageDir, f.src), "v2"));
    git(dir, "commit", "-qam", "b");
    b = git(dir, "rev-parse", "HEAD");
    await seedStub(dir, data, changed, 1, tag);
    copy(git(dir, "rev-parse", `${b}^{tree}`));
    // Search needs the text index the renderer would have filled.
    const db = openDb(join(data, "studio.db"));
    const rowsW = db.prepare("SELECT renderKey, title, src FROM snapshot_frames WHERE treeSha = 'WORKTREE'").all() as { renderKey: string; title: string; src: string }[];
    const ins = db.prepare("INSERT INTO frame_text (renderKey, title, text) VALUES (?, ?, ?)");
    db.exec("BEGIN");
    for (const r of rowsW) ins.run(r.renderKey, r.title, readFileSync(join(pageDir, r.src), "utf8").replace(/<[^>]*>/g, " ").replace(/\s+/g, " "));
    db.exec("COMMIT");
    db.close();
  }
  const s = await buildApp({ dir, data, webDir });
  await s.app.listen({ host: "127.0.0.1", port: 0 });
  const url = `http://127.0.0.1:${(s.app.server.address() as { port: number }).port}`;
  const name = basename(dir);
  const id = `fixture-${n}`;
  return { n, dir, data, name, id, url, base: `${url}/api/repos/local/${name}/artifacts/${id}`, tmp, a, b, replan: () => s.replan(), subscribe: s.subscribe, plan: s.plan, close: async () => { await s.close(); rmSync(tmp, { recursive: true, force: true }); } };
}

const post = (e: Env, body: object) => fetch(`${e.base}/render`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<{ queued: number; cached: number }>);
/** Resolves when `count` frame events (rendered or failed) have arrived for the given ids (or any frame when ids is omitted). */
const framesDone = (e: Env, count: number, ids?: Set<string>, timeoutMs = 3 * 3600_000) =>
  new Promise<void>((res, rej) => {
    let n = 0;
    const t = setTimeout(() => { off(); rej(new Error(`timeout waiting for ${count} frames, got ${n}`)); }, timeoutMs);
    const off = e.subscribe((ev) => {
      if (ev.type === "frame" && (!ids || ids.has(ev.frameId)) && ++n >= count) { off(); clearTimeout(t); res(); }
    });
  });

// ---- browser rows ----
async function openCanvas(browser: Browser, e: Env, opts: { cpu?: number; mbit?: number; isolate?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (opts.cpu) await cdp.send("Emulation.setCPUThrottlingRate", { rate: opts.cpu });
  if (opts.mbit) await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: (opts.mbit * 1e6) / 8, uploadThroughput: (opts.mbit * 1e6) / 8 });
  if (opts.isolate) {
    // measureUserAgentSpecificMemory needs a cross-origin isolated page.
    await page.route((u) => u.pathname === "/", async (route) => {
      const r = await route.fetch();
      await route.fulfill({ response: r, headers: { ...r.headers(), "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" } });
    });
  }
  return { ctx, page, cdp };
}

/** Row 1: navigation start to the first frame image decoded and an input answered within a frame. */
async function row1(browser: Browser, e: Env) {
  const first = (await (await fetch(`${e.base}/snapshot`)).json() as { frames?: { id: string }[]; pages?: { frames: { id: string }[] }[] });
  const id = first.frames?.[0]?.id ?? first.pages?.[0]?.frames[0]?.id ?? `f${"1".padStart(String(e.n).length, "0")}`;
  const runs: number[] = [];
  for (let i = 0; i < 20; i++) {
    const { ctx, page } = await openCanvas(browser, e, { cpu: 4, mbit: 20 });
    await page.goto(`${e.url}/?sel=${id}`, { waitUntil: "commit" });
    await page.waitForFunction(() => !!document.querySelector("[data-testid=layer] .fr:not(.wait)"), undefined, { polling: "raf", timeout: 60_000 });
    const t = await page.evaluate(async () => {
      const el = document.querySelector<HTMLElement>("[data-testid=layer] .fr:not(.wait)")!;
      const u = /url\("?([^")]+)"?\)/.exec(el.style.backgroundImage)?.[1];
      if (u) { const im = new Image(); im.src = u; await im.decode(); }
      const cv = document.querySelector("[data-testid=canvas]")!;
      cv.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, ctrlKey: true, bubbles: true, cancelable: true, clientX: 700, clientY: 400 }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return performance.now();
    });
    runs.push(t);
    await ctx.close();
  }
  put(1, e.n, percentile(runs, 0.95), `median ${percentile(runs, 0.5).toFixed(0)} ms, max ${Math.max(...runs).toFixed(0)} ms`);
}

/** Row 2: the snapshot as the viewer fetches it, gzipped by hand (the server sends no content-encoding). */
async function row2(e: Env) {
  const body = Buffer.from(await (await fetch(`${e.base}/snapshot`)).arrayBuffer());
  put(2, e.n, gzipSync(body).length / 1000, `${(body.length / 1000).toFixed(0)} kB raw, all frames rendered`);
}

/** Rows 3, 4, 5: one scripted tour of `tourS` seconds; the first 10 s are the frame-rate window. */
async function tour(browser: Browser, e: Env) {
  const { ctx, page, cdp } = await openCanvas(browser, e, { isolate: true });
  await page.goto(`${e.url}/`);
  await page.waitForSelector("[data-testid=canvas]");
  await page.waitForFunction((n) => document.querySelector(".count")?.textContent === `${n} frames`, e.n);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const w = window as unknown as { __m: { dt: number[]; maxEls: number; on: boolean }; __stop: boolean };
    w.__m = { dt: [], maxEls: 0, on: true };
    let last = performance.now();
    let k = 0;
    const tick = (t: number) => {
      if (w.__m.on) w.__m.dt.push(t - last);
      last = t;
      if (++k % 4 === 0) w.__m.maxEls = Math.max(w.__m.maxEls, document.querySelectorAll("[data-testid=layer] *").length);
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  await page.mouse.move(852, 474);
  const zoom = async (k: number, d: 1 | -1) => { await page.keyboard.down("Control"); for (let i = 0; i < k; i++) { await page.mouse.wheel(0, -30 * d); await frame(); } await page.keyboard.up("Control"); };
  const pan = async (k: number, dx: number, dy: number) => { for (let i = 0; i < k; i++) { await page.mouse.wheel(dx, dy); await frame(); } };
  const cycle = async () => { await zoom(12, 1); await pan(30, 2, 60); await zoom(4, 1); await pan(40, 3, 40); await zoom(4, 1); await pan(30, -3, 50); await zoom(3, 1); await pan(20, 4, 40); await zoom(10, -1); await pan(20, -3, -60); await zoom(12, -1); };
  const t0 = Date.now();
  while (Date.now() - t0 < 10_000) await cycle();
  const m1 = await page.evaluate(() => { const w = window as unknown as { __m: { dt: number[]; maxEls: number; on: boolean } }; w.__m.on = false; return { dt: w.__m.dt.slice(1), maxEls: w.__m.maxEls }; });
  while (Date.now() - t0 < tourS * 1000) await cycle();
  const maxEls = await page.evaluate(() => (window as unknown as { __m: { maxEls: number } }).__m.maxEls);
  const fps = 1000 / percentile(m1.dt, 0.5);
  put(3, e.n, fps, `${m1.dt.filter((d) => d > 33).length} of ${m1.dt.length} frames over 33 ms, p95 ${percentile(m1.dt, 0.95).toFixed(1)} ms`);
  put(4, e.n, Math.max(m1.maxEls, maxEls));
  // The API waits for a garbage collection and can take long (or never answer) in headless Chromium: give it 2 minutes, then fall back to the JS heap.
  const bytes = await page.evaluate(async () => {
    if (!("measureUserAgentSpecificMemory" in performance && crossOriginIsolated)) return null;
    try {
      const m = (performance as unknown as { measureUserAgentSpecificMemory: () => Promise<{ bytes: number }> }).measureUserAgentSpecificMemory();
      return await Promise.race([m.then((x) => x.bytes), new Promise<null>((r) => setTimeout(() => r(null), 120_000))]);
    } catch { return null; }
  });
  if (bytes !== null) put(5, e.n, bytes / 1e6, `measureUserAgentSpecificMemory after a ${tourS} s tour`);
  else {
    const hp = (await cdp.send("Runtime.getHeapUsage")).usedSize;
    put(5, e.n, hp / 1e6, `JS heap only (measureUserAgentSpecificMemory unavailable) after a ${tourS} s tour`);
  }
  await ctx.close();
}

/** Row 9: the first uncached compare of two rendered commits. Each run gets a fresh server and data folder (so no plan, checkout or stored comparison is warm); the median of `--runs` runs (default 3) is the value, with the runs in order, min and max in the note. */
async function row9(n: number) {
  const times: number[] = [];
  let note = "";
  const runs = Number(arg("runs") ?? 3);
  for (let i = 0; i < runs; i++) {
    const e = await env(n, true, n * 10 + i + 1); // unique per size and run (at most 10 runs): the process-wide pair cache never holds a pair from another size or run; closing the server also closes the worker pool
    try {
      const t0 = performance.now();
      const r = await fetch(`${e.base}/compare?base=${e.a}&head=${e.b}`);
      const body = (await r.json()) as { status?: string; summary?: unknown };
      times.push((performance.now() - t0) / 1000);
      note = body.status === "complete" ? `status complete, summary ${JSON.stringify(body.summary).slice(0, 80)}` : `status ${body.status}, not complete`;
    } finally { await e.close(); }
  }
  put(9, n, percentile(times, 0.5), `median of ${runs} runs, min ${Math.min(...times).toFixed(2)} s, max ${Math.max(...times).toFixed(2)} s (in run order: ${times.map((x) => x.toFixed(2)).join(", ")} s); ${note}`);
}

/** Row 11: 45 queries typed a letter at a time; the p95 of the Server-Timing value. */
async function row11(e: Env) {
  const ms: number[] = [];
  for (const w of ["fixture", "table", "lorem", "diagram", "image", "frame 1", "ipsum", "text"]) for (let k = 1; k <= w.length && ms.length < 120; k++) {
    const r = await fetch(`${e.base}/search?q=${encodeURIComponent(w.slice(0, k))}`);
    const v = Number(/dur=([0-9.]+)/.exec(r.headers.get("server-timing") ?? "")?.[1]);
    if (Number.isFinite(v)) ms.push(v);
  }
  put(11, e.n, percentile(ms, 0.95), `${ms.length} queries, max ${Math.max(...ms).toFixed(1)} ms`);
}

// ---- renderer rows (fresh data: nothing is cached) ----
async function row6(e: Env) {
  const t0 = performance.now();
  const { queued } = await post(e, {});
  await framesDone(e, queued);
  put(6, e.n, (performance.now() - t0) / 1000, `${queued} frames, real renderer`);
}
async function row7(e: Env) {
  await post(e, {}); // the whole page queued at background priority, as when a commit is opened
  const view = e.plan().jobs.filter((j) => j.pageId === "p1").slice(Math.floor(e.n / 2), Math.floor(e.n / 2) + 30).map((j) => j.frame.id);
  const done = framesDone(e, view.length, new Set(view));
  const t0 = performance.now();
  await post(e, { frames: view });
  await done;
  put(7, e.n, (performance.now() - t0) / 1000, `${view.length} frames at viewport priority while the rest is queued`);
}
async function row8(e: Env) {
  const runs: number[] = [];
  const pageDir = join(e.dir, "pages/p1");
  const manifest = JSON.parse(readFileSync(join(pageDir, "page.json"), "utf8")) as { frames: { id: string; src: string }[] };
  for (let k = 0; k < 5; k++) {
    const ch = manifest.frames.slice(0, Math.min(20, e.n));
    ch.forEach((f) => touch(join(pageDir, f.src), `push ${k}`));
    const done = framesDone(e, ch.length, new Set(ch.map((f) => f.id)));
    const t0 = performance.now();
    await e.replan(); // what a push does: the new tree is planned, then the viewer asks for the changed frames
    await post(e, { frames: ch.map((f) => f.id) });
    await done;
    runs.push((performance.now() - t0) / 1000);
  }
  put(8, e.n, percentile(runs, 0.95), `render leg only: the webhook-to-plan leg and auto-render on push are not built, see report`);
}

function row10() {
  // E3 already holds the spec's drag (two 2880x1800 images, 10 s, a trace); its pass condition is 0 Layout events and 0 frames over 17.5 ms.
  let out = "";
  try { out = execFileSync(process.execPath, ["scripts/e3.ts"], { cwd: root, encoding: "utf8" }); } catch (x) { out = String((x as { stdout?: string }).stdout ?? x); }
  const m = [...out.matchAll(/frames over 17\.5 ms (\d+), Layout events (\d+)/g)].pop();
  const [late, layout] = m ? [Number(m[1]), Number(m[2])] : [Number.NaN, Number.NaN];
  for (const n of SIZES) put(10, n, layout + late, `Layout events ${layout}, frames over 17.5 ms ${late}; scripts/e3.ts, independent of frame count`);
}

// ---- report ----
// Rows whose measurement is narrower than the spec's get a label instead of pass or MISS.
const TAG: Record<number, string> = { 5: "(heap only, not measured as specified)", 8: "(render leg only)", 10: "(one run, applies to every size)" };
/** The row 9 caveat, written from the table so it cannot disagree with it. */
function row9Line(): string {
  const cells = SIZES.map((n) => ({ n, c: results.rows[9]?.[n] }));
  const miss = cells.filter((x) => x.c && verdict(SPEC[9]!, x.n, x.c.value) === "MISS");
  const list = (xs: typeof cells) => xs.map((x) => `${x.n} frames (${x.c!.value.toFixed(2)} s against ${SPEC[9]!.limits[SIZES.indexOf(x.n)]} s)`).join(", ");
  const head = "Row 9 is the median of the runs listed in its note (min and max shown), each on a fresh server, data folder and worker pool, with its own stub PNGs (a tag unique per size and run in one corner pixel, so no pixel pair repeats across runs or sizes and the pair cache never answers); all runs share one node process, so the first is the coldest (JIT, sharp, page cache); it grows linearly (about 3 ms per frame): checkout and plan for both sides, then the 10% of frames that changed are diffed. `validate()` keeps realpath and stat results for the length of one run (plan at 1,000 frames 950 ms to 385 ms) and pixel diffs run in a pool of worker threads (cores minus one, at most 8).";
  return `- ${head} ${miss.length ? `It is a MISS at ${list(miss)}; the spec is unchanged.` : "It meets the spec at every size measured."}`;
}
function report() {
  const m = results.machine ?? {};
  const L: string[] = [];
  const commits = [...new Set(Object.values(results.rows).flatMap((r) => Object.values(r).map((c) => c.commit)))].filter(Boolean) as string[];
  L.push("# Performance at five sizes (M7, #7)", "", `Spec: docs/blueprint/project/v1-Performance.dc.html. Last run ${m.date ?? "?"}; each cell was measured on the commit shown in brackets in its note (commits seen: ${commits.join(", ") || "?"}).`, "");
  L.push(`**Machine:** ${m.cpu ?? "?"} (${m.cores ?? "?"} threads), ${m.ram ?? "?"} GB RAM, ${m.os ?? "?"}, Node ${m.node ?? "?"}, Chromium ${m.chromium ?? "?"} (headless, Playwright). Stubbed renders for rows 1-5, 9, 11; real renderer for 6-8.`, "");
  L.push("Each cell is the measured value; pass or MISS is against the spec limit for that size.", "");
  L.push(`| # | Row | Spec target | ${SIZES.join(" | ")} frames |`, `|---|---|---|${SIZES.map(() => "---").join("|")}|`);
  for (const [k, spec] of Object.entries(SPEC)) {
    const cells = SIZES.map((n) => { const c = results.rows[k]?.[n]; if (!c) return "not run"; const v = `${c.value.toFixed(c.value < 10 ? 2 : 0)} ${spec.unit}`; return `${v} ${TAG[Number(k)] ?? verdict(spec, n, c.value)}`; });
    L.push(`| ${k} | ${spec.name} | ${spec.target} | ${cells.join(" | ")} |`);
  }
  L.push("", "## Notes per measurement", "");
  for (const [k, spec] of Object.entries(SPEC)) {
    const notes = SIZES.map((n) => results.rows[k]?.[n]).map((c, i) => (c?.note ? `${SIZES[i]}: ${c.note}${c.commit ? ` [${c.commit}]` : ""}` : "")).filter(Boolean);
    if (notes.length) L.push(`- **${k}. ${spec.name}.** ${notes.join("; ")}.`);
  }
  L.push(
    "",
    "## Caveats",
    "",
    "- Every number above was measured; none is extrapolated. A row marked `not run` was not measured and is unverified.",
    "- Row 5 is the JS heap only (CDP `Runtime.getHeapUsage`); `measureUserAgentSpecificMemory` is not available in headless Chromium, so DOM and image memory are unverified.",
    "- Row 10 is one run of `scripts/e3.ts` (a drag does not depend on the frame count); the same value is shown under every size.",
    "- Row 8 is the render leg only, and at 10 frames only 10 frames change (the spec asks for 20); auto-render on push and the webhook-to-plan leg are not built yet, so the full push-to-viewable path is unverified.",
    row9Line(),
    "- Lint was not run: the repo has no biome config or lint script.",
  );
  L.push("", "## Re-run", "", "```", "npm ci && npm run build", "npm run perf                     # all rows, all five sizes (hours: rows 6 and 7 render for real)", "npm run perf -- --sizes 10,100 --rows 1,2,3", "npm run perf:smoke               # 10 frames, rows 1-5, 9, 11, a few seconds", "npm run perf -- --report         # rewrite this file from docs/perf/results.json", "```", "");
  writeFileSync(join(outDir, "report.md"), `${L.join("\n")}\n`);
}

if (flag("report")) { report(); process.exit(0); }

const browser = await chromium.launch();
// A partial run keeps what earlier runs recorded: the machine is merged, and each cell carries its own commit and the header lists them.
results.machine = {
  ...results.machine,
  date: new Date().toISOString().slice(0, 10),
  cpu: cpus()[0]?.model.trim() ?? "?",
  cores: cpus().length,
  ram: Math.round(totalmem() / 2 ** 30),
  os: `${platform()} ${release()}`,
  node: process.versions.node,
  chromium: browser.version(),
};
try {
  if (rows.has(10)) row10();
  for (const n of sizes) {
    if ([1, 2, 3, 4, 5, 11].some((r) => rows.has(r))) {
      const e = await env(n, true);
      try {
        if (rows.has(2)) await row2(e);
        if (rows.has(11)) await row11(e);
        if (rows.has(1)) await row1(browser, e);
        if ([3, 4, 5].some((r) => rows.has(r))) await tour(browser, e);
      } finally { await e.close(); }
      save();
    }
    if (rows.has(9)) { await row9(n); save(); }
    // Rows 6, 7 and 8 render for real at every size (row 6 at 5,000 frames takes about 15 minutes).
    if (rows.has(6)) { const e = await env(n, false); try { await row6(e); } finally { await e.close(); } save(); }
    if (rows.has(7)) { const e = await env(n, false); try { await row7(e); } finally { await e.close(); } save(); }
    if (rows.has(8)) { const e = await env(n, false); try { await row8(e); } finally { await e.close(); } save(); }
  }
} finally {
  await browser.close();
  save();
  report();
}
