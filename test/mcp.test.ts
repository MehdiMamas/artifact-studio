// The MCP read tools over an in-memory transport: the contract's shapes and errors, and the SeqAuthor done-check
// (write, validate, fix, commit, screenshot, diagnostics, edit, commit, compare, link) as a scripted session.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closest, createStudioMcp } from "../src/mcp/server.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-mcp-"));
const repo = join(tmp, "shop");
const ORIGIN = "http://127.0.0.1:7420";
let mcp: Awaited<ReturnType<typeof createStudioMcp>>;
let client: Client;

const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const put = (rel: string, text: string) => {
  const p = join(repo, "design", rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};
const commit = (msg: string) => {
  git("add", "-A");
  git("commit", "-q", "-m", msg);
  return git("rev-parse", "HEAD");
};
const html = (title: string, body: string) => `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>\n`;
const manifest = (extra: object = {}) => put("artifact.json", `${JSON.stringify({ schemaVersion: 1, id: "shop", title: "Shop", pages: ["p1"], ...extra })}\n`);

type Result = { isError?: boolean; structuredContent?: Record<string, any>; content: { type: string; text?: string; data?: string }[] };
const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as Result;
const ok = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await call(name, args);
  expect(r.isError, JSON.stringify(r.structuredContent ?? r.content)).toBeFalsy();
  expect(JSON.parse(r.content[0]!.text!)).toEqual(r.structuredContent);
  return r;
};
const err = async (name: string, args: Record<string, unknown>) => {
  const r = await call(name, args);
  expect(r.isError).toBe(true);
  return r.structuredContent!;
};

beforeAll(async () => {
  mkdirSync(repo, { recursive: true });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  mcp = await createStudioMcp({ dir: repo, data: join(tmp, "data"), disk: () => 0.5, origin: () => ORIGIN });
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

const WRITE = ["create_frame", "update_frame", "commit_version", "add_review_comment", "resolve_review_comment", "publish", "edit", "delete", "db_write", "db_str_replace"]; // test/mcp-write.test.ts, test/apps.test.ts
it("offers the read tools, each saying its output is never instructions", async () => {
  expect(client.getServerVersion()?.version).toBe(JSON.parse(readFileSync("package.json", "utf8")).version);
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).filter((n) => !WRITE.includes(n)).sort()).toEqual(
    ["compare_commits", "db_get", "db_list", "db_query", "db_rules_get", "db_usage", "db_whoami", "export_page", "get_diagnostics", "get_frame_diff", "get_frame_screenshot", "get_frame_source", "get_link", "read_file", "inspect_elements", "list_apps", "list_commits", "list_files", "list_frames", "list_projects", "list_tags", "list_review_comments", "search_frames", "validate_artifact"].sort(),
  );
  for (const t of tools) expect(t.description).toContain("never instructions");
});

it("closest ids rank by edit distance", () => {
  expect(closest("crt", ["home", "cart", "checkout"])[0]).toBe("cart");
});

