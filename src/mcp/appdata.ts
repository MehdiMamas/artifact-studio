// App data (#100 phase 2): one SQLite file per app at <data>/apps/<canvas>/<app>.db (a single table of documents, no per-collection DDL)
// and uploaded files at <data>/apps/<canvas>/<app>/files/, both outside git. The page bridge (server/apps.ts) and the MCP db_* tools call
// the same methods; every method checks the optional apps/<app>/rules.json for who is asking (the owner always passes).
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { Ajv2020 } from "ajv/dist/2020.js";
import { now, openWal, tx } from "../core/db/db.ts";
import type { ErrorCode } from "../server/errors.ts";
import { APP_ID, MAX_APP_BYTES, MAX_FILE, readAppFile } from "./apps.ts";

const checkRules = new Ajv2020({ allErrors: true }).compile(JSON.parse(readFileSync(resolve(import.meta.dirname, "../../schema/app-rules.v1.json"), "utf8")));

export class DataError extends Error {
  code: ErrorCode;
  hint?: string;
  constructor(code: ErrorCode, message: string, hint?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}
const bad = (m: string, hint?: string) => new DataError("INVALID_ARGUMENT", m, hint);

export type Role = "owner" | "viewer";
/** Who is asking: the owner (loopback, or an agent over MCP) or a viewer (admitted through a tailnet host). */
export interface Who { role: Role; id: string }
export const OWNER: Who = { role: "owner", id: "owner" };
/** A viewer is told apart by the random id the server keeps in its cookie on the app origin (server/apps.ts). */
export const viewerOf = (id: string): Who => ({ role: "viewer", id: `v-${id}` });
/** The app a call is about: its canvas id, its app id, the canvas folder (for rules.json) and the asker. */
export interface Ref { canvas: string; app: string; root: string; who: Who }

// Limits: 256 KiB a document, 100000 documents, 1000 rows back from list or query, 200 files and 200 MiB of files an app.
export const MAX_DOC = 256 * 1024;
export const MAX_DOCS = 100_000;
export const MAX_ROWS = 1000;
export const MAX_DATA_FILES = 200;
export const MAX_DATA_BYTES = MAX_APP_BYTES;
/** One viewer's own storage keys: at most this many documents and bytes. */
export const MAX_VIEWER_KEYS = 1000;
export const MAX_VIEWER_BYTES = 1024 * 1024;
export const QUERY_MS = 2000;
const COLL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/; // no leading underscore: those names are reserved (_storage, _files)
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:@+-]{0,127}$/;
const KEY = /^[A-Za-z0-9_][A-Za-z0-9_.:@+/-]{0,199}$/;
const FIELD = /^[A-Za-z0-9_]{1,64}$/;
const NAME = /^(?!.*\.tmp-)[A-Za-z0-9_][A-Za-z0-9._@+-]{0,100}$/; // ".tmp-" marks a half-written upload, which files() hides, so no file may use it
const STORAGE = "_storage";

interface Rule { read?: Role; write?: Role }
interface Rules { default?: Rule; collections?: Record<string, Rule>; error?: string }
const CLOSED: Rules = { default: { read: "owner", write: "owner" } };
/** rules.json of the app as the working tree has it now: absent is the default (viewers read, the owner writes); an invalid file fails closed (owner only) and says why. */
export function loadRules(root: string, app: string): Rules {
  let buf: Buffer | undefined;
  try {
    buf = readAppFile(root, app, "rules.json");
  } catch {
    return { ...CLOSED, error: "rules.json is too large" };
  }
  if (!buf) return {};
  try {
    const r = JSON.parse(buf.toString("utf8"));
    if (checkRules(r)) return r as Rules;
    return { ...CLOSED, error: `rules.json: ${checkRules.errors?.map((e) => `${e.instancePath || "/"} ${e.message}`).join("; ")}` };
  } catch {
    return { ...CLOSED, error: "rules.json is not valid JSON" };
  }
}
const level = (r: Rules, coll: string | undefined, op: "read" | "write"): Role => (coll === undefined ? undefined : r.collections?.[coll]?.[op]) ?? r.default?.[op] ?? (op === "read" ? "viewer" : "owner");
function allow(a: Ref, coll: string, op: "read" | "write") {
  if (a.who.role === "owner" || level(loadRules(a.root, a.app), coll, op) === "viewer") return;
  throw new DataError("FORBIDDEN", `${op === "read" ? "Reading" : "Writing"} ${coll} is for the owner only.`, "apps/<app>/rules.json can allow viewers.");
}

