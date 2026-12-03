// Hosted viewer: one local-mode Studio per added repository, served from an export of its default branch's tree (the mirror is bare and blob-less).
// The hosted app checks access first and then hands the request to that Studio, so the viewer routes are the same code in both modes.
// Each repo has a slot: at most one build at a time, requests borrow ("lease") the Studio, and a replaced Studio is closed only after its leases are returned.
import { existsSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { checkout, treeAt, validRef } from "../../core/compare/git.ts";
import { openDb } from "../../core/db/db.ts";
import { gc } from "../../core/db/gc.ts";
import { authEnv } from "../../core/git/mirror.ts";
import type { Renderer } from "../../core/render/render.ts";
import { ContentStore } from "../../core/store/store.ts";
import { buildApp } from "../app.ts";
import type { Studio } from "../app.ts";
import type { Sink } from "../log.ts";
import type { ServerEvent } from "../types.ts";

export interface ViewRepo {
  id: number;
  owner: string;
  name: string;
  defaultBranch: string;
}

interface Open {
  studio: Studio;
  tree: string;
  leases: number;
  retired: boolean;
  onIdle?: () => void;
}
interface Slot {
  /** What the last build produced; the next request after `fresh` is cleared looks at the branch again. */
  cur?: Open;
  fresh: boolean;
  pending?: Promise<Open | undefined>;
  subs: Map<(e: ServerEvent) => void, (() => void) | undefined>;
  used: number;
}

const DRAIN_MS = 10_000;
const TREE_DIR = /^[0-9a-f]{40,64}$/;

/** Deletes the symlinks of an exported tree: a link in a repository must never point a render or a source view at a file outside it. */
function stripLinks(dir: string) {
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) if (f.isSymbolicLink()) unlinkSync(join(f.parentPath, f.name));
}

