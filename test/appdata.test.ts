// App data (#100 phase 2): the page bridge routes, the rules, the read-only query, the MCP db tools, and data that outlives a restart.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStudioMcp } from "../src/mcp/server.ts";
import { checkSelect, MAX_VIEWER_BYTES, MAX_VIEWER_KEYS, viewerOf } from "../src/mcp/appdata.ts";
import { BRIDGE_JS } from "../src/server/bridge.ts";

const tmp = mkdtempSync(join(realpathSync(tmpdir()), "studio-appdata-"));
const repo = join(tmp, "shop");
const data = join(tmp, "data");
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8", env: gitEnv }).trim();
const HOST = "todo--shop.apps.localhost:7420";
const VIEWER_ID = "a".repeat(32);
const HDR = { host: HOST, "x-studio-app": "1" };
type R = { isError?: boolean; structuredContent?: Record<string, any> };
let mcp: Awaited<ReturnType<typeof createStudioMcp>>;
let client: Client;

const connect = async (readOnly = false) => {
  const m = await createStudioMcp({ dir: repo, data, disk: () => 0.5, origin: () => "http://127.0.0.1:7420", readOnly });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await m.make().connect(a);
  const c = new Client({ name: "test", version: "1" });
  await c.connect(b);
  return { m, c };
};
const tool = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as R;
const ok = async (name: string, args: Record<string, unknown>) => {
  const r = await tool(name, args);
  expect(r.isError, JSON.stringify(r.structuredContent)).toBeFalsy();
  return r.structuredContent!;
};
/** A bridge call as a page of the app would make it; extra headers and the socket address make a viewer. */
const hit = (method: string, url: string, body?: unknown, o: { headers?: Record<string, string>; viewer?: boolean; payload?: Buffer } = {}) =>
  mcp.studio.app.inject({
    method: method as "GET",
    url,
    headers: { ...HDR, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(o.viewer ? { "x-forwarded-for": "100.64.0.9", cookie: `studio_viewer=${VIEWER_ID}` } : {}), ...o.headers },
    ...(o.payload ? { payload: o.payload } : body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
const api = async (verb: string, body?: unknown, viewer = false) => hit("POST", `/_studio/api/${verb}`, body ?? {}, { viewer });
const rulesFile = (rules: unknown) => writeFileSync(join(repo, "apps/todo/rules.json"), typeof rules === "string" ? rules : JSON.stringify(rules));

beforeAll(async () => {
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, "artifact.json"), `${JSON.stringify({ schemaVersion: 1, id: "shop", title: "Shop", pages: ["p1"] })}\n`);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "T");
  git("config", "user.email", "t@example.invalid");
  ({ m: mcp, c: client } = await connect());
  await ok("publish", { app: "todo", title: "Todo", files: [{ path: "index.html", content: '<!doctype html><script type="module" src="/_studio/bridge.js"></script>' }] });
}, 60_000);
afterAll(async () => {
  await client?.close();
  await mcp?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("bridge guard", () => {
  it("serves bridge.js as a module with the version, and refuses a request without x-studio-app (also a preflight)", async () => {
    const js = await mcp.studio.app.inject({ method: "GET", url: "/_studio/bridge.js", headers: { host: HOST } });
    expect(js.statusCode).toBe(200);
    expect(js.headers["content-type"]).toContain("text/javascript");
    expect(js.body).toContain("window.studio");
    expect(js.body).toContain('"1.0.0"');
    const none = await mcp.studio.app.inject({ method: "POST", url: "/_studio/api/db/whoami", headers: { host: HOST, "content-type": "application/json" }, payload: "{}" });
    expect(none.statusCode).toBe(403);
    expect(none.json().error.code).toBe("FORBIDDEN");
    const pre = await mcp.studio.app.inject({ method: "OPTIONS", url: "/_studio/api/db/whoami", headers: { host: HOST, origin: "http://evil.example", "access-control-request-headers": "x-studio-app", "access-control-request-method": "POST" } });
    expect(pre.statusCode).toBe(403);
    expect(pre.headers["access-control-allow-origin"]).toBeUndefined();
    const other = await hit("POST", "/_studio/api/db/whoami", {}, { headers: { origin: "http://evil.example" } });
    expect(other.statusCode).toBe(403);
    expect((await hit("POST", "/_studio/api/db/whoami", {}, { headers: { origin: `http://${HOST}` } })).statusCode).toBe(200);
    expect((await hit("GET", "/_studio/nothing")).statusCode).toBe(404);
  });
  it("an app file cannot sit under _studio/", async () => {
    const r = await tool("publish", { app: "todo", base_version: (await ok("list_apps", {})).apps[0].version, files: [{ path: "_studio/bridge.js", content: "x" }] });
    expect(r.isError).toBe(true);
    expect(r.structuredContent?.code).toBe("INVALID_ARGUMENT");
  });
});

describe("db routes", () => {
  it("write, get, list (where, limit, offset), str-replace, delete; whoami, usage, rules", async () => {
    expect((await api("db/write", { collection: "todos", id: "a", doc: { text: "buy milk", done: false } })).json()).toEqual({ id: "a" });
    await api("db/write", { collection: "todos", id: "b", doc: { text: "walk", done: true } });
    await api("db/write", { collection: "todos", id: "c", doc: { text: "read", done: true } });
    const one = (await api("db/get", { collection: "todos", id: "a" })).json();
    expect(one).toMatchObject({ id: "a", doc: { text: "buy milk", done: false }, updated_by: "owner" });
    expect((await api("db/get", { collection: "todos", id: "zzz" })).json()).toBeNull();
    expect((await api("db/list", { collection: "todos" })).json().map((r: any) => r.id)).toEqual(["a", "b", "c"]);
    expect((await api("db/list", { collection: "todos", where: { done: true } })).json().map((r: any) => r.id)).toEqual(["b", "c"]);
    expect((await api("db/list", { collection: "todos", limit: 1, offset: 1 })).json().map((r: any) => r.id)).toEqual(["b"]);
    expect((await api("db/list", { collection: "todos", where: { "x'); drop": 1 } })).statusCode).toBe(400);
    expect((await api("db/str-replace", { collection: "todos", id: "a", field: "text", old: "milk", new: "oat milk" })).statusCode).toBe(200);
    expect((await api("db/get", { collection: "todos", id: "a" })).json().doc.text).toBe("buy oat milk");
    expect((await api("db/str-replace", { collection: "todos", id: "a", field: "text", old: "nope", new: "x" })).statusCode).toBe(400);
    expect((await api("db/str-replace", { collection: "todos", id: "zzz", field: "text", old: "a", new: "b" })).statusCode).toBe(404);
    expect((await api("db/write", { collection: "todos", id: "c", doc: null })).json()).toEqual({ id: "c", deleted: true });
    expect((await api("db/list", { collection: "todos" })).json()).toHaveLength(2);
    expect((await api("db/whoami")).json()).toEqual({ role: "owner", viewer: "owner", canvas: "shop", app: "todo" });
    expect((await api("db/usage")).json()).toMatchObject({ docs: 2, files: 0, limits: { doc: 262144 } });
    expect((await api("db/rules")).json()).toEqual({ default: { read: "viewer", write: "owner" }, collections: {} });
  });
  it("rejects bad names, a reserved collection, a non-object doc and a too-large doc", async () => {
    expect((await api("db/write", { collection: "_storage", id: "x", doc: {} })).statusCode).toBe(400);
    expect((await api("db/write", { collection: "a b", id: "x", doc: {} })).statusCode).toBe(400);
    expect((await api("db/write", { collection: "todos", id: "x", doc: [1] })).statusCode).toBe(400);
    expect((await api("db/write", { collection: "todos", id: "x", doc: { t: "x".repeat(300_000) } })).statusCode).toBe(413);
    expect((await hit("POST", "/_studio/api/db/get", undefined, { payload: Buffer.from("not json"), headers: { "content-type": "application/json" } })).statusCode).toBe(400);
    expect((await hit("POST", "/_studio/api/db/get", undefined, { payload: Buffer.alloc(1024 * 1024 + 1, 97), headers: { "content-type": "application/json" } })).statusCode).toBe(413);
    expect((await hit("POST", "/_studio/api/db/nope", {})).statusCode).toBe(404);
  });
  it("query is one read-only SELECT: INSERT, a second statement and other verbs are refused; the data is untouched", async () => {
    const r = await api("db/query", { sql: "SELECT id, json_extract(doc, '$.text') AS text FROM docs WHERE collection = ? ORDER BY id", params: ["todos"] });
    expect(r.json()).toEqual([{ id: "a", text: "buy oat milk" }, { id: "b", text: "walk" }]);
    for (const sql of ["INSERT INTO docs VALUES ('x','y','{}',0,'o')", "SELECT 1; DELETE FROM docs", "DELETE FROM docs", "PRAGMA user_version = 5", "WITH x AS (SELECT 1) DELETE FROM docs", "ATTACH DATABASE ':memory:' AS m"]) {
      const x = await api("db/query", { sql });
      expect(x.statusCode, sql).toBe(400);
    }
    expect((await api("db/query", { sql: "SELECT ';' AS semi; " })).json()).toEqual([{ semi: ";" }]);
    expect(() => checkSelect("select 1; select 2")).toThrow(/one statement/);
    expect((await api("db/list", { collection: "todos" })).json()).toHaveLength(2);
  });
});

describe("query time limit", () => {
  it("a recursive query that never returns rows is stopped and the server stays responsive", async () => {
    const t = Date.now();
    const slow = api("db/query", { sql: "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT x FROM c WHERE x < 0" });
    const ping = await api("db/whoami"); // answered while the query runs: the event loop is free
    expect(ping.statusCode).toBe(200);
    expect(Date.now() - t).toBeLessThan(1500);
    const r = await slow;
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toMatch(/longer than 2 s/);
    expect(Date.now() - t).toBeLessThan(6000);
  }, 20_000);
});

describe("storage routes", () => {
  it("get, set, delete, list: per viewer by default, shared when asked; a viewer and the owner do not see each other's keys", async () => {
    expect((await api("storage/get", { key: "theme" })).json()).toEqual({ value: null });
    await api("storage/set", { key: "theme", value: { dark: true } });
    await api("storage/set", { key: "prefs/a", value: 1 });
    await api("storage/set", { key: "news", value: "hi", shared: true });
    expect((await api("storage/get", { key: "theme" })).json()).toEqual({ value: { dark: true } });
    expect((await api("storage/get", { key: "theme", shared: true })).json()).toEqual({ value: null });
    expect((await api("storage/list", { prefix: "" })).json()).toEqual({ keys: ["prefs/a", "theme"] });
    expect((await api("storage/list", { prefix: "pre" })).json()).toEqual({ keys: ["prefs/a"] });
    expect((await api("storage/list", { shared: true })).json()).toEqual({ keys: ["news"] });
    // a viewer has its own key space, may read shared values (default rules) but not write them
    expect((await api("storage/get", { key: "theme" }, true)).json()).toEqual({ value: null });
    expect((await api("storage/set", { key: "theme", value: "light" }, true)).statusCode).toBe(200);
    expect((await api("storage/get", { key: "theme" }, true)).json()).toEqual({ value: "light" });
    expect((await api("storage/get", { key: "theme" })).json()).toEqual({ value: { dark: true } });
    expect((await api("storage/get", { key: "news", shared: true }, true)).json()).toEqual({ value: "hi" });
    expect((await api("storage/set", { key: "news", value: "x", shared: true }, true)).statusCode).toBe(403);
    await api("storage/delete", { key: "theme" });
    expect((await api("storage/get", { key: "theme" })).json()).toEqual({ value: null });
    expect((await api("storage/set", { key: "../x", value: 1 })).statusCode).toBe(400);
    // storage is hidden from db routes
    expect((await api("db/list", { collection: "_storage" })).statusCode).toBe(400);
  });
});

describe("viewer identity and quota", () => {
  const as = (id: string | undefined, verb: string, body: unknown) =>
    mcp.studio.app.inject({ method: "POST", url: `/_studio/api/${verb}`, headers: { ...HDR, "content-type": "application/json", "x-forwarded-for": "100.64.0.9", ...(id ? { cookie: `studio_viewer=${id}` } : {}) }, payload: JSON.stringify(body) });
  it("each viewer has its own id from a cookie the server sets; two viewers do not share keys", async () => {
    const first = await as(undefined, "db/whoami", {});
    const cookie = String(first.headers["set-cookie"]);
    expect(cookie).toMatch(/^studio_viewer=[0-9a-f]{32}; Path=\/; HttpOnly; SameSite=Strict/);
    const id = /studio_viewer=([0-9a-f]{32})/.exec(cookie)![1]!;
    expect(first.json().viewer).toBe(`v-${id}`);
    expect(String((await as(id, "db/whoami", {})).headers["set-cookie"] ?? "")).toBe(""); // a known id is not reissued
    const other = "b".repeat(32);
    await as(id, "storage/set", { key: "k", value: "mine" });
    expect((await as(other, "storage/get", { key: "k" })).json()).toEqual({ value: null });
    expect((await as(id, "storage/get", { key: "k" })).json()).toEqual({ value: "mine" });
    expect((await as(other, "storage/list", {})).json()).toEqual({ keys: [] });
  });
  it("a viewer's own storage is capped in keys and bytes; shared storage is not touched by it", async () => {
    const id = "c".repeat(32);
    expect((await as(id, "storage/set", { key: "big", value: "x".repeat(MAX_VIEWER_BYTES) })).statusCode).toBe(413);
    for (let i = 0; i < 4; i++) expect((await as(id, "storage/set", { key: `b${i}`, value: "y".repeat(256 * 1024 - 20) })).statusCode).toBe(200);
    const over = await as(id, "storage/set", { key: "b5", value: "y".repeat(1000) });
    expect(over.statusCode).toBe(413);
    expect(over.json().error.code).toBe("TOO_LARGE");
    expect((await as(id, "storage/set", { key: "b0", value: "z" })).statusCode).toBe(200); // replacing a key frees its bytes
    expect((await as("d".repeat(32), "storage/set", { key: "b5", value: "y" })).statusCode).toBe(200); // another viewer is not affected
    const many = "e".repeat(32);
    for (let i = 0; i < MAX_VIEWER_KEYS; i++) mcp.studio.appData.storageSet({ canvas: "shop", app: "todo", root: repo, who: viewerOf(many) }, `k${i}`, 1);
    expect((await as(many, "storage/set", { key: "one-more", value: 1 })).statusCode).toBe(413);
  });
});

describe("files routes", () => {
  it("upload, list, download (bytes intact), delete; bad names and big files refused", async () => {
    const bytes = Buffer.from([0, 1, 2, 250, 255, 10]);
    const up = await hit("PUT", "/_studio/api/files/pic.bin", undefined, { payload: bytes, headers: { "content-type": "application/octet-stream" } });
    expect(up.json()).toEqual({ name: "pic.bin", size: 6 });
    expect((await hit("GET", "/_studio/api/files")).json()).toEqual({ files: [{ name: "pic.bin", size: 6 }] });
    const down = await hit("GET", "/_studio/api/files/pic.bin");
    expect(down.rawPayload.equals(bytes)).toBe(true);
    expect((await api("db/usage")).json()).toMatchObject({ files: 1, fileBytes: 6 });
    expect((await hit("GET", "/_studio/api/files/nope.bin")).statusCode).toBe(404);
    expect((await hit("PUT", "/_studio/api/files/..%2Fx", undefined, { payload: bytes })).statusCode).toBe(400);
    expect((await hit("PUT", "/_studio/api/files/x.tmp-1", undefined, { payload: bytes })).statusCode).toBe(400); // .tmp- names are hidden from the quota count
    expect((await hit("PUT", "/_studio/api/files/big.bin", undefined, { payload: Buffer.alloc(5 * 1024 * 1024 + 1) })).statusCode).toBe(413);
    expect((await hit("DELETE", "/_studio/api/files/pic.bin")).statusCode).toBe(200);
    expect((await hit("GET", "/_studio/api/files")).json()).toEqual({ files: [] });
  });
});

describe("rules", () => {
  it("default: a viewer reads and the owner writes; a rule can open one collection to viewers or close one to them", async () => {
    expect((await api("db/get", { collection: "todos", id: "a" }, true)).statusCode).toBe(200);
    const denied = await api("db/write", { collection: "todos", id: "v", doc: { text: "x" } }, true);
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("FORBIDDEN");
    expect((await api("db/write", { collection: "todos", id: "v", doc: { text: "x" } })).statusCode).toBe(200); // the owner passes
    rulesFile({ default: { read: "viewer", write: "owner" }, collections: { guestbook: { read: "viewer", write: "viewer" }, secret: { read: "owner", write: "owner" } } });
    expect((await api("db/write", { collection: "guestbook", id: "g", doc: { text: "hi" } }, true)).statusCode).toBe(200);
    expect((await api("db/get", { collection: "guestbook", id: "g" }, true)).json().updated_by).toBe(`v-${VIEWER_ID}`);
    expect((await api("db/write", { collection: "todos", id: "w", doc: {} }, true)).statusCode).toBe(403);
    await api("db/write", { collection: "secret", id: "s", doc: { k: 1 } });
    expect((await api("db/get", { collection: "secret", id: "s" }, true)).statusCode).toBe(403);
    expect((await api("db/list", { collection: "secret" }, true)).statusCode).toBe(403);
    expect((await api("db/query", { sql: "SELECT 1" }, true)).statusCode).toBe(403); // a query spans every collection: owner only
    expect((await api("db/rules", {}, true)).json().collections.secret).toEqual({ read: "owner", write: "owner" });
    expect((await hit("GET", "/_studio/api/files", undefined, { viewer: true })).statusCode).toBe(200);
    expect((await hit("PUT", "/_studio/api/files/v.txt", undefined, { viewer: true, payload: Buffer.from("x") })).statusCode).toBe(403);
    rulesFile({ default: { read: "owner" }, collections: { _storage: { write: "viewer", read: "viewer" } } });
    expect((await api("storage/set", { key: "n", value: 1, shared: true }, true)).statusCode).toBe(200);
    expect((await api("db/get", { collection: "todos", id: "a" }, true)).statusCode).toBe(403);
  });
  it("an invalid rules.json fails closed (owner only) and says why", async () => {
    rulesFile('{"default": {"read": "everyone"}}');
    expect((await api("db/get", { collection: "todos", id: "a" }, true)).statusCode).toBe(403);
    expect((await api("db/get", { collection: "todos", id: "a" })).statusCode).toBe(200);
    expect((await api("db/rules")).json().error).toMatch(/rules\.json/);
    rulesFile("{ nope");
    expect((await api("db/rules")).json().error).toMatch(/not valid JSON/);
    rmSync(join(repo, "apps/todo/rules.json"));
    expect((await api("db/rules")).json()).toEqual({ default: { read: "viewer", write: "owner" }, collections: {} });
  });
});

describe("the bridge in a page", () => {
  it("window.studio drives the same routes: version, storage, db, files, and errors carry code and status", async () => {
    const fetchLike = async (url: string, init: any = {}) => {
      const body = init.body instanceof Blob ? Buffer.from(await init.body.arrayBuffer()) : init.body;
      const r = await mcp.studio.app.inject({ method: init.method, url, headers: { host: HOST, ...init.headers }, ...(body !== undefined ? { payload: body } : {}) });
      return { ok: r.statusCode < 400, status: r.statusCode, json: async () => r.json(), blob: async () => new Blob([r.rawPayload]) };
    };
    const win: any = {};
    vm.runInNewContext(BRIDGE_JS, { window: win, fetch: fetchLike, Object, JSON, Error, Promise, encodeURIComponent });
    const s = win.studio;
    expect(s.version).toBe("1.0.0");
    await s.storage.set("k", { n: 1 });
    expect(await s.storage.get("k")).toEqual({ n: 1 });
    expect(await s.storage.list("")).toEqual(["k", "prefs/a"]);
    await s.storage.delete("k");
    expect(await s.storage.get("k")).toBeNull();
    await s.db.write("notes", "n1", { text: "one two" });
    await s.db.strReplace("notes", "n1", "text", "two", "three");
    expect((await s.db.get("notes", "n1")).doc.text).toBe("one three");
    expect((await s.db.list("notes", { where: { text: "one three" } })).length).toBe(1);
    expect((await s.db.query("SELECT COUNT(*) AS n FROM docs WHERE collection = ?", ["notes"]))[0].n).toBe(1);
    expect((await s.db.whoami()).role).toBe("owner");
    expect((await s.db.usage()).docs).toBeGreaterThan(0);
    expect((await s.db.rules()).default.write).toBe("owner");
    await s.files.upload("a.txt", new Blob(["hello"]));
    expect(await s.files.list()).toEqual([{ name: "a.txt", size: 5 }]);
    expect(await (await s.files.download("a.txt")).text()).toBe("hello");
    await s.files.delete("a.txt");
    await s.db.write("notes", "n1", null);
    const e = await s.db.query("DELETE FROM docs").catch((x: any) => x);
    expect(e.code).toBe("INVALID_ARGUMENT");
    expect(e.status).toBe(400);
  });
});

describe("MCP db tools", () => {
  it("db_write, db_get, db_list, db_query, db_str_replace, db_rules_get, db_usage, db_whoami act as the owner and see what the page wrote", async () => {
    const w = await ok("db_write", { app: "todo", collection: "todos", id: "m1", doc: { text: "from agent", done: false } });
    expect(w.id).toBe("m1");
    expect((await ok("db_get", { app: "todo", canvas: "shop", collection: "todos", id: "m1" })).row).toMatchObject({ doc: { text: "from agent" }, updated_by: "owner" });
    expect((await ok("db_get", { app: "todo", collection: "todos", id: "none" })).row).toBeNull();
    expect((await ok("db_list", { app: "todo", collection: "todos" })).rows.map((r: any) => r.id)).toEqual(["a", "b", "m1", "v"]);
    expect((await ok("db_list", { app: "todo", collection: "todos", where: { done: false } })).rows.map((r: any) => r.id)).toEqual(["a", "m1"]);
    expect((await ok("db_query", { app: "todo", sql: "SELECT COUNT(*) AS n FROM docs WHERE collection = ?", params: ["todos"] })).rows).toEqual([{ n: 4 }]);
    const bad = await tool("db_query", { app: "todo", sql: "DELETE FROM docs" });
    expect(bad.isError).toBe(true);
    expect(bad.structuredContent?.code).toBe("INVALID_ARGUMENT");
    await ok("db_str_replace", { app: "todo", collection: "todos", id: "m1", field: "text", old: "agent", new: "robot" });
    expect((await api("db/get", { collection: "todos", id: "m1" })).json().doc.text).toBe("from robot");
    expect((await ok("db_rules_get", { app: "todo" })).default).toEqual({ read: "viewer", write: "owner" });
    expect((await ok("db_usage", { app: "todo" })).docs).toBeGreaterThan(3);
    expect(await ok("db_whoami", { app: "todo" })).toMatchObject({ role: "owner", app: "todo", canvas: "shop" });
    expect((await ok("db_write", { app: "todo", collection: "todos", id: "m1", doc: null })).deleted).toBe(true);
    const missing = await tool("db_get", { app: "ghost", collection: "todos", id: "x" });
    expect(missing.structuredContent?.code).toBe("NOT_FOUND");
    expect((await tool("db_write", { app: "todo", collection: "_storage", id: "x", doc: {} })).isError).toBe(true);
  });
  it("a read-only server has the db read tools and no db_write or db_str_replace", async () => {
    const { m, c } = await connect(true);
    try {
      const names = (await c.listTools()).tools.map((t) => t.name);
      expect(names).toContain("db_get");
      expect(names).toContain("db_query");
      expect(names).not.toContain("db_write");
      expect(names).not.toContain("db_str_replace");
    } finally {
      await c.close();
      await m.close();
    }
  });
});

describe("restart", () => {
  it("documents, storage and files are still there after the server is closed and opened again", async () => {
    await api("db/write", { collection: "keep", id: "k", doc: { n: 7 } });
    await api("storage/set", { key: "kept", value: [1, 2] });
    await hit("PUT", "/_studio/api/files/keep.txt", undefined, { payload: Buffer.from("kept") });
    await client.close();
    await mcp.close();
    ({ m: mcp, c: client } = await connect());
    expect((await api("db/get", { collection: "keep", id: "k" })).json().doc).toEqual({ n: 7 });
    expect((await api("storage/get", { key: "kept" })).json()).toEqual({ value: [1, 2] });
    expect((await hit("GET", "/_studio/api/files/keep.txt")).body).toBe("kept");
    expect((await ok("db_get", { app: "todo", collection: "keep", id: "k" })).row.doc).toEqual({ n: 7 });
  });
});