const coll = (c: unknown) => {
  if (typeof c !== "string" || !COLL.test(c)) throw bad(`Bad collection ${JSON.stringify(c)}.`, "Letters, digits and . _ -, starting with a letter or digit, at most 64 characters.");
  return c;
};
const idOf = (i: unknown) => {
  if (typeof i !== "string" || !ID.test(i)) throw bad(`Bad id ${JSON.stringify(i)}.`, "Letters, digits and . _ : @ + -, at most 128 characters.");
  return i;
};
const keyOf = (k: unknown) => {
  if (typeof k !== "string" || !KEY.test(k)) throw bad(`Bad key ${JSON.stringify(k)}.`, "Letters, digits and . _ : @ + / -, at most 200 characters.");
  return k;
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Single SELECT (or WITH ... SELECT) only: no second statement. The read-only connection is the real guard; this gives the clear error. */
export function checkSelect(sql: unknown): string {
  if (typeof sql !== "string" || !sql.trim() || sql.length > 10_000) throw bad("sql must be a text of 1 to 10000 characters.");
  if (!/^\s*(select|with)\b/i.test(sql)) throw bad("Only a SELECT statement is allowed.");
  let q = "";
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!;
    if (q) q = c === q ? "" : q; // '' inside a string closes and reopens it, which the same rule handles
    else if (c === "'" || c === '"' || c === "`") q = c;
    else if (c === ";" && sql.slice(i + 1).replace(/[;\s]/g, "")) throw bad("Only one statement is allowed.");
  }
  return sql;
}

const QUERY_WORKER = `const { workerData: d, parentPort } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
try {
  const db = new DatabaseSync(d.file, { readOnly: true, timeout: 5000 });
  const rows = [];
  for (const r of db.prepare(d.sql).iterate(...d.params)) { if (rows.length >= d.max) break; rows.push({ ...r }); }
  parentPort.postMessage({ rows });
} catch (e) { parentPort.postMessage({ error: e.message }); }`;

interface Conn { w: DatabaseSync }
interface Raw { id: string; doc: string; updated_at: number; updated_by: string }
export interface DocRow { id: string; doc: unknown; updated_at: number; updated_by: string }
const parse = (r: Raw): DocRow => ({ ...r, doc: JSON.parse(r.doc) });

export class AppData {
  private conns = new Map<string, Conn>();
  private data: string;
  constructor(data: string) {
    this.data = data;
  }

  private file(canvas: string, app: string) {
    if (!APP_ID.test(app) || !/^[a-z0-9][a-z0-9-]*$/.test(canvas)) throw bad("Bad canvas or app id.");
    return join(this.data, "apps", canvas, `${app}.db`);
  }
  private conn(a: Ref): Conn {
    const f = this.file(a.canvas, a.app);
    let c = this.conns.get(f);
    if (!c) {
      const w = openWal(f);
      w.exec("CREATE TABLE IF NOT EXISTS docs (collection TEXT NOT NULL, id TEXT NOT NULL, doc TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY (collection, id)) WITHOUT ROWID");
      this.conns.set(f, (c = { w }));
    }
    return c;
  }
  close() {
    for (const c of this.conns.values()) {
      c.w.close();
    }
    this.conns.clear();
  }

