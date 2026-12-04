// One SQLite file (data/studio.db), WAL mode, foreign keys on; numbered SQL files in ./migrations applied at start-up, one transaction each.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS = join(import.meta.dirname, "migrations");

export const now = () => Math.floor(Date.now() / 1000);

/** Runs fn in one write transaction (BEGIN IMMEDIATE takes the write lock up front, so two processes cannot interleave). */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** Opens a SQLite file in WAL mode with a 5 s busy timeout, foreign keys on and no migrations (creates its folder). */
export function openWal(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { timeout: 5000 });
  // Switching a fresh file to WAL needs an exclusive lock, and SQLite does not run the busy timeout for that switch when other
  // connections are opening the same file (it fails at once with "database is locked"), so wait for it here.
  for (const end = Date.now() + 5000; ; ) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      break;
    } catch (e) {
      if (!/locked|busy/i.test((e as Error).message) || Date.now() > end) {
        db.close();
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  db.exec("PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL");
  return db;
}

/** With `version`, an existing database is first copied to studio.db.pre-v<version> when migrations are pending or the version changed (see copyBeforeUpgrade). `dir` is for tests. */
export function openDb(file: string, version?: string, dir = MIGRATIONS): DatabaseSync {
  const existed = file !== ":memory:" && existsSync(file);
  const db = openWal(file);
  const keep = version && existed && file !== ":memory:";
  try {
    if (keep) copyBeforeUpgrade(db, file, version, dir);
    migrate(db, dir);
    // The marker is written only once migrations succeeded, so a failed upgrade is tried again (and copied again, never overwritten).
    if (version && file !== ":memory:") writeFileSync(`${file}.version`, version);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/** SQLite reports the live file with symlinks resolved (/var -> /private/var on macOS), so resolve the target too; a target that does not exist yet is resolved by its folder. */
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    try {
      return join(realpathSync(dirname(resolve(p))), basename(p));
    } catch {
      return resolve(p);
    }
  }
};

/** A consistent copy of a running database at `to`. It is written under a temporary name and renamed, so a failed copy keeps the old backup. */
export function backup(db: DatabaseSync, to: string): void {
  const live = (db.prepare("PRAGMA database_list").all() as { name: string; file: string }[]).find((d) => d.name === "main")?.file;
  // real(live) is defensive: SQLite already reports the file with symlinks resolved on macOS and Linux; real(to) is what the test guards.
  if (live && real(live) === real(to)) throw new Error("backup target is the live database");
  const tmp = `${to}.tmp-${process.pid}`;
  rmSync(tmp, { force: true });
  try {
    db.prepare("VACUUM INTO ?").run(tmp);
    renameSync(tmp, to);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Copies an existing database to <file>.pre-v<version> when migrations are pending or the version changed; keeps the newest 3 copies. */
function copyBeforeUpgrade(db: DatabaseSync, file: string, version: string, dir: string): void {
  const marker = `${file}.version`;
  const seen = existsSync(marker) ? readFileSync(marker, "utf8").trim() : "";
  const applied = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'schema_migrations'").get()
    ? new Set((db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version))
    : new Set<number>();
  const pending = migrationFiles(dir).some((f) => !applied.has(parseInt(f)));
  if (!pending && seen === version) return;
  const copy = `${file}.pre-v${version}`;
  // VACUUM INTO is a consistent copy of a WAL database; it refuses an existing target, so the first copy is never overwritten.
  if (!existsSync(copy)) db.prepare("VACUUM INTO ?").run(copy);
  const base = basename(file);
  const copies = readdirSync(dirname(file))
    .filter((f) => f.startsWith(`${base}.pre-v`))
    .map((f) => ({ f, t: statSync(join(dirname(file), f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const c of copies.slice(3)) rmSync(join(dirname(file), c.f));
}

const migrationFiles = (dir: string) => {
  const files = readdirSync(dir)
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort((a, b) => parseInt(a) - parseInt(b));
  // Two files with one number would apply only the first and skip the other silently (a stale build copy did that once).
  const dup = files.find((f, i) => i > 0 && parseInt(f) === parseInt(files[i - 1] ?? ""));
  if (dup) throw new Error(`two migrations share number ${parseInt(dup)} in ${dir}; remove the stale one (rebuild clears dist)`);
  return files;
};

export function migrate(db: DatabaseSync, dir = MIGRATIONS): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, appliedAt INTEGER NOT NULL)");
  for (const f of migrationFiles(dir)) {
    const version = parseInt(f);
    tx(db, () => {
      // Checked inside the write lock: two processes opening a fresh data folder at once apply each migration once.
      if (db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(version)) return;
      db.exec(readFileSync(join(dir, f), "utf8"));
      db.prepare("INSERT INTO schema_migrations (version, appliedAt) VALUES (?, ?)").run(version, now());
    });
  }
}
