import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { backup, openDb } from "../src/core/db/db.ts";
import { gc } from "../src/core/db/gc.ts";
import { claim, enqueue, fail, finish, MAX_RENDERS, prune, recover, startWorker } from "../src/core/db/jobs.ts";
import type { Job } from "../src/core/db/jobs.ts";
import { ContentStore } from "../src/core/store/store.ts";
import { renderKey } from "../src/core/render/render.ts";

const tmps: string[] = [];
afterAll(() => tmps.forEach((t) => rmSync(t, { recursive: true, force: true })));
const tmp = () => {
  const t = mkdtempSync(join(tmpdir(), "studio-db-"));
  tmps.push(t);
  return t;
};
const fresh = () => openDb(join(tmp(), "studio.db"));
const addRepo = (db: DatabaseSync, id = 1) =>
  db.prepare("INSERT INTO repos (id, owner, name, defaultBranch, private, state) VALUES (?, 'o', ?, 'main', 0, 'ready')").run(id, `r${id}`);

// ---- The schema on the ER frame, read from the frame itself ----

interface Want {
  cols: Map<string, { type?: string; nullable?: boolean; enumVals?: string[] }>;
  pk: string[];
  uq: string[][];
  fk: { from: string; table: string; cascade: boolean }[];
  idx: string[][];
  unindexed: string[];
}

function parseFrame(file: string): Map<string, Want> {
  const html = readFileSync(file, "utf8");
  const tables = new Map<string, Want>();
  const boxes = [...html.matchAll(/<b style="font-weight:600">(\w+)<\/b><span[^>]*>(.*?)<\/span>/g)].map((m) => [m[1]!, m[2]!.split("<br>")] as const);
  const extra = [...html.matchAll(/<tr><td>([\w ()0-9]+)<\/td><td><code>(.*?)<\/code>/g)].map((m) => [m[1]!.replace(/\s*\(.*\)/, ""), [m[2]!]] as const);
  expect(boxes.length).toBe(13);
  expect(extra.map((e) => e[0])).toEqual(["comparisons", "webhook_deliveries", "frame_text", "schema_migrations"]);
  for (const [name, lines] of [...boxes, ...extra]) {
    const t: Want = { cols: new Map(), pk: [], uq: [], fk: [], idx: [], unindexed: [] };
    tables.set(name, t);
    for (let seg of lines.flatMap((l) => l.split(" · "))) {
      seg = seg.trim();
      const list = /^(INDEX|UQ|PK) \((.+)\)$/.exec(seg);
      if (list) {
        const cols = list[2]!.split(", ");
        if (list[1] === "INDEX") t.idx.push(cols);
        else if (list[1] === "UQ") t.uq.push(cols);
        else t.pk = cols;
        continue;
      }
      seg = seg.replace(/\s*\([^)]*\)/g, "");
      const enumVals = /: (.+)$/.exec(seg)?.[1]!.split(" | ");
      seg = seg.replace(/: .+$/, "");
      const nullable = / NULL$/.test(seg);
      seg = seg.replace(/ NULL$/, "");
      const cascade = / ON DELETE CASCADE$/.test(seg);
      seg = seg.replace(/ ON DELETE CASCADE$/, "");
      const flag = / (PK|UQ)$/.exec(seg)?.[1];
      seg = seg.replace(/ (PK|UQ)$/, "");
      let type: string | undefined;
      const items = seg.split(", ").map((it) => {
        const typed = /^(\w+) (INTEGER|TEXT|BLOB|REAL)$/.exec(it);
        if (typed) [, it, type] = typed as unknown as [string, string, string];
        const un = /^(\w+) UNINDEXED$/.exec(it);
        if (un) t.unindexed.push((it = un[1]!));
        const fk = /^(\w+) → (\w+)$/.exec(it);
        if (fk) t.fk.push({ from: (it = fk[1]!), table: fk[2]!, cascade });
        expect(it).toMatch(/^\w+$/);
        return it;
      });
      for (const c of items) t.cols.set(c, { type, ...(nullable ? { nullable } : {}), ...(enumVals ? { enumVals } : {}) });
      if (flag === "PK") t.pk = items;
      if (flag === "UQ") t.uq.push(items);
    }
  }
  return tables;
}