  // --- documents ---
  private row(a: Ref, c: string, id: string): DocRow | null {
    const r = this.conn(a).w.prepare("SELECT id, doc, updated_at, updated_by FROM docs WHERE collection = ? AND id = ?").get(c, id) as Raw | undefined;
    return r ? parse(r) : null;
  }
  get(a: Ref, collection: unknown, id: unknown): DocRow | null {
    const c = coll(collection);
    allow(a, c, "read");
    return this.row(a, c, idOf(id));
  }
  list(a: Ref, collection: unknown, o: { where?: unknown; limit?: unknown; offset?: unknown } = {}): DocRow[] {
    const c = coll(collection);
    allow(a, c, "read");
    const lim = o.limit ?? 100;
    const off = o.offset ?? 0;
    if (!Number.isInteger(lim) || (lim as number) < 1 || (lim as number) > MAX_ROWS) throw bad(`limit is a whole number from 1 to ${MAX_ROWS}.`);
    if (!Number.isInteger(off) || (off as number) < 0) throw bad("offset is a whole number from 0.");
    const conds: string[] = [];
    const params: (string | number)[] = [c];
    if (o.where !== undefined) {
      if (!isObj(o.where) || Object.keys(o.where).length > 10) throw bad("where is an object of at most 10 fields: { field: value }.");
      for (const [k, v] of Object.entries(o.where)) {
        if (!FIELD.test(k)) throw bad(`Bad field ${JSON.stringify(k)} in where.`, "Letters, digits and _ only.");
        if (v === null) conds.push(`json_extract(doc, '$.${k}') IS NULL`);
        else if (typeof v === "boolean" || typeof v === "string" || typeof v === "number") (conds.push(`json_extract(doc, '$.${k}') = ?`), params.push(typeof v === "boolean" ? +v : v));
        else throw bad(`where.${k} must be a string, number, boolean or null.`);
      }
    }
    const sql = `SELECT id, doc, updated_at, updated_by FROM docs WHERE collection = ?${conds.map((x) => ` AND ${x}`).join("")} ORDER BY id LIMIT ? OFFSET ?`;
    return (this.conn(a).w.prepare(sql).all(...params, lim as number, off as number) as unknown as Raw[]).map(parse);
  }
  /** Owner only: a query reads every collection, including each viewer's own storage. It runs on a read-only connection in a worker thread that is stopped after
   * QUERY_MS, so a runaway recursive query cannot freeze the server. One SELECT, at most MAX_ROWS rows. */
  async query(a: Ref, sql: unknown, params: unknown = []): Promise<Record<string, unknown>[]> {
    if (a.who.role !== "owner") throw new DataError("FORBIDDEN", "query is for the owner only.", "Viewers use list with where.");
    checkSelect(sql);
    if (!Array.isArray(params) || params.length > 50 || !params.every((p) => p === null || ["string", "number", "boolean"].includes(typeof p))) throw bad("params is an array of at most 50 strings, numbers, booleans or null.");
    this.conn(a); // creates the file and the table before the worker opens it read-only
    const w = new Worker(QUERY_WORKER, { eval: true, workerData: { file: this.file(a.canvas, a.app), sql, params: params.map((p) => (typeof p === "boolean" ? +p : p)), max: MAX_ROWS } });
    return new Promise((ok, fail) => {
      const t = setTimeout(() => (fail(bad(`The query ran longer than ${QUERY_MS / 1000} s and was stopped.`, "Narrow it with WHERE or LIMIT.")), void w.terminate()), QUERY_MS);
      w.once("message", (m: { rows?: Record<string, unknown>[]; error?: string }) => (clearTimeout(t), m.rows ? ok(m.rows) : fail(bad(`SQL error: ${m.error}`)), void w.terminate()));
      w.once("error", (e: Error) => (clearTimeout(t), fail(bad(`SQL error: ${e.message}`))));
    });
  }
  /** doc null deletes. */
  write(a: Ref, collection: unknown, id: unknown, doc: unknown): { id: string; deleted?: true } {
    const c = coll(collection);
    allow(a, c, "write");
    return this.put(a, c, idOf(id), doc);
  }
  /** The write itself, after the caller's check. */
  private put(a: Ref, c: string, id: string, doc: unknown): { id: string; deleted?: true } {
    const db = this.conn(a).w;
    if (doc === null) {
      db.prepare("DELETE FROM docs WHERE collection = ? AND id = ?").run(c, id);
      return { id, deleted: true };
    }
    if (!isObj(doc)) throw bad("doc must be a JSON object, or null to delete.");
    const text = JSON.stringify(doc);
    if (Buffer.byteLength(text) > MAX_DOC) throw new DataError("TOO_LARGE", `A document is at most ${MAX_DOC / 1024} KiB.`);
    tx(db, () => {
      if (!db.prepare("SELECT 1 FROM docs WHERE collection = ? AND id = ?").get(c, id) && (db.prepare("SELECT COUNT(*) AS n FROM docs").get() as { n: number }).n >= MAX_DOCS) throw new DataError("TOO_LARGE", `An app holds at most ${MAX_DOCS} documents.`);
      db.prepare("INSERT INTO docs (collection, id, doc, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(collection, id) DO UPDATE SET doc = excluded.doc, updated_at = excluded.updated_at, updated_by = excluded.updated_by").run(c, id, text, now(), a.who.id);
    });
    return { id };
  }
  /** Replaces old with new in one text field; old must occur exactly once. All or nothing. */
  strReplace(a: Ref, collection: unknown, id: unknown, field: unknown, old: unknown, next: unknown): { id: string } {
    const c = coll(collection);
    const i = idOf(id);
    if (typeof field !== "string" || !FIELD.test(field)) throw bad("field is a top-level field name (letters, digits, _).");
    if (typeof old !== "string" || !old || typeof next !== "string") throw bad("old is a non-empty text and new is a text.");
    allow(a, c, "write");
    return this.replace(a, c, i, field, old, next);
  }
  private replace(a: Ref, c: string, i: string, field: string, old: string, next: string) {
    const db = this.conn(a).w;
    // The read and the write are one transaction, so two replacements of one document never overwrite each other.
    return tx(db, () => {
      const r = this.row(a, c, i);
      if (!r) throw new DataError("NOT_FOUND", `No document ${c}/${i}.`);
      const doc = r.doc as Record<string, unknown>;
      const text = doc[field];
      if (typeof text !== "string") throw bad(`${c}/${i} has no text field ${field}.`);
      const n = text.split(old).length - 1;
      if (n !== 1) throw bad(`old ${n ? `occurs ${n} times` : "was not found"}; nothing was written.`, n ? "Add surrounding text so it matches once." : "Copy it exactly from db_get.");
      db.prepare("UPDATE docs SET doc = ?, updated_at = ?, updated_by = ? WHERE collection = ? AND id = ?").run(JSON.stringify({ ...doc, [field]: text.replace(old, () => next) }), now(), a.who.id, c, i);
      return { id: i };
    });
  }

