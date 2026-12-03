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
  /** Bumped by every change; a plan finished for an older one is planned again. */
  gen: number;
  planned: number;
  queued: boolean;
}

const workerUrl = new URL(import.meta.url.endsWith(".ts") ? "./plan-worker.ts" : "./plan-worker.js", import.meta.url);
const EMPTY: Plan = { jobs: [], blocked: [], findings: [], artifacts: 0, manifests: [] };
const fwd = (p: string) => p.split(sep).join("/");

export interface PlannerOptions {
  /** A canvas whose manifest this says yes to is left out of every plan (a repository with no origin, #59). */
  hidden?: (root: string) => boolean;
  /** Called with the folder name after each canvas finishes planning. */
  onPlanned?: (name: string) => void;
  onError?: (name: string, message: string) => void;
}

export class HubPlanner {
  readonly dir: string;
  private real: string;
  private units = new Map<string, Unit>();
  private queue: string[] = [];
  private busy?: { id: number; name: string; gen: number };
  private worker?: Worker;
  private seq = 0;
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
    for (const n of names) {
      let u = this.units.get(n);
      if (!u) this.units.set(n, (u = { name: n, gen: 1, planned: 0, queued: false }));
      u.id = this.idOf(n);
      if (u.planned === 0) this.enqueue(u);
    }
    this.bump();
  }

  /** The canvas that holds this path changed: plan that canvas again. A folder directly in the hub is also looked for again (a canvas added or removed). */
  invalidate(path: string): void {
    const rel = this.relOf(path);
    if (rel === undefined) return;
    if (rel === "") return this.invalidateAll(); // the folder itself, e.g. the git root of a one-repository folder
    const parts = rel.split("/");
    const known = this.units.get("") ?? this.units.get(parts[0]!);
    if (!known && parts.length === 1 && !this.units.has("")) return this.refresh(); // a folder in the hub came: planned once, as new
    const u = known;
    if (!u) return;
    if (parts.length === 1 && u.name && !existsSync(join(this.dir, u.name))) return this.refresh(); // a folder in the hub went
    // Also while its first plan runs: that plan may have read the files before this change, so it is planned again after.
    u.gen++;
    u.id = this.idOf(u.name);
    this.enqueue(u);
    this.bump();
  }

  /** Plans every canvas again (a process with no file watcher). */
  invalidateAll(): void {
    this.refresh();
    for (const u of this.units.values()) {
      u.gen++;
      this.enqueue(u);
    }
    this.bump();
  }

  /** Resolves when the canvas with this artifact id (or, with none, every canvas) has a plan that is not out of date. */
  ready(artifactId?: string): Promise<void> {
    let names: string[];
    if (artifactId === undefined) names = [...this.units.keys()];
    else {
      const u = this.unitOf(artifactId);
      // An id nobody knows yet may belong to a canvas still waiting for its first plan (a nested artifact); only those are waited for.
      names = u ? [u.name] : [...this.units.values()].filter((x) => x.planned === 0).map((x) => x.name);
    }
    const ok = () => names.every((n) => { const u = this.units.get(n); return !u || u.planned >= u.gen; });
    if (ok() || this.closed) return Promise.resolve();
    for (const n of names) this.front(n);
    return new Promise((done) => this.waiters.add({ ok, done }));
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
    void this.worker?.terminate();
    this.worker = undefined;
    for (const w of this.waiters) w.done();
    this.waiters.clear();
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
    this.busy = { id: ++this.seq, name, gen: u.gen };
    w.postMessage({ id: this.busy.id, dir: join(this.dir, name), prefix: name ? `${name}/` : "" });
  }

  private start(): Worker {
    const w = new Worker(workerUrl);
    w.unref();
    w.on("message", (m: { id: number; plan?: Plan; error?: string }) => this.done(m.id, m.plan, m.error));
    // A crashed worker fails the plan it was on; the next one starts a new worker.
    w.on("error", (e: Error) => this.done(this.busy?.id ?? -1, undefined, e.message));
    w.on("exit", () => {
      if (this.worker === w) this.worker = undefined;
      if (this.busy) this.done(this.busy.id, undefined, "the plan worker stopped");
    });
    return w;
  }

  private done(id: number, plan?: Plan, error?: string) {
    const b = this.busy;
    if (!b || b.id !== id) return;
    this.busy = undefined;
    const u = this.units.get(b.name);
    if (u) {
      // A failed plan leaves the last good one in place; the canvas counts as planned so nothing waits on it forever.
      if (plan) {
        u.plan = plan;
        this.planned++;
      } else this.opts.onError?.(b.name, error ?? "planning failed");
      u.planned = b.gen;
      if (u.gen > b.gen) this.enqueue(u);
    }
    this.bump();
    if (u) this.opts.onPlanned?.(b.name);
    this.pump();
  }
}
