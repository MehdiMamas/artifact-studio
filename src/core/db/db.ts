// One SQLite file (data/studio.db), WAL mode, foreign keys on; numbered SQL files in ./migrations applied at start-up, one transaction each.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

/** With `version`, a changed version (kept in studio.db.version) first copies an existing database to studio.db.pre-v<version>, before migrations run. */
export function openDb(file: string, version?: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const existed = file !== ":memory:" && existsSync(file);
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
  if (version && file !== ":memory:") {
    const marker = `${file}.version`;
    if (existed && (existsSync(marker) ? readFileSync(marker, "utf8").trim() : "") !== version) {
      const copy = `${file}.pre-v${version}`;
      // VACUUM INTO is a consistent copy of a WAL database; it refuses an existing target, so the first copy is never overwritten.
      if (!existsSync(copy)) db.prepare("VACUUM INTO ?").run(copy);
    }
    writeFileSync(marker, version);
  }
  migrate(db);
  return db;
}

export function migrate(db: DatabaseSync, dir = MIGRATIONS): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, appliedAt INTEGER NOT NULL)");
  const files = readdirSync(dir)
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort((a, b) => parseInt(a) - parseInt(b));
  for (const f of files) {
    const version = parseInt(f);
    tx(db, () => {
      // Checked inside the write lock: two processes opening a fresh data folder at once apply each migration once.
      if (db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(version)) return;
      db.exec(readFileSync(join(dir, f), "utf8"));
      db.prepare("INSERT INTO schema_migrations (version, appliedAt) VALUES (?, ?)").run(version, now());
    });
  }
}