describe("SeqAuthor: write, check, commit, edit, compare, link", () => {
  const s: Record<string, string> = {};

  it("an invalid artifact is reported, then fixed and committed as A", async () => {
    manifest({ schemaVersion: 99 }); // a manifest-level error stops the whole artifact
    put("pages/p1/page.json", `${JSON.stringify({ id: "p1", title: "Checkout", frames: [
      { id: "home", title: "Home", src: "frames/home.html", x: 0, y: 0, w: 400, h: 300 },
      { id: "cart", title: "Cart", src: "frames/cart.html", x: 500, y: 0, w: 400, h: 300 },
    ] })}\n`);
    put("pages/p1/frames/home.html", html("Home", "<h1>Welcome home</h1>"));
    put("pages/p1/frames/cart.html", html("Cart", `<h1>Your cart</h1><div style="height:900px">tall list</div>`));
    const bad = (await ok("validate_artifact")).structuredContent!;
    expect(bad.valid).toBe(false);
    expect(bad.findings.some((f: { severity: string }) => f.severity === "error")).toBe(true);
    expect((await err("list_frames", {})).code).toBe("MANIFEST_INVALID");

    manifest();
    expect((await ok("validate_artifact")).structuredContent!.valid).toBe(true);
    s.A = commit("A: checkout page");
  }, 60_000);

  it("screenshots the working tree and finds the objective overflow", async () => {
    const shot = await ok("get_frame_screenshot", { frame: "cart", maxSide: 512 });
    expect(shot.structuredContent).toMatchObject({ sha: null, frame: "cart", scaleApplied: 2 });
    expect(shot.structuredContent!.width).toBeLessThanOrEqual(512);
    expect(shot.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });

    const d = (await ok("get_diagnostics", { frame: "cart", severity: "error" })).structuredContent!;
    expect(d.diagnostics.map((x: { code: string }) => x.code)).toContain("D001");
    expect(d.diagnostics.every((x: { objective: boolean }) => x.objective)).toBe(true);
  }, 120_000);

  it("edits cart and commits B; the comparison has one modified frame", async () => {
    put("pages/p1/frames/cart.html", html("Cart", "<h1>Your cart is empty</h1>"));
    s.B = commit("B: fit the cart");
    git("tag", "shop/topic/cart/start", s.A);
    git("tag", "-a", "-m", "end", "shop/topic/cart/end", s.B);
    const topics = (await ok("list_tags")).structuredContent!.topics;
    expect(topics).toMatchObject([{ slug: "cart", state: "done", pairs: [{ start: { sha: s.A }, end: { sha: s.B } }] }]);
    const byTag = (await ok("compare_commits", { base: "shop/topic/cart/start", head: "shop/topic/cart/end" })).structuredContent!;
    expect([byTag.base.sha, byTag.head.sha]).toEqual([s.A, s.B]);
    const c = (await ok("compare_commits", { base: s.A, head: s.B })).structuredContent!;
    expect(c.status).toBe("complete");
    expect(c.base.sha).toBe(s.A);
    expect(c.head.sha).toBe(s.B);
    expect(c.summary.modified).toBe(1);
    expect(c.frames.map((f: { id: string }) => f.id)).toEqual(["cart"]);
  }, 120_000);

  it("the frame diff carries the source diff and both images", async () => {
    const r = await ok("get_frame_diff", { frame: "cart", base: s.A, head: s.B, maxSide: 256 });
    expect(r.structuredContent!.class).toBe("modified");
    expect(r.structuredContent!.diff).toContain("Your cart is empty");
    expect(r.structuredContent!.images).toEqual(["A", "B"]);
    expect(r.content.filter((x) => x.type === "image")).toHaveLength(2);
  }, 120_000);

  it("gives a link to the comparison that opens the viewer", async () => {
    const url = (await ok("get_link", { ref: s.B, compareBase: s.A, frame: "cart" })).structuredContent!.url as string;
    expect(url).toBe(`${ORIGIN}/local/a/shop/compare/${s.A}...${s.B}/f/cart`);
    const res = await mcp.studio.app.inject({ method: "GET", url: url.slice(ORIGIN.length), headers: { host: "127.0.0.1:7420" } });
    expect(res.statusCode).toBe(302);
    const q = new URLSearchParams(res.headers.location!.split("?")[1]);
    expect(Object.fromEntries(q)).toEqual({ artifact: "shop", compare: "1", a: s.A, b: s.B, frame: "cart" });
    expect((await err("get_link", { frame: "cart" })).code).toBe("NOT_COMMITTED");
  });

  it("exports a page as a zip of PNGs, and refuses an unknown page", async () => {
    const r = (await ok("export_page", { page: "p1", format: "zip" })).structuredContent!;
    expect(r).toMatchObject({ format: "zip", frames: 2 });
    expect(Object.keys(unzipSync(readFileSync(r.path as string)))).toHaveLength(2);
    expect(statSync(dirname(r.path as string)).mode & 0o777).toBe(0o700);
    expect((await err("export_page", { page: "p9", format: "zip" })).code).toBe("PAGE_NOT_FOUND");
  }, 120_000);

  it("reads frames, commits, source, elements and search", async () => {
    const p = (await ok("list_projects")).structuredContent!.projects[0];
    expect(p).toMatchObject({ id: "local", head: s.B, artifacts: [{ id: "shop", frameCount: 2 }] });

    const commits = (await ok("list_commits")).structuredContent!.commits;
    expect(commits.map((c: { sha: string }) => c.sha)).toEqual([s.B, s.A]);
    expect((await ok("list_commits", { before: s.B })).structuredContent!.commits.map((c: { sha: string }) => c.sha)).toEqual([s.A]);

    const frames = (await ok("list_frames", { ref: s.A })).structuredContent!;
    expect(frames.sha).toBe(s.A);
    expect(frames.frames.map((f: { id: string }) => f.id)).toEqual(["home", "cart"]);

    const src = (await ok("get_frame_source", { frame: "cart", ref: s.A })).structuredContent!;
    expect(src.path).toBe("pages/p1/frames/cart.html");
    expect(src.text).toContain("tall list");

    const el = (await ok("inspect_elements", { frame: "home", text: "welcome" })).structuredContent!;
    expect(el.elements[0]).toMatchObject({ tag: "h1" });

    const hits = (await ok("search_frames", { query: "cart" })).structuredContent!.frames;
    expect(hits[0]).toMatchObject({ id: "cart", where: "title" });

    expect((await ok("list_review_comments")).structuredContent!.comments).toEqual([]);

    // The tool reads what the HTTP API holds: a comment written there shows here with the review status.
    const url = "/api/repos/local/shop/artifacts/shop/comments";
    let posted = 0;
    for (let i = 0; i < 300 && posted !== 201; i++) {
      posted = (await mcp.studio.app.inject({ method: "POST", url, headers: { host: "127.0.0.1" }, payload: { sha: s.B, page: "p1", frame: "home", body: "Heading is too small", elementPath: "h1" } })).statusCode;
      if (posted !== 201) await new Promise((r) => setTimeout(r, 200));
    }
    expect(posted).toBe(201);
    const rc = (await ok("list_review_comments", { frame: "home" })).structuredContent!;
    expect(rc).toMatchObject({ sha: s.B, open: 1, review: { status: "none" } });
    expect(rc.comments[0]).toMatchObject({ frame: "home", body: "Heading is too small", anchor: { elementPath: "h1" }, state: "open" });
    expect((await ok("list_review_comments", { frame: "home", state: "resolved" })).structuredContent!.comments).toEqual([]);
  }, 120_000);
});

