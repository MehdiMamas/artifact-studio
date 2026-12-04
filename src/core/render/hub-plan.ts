// The plan of a folder of canvases, kept per canvas: each canvas folder is planned on its own in a worker thread, the plans are cached,
// and a change to one canvas plans only that canvas. `plan()` merges the cached plans into the same Plan shape planRender gives for the whole folder.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { Worker } from "node:worker_threads";
import type { Finding } from "../format/types.ts";
import type { Plan } from "./jobs.ts";

type Manifest = Plan["manifests"][number];
interface Unit {
  /** Folder name under the hub; "" when the hub folder is itself a canvas. */
  name: string;
  /** Cheap id from the canvas's own artifact.json, known before it is planned. */
  id?: string;
  plan?: Plan;
  /** Set from the planner-wide counter by every change; a plan finished for an older one is planned again. */
  gen: number;
  planned: number;
  queued: boolean;
  /** Plans that failed in a row; the first is tried again, the second marks the canvas errored. */
  fails: number;
  /** Why the plans failed; read only while the canvas has no plan to show. */
  error?: string;
  /** Entries under pages/, so the small canvases are planned first. */
  size: number;
  /** After it failed twice the canvas is left alone until this time (ms since the epoch); each new failure doubles the wait. */
  until: number;
  backoff: number;
}

const workerUrl = new URL(import.meta.url.endsWith(".ts") ? "./plan-worker.ts" : "./plan-worker.js", import.meta.url);
const EMPTY: Plan = { jobs: [], blocked: [], findings: [], artifacts: 0, manifests: [] };
const fwd = (p: string) => p.split(sep).join("/");

export interface PlannerOptions {
  /** A canvas whose manifest this says yes to is left out of every plan (a repository with no origin, #59). */
  hidden?: (root: string) => boolean;
  /** A plan that runs longer than this is stopped and its worker started again (default 120 s). */
  timeoutMs?: number;
  /** How long a canvas that failed twice is left alone, doubled by each further failure (default 5 min). */
  backoffMs?: number;
  /** Called with the folder name after each canvas finishes planning. */
  onPlanned?: (name: string) => void;
  onError?: (name: string, message: string) => void;
  /** Hosted mode: plan every frame with its `scripts` opt-in ignored. */
  noScripts?: boolean;
}

export class HubPlanner {
  readonly dir: string;
  private real: string;
  private units = new Map<string, Unit>();
  private queue: string[] = [];
  private busy?: { id: number; name: string; gen: number; unit: Unit };
  private timer?: NodeJS.Timeout;
  private worker?: Worker;
  private seq = 0;
  private gen = 0;
  private version = 0;
  private merged?: { v: number; plan: Plan };
  private viewOf = new WeakMap<Plan, { v: number; plan: Plan }>();
  private waiters = new Set<{ ok: () => boolean; done: () => void }>();
  private closed = false;
  /** How many canvas plans the worker has produced (tests count them). */
  planned = 0;

  private opts: PlannerOptions;

  constructor(dir: string, opts: PlannerOptions = {}) {
    this.opts = opts;
    this.dir = resolve(dir);
    try {
      this.real = realpathSync(this.dir);
    } catch {
      this.real = this.dir;
    }
    this.refresh();
  }

  /** The canvas folders now: the folder itself when it holds an artifact.json, else each folder in it. Cheap: one listing and one small file read per canvas. */
  refresh(): void {
    const names = existsSync(join(this.dir, "artifact.json"))
      ? [""]
      : (existsSync(this.dir) ? readdirSync(this.dir, { withFileTypes: true }) : []).filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules").map((e) => e.name);
    const now = new Set(names);
    for (const n of [...this.units.keys()])
      if (!now.has(n)) {
        this.units.delete(n);
        this.queue = this.queue.filter((q) => q !== n);
      }
    let fresh = false;
    for (const n of names) {
      let u = this.units.get(n);
      if (!u) {
        this.units.set(n, (u = { name: n, gen: ++this.gen, planned: 0, queued: false, fails: 0, size: this.sizeOf(n), until: 0, backoff: 0 }));
        fresh = true;
      }
      u.id = this.idOf(n);
      if (u.planned === 0) this.enqueue(u);
    }
    // The first pass plans the small canvases first; `front` still moves an opened one to the head.
    if (fresh) this.queue.sort((a, b) => (this.units.get(a)?.size ?? 0) - (this.units.get(b)?.size ?? 0));
    this.bump();
  }

