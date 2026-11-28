// One SQLite file (data/studio.db), WAL mode, foreign keys on; numbered SQL files in ./migrations applied at start-up, one transaction each.
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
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

export function openDb(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL");
  migrate(db);
  return db;
}

export function migrate(db: DatabaseSync, dir = MIGRATIONS): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, appliedAt INTEGER NOT NULL)");
  const done = new Set((db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version));
  const files = readdirSync(dir)
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort((a, b) => parseInt(a) - parseInt(b));
  for (const f of files) {
    const version = parseInt(f);
    if (done.has(version)) continue;
    tx(db, () => {
      db.exec(readFileSync(join(dir, f), "utf8"));
      db.prepare("INSERT INTO schema_migrations (version, appliedAt) VALUES (?, ?)").run(version, now());
    });
  }
}