describe("schema equals the ER frame", () => {
  for (const v of ["v2"]) {
    it(`matches docs/blueprint/project/${v}-ErSchema.dc.html`, () => {
      const want = parseFrame(resolve(import.meta.dirname, `../docs/blueprint/project/${v}-ErSchema.dc.html`));
      const db = fresh();
      const q = <T>(sql: string, ...a: string[]) => db.prepare(sql).all(...a) as T[];
      const have = q<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'frame_text_%'").map((r) => r.name);
      expect(have.sort()).toEqual([...want.keys()].sort());
      for (const [name, w] of want) {
        const info = q<{ name: string; type: string; notnull: number; pk: number }>(`PRAGMA table_info(${name})`);
        expect(info.map((c) => c.name).sort(), name).toEqual([...w.cols.keys()].sort());
        const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name) as { sql: string }).sql;
        for (const c of info) {
          const wc = w.cols.get(c.name)!;
          if (wc.type) expect(c.type, `${name}.${c.name}`).toBe(wc.type);
          if (wc.nullable) expect(c.notnull, `${name}.${c.name} NULL`).toBe(0);
          for (const e of wc.enumVals ?? []) expect(sql, `${name}.${c.name} allows ${e}`).toContain(`'${e}'`);
        }
        if (name === "frame_text") {
          expect(sql).toMatch(/USING fts5/i);
          for (const c of w.unindexed) expect(sql).toContain(`${c} UNINDEXED`);
          continue;
        }
        expect(info.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name), `${name} PK`).toEqual(w.pk);
        const fks = q<{ from: string; table: string; on_delete: string }>(`PRAGMA foreign_key_list(${name})`);
        // "Deleting a repository deletes its rows in every table": a repoId column is a key to repos even where the box does not draw the arrow.
        const wantFk = w.fk.map((f) => `${f.from}->${f.table}`);
        if (w.cols.has("repoId") && name !== "repos" && !wantFk.includes("repoId->repos")) wantFk.push("repoId->repos");
        expect(fks.map((f) => `${f.from}->${f.table}`).sort(), `${name} FKs`).toEqual(wantFk.sort());
        for (const f of fks) {
          // "Deleting a repository deletes its rows in every table"; the rest cascade where the frame says so.
          const cascade = f.table === "repos" || w.fk.find((x) => x.from === f.from)!.cascade;
          expect(f.on_delete, `${name}.${f.from}`).toBe(cascade ? "CASCADE" : f.table === "renders" ? "SET NULL" : "NO ACTION");
        }
        const idx = q<{ name: string; unique: number; origin: string }>(`PRAGMA index_list(${name})`);
        const cols = (i: string) => q<{ name: string }>(`PRAGMA index_info(${i})`).map((c) => c.name);
        expect(idx.filter((i) => i.origin === "c").map((i) => cols(i.name)), `${name} indexes`).toEqual(expect.arrayContaining(w.idx));
        expect(idx.filter((i) => i.origin === "c").length, `${name} index count`).toBe(w.idx.length);
        expect(idx.filter((i) => i.origin === "u").map((i) => cols(i.name)).sort(), `${name} unique`).toEqual([...w.uq].sort());
      }
      db.close();
    });
  }

  it("applies each migration once, in WAL mode with foreign keys on", () => {
    const file = join(tmp(), "studio.db");
    openDb(file).close();
    const db = openDb(file);
    expect(db.prepare("SELECT version FROM schema_migrations").all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }]);
    expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.close();
  });

  it("copies the database to studio.db.pre-v<version> before migrating, once per version change", () => {
    const file = join(tmp(), "studio.db");
    openDb(file, "1.0.0").close();
    expect(existsSync(`${file}.pre-v1.0.0`)).toBe(false); // first start: nothing to copy
    const db = openDb(file, "1.0.0");
    db.prepare("INSERT INTO schema_migrations (version, appliedAt) VALUES (99, 0)").run();
    db.close();
    expect(existsSync(`${file}.pre-v1.0.0`)).toBe(false); // same version, nothing pending: no copy
    openDb(file, "1.1.0").close();
    const copy = new DatabaseSync(`${file}.pre-v1.1.0`);
    expect(copy.prepare("SELECT count(*) AS n FROM schema_migrations WHERE version = 99").get()).toEqual({ n: 1 });
    copy.close();
  });

  it("refuses two migration files with the same number instead of skipping one", () => {
    const d = tmp();
    writeFileSync(join(d, "002_a.sql"), "CREATE TABLE a (x)");
    writeFileSync(join(d, "002_b.sql"), "CREATE TABLE b (x)");
    expect(() => openDb(join(tmp(), "studio.db"), undefined, d)).toThrow(/share number 2/);
  });

  describe("pre-upgrade copy with pending migrations", () => {
    const migs = (...sql: string[]) => {
      const d = tmp();
      sql.forEach((s, i) => writeFileSync(join(d, `${i + 1}_m.sql`), s));
      return d;
    };
    const rows = (f: string) => {
      const c = new DatabaseSync(f);
      const n = (c.prepare("SELECT count(*) AS n FROM t").get() as { n: number }).n;
      c.close();
      return n;
    };

    it("copies an old database that has no marker, because a migration is pending", () => {
      const file = join(tmp(), "studio.db");
      openDb(file, undefined, migs("CREATE TABLE t (a)")).close();
      expect(existsSync(`${file}.version`)).toBe(false);
      const two = migs("CREATE TABLE t (a)", "INSERT INTO t VALUES (1)");
      openDb(file, "2.0.0", two).close();
      expect(rows(`${file}.pre-v2.0.0`)).toBe(0);
      expect(readFileSync(`${file}.version`, "utf8")).toBe("2.0.0");
    });

    it("keeps the first copy when the same version starts again after a failed migration", () => {
      const file = join(tmp(), "studio.db");
      openDb(file, "1.0.0", migs("CREATE TABLE t (a)")).close();
      const bad = migs("CREATE TABLE t (a)", "INSERT INTO t VALUES (1); THIS IS NOT SQL");
      expect(() => openDb(file, "2.0.0", bad)).toThrow();
      expect(existsSync(`${file}.pre-v2.0.0`)).toBe(true); // copied before the migration ran
      expect(readFileSync(`${file}.version`, "utf8")).toBe("1.0.0"); // marker not advanced
      const c = new DatabaseSync(file);
      c.exec("INSERT INTO t VALUES (7)");
      c.close();
      openDb(file, "2.0.0", migs("CREATE TABLE t (a)", "INSERT INTO t VALUES (1)")).close();
      expect(rows(`${file}.pre-v2.0.0`)).toBe(0); // never overwritten
      expect(readFileSync(`${file}.version`, "utf8")).toBe("2.0.0");
    });

    it("keeps only the newest 3 copies", () => {
      const file = join(tmp(), "studio.db");
      openDb(file, "1.0.0", migs("CREATE TABLE t (a)")).close();
      for (const [i, v] of ["1.1.0", "1.2.0", "1.3.0", "1.4.0"].entries()) {
        openDb(file, v, migs("CREATE TABLE t (a)")).close();
        utimesSync(`${file}.pre-v${v}`, 1000 + i, 1000 + i); // distinct ages, oldest first
      }
      expect(readdirSync(dirname(file)).filter((f) => f.includes(".pre-v")).sort()).toEqual(["studio.db.pre-v1.2.0", "studio.db.pre-v1.3.0", "studio.db.pre-v1.4.0"]);
    });
  });

  it("deleting a repository deletes its rows in every table", async () => {
    const db = fresh();
    addRepo(db, 1);
    addRepo(db, 2);
    db.prepare("INSERT INTO users (id, githubId, login, createdAt) VALUES (1, 1, 'u', 0)").run();
    for (const repo of [1, 2]) {
      db.prepare("INSERT INTO renders (renderKey, repoId, engine, w, h, state) VALUES (?, ?, 'e', 1, 1, 'ok')").run(`k${repo}`, repo);
      db.prepare("INSERT INTO snapshot_frames (repoId, treeSha, pageId, frameId, renderKey, src, srcBlob, x, y, w, h, title) VALUES (?, 't', 'p', 'f', ?, 's', 'b', 0, 0, 1, 1, 'f')").run(repo, `k${repo}`);
      db.prepare("INSERT INTO snapshots (repoId, root, treeSha, valid) VALUES (?, '.', 't', 1)").run(repo);
      db.prepare("INSERT INTO comments (repoId, artifactId, sha, pageId, frameId, frameHash, authorId, body) VALUES (?, 'a', 's', 'p', 'f', 'h', 1, 'b')").run(repo);
      const rv = db.prepare("INSERT INTO reviews (repoId, artifactId, sha, verdict, authorId, body, createdAt) VALUES (?, 'a', 's', 'approved', 1, '', 0)").run(repo);
      db.prepare("INSERT INTO review_frames (reviewId, pageId, frameId) VALUES (?, 'p', 'f')").run(rv.lastInsertRowid);
      db.prepare("INSERT INTO comparisons (repoId, pageId, baseTree, headTree, engine, result, createdAt) VALUES (?, 'p', 't', 't', 'e', '{}', 0)").run(repo);
      db.prepare("INSERT INTO frame_text (renderKey, title, text) VALUES (?, 'f', 'x')").run(`k${repo}`);
      enqueue(db, { kind: "fetch", key: `fetch:${repo}`, repoId: repo, priority: 3 });
    }
    db.prepare("DELETE FROM repos WHERE id = 1").run();
    for (const t of ["renders", "snapshot_frames", "snapshots", "comments", "reviews", "review_frames", "comparisons", "jobs"])
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get(), t).toEqual({ n: 1 });
    // frame_text (FTS5) cannot cascade; gc removes the deleted repository's search text.
    await gc(db, new ContentStore(join(tmp(), "store")));
    expect(db.prepare("SELECT renderKey FROM frame_text").all()).toEqual([{ renderKey: "k2" }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM comparisons").get()).toEqual({ n: 1 });
    db.close();
  });

  it("gc drops comparisons whose side lost its renders, and webhook deliveries over 7 days old", async () => {
    const db = fresh();
    addRepo(db, 1);
    db.prepare("INSERT INTO renders (renderKey, repoId, engine, w, h, state) VALUES ('k', 1, 'e', 1, 1, 'ok')").run();
    db.prepare("INSERT INTO snapshot_frames (repoId, treeSha, pageId, frameId, renderKey, src, srcBlob, x, y, w, h, title) VALUES (1, 'a', 'p', 'f', 'k', 's', 'b', 0, 0, 1, 1, 'f')").run();
    for (const head of ["a", "gone"]) db.prepare("INSERT INTO comparisons (repoId, pageId, baseTree, headTree, engine, result, createdAt) VALUES (1, 'p', 'a', ?, 'e', '{}', 0)").run(head);
    const t = Math.floor(Date.now() / 1000);
    db.prepare("INSERT INTO webhook_deliveries (id, receivedAt) VALUES ('old', ?), ('new', ?)").run(t - 8 * 86400, t);
    await gc(db, new ContentStore(join(tmp(), "store")));
    expect(db.prepare("SELECT headTree FROM comparisons").all()).toEqual([{ headTree: "a" }]);
    expect(db.prepare("SELECT id FROM webhook_deliveries").all()).toEqual([{ id: "new" }]);
    db.close();
  });

  it("two processes opening a fresh data folder at once both start", async () => {
    const file = join(tmp(), "studio.db");
    const url = pathToFileURL(resolve(import.meta.dirname, "../src/core/db/db.ts")).href;
    const codes = await Promise.all(
      Array.from({ length: 4 }, () => {
        const c = spawn(process.execPath, ["--input-type=module", "-e", `import { openDb } from ${JSON.stringify(url)}; openDb(${JSON.stringify(file)}).close();`], { stdio: "inherit" });
        return new Promise((r) => c.on("exit", r));
      }),
    );
    expect(codes).toEqual([0, 0, 0, 0]);
  });
});