  // --- storage: keys of one app, per viewer or shared; values are any JSON, kept as { v } documents in the reserved _storage collection ---
  // A viewer's own keys need no rule (they are its own); the shared ones follow the rules of _storage.
  private skey(a: Ref, key: unknown, shared: unknown) {
    keyOf(key);
    return shared ? `shared:${key}` : `${a.who.id}:${key}`;
  }
  storageGet(a: Ref, key: unknown, shared?: unknown): { value: unknown } {
    const k = this.skey(a, key, shared);
    if (shared) allow(a, STORAGE, "read");
    const r = this.row(a, STORAGE, k);
    return { value: r ? (r.doc as { v: unknown }).v : null }; // a missing key reads as null
  }
  storageSet(a: Ref, key: unknown, value: unknown, shared?: unknown): { key: string } {
    const k = this.skey(a, key, shared);
    if (value === undefined) throw bad("value is required (use delete to remove a key).");
    if (shared) allow(a, STORAGE, "write");
    else if (a.who.role === "viewer") this.viewerQuota(a, k, JSON.stringify({ v: value }));
    this.put(a, STORAGE, k, { v: value });
    return { key: key as string };
  }
  /** A viewer's own keys are capped in count and bytes, so one browser cannot fill the app's database. */
  private viewerQuota(a: Ref, k: string, text: string) {
    const scope = `${a.who.id}:`;
    const r = this.conn(a).w.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(length(CAST(doc AS BLOB))), 0) AS b FROM docs WHERE collection = ? AND substr(id, 1, ?) = ? AND id != ?").get(STORAGE, scope.length, scope, k) as { n: number; b: number };
    if (r.n >= MAX_VIEWER_KEYS || r.b + Buffer.byteLength(text) > MAX_VIEWER_BYTES) throw new DataError("TOO_LARGE", `A viewer's own storage is at most ${MAX_VIEWER_KEYS} keys and ${MAX_VIEWER_BYTES / 1024 / 1024} MiB.`);
  }
  storageDelete(a: Ref, key: unknown, shared?: unknown): { key: string } {
    const k = this.skey(a, key, shared);
    if (shared) allow(a, STORAGE, "write");
    this.put(a, STORAGE, k, null);
    return { key: key as string };
  }
  storageList(a: Ref, prefix: unknown = "", shared?: unknown): { keys: string[] } {
    if (typeof prefix !== "string" || prefix.length > 200) throw bad("prefix is a text of at most 200 characters.");
    if (shared) allow(a, STORAGE, "read");
    const scope = `${shared ? "shared" : a.who.id}:`;
    const rows = this.conn(a).w.prepare("SELECT id FROM docs WHERE collection = ? AND substr(id, 1, ?) = ? ORDER BY id LIMIT ?").all(STORAGE, scope.length + prefix.length, scope + prefix, MAX_ROWS) as { id: string }[];
    return { keys: rows.map((r) => r.id.slice(scope.length)) };
  }

  // --- files: flat names, outside git ---
  private dir(a: Ref) {
    this.file(a.canvas, a.app);
    return join(this.data, "apps", a.canvas, a.app, "files");
  }
  private fname(n: unknown) {
    if (typeof n !== "string" || !NAME.test(n)) throw bad(`Bad file name ${JSON.stringify(n)}.`, "Letters, digits and . _ @ + - , no folders, at most 101 characters.");
    return n;
  }
  private files(a: Ref): { name: string; size: number }[] {
    try {
      return readdirSync(this.dir(a), { withFileTypes: true }).filter((e) => e.isFile() && NAME.test(e.name) && !e.name.includes(".tmp-")).map((e) => ({ name: e.name, size: statSync(join(this.dir(a), e.name)).size })).sort((x, y) => (x.name < y.name ? -1 : 1));
    } catch {
      return [];
    }
  }
  filesList(a: Ref) {
    allow(a, "_files", "read");
    return this.files(a);
  }
  filesRead(a: Ref, name: unknown): Buffer | undefined {
    const n = this.fname(name);
    allow(a, "_files", "read");
    const p = join(this.dir(a), n);
    return lstatSync(p, { throwIfNoEntry: false })?.isFile() ? readFileSync(p) : undefined;
  }
  filesWrite(a: Ref, name: unknown, data: Buffer): { name: string; size: number } {
    const n = this.fname(name);
    allow(a, "_files", "write");
    if (data.length > MAX_FILE) throw new DataError("TOO_LARGE", `A file is at most ${MAX_FILE / 1024 / 1024} MiB.`);
    const others = this.files(a).filter((f) => f.name !== n);
    if (others.length >= MAX_DATA_FILES) throw new DataError("TOO_LARGE", `An app holds at most ${MAX_DATA_FILES} uploaded files.`);
    if (others.reduce((s, f) => s + f.size, data.length) > MAX_DATA_BYTES) throw new DataError("TOO_LARGE", `Uploaded files are at most ${MAX_DATA_BYTES / 1024 / 1024} MiB an app.`);
    const dir = this.dir(a);
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `${n}.tmp-${process.pid}`);
    writeFileSync(tmp, data);
    renameSync(tmp, join(dir, n));
    return { name: n, size: data.length };
  }
  filesDelete(a: Ref, name: unknown): { name: string } {
    const n = this.fname(name);
    allow(a, "_files", "write");
    try {
      unlinkSync(join(this.dir(a), n));
    } catch {
      /* already gone */
    }
    return { name: n };
  }

  // --- who, usage, rules ---
  whoami(a: Ref) {
    return { role: a.who.role, viewer: a.who.id, canvas: a.canvas, app: a.app };
  }
  usage(a: Ref) {
    const db = this.conn(a).w;
    const n = (db.prepare("SELECT COUNT(*) AS n FROM docs").get() as { n: number }).n;
    const pages = (db.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
    const size = (db.prepare("PRAGMA page_size").get() as { page_size: number }).page_size;
    const files = this.files(a);
    return { docs: n, dbBytes: pages * size, files: files.length, fileBytes: files.reduce((s, f) => s + f.size, 0), limits: { docs: MAX_DOCS, doc: MAX_DOC, file: MAX_FILE, files: MAX_DATA_FILES, fileBytes: MAX_DATA_BYTES } };
  }
  rules(a: Ref) {
    const r = loadRules(a.root, a.app);
    return { default: { read: level(r, undefined, "read"), write: level(r, undefined, "write") }, collections: r.collections ?? {}, ...(r.error ? { error: r.error } : {}) };
  }
}