  /** The canvas that holds this path (or each of these paths, once per canvas) changed: plan that canvas again. A folder that came or went in the hub is looked for again. */
  invalidate(path: string | string[]): void {
    if (Array.isArray(path)) {
      const seen = new Set<string>();
      for (const p of path) {
        const rel = this.relOf(p);
        if (rel === undefined) continue;
        const key = rel === "" ? "/" : this.units.has("") ? "" : rel.split("/")[0]!;
        if (seen.has(key)) continue;
        seen.add(key);
        this.invalidate(p);
      }
      return;
    }
    const rel = this.relOf(path);
    if (rel === undefined) return;
    if (rel === "") return this.invalidateAll(); // the folder itself, e.g. the git root of a one-repository folder
    const name = this.units.has("") ? "" : rel.split("/")[0]!;
    const u = this.units.get(name);
    if (!u) return this.refresh(); // a folder in the hub came: planned once, as new
    if (name && !existsSync(join(this.dir, name))) return this.refresh(); // a folder in the hub went
    // Also while its first plan runs: that plan may have read the files before this change, so it is planned again after.
    u.gen = ++this.gen;
    u.id = this.idOf(u.name);
    u.until = 0; // an edit may be the fix: try it now; a new failure still backs off longer
    this.enqueue(u);
    this.bump();
  }

  /** Plans every canvas again (a process with no file watcher). */
  invalidateAll(): void {
    this.refresh();
    for (const u of this.units.values()) {
      u.gen = ++this.gen;
      this.enqueue(u);
    }
    this.bump();
  }

  /** Resolves when the canvas with this artifact id (or, with none, every canvas) has a plan that is not out of date.
   * With `stale`, a canvas that has a plan at all resolves at once (its newer plan is on the way); only one never planned is waited for. */
  ready(artifactId?: string, stale = false): Promise<void> {
    let names: string[];
    if (artifactId === undefined) names = [...this.units.keys()];
    else {
      const u = this.unitOf(artifactId);
      // An id nobody knows yet may belong to a canvas still waiting for its first plan (a nested artifact); only those are waited for.
      names = u ? [u.name] : [...this.units.values()].filter((x) => x.planned === 0).map((x) => x.name);
    }
    return this.wait(names, stale);
  }

  /** Like `ready`, for the one canvas that holds this path. */
  readyPath(path: string): Promise<void> {
    const rel = this.relOf(path);
    if (rel === undefined) return Promise.resolve();
    // The folder itself (a multi-canvas hub dir) is every canvas.
    return this.wait(rel === "" ? [...this.units.keys()] : [this.units.has("") ? "" : rel.split("/")[0]!]);
  }

  /** True while a canvas that failed twice is being left alone. */
  private resting(u: Unit): boolean {
    return !!u.error && Date.now() < u.until;
  }

  /** Why a canvas that kept its last plan is now failing to plan (so its plan may be out of date), else undefined. */
  warnOf(artifactId: string): string | undefined {
    const u = this.unitOf(artifactId);
    return u?.plan ? u.error : undefined;
  }

  /** Every canvas that failed to plan, with why: for /healthz. */
  errors(): { canvas: string; message: string }[] {
    return [...this.units.values()].filter((u) => u.error).map((u) => ({ canvas: u.name || ".", message: u.error! }));
  }

  /** Why this canvas has no plan (it failed twice), else undefined. */
  errorOf(artifactId: string): string | undefined {
    const u = this.unitOf(artifactId);
    return u && !u.plan ? u.error : undefined;
  }

