// The MCP write tools (#86): happy path, path escapes, bad input, and a stdio client (how Codex, Gemini CLI and Cursor connect) listing the tools.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createStudioMcp } from "../src/mcp/server.ts";

const tmp = mkdtempSync(join(realpathSync(tmpdir()), "studio-mcp-write-"));
const repo = join(tmp, "shop");
const art = join(repo, "design");
const outside = join(tmp, "outside");
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8", env: gitEnv }).trim();
const page = (b: string) => `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>T</title></head><body>${b}</body></html>\n`;
let mcp: Awaited<ReturnType<typeof createStudioMcp>>;
let client: Client;
type R = { isError?: boolean; structuredContent?: Record<string, any> };
const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as R;
const ok = async (name: string, args: Record<string, unknown>) => {
  const r = await call(name, args);
  expect(r.isError, JSON.stringify(r.structuredContent)).toBeFalsy();
  return r.structuredContent!;
};
const bad = async (name: string, args: Record<string, unknown>) => {
  const r = await call(name, args);
  expect(r.isError).toBe(true);
  return r.structuredContent!;
};

beforeAll(async () => {
  mkdirSync(art, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(art, "artifact.json"), `${JSON.stringify({ schemaVersion: 1, id: "shop", title: "Shop", pages: ["p1"] })}\n`);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "T"); // the server's own git calls read the repository config
  git("config", "user.email", "t@example.invalid");
  mcp = await createStudioMcp({ dir: art, data: join(tmp, "data"), origin: () => "http://127.0.0.1:7420" });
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

it("creates a frame, then a second one placed to its right, and validates", async () => {
  const r = await ok("create_frame", { page: "p1", id: "home", title: "Home", source: page("<h1>Home</h1>") });
  expect(r).toMatchObject({ artifact: "shop", file: "pages/p1/frames/home.html", row: { x: 0, w: 1280 } });
  expect(r.findings.filter((f: { severity: string }) => f.severity === "error")).toEqual([]);
  const b = await ok("create_frame", { page: "p1", id: "cart", source: page("<h1>Cart</h1>"), w: 400, h: 300 });
  expect(b.row.x).toBe(1360);
  expect(JSON.parse(readFileSync(join(art, "pages/p1/page.json"), "utf8")).frames).toHaveLength(2);
  expect((await ok("validate_artifact", {})).valid).toBe(true);
  expect((await ok("list_frames", {})).frames.map((f: { id: string }) => f.id)).toEqual(["home", "cart"]);
});

it("a new page is added to the manifest", async () => {
  await ok("create_frame", { page: "notes", id: "n1", source: "# Notes\n", file: "n1.md" });
  expect(JSON.parse(readFileSync(join(art, "artifact.json"), "utf8")).pages).toEqual(["p1", "notes"]);
});

it("updates source and row", async () => {
  const r = await ok("update_frame", { page: "p1", frame: "home", source: page("<h1>Hello</h1>"), title: "Hello", x: 10 });
  expect(r.row).toMatchObject({ title: "Hello", x: 10 });
  expect(readFileSync(join(art, "pages/p1/frames/home.html"), "utf8")).toContain("Hello");
  expect((await bad("update_frame", { page: "p1", frame: "nope", title: "x" })).code).toBe("FRAME_NOT_FOUND");
  expect((await bad("update_frame", { page: "zzz", frame: "home", title: "x" })).code).toBe("PAGE_NOT_FOUND");
});

it("rejects path escapes and bad input", async () => {
  for (const args of [{ page: "../x", id: "a" }, { page: "p1", id: "../a" }, { page: "p1", id: "a", file: "../a.html" }, { page: "p1", id: "a", file: "/etc/a.html" }, { page: "p1", id: "a", w: 5 }, { page: "p1", id: "Bad Id" }]) {
    expect((await bad("create_frame", { source: "x", ...args })).code).toBe("INVALID_ARGUMENT");
  }
  expect((await bad("create_frame", { page: "p1", id: "home", source: "x" })).code).toBe("CONFLICT");
  expect((await bad("create_frame", { page: "p1", id: "a", source: "x", extra: 1 })).code).toBe("INVALID_ARGUMENT");
  // A link inside the artifact that leads out is refused.
  symlinkSync(outside, join(art, "pages", "link"));
  expect((await bad("create_frame", { page: "link", id: "a", source: "x" })).code).toBe("INVALID_ARGUMENT");
  expect(existsSync(join(outside, "page.json"))).toBe(false);
  expect(existsSync(join(outside, "frames"))).toBe(false);
});

it("commits wip, then the final version with a tag; refuses a repeat", async () => {
  rmSync(join(art, "pages", "link"));
  expect((await bad("commit_version", { version: 1, summary: "line\nbreak" })).code).toBe("INVALID_ARGUMENT");
  const w = await ok("commit_version", { version: 1, summary: "first frames" });
  expect(w).toMatchObject({ message: "shop v1 wip: first frames", tag: null });
  expect(git("log", "-1", "--format=%s")).toBe("shop v1 wip: first frames");
  expect((await bad("commit_version", { version: 1, summary: "again" })).code).toBe("CONFLICT"); // nothing to commit
  await ok("update_frame", { page: "p1", frame: "cart", title: "Cart 2" });
  const f = await ok("commit_version", { version: 1, wip: false, summary: "cart done" });
  expect(f.tag).toBe("shop/v1");
  expect(git("rev-parse", "shop/v1")).toBe(f.sha);
  await ok("update_frame", { page: "p1", frame: "cart", title: "Cart 3" });
  expect((await bad("commit_version", { version: 1, wip: false, summary: "dup" })).code).toBe("CONFLICT"); // tag exists
});

it("adds and resolves a review comment", async () => {
  expect((await bad("add_review_comment", { page: "p1", frame: "home", body: "" })).code).toBe("INVALID_ARGUMENT");
  let r: R = {};
  for (let i = 0; i < 300; i++) {
    r = await call("add_review_comment", { page: "p1", frame: "home", body: "Heading is small", elementPath: "h1", ref: "shop/v1" });
    if (r.structuredContent?.code !== "RENDER_PENDING") break;
    await new Promise((x) => setTimeout(x, 200));
  }
  expect(r.isError, JSON.stringify(r.structuredContent)).toBeFalsy();
  const id = r.structuredContent!.comment as number;
  expect((await ok("list_review_comments", { ref: "shop/v1" })).open).toBe(1);
  expect(await ok("resolve_review_comment", { comment: id })).toMatchObject({ state: "resolved" });
  expect((await ok("list_review_comments", { ref: "shop/v1" })).open).toBe(0);
  expect((await bad("resolve_review_comment", { comment: 99999 })).code).toBe("NOT_FOUND");
  expect((await bad("add_review_comment", { page: "p1", frame: "nope", body: "x", ref: "shop/v1" })).code).toBe("FRAME_NOT_FOUND");
}, 120_000);

it("a stdio client (the way Codex, Gemini CLI and Cursor connect) lists the tools", async () => {
  const t = new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, "../src/cli/index.ts"), "mcp", art, "--data", join(tmp, "data2")], stderr: "ignore" });
  const c = new Client({ name: "codex-like", version: "1" });
  await c.connect(t);
  try {
    const names = (await c.listTools()).tools.map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(["list_projects", "create_frame", "update_frame", "commit_version", "add_review_comment", "resolve_review_comment"]));
  } finally {
    await c.close();
  }
}, 60_000);
