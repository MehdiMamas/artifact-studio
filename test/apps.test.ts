// Apps and publishing (#100 phase 1): the MCP tools, the isolated origin they are served from, and the race between two writers.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import lockfile from "proper-lockfile";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStudioMcp } from "../src/mcp/server.ts";

const tmp = mkdtempSync(join(realpathSync(tmpdir()), "studio-apps-"));
const repo = join(tmp, "shop");
const art = join(repo, "design"); // the canvas sits in a sub-folder of its repository: paths must be relative to the repository root
const outside = join(tmp, "outside");
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8", env: gitEnv }).trim();
const HOST = "notes--shop.apps.localhost:7420";
const URL_NOTES = "http://notes--shop.apps.localhost:7420/";
let mcp: Awaited<ReturnType<typeof createStudioMcp>>;
let client: Client;
type R = { isError?: boolean; structuredContent?: Record<string, any> };
const raw = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as R;
// A publish to an app that exists must carry its live version; the tests that do not care get it filled in here (the base_version tests use raw).
const call = async (name: string, args: Record<string, unknown>) => {
  if (name === "publish" && !("base_version" in args)) {
    const row = ((await raw("list_apps", {})).structuredContent?.apps ?? []).find((x: any) => x.id === args.app);
    if (row) args = { ...args, base_version: row.version };
  }
  return raw(name, args);
};
const ok = async (name: string, args: Record<string, unknown>) => {
  const r = await call(name, args);
  expect(r.isError, JSON.stringify(r.structuredContent)).toBeFalsy();
  return r.structuredContent!;
};
const bad = async (name: string, args: Record<string, unknown>, code?: string) => {
  const r = await call(name, args);
  expect(r.isError, "expected an error").toBe(true);
  if (code) expect(r.structuredContent?.code, JSON.stringify(r.structuredContent)).toBe(code);
  return r.structuredContent!;
};
const get = (url: string, host = HOST) => mcp.studio.app.inject({ method: "GET", url, headers: { host } });
const post = (origin: string, host = "127.0.0.1:7420") => mcp.studio.app.inject({ method: "POST", url: "/api/canvases/pin", headers: { host, origin, "content-type": "application/json" }, payload: "{}" });
const status = () => git("status", "--porcelain", "--", "design/apps"); // the repository has no other commit than the apps
const head = () => git("rev-parse", "HEAD");
const live = async () => (await ok("list_apps", {})).apps.find((a: any) => a.id === "notes")?.version as string;
const HTML = '<!doctype html><title>Notes</title><p id="a">hello</p><p id="b">hello</p>\n';