  /** Every canvas's plan so far, merged: what `planRender` of the whole folder gives, for the canvases planned already. */
  plan(): Plan {
    if (this.merged?.v === this.version) return this.merged.plan;
    const jobs: Plan["jobs"] = [], blocked: Plan["blocked"] = [], findings: Finding[] = [], manifests: Manifest[] = [];
    let artifacts = 0;
    const ids = new Set<string>();
    // The whole-folder planner sorts manifest paths, so "a/" comes before "a-b/".
    const order = [...this.units.values()].sort((a, b) => ((a.name + "/") < (b.name + "/") ? -1 : 1));
    for (const u of order) {
      const p = this.view(u);
      artifacts += p.artifacts;
      // V004: an id another canvas used first. Its pages are not checked and nothing of it renders.
      const dup = p.manifests.filter((m) => ids.has(m.art.id));
      for (const m of p.manifests) ids.add(m.art.id);
      if (!dup.length) {
        jobs.push(...p.jobs);
        blocked.push(...p.blocked);
        findings.push(...p.findings);
        manifests.push(...p.manifests);
        continue;
      }
      const roots = new Set(dup.map((m) => m.root)), dupIds = new Set(dup.map((m) => m.art.id));
      const under = (f: Finding) => dup.some((m) => { const r = fwd(relative(this.dir, m.root)); return r === "" || f.file === r || f.file.startsWith(`${r}/`); });
      jobs.push(...p.jobs.filter((j) => !roots.has(j.root)));
      blocked.push(...p.blocked.filter((b) => !(b.artifact && dupIds.has(b.artifact))));
      findings.push(...p.findings.filter((f) => !under(f)));
      for (const m of dup) findings.push({ code: "V004", severity: "error", file: fwd(relative(this.dir, join(m.root, "artifact.json"))), message: `Artifact id "${m.art.id}" is already used by another artifact in this repository; rename it.` });
      manifests.push(...p.manifests.map((m) => (roots.has(m.root) ? { ...m, valid: false } : m)));
    }
    const plan = { jobs, blocked, findings, artifacts, manifests };
    this.merged = { v: this.version, plan };
    return plan;
  }

  /** The plan of the one canvas that holds this artifact; empty when no canvas does (yet). Nothing of any other canvas is read. */
  planOf(artifactId: string): Plan {
    const u = this.unitOf(artifactId);
    return u ? this.view(u) : EMPTY;
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    void this.worker?.terminate();
    this.worker = undefined;
    for (const w of this.waiters) w.done();
    this.waiters.clear();
  }

  private wait(names: string[], stale = false): Promise<void> {
    const ok = () => names.every((n) => { const u = this.units.get(n); return !u || u.planned >= u.gen || (stale && !!u.plan) || this.resting(u); });
    if (ok() || this.closed) return Promise.resolve();
    for (const n of names) {
      const u = this.units.get(n);
      if (u && u.planned < u.gen) this.enqueue(u); // e.g. edited while it rested: nothing else queues it again
      this.front(n);
    }
    return new Promise((done) => this.waiters.add({ ok, done }));
  }

  /** The path under the hub, with "/" separators; watchers and git name the real path, which differs from `dir` when the hub is reached through a link. */
  private relOf(path: string): string | undefined {
    for (const base of new Set([this.dir, this.real])) {
      const rel = fwd(relative(base, resolve(path)));
      if (rel !== ".." && !rel.startsWith("../")) return rel;
    }
    return undefined;
  }

  private unitOf(artifactId: string): Unit | undefined {
    const all = [...this.units.values()];
    return all.find((u) => u.plan?.manifests.some((m) => m.art.id === artifactId)) ?? all.find((u) => u.id === artifactId);
  }

  /** A canvas's plan without the manifests `hidden` refuses. */
  private view(u: Unit): Plan {
    const p = u.plan;
    if (!p) return EMPTY;
    if (!this.opts.hidden) return p;
    const c = this.viewOf.get(p);
    if (c?.v === this.version) return c.plan;
    const hide = new Set(p.manifests.filter((m) => this.opts.hidden!(m.root)).map((m) => m.art.id));
    const plan = hide.size ? { ...p, manifests: p.manifests.filter((m) => !hide.has(m.art.id)), jobs: p.jobs.filter((j) => !j.artifact || !hide.has(j.artifact)), blocked: p.blocked.filter((b) => !b.artifact || !hide.has(b.artifact)) } : p;
    this.viewOf.set(p, { v: this.version, plan });
    return plan;
  }