export function viewers(o: { data: string; mirror: (id: number) => string; idleMs?: number; drainMs?: number; disk?: () => number; log?: Sink }) {
  // shortcut: one Renderer is shared by every repo for the life of the process.
  let renderer: Renderer | undefined;
  const slots = new Map<number, Slot>();
  const base = (id: number) => join(o.data, "view", String(Number(id)));
  const slotOf = (id: number) => {
    let s = slots.get(id);
    if (!s) slots.set(id, (s = { fresh: false, subs: new Map(), used: Date.now() }));
    return s;
  };

  const attach = (s: Slot, studio: Studio | undefined) => {
    for (const [fn, off] of s.subs) {
      off?.();
      s.subs.set(fn, studio?.subscribe(fn));
    }
  };

  /** Stops the Studio's own listeners, waits for the requests using it (at most drainMs), then closes it and removes the tree folder it served. */
  const retire = async (id: number, old: Open | undefined, s?: Slot) => {
    if (!old || old.retired) return;
    old.retired = true;
    if (s) for (const [fn, off] of s.subs) (off?.(), s.subs.set(fn, undefined));
    if (old.leases > 0) await new Promise<void>((res) => ((old.onIdle = res), setTimeout(res, o.drainMs ?? DRAIN_MS).unref()));
    await old.studio.close().catch(() => undefined);
    if (TREE_DIR.test(old.tree)) rmSync(join(base(id), "tree", old.tree), { recursive: true, force: true });
  };

  /** Looks at the branch now and builds a Studio when its tree differs from the one served. */
  async function refresh(r: ViewRepo, token: () => Promise<string>): Promise<Open | undefined> {
    const s = slotOf(r.id);
    const ref = `refs/heads/${r.defaultBranch}`;
    const tree = (await validRef(ref)) ? await treeAt(o.mirror(r.id), ref, "") : undefined;
    if (!tree) {
      const old = s.cur;
      s.cur = undefined;
      s.fresh = true;
      await retire(r.id, old, s);
      return undefined;
    }
    if (s.cur && s.cur.tree === tree && !s.cur.retired) {
      s.fresh = true;
      return s.cur;
    }
    const old = s.cur;
    s.cur = undefined; // requests wait for the new build; none is handed the old Studio while it drains
    await retire(r.id, old, s);
    const dir = await checkout(o.mirror(r.id), tree, join(base(r.id), "tree"), authEnv(await token()));
    stripLinks(dir);
    const { Renderer } = await import("../../core/render/render.ts"); // Playwright loads on the first render, not at startup (#74)
    renderer ??= new Renderer();
    const studio = await buildApp({ dir, data: join(base(r.id), "data"), renderer, repo: { id: r.id, owner: r.owner, name: r.name }, disk: o.disk, log: o.log });
    const next: Open = { studio, tree, leases: 0, retired: false };
    s.cur = next;
    s.fresh = true;
    attach(s, studio);
    if (old) for (const fn of s.subs.keys()) fn({ type: "reload" }); // a viewer that is open fetches again
    return next;
  }

  /** The repo's current Open, leased to the caller (who must return it); undefined when the branch has no tree. */
  async function lease(r: ViewRepo, token: () => Promise<string>): Promise<Open | undefined> {
    const s = slotOf(r.id);
    s.used = Date.now();
    for (let i = 0; i < 3; i++) {
      let got: Open | undefined;
      if (s.fresh && s.cur && !s.cur.retired) got = s.cur;
      else {
        s.pending ??= refresh(r, token).finally(() => (s.pending = undefined));
        got = await s.pending;
        if (!got) return undefined;
      }
      if (!got.retired) {
        got.leases++;
        return got;
      }
    }
    throw new Error("the viewer kept changing; try again");
  }
  const release = (g: Open) => {
    if (--g.leases === 0) g.onIdle?.();
  };

  const sweep = async (now = Date.now()) => {
    for (const [id, s] of slots) {
      if (!s.cur || s.pending || s.subs.size || s.cur.leases || now - s.used < (o.idleMs ?? 600_000)) continue;
      const old = s.cur;
      s.cur = undefined;
      s.fresh = false;
      await retire(id, old, s); // the tree folder goes; the next request exports it again, the renders stay in the data folder
    }
  };
  const timer = setInterval(() => void sweep().catch(() => undefined), 60_000).unref();

  return {
    /** Runs fn with the repo's Studio, which stays open until fn is done. Undefined (fn not run) when the repo's default branch has no tree. */
    async use<T>(r: ViewRepo, token: () => Promise<string>, fn: (studio: Studio) => Promise<T>): Promise<T | undefined> {
      const g = await lease(r, token);
      if (!g) return undefined;
      try {
        return await fn(g.studio);
      } finally {
        release(g);
      }
    },
    /** Events of the repo's Studio, now and after every swap (a swap also sends "reload"). Returns the way to stop. */
    subscribe(id: number, fn: (e: ServerEvent) => void): () => void {
      const s = slotOf(id);
      s.subs.set(fn, s.cur?.studio.subscribe(fn));
      return () => {
        s.subs.get(fn)?.();
        s.subs.delete(fn);
      };
    },
    /** The branch moved: the next request, or right now when someone is watching, looks at it again. */
    async changed(r: ViewRepo, token: () => Promise<string>): Promise<void> {
      const s = slotOf(r.id);
      s.fresh = false;
      if (s.subs.size) await (s.pending ??= refresh(r, token).finally(() => (s.pending = undefined)));
    },
    sweep,
    /** Collects garbage in every repo's own data folder (each is its own database and store); returns the files removed. */
    async gc(): Promise<number> {
      let files = 0;
      if (!existsSync(join(o.data, "view"))) return 0;
      for (const d of readdirSync(join(o.data, "view"))) {
        const data = join(base(Number(d)), "data");
        if (!existsSync(join(data, "studio.db"))) continue;
        const db = openDb(join(data, "studio.db"));
        try {
          files += (await gc(db, new ContentStore(join(data, "store")), Date.now(), o.disk)).files;
        } finally {
          db.close();
        }
      }
      return files;
    },
    /** Closes the repo's Studio and deletes its exported trees, renders and data. */
    async drop(id: number): Promise<void> {
      const s = slots.get(id);
      slots.delete(id);
      if (s) {
        await s.pending?.catch(() => undefined);
        await retire(id, s.cur, s);
        s.subs.clear();
      }
      rmSync(base(id), { recursive: true, force: true });
    },
    close: async () => {
      clearInterval(timer);
      for (const [id, s] of slots) await retire(id, s.cur, s);
      slots.clear();
      await renderer?.close();
    },
  };
}