// ---- Job queue ----

describe("job queue", () => {
  it("joins a repeated key instead of adding a second job, and moves it up to the higher priority", () => {
    const db = fresh();
    const a = enqueue(db, { kind: "render", key: "render:x", priority: 3 });
    const b = enqueue(db, { kind: "render", key: "render:x", priority: 0 });
    expect(b.id).toBe(a.id);
    expect(b.priority).toBe(0);
    expect(enqueue(db, { kind: "render", key: "render:x", priority: 2 }).priority).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM jobs").get()).toEqual({ n: 1 });
    db.close();
  });

  it("takes the lowest priority number first, oldest first, and runs at most two render jobs at once", () => {
    const db = fresh();
    for (const [key, p] of [["a", 3], ["b", 1], ["c", 1], ["d", 0]] as const) enqueue(db, { kind: "render", key, priority: p });
    expect(claim(db)!.key).toBe("d");
    expect(claim(db)!.key).toBe("b");
    expect(MAX_RENDERS).toBe(2);
    expect(claim(db)).toBeUndefined();
    enqueue(db, { kind: "fetch", key: "f", priority: 3 });
    expect(claim(db)!.key).toBe("f"); // other kinds are not held back by the render cap
    db.close();
  });

  it("lets a worker raise the render cap (the local viewer renders on half the cores)", () => {
    const db = fresh();
    for (const key of ["a", "b", "c", "d"]) enqueue(db, { kind: "render", key, priority: 0 });
    for (let i = 0; i < 3; i++) expect(claim(db, undefined, 3)).toBeDefined();
    expect(claim(db, undefined, 3)).toBeUndefined();
    db.close();
  });

  it("lets another repository's job go ahead of a repository that already has one running", () => {
    const db = fresh();
    addRepo(db, 1);
    addRepo(db, 2);
    enqueue(db, { kind: "render", key: "1a", repoId: 1, priority: 0 });
    enqueue(db, { kind: "render", key: "1b", repoId: 1, priority: 0 });
    enqueue(db, { kind: "render", key: "2a", repoId: 2, priority: 2 });
    expect(claim(db)!.key).toBe("1a");
    expect(claim(db)!.key).toBe("2a");
    db.close();
  });

  it("retries with backoff, then fails for good; a failed key can be queued again", () => {
    const db = fresh();
    const { id } = enqueue(db, { kind: "fetch", key: "k", priority: 3 });
    const at = (n: number) => db.prepare("SELECT * FROM jobs WHERE id = ?").get(n) as unknown as Job;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const j = claim(db, at(id).runAfter)!;
      expect(j.attempts).toBe(attempt);
      fail(db, id, "boom");
      expect(at(id).state).toBe(attempt < 3 ? "queued" : "failed");
      if (attempt < 3) expect(claim(db, at(id).runAfter - 1)).toBeUndefined(); // waits out the backoff
    }
    expect(at(id).error).toBe("boom");
    expect(enqueue(db, { kind: "fetch", key: "k", priority: 3 })).toMatchObject({ id, state: "queued", attempts: 0, error: null });
    db.close();
  });

  it("deletes finished rows after 7 days", () => {
    const db = fresh();
    const { id } = enqueue(db, { kind: "fetch", key: "k", priority: 3 });
    claim(db);
    finish(db, id);
    const t = Math.floor(Date.now() / 1000);
    expect(prune(db, t + 6 * 86400)).toBe(0);
    expect(prune(db, t + 8 * 86400)).toBe(1);
    db.close();
  });

  it("a worker runs jobs to done", async () => {
    const db = fresh();
    const ran: string[] = [];
    const w = startWorker(db, { fetch: async (j) => void ran.push(j.key) }, { idleMs: 20 });
    enqueue(db, { kind: "fetch", key: "a", priority: 3 });
    enqueue(db, { kind: "fetch", key: "b", priority: 3 });
    await until(() => ran.length === 2);
    await w.stop();
    expect(db.prepare("SELECT key, state FROM jobs ORDER BY key").all()).toEqual([{ key: "a", state: "done" }, { key: "b", state: "done" }]);
    db.close();
  });

  it("a killed process resumes its jobs: running rows go back to the queue at start-up and run to done", async () => {
    const dir = tmp();
    const file = join(dir, "studio.db");
    const url = (p: string) => pathToFileURL(resolve(import.meta.dirname, p)).href;
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { openDb } from ${JSON.stringify(url("../src/core/db/db.ts"))};
         import { enqueue, startWorker } from ${JSON.stringify(url("../src/core/db/jobs.ts"))};
         const db = openDb(${JSON.stringify(file)});
         enqueue(db, { kind: "fetch", key: "a", priority: 1 });
         enqueue(db, { kind: "fetch", key: "b", priority: 1 });
         startWorker(db, { fetch: () => { console.log("started"); return new Promise(() => {}); } }, { idleMs: 20 });`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    await until(() => (out.match(/started/g) ?? []).length === 2);
    const exited = new Promise((r) => child.on("exit", r));
    child.kill("SIGKILL");
    await exited;

    const db = openDb(file);
    expect(db.prepare("SELECT key, state FROM jobs ORDER BY key").all()).toEqual([{ key: "a", state: "running" }, { key: "b", state: "running" }]);
    const ran: string[] = [];
    const w = startWorker(db, { fetch: async (j) => void ran.push(j.key) }, { idleMs: 20 });
    await until(() => ran.length === 2);
    await w.stop();
    expect(db.prepare("SELECT key, state, attempts FROM jobs ORDER BY key").all()).toEqual([
      { key: "a", state: "done", attempts: 2 },
      { key: "b", state: "done", attempts: 2 },
    ]);
    db.close();
  });

  it("a job that kills the process on every attempt ends failed instead of looping", () => {
    const db = fresh();
    const { id } = enqueue(db, { kind: "fetch", key: "k", priority: 3 });
    for (let i = 0; i < 3; i++) {
      recover(db);
      claim(db, Number.MAX_SAFE_INTEGER);
    }
    recover(db);
    expect(db.prepare("SELECT state FROM jobs WHERE id = ?").get(id)).toEqual({ state: "failed" });
    db.close();
  });
});

// ---- Content store ----

describe("backup", () => {
  it("writes a consistent copy while the database is open, and replaces an older copy", () => {
    const d = tmp();
    const db = openDb(join(d, "studio.db"));
    db.exec("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1)");
    backup(db, join(d, "b.db"));
    db.exec("INSERT INTO t VALUES (2)");
    backup(db, join(d, "b.db"));
    db.close();
    const copy = new DatabaseSync(join(d, "b.db"));
    expect((copy.prepare("SELECT count(*) AS n FROM t").get() as { n: number }).n).toBe(2);
    copy.close();
  });

  it("refuses the live database as target, and keeps the old backup when the copy fails", () => {
    const d = tmp();
    const db = openDb(join(d, "studio.db"));
    expect(() => backup(db, join(d, "studio.db"))).toThrow(/live database/);
    writeFileSync(join(d, "b.db"), "old");
    expect(() => backup(db, join(d, "no-such-dir", "b.db"))).toThrow();
    backup(db, join(d, "b.db"));
    db.close();
    expect(readdirSync(d).filter((f) => f.includes(".tmp-"))).toEqual([]);
  });
});

describe("backup through a symlinked path", () => {
  it("refuses the live database reached by a symlinked folder or file, in either direction", () => {
    const d = tmp();
    mkdirSync(join(d, "real"));
    symlinkSync(join(d, "real"), join(d, "link"));
    const db = openDb(join(d, "link", "studio.db")); // opened through the symlink
    expect(() => backup(db, join(d, "real", "studio.db"))).toThrow(/live database/);
    expect(() => backup(db, join(d, "link", "studio.db"))).toThrow(/live database/);
    db.close();
    const db2 = openDb(join(d, "real", "studio.db"));
    expect(() => backup(db2, join(d, "link", "studio.db"))).toThrow(/live database/);
    symlinkSync(join(d, "real", "studio.db"), join(d, "alias.db"));
    expect(() => backup(db2, join(d, "alias.db"))).toThrow(/live database/);
    db2.close();
  });
});

describe("restore", () => {
  it("a backup copied back as studio.db opens with its rows, and the store still serves what they point to", async () => {
    const d = tmp();
    const db = openDb(join(d, "studio.db"));
    const cs = new ContentStore(join(d, "store"));
    const h = cs.put(Buffer.from("png"));
    db.exec("CREATE TABLE t (x TEXT)");
    db.prepare("INSERT INTO t VALUES (?)").run(h);
    backup(db, join(d, "nightly.db"));
    db.close();
    rmSync(join(d, "studio.db"));
    rmSync(join(d, "studio.db-wal"), { force: true });
    rmSync(join(d, "studio.db-shm"), { force: true });
    copyFileSync(join(d, "nightly.db"), join(d, "studio.db"));
    const back = openDb(join(d, "studio.db"));
    const row = back.prepare("SELECT x FROM t").get() as { x: string };
    expect(row.x).toBe(h);
    expect(cs.has(row.x)).toBe(true);
    back.close();
  });
});

describe("content store", () => {
  it("stores by SHA-256, is safe to repeat, and refuses anything that is not a hash", async () => {
    const cs = new ContentStore(join(tmp(), "store"));
    const h = cs.put(Buffer.from("hello"));
    expect(h).toBe("sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    expect(cs.put(Buffer.from("hello"))).toBe(h);
    expect(cs.has(h)).toBe(true);
    const chunks: Buffer[] = [];
    for await (const c of cs.get(h)) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe("hello");
    expect([...cs.list()].map((f) => f.hash)).toEqual([h]);
    expect(() => cs.path("sha256:../../etc/passwd")).toThrow(/not a content hash/);
    // A repeat write refreshes the file's time, so gc's grace period covers a row about to point at it.
    utimesSync(cs.path(h), new Date(0), new Date(0));
    cs.put(Buffer.from("hello"));
    expect([...cs.list()][0]!.mtimeMs).toBeGreaterThan(Date.now() - 60_000);
  });

  it("a render key does not change when an asset is asked for twice", () => {
    const d = { path: "s.css", blob: "b" };
    expect(renderKey("e", 1, 1, "s", [d, d])).toBe(renderKey("e", 1, 1, "s", [d]));
  });
});

async function until(ok: () => boolean, ms = 10_000) {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}