  private sizeOf(name: string): number {
    try {
      return readdirSync(join(this.dir, name, "pages")).length;
    } catch {
      return 0;
    }
  }

  private idOf(name: string): string | undefined {
    try {
      const id = (JSON.parse(readFileSync(join(this.dir, name, "artifact.json"), "utf8").replace(/^﻿/, "")) as { id?: unknown }).id;
      return typeof id === "string" ? id : undefined;
    } catch {
      return undefined;
    }
  }

  private bump() {
    this.version++;
    this.settle();
  }

  private enqueue(u: Unit) {
    if (this.resting(u)) return this.settle(); // failed twice lately: the other canvases go first
    if (!u.queued && this.busy?.name !== u.name) {
      u.queued = true;
      this.queue.push(u.name);
    }
    this.pump();
  }

  private front(name: string) {
    if (this.queue.includes(name)) this.queue = [name, ...this.queue.filter((q) => q !== name)];
  }

  private settle() {
    for (const w of [...this.waiters])
      if (w.ok()) {
        this.waiters.delete(w);
        w.done();
      }
  }

  private pump(): void {
    if (this.busy || this.closed) return;
    const name = this.queue.shift();
    if (name === undefined) return;
    const u = this.units.get(name);
    if (!u) return this.pump();
    u.queued = false;
    const w = (this.worker ??= this.start());
    const id = ++this.seq;
    this.busy = { id, name, gen: u.gen, unit: u };
    this.timer = setTimeout(() => this.crash(w, id, "the plan took too long"), this.opts.timeoutMs ?? 120_000);
    w.postMessage({ id, dir: join(this.dir, name), prefix: name ? `${name}/` : "", noScripts: !!this.opts.noScripts });
  }

  /** Drops this worker first (the next canvas goes to a new one), then fails the plan it was on. */
  private crash(w: Worker, id: number, why: string) {
    if (this.worker === w) this.worker = undefined;
    void w.terminate();
    this.done(id, undefined, why);
  }

  private start(): Worker {
    const w = new Worker(workerUrl);
    w.unref();
    w.on("message", (m: { id: number; plan?: Plan; error?: string }) => this.done(m.id, m.plan, m.error));
    w.on("error", (e: Error) => this.worker === w && this.crash(w, this.busy?.id ?? -1, e.message));
    w.on("exit", () => this.worker === w && this.crash(w, this.busy?.id ?? -1, "the plan worker stopped"));
    return w;
  }

  private done(id: number, plan?: Plan, error?: string) {
    const b = this.busy;
    if (!b || b.id !== id) return;
    clearTimeout(this.timer);
    this.busy = undefined;
    const u = this.units.get(b.name);
    if (u && u !== b.unit) this.enqueue(u); // the folder was removed and made again while it was planned: that plan is not this canvas's
    else if (u) {
      if (plan) {
        u.plan = plan;
        u.fails = 0;
        u.error = undefined;
        u.backoff = 0;
        u.planned = b.gen;
        this.planned++;
      } else if (++u.fails >= 2 || u.backoff > 0) { // one try per edit once it has backed off
        // The last good plan stays; with none, the canvas says why it has none. It counts as planned, so nothing waits on it forever.
        u.error = error ?? "planning failed";
        u.backoff = Math.min((u.backoff || (this.opts.backoffMs ?? 300_000) / 2) * 2, 24 * 3_600_000);
        u.until = Date.now() + u.backoff;
        u.fails = 0;
        u.planned = b.gen;
        this.opts.onError?.(b.name, u.error);
      } else this.enqueue(u); // once more before it counts as failed
      if (u.gen > u.planned) this.enqueue(u);
    }
    this.bump();
    if (plan && u === b.unit) this.opts.onPlanned?.(b.name);
    this.pump();
  }
}