beforeAll(async () => {
  mkdirSync(art, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret");
  writeFileSync(join(art, "artifact.json"), `${JSON.stringify({ schemaVersion: 1, id: "shop", title: "Shop", pages: ["p1"] })}\n`);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "T");
  git("config", "user.email", "t@example.invalid");
  mcp = await createStudioMcp({ dir: art, data: join(tmp, "data"), disk: () => 0.5, origin: () => "http://127.0.0.1:7420" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.make().connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
}, 60_000);
afterAll(async () => {
  await client?.close();
  await mcp?.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("tools", () => {
  it("publish creates an app (title required), commits only its folder, and returns version and url", async () => {
    await bad("publish", { app: "notes", files: [{ path: "index.html", content: HTML }] }, "INVALID_ARGUMENT");
    const r = await ok("publish", { app: "notes", title: "Notes", icon: "N", files: [{ path: "index.html", content: HTML }, { path: "css/app.css", content: "p{color:red}" }], label: "first" });
    expect(r.version).toMatch(/^[0-9a-f]{40}$/);
    expect(r.url).toBe(URL_NOTES);
    expect(git("log", "-1", "--format=%s")).toBe("app notes: publish: first");
    expect(git("show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual(["design/apps/notes/app.json", "design/apps/notes/css/app.css", "design/apps/notes/index.html"]);
    expect(JSON.parse(readFileSync(join(art, "apps/notes/app.json"), "utf8"))).toEqual({ id: "notes", title: "Notes", icon: "N" });
    expect((await ok("list_apps", {})).apps).toEqual([{ canvas: "shop", id: "notes", title: "Notes", icon: "N", version: r.version, url: URL_NOTES }]);
    expect((await ok("list_apps", { canvas: "shop" })).apps).toHaveLength(1);
    await bad("list_apps", { canvas: "nope" }, "ARTIFACT_NOT_FOUND");
  });

  it("publish writes a new version; a stale base_version is a CONFLICT naming the live one", async () => {
    const v1 = await live();
    const r = await ok("publish", { app: "notes", base_version: v1, files: [{ path: "extra.txt", content: "x" }] });
    expect(r.version).not.toBe(v1);
    expect(await live()).toBe(r.version);
    expect(existsSync(join(art, "apps/notes/index.html"))).toBe(true); // patch mode keeps the rest
    const c = await bad("publish", { app: "notes", base_version: v1, files: [{ path: "extra.txt", content: "y" }] }, "CONFLICT");
    expect(c.message).toContain(r.version);
    expect(readFileSync(join(art, "apps/notes/extra.txt"), "utf8")).toBe("x");
  });

  it("publish in replace mode and remove delete files; app.json cannot be removed", async () => {
    await ok("publish", { app: "notes", files: [{ path: "tmp/a.txt", content: "a" }, { path: "tmp/b.txt", content: "b" }] });
    await ok("publish", { app: "notes", files: [], remove: ["tmp/a.txt"] });
    expect(existsSync(join(art, "apps/notes/tmp/a.txt"))).toBe(false);
    expect(existsSync(join(art, "apps/notes/tmp/b.txt"))).toBe(true);
    await bad("publish", { app: "notes", files: [], remove: ["app.json"] }, "INVALID_ARGUMENT");
    await ok("publish", { app: "notes", mode: "replace", files: [{ path: "index.html", content: HTML }] });
    expect((await ok("list_files", { app: "notes" })).files.map((f: any) => f.path)).toEqual(["app.json", "index.html"]);
    expect(status()).toBe("");
  });

  it("edit replaces text once, commits, and returns the new version", async () => {
    const v = await live();
    const r = await ok("edit", { app: "notes", base_version: v, edits: [{ old_text: '<p id="a">hello</p>', new_text: '<p id="a">bye</p>' }, { old_text: "<title>Notes</title>", new_text: "<title>N2</title>" }] });
    expect(r.version).not.toBe(v);
    expect(readFileSync(join(art, "apps/notes/index.html"), "utf8")).toBe(HTML.replace('id="a">hello', 'id="a">bye').replace("Notes", "N2"));
    expect(git("log", "-1", "--format=%s")).toBe("app notes: edit index.html");
  });

  it("edit with a stale base_version is a CONFLICT", async () => {
    const c = await bad("edit", { app: "notes", base_version: "0".repeat(40), edits: [{ old_text: "bye", new_text: "x" }] }, "CONFLICT");
    expect(c.message).toContain(await live());
  });

  it("edit with a missing or ambiguous old_text is INVALID_ARGUMENT and writes nothing, even for the edits before it", async () => {
    const v = await live();
    const before = readFileSync(join(art, "apps/notes/index.html"), "utf8");
    const h = head();
    const amb = await bad("edit", { app: "notes", base_version: v, edits: [{ old_text: "<title>N2</title>", new_text: "T" }, { old_text: "<p id=", new_text: "<q id=" }] }, "INVALID_ARGUMENT");
    expect(amb.message).toContain("edit 2");
    const miss = await bad("edit", { app: "notes", base_version: v, edits: [{ old_text: "nowhere", new_text: "x" }] }, "INVALID_ARGUMENT");
    expect(miss.message).toContain("edit 1");
    expect(readFileSync(join(art, "apps/notes/index.html"), "utf8")).toBe(before);
    expect(head()).toBe(h);
    expect(status()).toBe("");
  });

  it("edit on app.json refuses an invalid manifest", async () => {
    const v = await live();
    await bad("edit", { app: "notes", base_version: v, path: "app.json", edits: [{ old_text: '"id": "notes"', new_text: '"id": "other"' }] }, "MANIFEST_INVALID");
    await bad("edit", { app: "notes", base_version: v, path: "app.json", edits: [{ old_text: '"icon": "N"', new_text: '"network": ["http://x.com"]' }] }, "MANIFEST_INVALID");
    expect(JSON.parse(readFileSync(join(art, "apps/notes/app.json"), "utf8")).id).toBe("notes");
  });

  it("list_files and read_file (text, a window of it, and binary as base64)", async () => {
    const bin = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
    await ok("publish", { app: "notes", files: [{ path: "img/p.png", content: bin.toString("base64"), encoding: "base64" }] });
    const files = (await ok("list_files", { app: "notes" })).files;
    expect(files).toContainEqual({ path: "img/p.png", size: 8 });
    const paths = files.map((f: any) => f.path);
    expect(paths).toEqual([...paths].sort());
    const t = await ok("read_file", { app: "notes", path: "index.html" });
    expect(t).toMatchObject({ encoding: "utf8", next: null });
    expect(t.content).toContain("N2");
    const w = await ok("read_file", { app: "notes", path: "index.html", offset: 3, limit: 5 });
    expect(w).toMatchObject({ content: t.content.slice(3, 8), next: 8 });
    const b = await ok("read_file", { app: "notes", path: "img/p.png" });
    expect(b).toMatchObject({ encoding: "base64", size: 8 });
    expect(Buffer.from(b.content, "base64")).toEqual(bin);
    await bad("read_file", { app: "notes", path: "nope.txt" }, "NOT_FOUND");
    await bad("list_files", { app: "ghost" }, "NOT_FOUND");
  });

  it("refuses a path that escapes, hides, links or collides with the format", async () => {
    const h = head();
    for (const path of ["../x.txt", "a/../b.txt", "/abs.txt", ".hidden", "a/.git/x", "a\\b.txt", "a//b.txt", "artifact.json", "sub/artifact.json", "", "x".repeat(300)])
      await bad("publish", { app: "notes", files: [{ path, content: "x" }] }, "INVALID_ARGUMENT");
    await bad("publish", { app: "notes", files: [{ path: "ok.txt", content: "x" }], remove: ["../shop/artifact.json"] }, "INVALID_ARGUMENT");
    await bad("publish", { app: "notes", files: [{ path: "a.bin", content: "not base64!", encoding: "base64" }] }, "INVALID_ARGUMENT");
    await bad("publish", { app: "Bad_Name", title: "x", files: [{ path: "index.html", content: "x" }] }, "INVALID_ARGUMENT");
    await bad("publish", { app: "a--b", title: "x", files: [{ path: "index.html", content: "x" }] }, "INVALID_ARGUMENT");
    await bad("read_file", { app: "notes", path: "../app.json" }, "INVALID_ARGUMENT");
    await bad("read_file", { app: "../notes", path: "index.html" });
    await bad("publish", { app: "notes", files: [{ path: "big.bin", content: "A".repeat(6 * 1024 * 1024) }] }, "INVALID_ARGUMENT");
    expect(head()).toBe(h);
    expect(existsSync(join(art, "apps/notes/ok.txt"))).toBe(false);
    // a link inside the app is never read, listed or served, and a publish replaces it instead of writing through it
    symlinkSync(join(outside, "secret.txt"), join(art, "apps/notes/link.txt"));
    await bad("read_file", { app: "notes", path: "link.txt" }, "NOT_FOUND");
    expect((await ok("list_files", { app: "notes" })).files.map((f: any) => f.path)).not.toContain("link.txt");
    expect((await get("/link.txt")).statusCode).toBe(404);
    await bad("publish", { app: "notes", files: [{ path: "link.txt", content: "overwritten" }] }, "CONFLICT"); // an untracked link is a dirty app
    git("add", "-A", "--", "design/apps/notes");
    git("commit", "-q", "-m", "link");
    await bad("publish", { app: "notes", files: [{ path: "link.txt", content: "overwritten" }] }, "INVALID_ARGUMENT"); // a committed one is refused, never written through
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
    git("rm", "-q", "-f", "--", "design/apps/notes/link.txt");
    git("commit", "-q", "-m", "unlink");
  });

  it("keeps validate_artifact clean with an apps folder present", async () => {
    await ok("create_frame", { page: "p1", id: "f1", source: "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>T</title></head><body><p>x</p></body></html>\n" });
    const r = await ok("validate_artifact", { render: false });
    expect(r.findings.filter((f: any) => f.severity === "error")).toEqual([]);
  });

  it("delete archives the app: it leaves list_apps and the folder, and git still has its history", async () => {
    await ok("publish", { app: "gone", title: "Gone", files: [{ path: "index.html", content: "<p>x</p>" }] });
    const r = await ok("delete", { app: "gone" });
    expect(r.archived).toMatch(/^apps\/\.archive\/gone-\d{8}T\d{9}Z$/);
    expect(existsSync(join(art, "apps/gone"))).toBe(false);
    expect(existsSync(join(art, r.archived, "index.html"))).toBe(true);
    expect((await ok("list_apps", {})).apps.map((a: any) => a.id)).toEqual(["notes"]);
    expect(git("log", "--format=%s", "--", "design/apps/gone").split("\n")).toEqual(["app gone: delete (archived)", "app gone: publish"]);
    expect(status()).toBe("");
    expect((await get("/", "gone--shop.apps.localhost:7420")).statusCode).toBe(404);
    await bad("delete", { app: "gone" }, "NOT_FOUND");
    await bad("list_files", { app: "gone" }, "NOT_FOUND");
  });

  it("an app that was never committed still archives", async () => {
    mkdirSync(join(art, "apps/raw"), { recursive: true });
    writeFileSync(join(art, "apps/raw/app.json"), JSON.stringify({ id: "raw", title: "Raw" }));
    writeFileSync(join(art, "apps/raw/index.html"), "x");
    await ok("delete", { app: "raw" });
    expect(status()).toBe("");
  });

  it("is read-only when asked: only the read tools exist", async () => {
    const ro = await createStudioMcp({ dir: art, data: join(tmp, "data-ro"), disk: () => 0.5, readOnly: true });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await ro.make().connect(a);
    const c = new Client({ name: "ro", version: "1" });
    await c.connect(b);
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["list_apps", "list_files", "read_file"]));
    for (const n of ["publish", "edit", "delete"]) expect(names).not.toContain(n);
    await c.close();
    await ro.close();
  });
});

describe("serving", () => {
  beforeAll(async () => {
    await ok("publish", { app: "notes", files: [{ path: "app.js", content: "console.log(1)" }, { path: "css/app.css", content: "p{}" }] });
    await ok("edit", { app: "notes", base_version: await live(), path: "app.json", edits: [{ old_text: '"icon": "N"', new_text: '"icon": "🗒",\n  "network": ["https://api.example.com"]' }] });
  });

  it("serves the entry, files and types on the app host with the isolating headers", async () => {
    const r = await get("/");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("N2");
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    const csp = String(r.headers["content-security-policy"]);
    expect(csp).toContain("default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'");
    expect(csp).toContain("connect-src 'self' https://api.example.com;");
    expect(csp).toContain("frame-ancestors 'self' http://127.0.0.1:* http://localhost:*");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(r.headers["set-cookie"]).toBeUndefined();
    expect((await get("/app.js")).headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect((await get("/css/app.css")).headers["content-type"]).toBe("text/css; charset=utf-8");
    expect((await get("/img/p.png")).headers["content-type"]).toBe("image/png");
    expect((await get("/?x=1#y")).statusCode).toBe(200);
    expect((await mcp.studio.app.inject({ method: "HEAD", url: "/", headers: { host: HOST } })).statusCode).toBe(200);
  });

  it("an app opened in its own tab gets a link back to its canvas; in the viewer's iframe, with studioLink false, or for a non-page file it does not", async () => {
    const as = (dest?: string, url = "/") => mcp.studio.app.inject({ method: "GET", url, headers: { host: HOST, ...(dest ? { "sec-fetch-dest": dest } : {}) } });
    for (const dest of [undefined, "document"]) {
      const b = (await as(dest)).body;
      expect(b).toContain('href="http://127.0.0.1:7420/?artifact=shop"');
      expect(b).toContain("\u2190 Studio");
    }
    expect((await as("iframe")).body).not.toContain("Studio</a>");
    expect((await as("document", "/app.js")).body).toBe("console.log(1)");
    await ok("edit", { app: "notes", base_version: await live(), path: "app.json", edits: [{ old_text: '"network"', new_text: '"studioLink": false,\n  "network"' }] });
    expect((await as("document")).body).not.toContain("Studio</a>");
  });

  it("places the back link before the last </body> (any case or spacing), appends it when there is none, skips non-UTF-8 files, and copes with a Host that has no port", async () => {
    const dir = join(art, "apps/notes");
    await ok("edit", { app: "notes", base_version: await live(), path: "app.json", edits: [{ old_text: '"studioLink": false,\n  ', new_text: "" }] }); // the test above turned the link off
    const page = async (name: string, body: Buffer | string, host = HOST) => {
      writeFileSync(join(dir, name), body);
      try {
        return (await mcp.studio.app.inject({ method: "GET", url: `/${name}`, headers: { host, "sec-fetch-dest": "document" } })).body;
      } finally {
        rmSync(join(dir, name));
      }
    };
    const upper = await page("upper.html", "<p>a</p></BODY >");
    expect(upper).toMatch(/Studio<\/a><\/BODY >$/);
    const many = await page("many.html", "<script>w('</body>')</script><p>x</p></body>");
    expect(many.indexOf("Studio</a>")).toBeGreaterThan(many.indexOf("<p>x</p>"));
    expect(many.indexOf("Studio</a>")).toBeLessThan(many.lastIndexOf("</body>"));
    const none = await page("none.html", "<p>no end tag</p>");
    expect(none.startsWith("<p>no end tag</p><a ")).toBe(true);
    expect(await page("latin1.html", Buffer.from("<p>caf\xe9</p></body>", "latin1"))).not.toContain("Studio</a>");
    expect(await page("noport.html", "<p>x</p></body>", "notes--shop.apps.localhost")).toContain('href="http://127.0.0.1/?artifact=shop"');
  });

  it("generates /favicon.svg from the icon when the app has no favicon file", async () => {
    const r = await get("/favicon.svg");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("image/svg+xml");
    expect(r.body).toContain("🗒");
    await ok("publish", { app: "notes", files: [{ path: "favicon.svg", content: "<svg xmlns='http://www.w3.org/2000/svg'/>" }] });
    expect((await get("/favicon.svg")).body).toBe("<svg xmlns='http://www.w3.org/2000/svg'/>");
  });

  it("refuses everything that is not a file of the app: the API, the MCP, the viewer, other methods and other hosts", async () => {
    for (const url of ["/api/apps", "/api/local", "/api/canvases", "/api/repos/local/shop/artifacts", "/mcp", "/healthz", "/nope"]) {
      const r = await get(url);
      expect(r.statusCode, url).toBe(404);
      expect(r.body, url).toBe("Not found");
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) expect((await mcp.studio.app.inject({ method, url: "/api/canvases", headers: { host: HOST } })).statusCode, method).toBe(405);
    expect((await get("/", "ghost--shop.apps.localhost:7420")).statusCode).toBe(404);
    expect((await get("/", "notes--nope.apps.localhost:7420")).statusCode).toBe(404);
    const other = await get("/", "notes--shop.apps.localhost.evil.test:7420");
    expect(other.statusCode).not.toBe(200);
    expect(other.body).not.toContain("N2");
  });

  it("refuses dotfiles, .., encoded dots and slashes, backslashes and NUL", async () => {
    writeFileSync(join(art, "apps/notes/.env"), "TOKEN=1");
    for (const url of ["/.env", "/.git/config", "/%2e%2e/artifact.json", "/..%2fartifact.json", "/../artifact.json", "/..%5cartifact.json", "/a%00.html", "/%00", "/css//app.css", "/css/", "/%", "/artifact.json", "//index.html"]) {
      const r = await get(url);
      expect([400, 404], url).toContain(r.statusCode);
      expect(r.body, url).not.toMatch(/Notes|N2|TOKEN|secret|schemaVersion/);
    }
    rmSync(join(art, "apps/notes/.env"));
  });

  it("does not add app hosts to the Origin allow-list: a POST to /api from an app origin is refused", async () => {
    for (const origin of ["http://notes--shop.apps.localhost:7420", "http://apps.localhost:7420", "http://evil--shop.apps.localhost"]) {
      const r = await post(origin);
      expect(r.statusCode, origin).toBe(403);
      expect(r.json().error.code).toBe("FORBIDDEN");
    }
    expect((await post("http://127.0.0.1:7420")).statusCode).not.toBe(403); // the viewer's own origin still passes the check
    expect((await post("http://127.0.0.1:7420", HOST)).statusCode).toBe(405); // an app host never reaches the API, whatever the Origin
  });

  it("a normal host cannot read app files: only the apps API lists them, with the app's own origin", async () => {
    for (const url of ["/apps/notes/index.html", "/apps/notes/app.json", "/design/apps/notes/index.html", "/api/repos/local/shop/artifacts/shop/source?file=apps/notes/index.html"]) {
      const r = await get(url, "127.0.0.1:7420");
      expect(r.body, url).not.toContain("N2");
      expect(r.body, url).not.toContain("api.example.com");
    }
    expect((await get("/api/apps", "127.0.0.1:7420")).json().apps).toEqual([{ canvas: "shop", id: "notes", title: "Notes", icon: "🗒", version: await live(), url: URL_NOTES }]);
    expect((await get("/api/apps?canvas=shop", "127.0.0.1:7420")).json().apps).toHaveLength(1);
    expect((await get("/api/apps?canvas=other", "127.0.0.1:7420")).json().apps).toEqual([]);
    expect((await get("/api/apps", "evil.example")).statusCode).not.toBe(200);
  });
});

describe("canvas route", () => {
  const C = "/_studio/canvas/";
  const W = "wall--shop.apps.localhost:7420"; // only the wall app is served the canvas
  const get = (url: string, host = W) => mcp.studio.app.inject({ method: "GET", url, headers: { host } });
  beforeAll(async () => {
    await ok("publish", { app: "wall", title: "Wall", files: [{ path: "index.html", content: "wall\n" }] });
    mkdirSync(join(art, "pages/p1/frames"), { recursive: true });
    mkdirSync(join(art, "shared/fonts"), { recursive: true });
    writeFileSync(join(art, "pages/p1/frames/home.html"), '<link rel="stylesheet" href="../../../shared/a.css"><p>home</p>');
    writeFileSync(join(art, "pages/p1/page.json"), "{}");
    writeFileSync(join(art, "shared/a.css"), "p{}");
    writeFileSync(join(art, "shared/fonts/f.woff2"), "x");
    symlinkSync(join(outside, "secret.txt"), join(art, "pages/p1/frames/link.html"));
    symlinkSync(join(outside, "secret.txt"), join(art, "shared/link.css"));
    mkdirSync(join(outside, "d"), { recursive: true });
    writeFileSync(join(outside, "d/x.html"), "<p>secret</p>");
    writeFileSync(join(outside, "d/y.css"), "secret");
    mkdirSync(join(art, "pages/p2"), { recursive: true });
    symlinkSync(join(outside, "d"), join(art, "pages/p2/frames")); // a symlinked folder, not a symlinked file
    symlinkSync(join(outside, "d"), join(art, "shared/d"));
  });

  it("serves a frame and a shared asset read-only, with nosniff and the right type; a relative ../../../shared link resolves to the shared route", async () => {
    const f = await get(`${C}pages/p1/frames/home.html`);
    expect(f.statusCode).toBe(200);
    expect(f.body).toContain("home");
    expect(f.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(f.headers["x-content-type-options"]).toBe("nosniff");
    expect(new URL("../../../shared/a.css", `http://x${C}pages/p1/frames/home.html`).pathname).toBe(`${C}shared/a.css`);
    const css = await get(`${C}shared/a.css`);
    expect([css.statusCode, css.headers["content-type"], css.headers["x-content-type-options"]]).toEqual([200, "text/css; charset=utf-8", "nosniff"]);
    expect((await get(`${C}shared/fonts/f.woff2`)).statusCode).toBe(200);
    expect((await mcp.studio.app.inject({ method: "HEAD", url: `${C}shared/a.css`, headers: { host: W } })).statusCode).toBe(200);
    expect((await mcp.studio.app.inject({ method: "POST", url: `${C}shared/a.css`, headers: { host: W }, payload: "x" })).statusCode).toBe(405);
  });

  it("refuses everything else with 404: dot-dot, encoded dot-dot, symlinks, artifact.json, other pages files, other folders, symlinked folders", async () => {
    for (const p of ["artifact.json", "pages/p1/page.json", "pages/p1/frames", "pages/p1/frames/", "pages/p1/frames/missing.html", "pages/p1/frames/link.html", "shared/link.css", "shared", "shared/",
      "pages/p1/frames/../../../artifact.json", "pages/p1/frames/%2e%2e/%2e%2e/artifact.json", "shared/%2e%2e/artifact.json", "shared/..%2fartifact.json", "shared/..%5cartifact.json", "shared/%00",
      "pages/p2/frames/x.html", "shared/d/y.css", "apps/notes/index.html", "blueprint/scenarios/x.json", "pages/p1/frames/.hidden.html", "pages/p1/sub/frames/home.html"]) {
      expect((await get(`${C}${p}`)).statusCode, p).toBe(404);
    }
  });

  it("an app other than the wall gets 404 for the same files", async () => {
    expect((await get(`${C}pages/p1/frames/home.html`, HOST)).statusCode).toBe(404);
    expect((await get(`${C}shared/a.css`, HOST)).statusCode).toBe(404);
  });
});

describe("race", () => {
  it("two processes editing the same app from the same base_version: one wins, the other gets CONFLICT, the file holds only the winner's change", async () => {
    await ok("publish", { app: "notes", files: [{ path: "index.html", content: "START\n" }] });
    const base = await live();
    const start = join(tmp, "go");
    const child = (to: string) => new Promise<{ ok: boolean; code?: string; version?: string }>((res, rej) => {
      const p = spawn(process.execPath, [join(import.meta.dirname, "fixtures/apps-edit-child.ts"), art, "notes", base, start, "START", to], { env: gitEnv, stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.on("error", rej);
      p.on("close", () => { try { res(JSON.parse(out.trim().split("\n").pop()!)); } catch { rej(new Error(`child said: ${out}`)); } });
    });
    const both = [child("A"), child("B")];
    while (readdirSync(tmp).filter((f) => f.startsWith("go.ready-")).length < 2) await new Promise((r) => setTimeout(r, 20)); // both loaded and polling
    writeFileSync(start, "");
    const res = await Promise.all(both);
    expect(res.filter((r) => r.ok)).toHaveLength(1);
    expect(res.find((r) => !r.ok)!.code).toBe("CONFLICT");
    const winner = res[0]!.ok ? "A" : "B";
    expect(readFileSync(join(art, "apps/notes/index.html"), "utf8")).toBe(`${winner}\n`);
    expect(await live()).toBe(res.find((r) => r.ok)!.version);
    expect(status()).toBe("");
  }, 60_000);
});

// Review round: data-loss gaps (lock, partial writes, delete, create-vs-update, letter case, caps).
describe("hardening", () => {
  const hook = join(repo, ".git/hooks/pre-commit");
  const failCommits = (on: boolean) => {
    if (on) {
      writeFileSync(hook, "#!/bin/sh\nexit 1\n");
      chmodSync(hook, 0o755);
    } else rmSync(hook, { force: true });
  };
  const ver = async (app: string) => (await ok("list_apps", {})).apps.find((a: any) => a.id === app).version as string;
  const fresh = async (app: string) => {
    await ok("publish", { app, title: app, files: [{ path: "index.html", content: "<p>v1</p>" }, { path: "keep.txt", content: "keep" }] });
    return ver(app);
  };
  const commitAll = (app: string, msg: string) => {
    git("add", "-A", "--", `design/apps/${app}`);
    git("commit", "-q", "-m", msg);
  };

  it("a lock held by a live process is not stolen, and the contender's failure leaves it held", async () => {
    const v = await fresh("locked");
    const lockPath = join(git("rev-parse", "--absolute-git-dir"), "studio-apps");
    const release = await lockfile.lock(lockPath, { realpath: false, stale: 10_000, update: 2_000 });
    try {
      await bad("edit", { app: "locked", base_version: v, edits: [{ old_text: "v1", new_text: "stolen" }] }, "CONFLICT");
      expect(readFileSync(join(art, "apps/locked/index.html"), "utf8")).toBe("<p>v1</p>");
      expect(await lockfile.check(lockPath, { realpath: false, stale: 10_000 })).toBe(true);
    } finally {
      await release();
    }
    await ok("edit", { app: "locked", base_version: v, edits: [{ old_text: "v1", new_text: "v2" }] });
  }, 40_000);

  it("a commit that fails after the writes rolls the app back: nothing stays live or untracked", async () => {
    const v = await fresh("roll");
    failCommits(true);
    try {
      await bad("publish", { app: "roll", base_version: v, files: [{ path: "index.html", content: "<p>changed</p>" }, { path: "new/deep.txt", content: "n" }], remove: ["keep.txt"] });
      await bad("edit", { app: "roll", base_version: v, edits: [{ old_text: "v1", new_text: "changed" }] });
      await bad("publish", { app: "never", title: "Never", files: [{ path: "index.html", content: "x" }] });
    } finally {
      failCommits(false);
    }
    expect(status()).toBe("");
    expect(readFileSync(join(art, "apps/roll/index.html"), "utf8")).toBe("<p>v1</p>");
    expect(existsSync(join(art, "apps/roll/keep.txt"))).toBe(true);
    expect(existsSync(join(art, "apps/roll/new"))).toBe(false);
    expect(existsSync(join(art, "apps/never"))).toBe(false);
    await ok("edit", { app: "roll", base_version: v, edits: [{ old_text: "v1", new_text: "v2" }] });
  });

  it("an app with uncommitted changes is refused, naming the paths", async () => {
    const v = await fresh("dirty");
    writeFileSync(join(art, "apps/dirty/stray.txt"), "someone's work");
    const e = await bad("publish", { app: "dirty", base_version: v, files: [{ path: "a.txt", content: "a" }] }, "CONFLICT");
    expect(e.message).toContain("apps/dirty/stray.txt");
    await bad("edit", { app: "dirty", base_version: v, edits: [{ old_text: "v1", new_text: "x" }] }, "CONFLICT");
    expect(readFileSync(join(art, "apps/dirty/stray.txt"), "utf8")).toBe("someone's work");
    rmSync(join(art, "apps/dirty/stray.txt"));
  });

  it("a file where a folder is needed (or the reverse) is refused before anything is written", async () => {
    const v = await fresh("clash");
    await bad("publish", { app: "clash", base_version: v, files: [{ path: "new.txt", content: "n" }, { path: "keep.txt/inner.txt", content: "x" }] }, "INVALID_ARGUMENT");
    await bad("publish", { app: "clash", base_version: v, files: [{ path: "d/a.txt", content: "a" }, { path: "d", content: "x" }] }, "INVALID_ARGUMENT");
    expect(existsSync(join(art, "apps/clash/new.txt"))).toBe(false);
    expect(existsSync(join(art, "apps/clash/d"))).toBe(false);
    expect(status()).toBe("");
  });

  it("delete refuses staged work and a stale base_version before moving anything, and moves back when the commit fails", async () => {
    const v = await fresh("del");
    await bad("delete", { app: "del", base_version: "0".repeat(40) }, "CONFLICT");
    expect(existsSync(join(art, "apps/del/index.html"))).toBe(true);
    writeFileSync(join(art, "apps/del/staged.txt"), "s");
    git("add", "--", "design/apps/del/staged.txt");
    await bad("delete", { app: "del", base_version: v }, "CONFLICT");
    expect(existsSync(join(art, "apps/del/index.html"))).toBe(true);
    git("reset", "-q", "--", "design/apps/del/staged.txt");
    rmSync(join(art, "apps/del/staged.txt"));
    failCommits(true);
    try {
      await bad("delete", { app: "del", base_version: v });
    } finally {
      failCommits(false);
    }
    expect(existsSync(join(art, "apps/del/index.html"))).toBe(true);
    expect(status()).toBe("");
    await ok("delete", { app: "del", base_version: v });
    expect(existsSync(join(art, "apps/del"))).toBe(false);
  });

  it("publish without base_version creates only; on an app that exists it is a CONFLICT naming the live version", async () => {
    const v = await fresh("once");
    const r = await raw("publish", { app: "once", files: [{ path: "x.txt", content: "x" }] });
    expect(r.isError).toBe(true);
    expect(r.structuredContent?.code).toBe("CONFLICT");
    expect(r.structuredContent?.message).toContain(v);
    expect(existsSync(join(art, "apps/once/x.txt"))).toBe(false);
  });

  it("names that differ only by letter case are refused, and so are App.json and Artifact.JSON", async () => {
    const v = await fresh("case");
    await bad("publish", { app: "case", base_version: v, files: [{ path: "Img.png", content: "a" }, { path: "img.png", content: "b" }] }, "INVALID_ARGUMENT");
    for (const path of ["Artifact.JSON", "sub/ARTIFACT.json", "App.json", "APP.JSON"]) await bad("publish", { app: "case", base_version: v, files: [{ path, content: "{}" }] }, "INVALID_ARGUMENT");
    expect(status()).toBe("");
  });

  it("a path through a link is refused before any folder is created", async () => {
    await fresh("vialink");
    symlinkSync(outside, join(art, "apps/vialink/lnk"));
    commitAll("vialink", "link dir");
    await bad("publish", { app: "vialink", base_version: await ver("vialink"), files: [{ path: "lnk/deep/new.txt", content: "x" }] }, "INVALID_ARGUMENT");
    expect(existsSync(join(outside, "deep"))).toBe(false);
  });

  it("read_file over the size cap says too large; an entry that does not exist is refused; edit keeps the file mode", async () => {
    await fresh("caps");
    writeFileSync(join(art, "apps/caps/big.bin"), Buffer.alloc(6 * 1024 * 1024, 65));
    commitAll("caps", "big");
    const e = await bad("read_file", { app: "caps", path: "big.bin" }, "INVALID_ARGUMENT");
    expect(e.message).toContain("too large");
    await bad("publish", { app: "caps", base_version: await ver("caps"), files: [{ path: "app.json", content: JSON.stringify({ title: "caps", entry: "nope.html" }) }] }, "INVALID_ARGUMENT");
    chmodSync(join(art, "apps/caps/index.html"), 0o755);
    commitAll("caps", "mode");
    await ok("edit", { app: "caps", base_version: await ver("caps"), edits: [{ old_text: "v1", new_text: "v2" }] });
    expect(statSync(join(art, "apps/caps/index.html")).mode & 0o777).toBe(0o755);
  });

  it("an app may not grow past 200 MiB", async () => {
    await fresh("huge");
    const chunk = "B".repeat(5 * 1024 * 1024);
    for (let i = 0; i < 12; i++) {
      const batch = Array.from({ length: 4 }, (_, k) => ({ path: `f${i * 4 + k}.txt`, content: chunk }));
      const r = await raw("publish", { app: "huge", base_version: await ver("huge"), files: batch });
      if (r.isError) {
        expect(r.structuredContent?.code).toBe("INVALID_ARGUMENT");
        expect(r.structuredContent?.message).toContain("200 MiB");
        expect(i).toBeGreaterThanOrEqual(9);
        return;
      }
    }
    throw new Error("the 200 MiB cap never fired");
  }, 180_000);
});

it("keeps the app.json network pattern the same as a frame's", () => {
  const frame = JSON.parse(readFileSync(join(import.meta.dirname, "../schema/page.v1.json"), "utf8"));
  const appSchema = JSON.parse(readFileSync(join(import.meta.dirname, "../schema/app.v1.json"), "utf8"));
  const find = (o: any): string | undefined => (o && typeof o === "object" ? (o.network?.items?.pattern ?? Object.values(o).map(find).find(Boolean)) : undefined);
  expect(appSchema.properties.network.items.pattern).toBe(find(frame));
});