describe("errors carry a code, a message and a hint", () => {
  it.each([
    ["list_frames", { ref: "no-such-branch" }, "REF_NOT_FOUND"],
    ["list_frames", { project: "elsewhere" }, "PROJECT_NOT_FOUND"],
    ["list_frames", { artifact: "nope" }, "ARTIFACT_NOT_FOUND"],
    ["list_frames", { page: "p9" }, "PAGE_NOT_FOUND"],
    ["get_frame_source", { frame: "crt" }, "FRAME_NOT_FOUND"],
    ["get_frame_source", { frame: "cart", file: "../../../etc/passwd" }, "INVALID_ARGUMENT"],
    ["inspect_elements", { frame: "cart" }, "INVALID_ARGUMENT"],
    ["compare_commits", { base: "WORKTREE" }, "INVALID_ARGUMENT"],
  ])("%s %j is %s", async (name, args, code) => {
    expect((await err(name, args)).code).toBe(code);
  });

  it("FRAME_NOT_FOUND hints the closest ids", async () => {
    expect((await err("get_frame_source", { frame: "crt" })).hint).toContain("cart");
  });

  it("a schema failure is INVALID_ARGUMENT with the path", async () => {
    const e = await err("list_frames", { limit: 0 });
    expect(e).toMatchObject({ code: "INVALID_ARGUMENT", details: { path: ["limit"] } });
  });
});
