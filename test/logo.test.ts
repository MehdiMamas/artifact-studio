// The home card's logo and status (#118): the lookup order, the logo route's limits, and the status read from HEAD.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Run } from "../src/core/git/repo.ts";
import { buildApp } from "../src/server/app.ts";
import { logoOf, statusOf } from "../src/server/logo.ts";

const exec = promisify(execFile);
const tmp = mkdtempSync(join(tmpdir(), "studio-logo-"));
const hub = join(tmp, "hub");
const host = { host: "127.0.0.1:7420" };
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, env }).toString();
const stub: Run = async (cmd, args, cwd) => {
  if (cmd === "gh") return args[0] === "repo" ? "[]" : args[1] === "user" ? "me\n" : "";
  return (await exec("git", args, { cwd, env })).stdout;
};
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>';

/** A canvas folder with its own git history: `msgs` are commit subjects, `tag` goes on the last one. */
function canvas(name: string, files: Record<string, string | Buffer>, msgs: string[] = [`${name} v1`], tag?: string, icon?: string) {
  const dir = join(hub, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "artifact.json"), JSON.stringify({ schemaVersion: 1, id: name, title: name, pages: ["v1"], ...(icon ? { icon } : {}) }));
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
  git(dir, "init", "-b", "main");
  git(dir, "add", "-A");
  msgs.forEach((m) => git(dir, "commit", "--allow-empty", "-m", m));
  if (tag) git(dir, "tag", tag);
  return dir;
}

let srv: Awaited<ReturnType<typeof buildApp>>;
const get = (url: string) => srv.app.inject({ method: "GET", url, headers: host });
const row = async (folder: string) => {
  const r = await get("/api/canvases");
  if (r.statusCode !== 200) throw new Error(r.body);
  return (r.json().canvases as { folder: string; logo: { kind: string; value: string }; status?: { state: string; version: string } }[]).find((x) => x.folder === folder)!;
};

beforeAll(async () => {
  mkdirSync(hub);
  canvas("emoji", {}, ["emoji v1"], undefined, "🚀");
  canvas("bypath", { "brand/mark.svg": svg, "logo.svg": svg }, ["bypath v1"], undefined, "brand/mark.svg");
  canvas("order", { "logo.png": "x", "logo.svg": svg, "shared/img/logo.svg": svg });
  canvas("fav", { "favicon.ico": "x" });
  canvas("big", { "logo.svg": svg + " ".repeat(513 * 1024) });
  canvas("esc", {}, ["esc v1"], undefined, "../../etc/passwd.png");
  canvas("none", {});
  const link = canvas("link", {});
  writeFileSync(join(tmp, "secret.png"), "secret");
  symlinkSync(join(tmp, "secret.png"), join(link, "logo.png"));
  canvas("appicon", { "apps/notes/app.json": JSON.stringify({ id: "notes", title: "Notes", icon: "📝" }), "apps/notes/index.html": "<p>x</p>" });
  canvas("wip", {}, ["wip v2 wip: cards"]);
  canvas("done", {}, ["done v2: cards"], "done/v2");
  canvas("old", {}, ["old v2: cards", "later fix"]);
  srv = await buildApp({ dir: hub, data: join(tmp, "data"), log: () => {}, requireOrigin: true, run: stub });
});
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("logo lookup, first hit wins", () => {
  it("artifact.json icon: an emoji, or a file inside the canvas", () => {
    expect(logoOf(join(hub, "emoji"))).toEqual({ kind: "emoji", value: "🚀" });
    expect(logoOf(join(hub, "bypath"))).toEqual({ kind: "file", value: "brand/mark.svg" });
  });
  it("then logo files in the fixed order, svg before png, a root logo before shared/img", () => {
    expect(logoOf(join(hub, "order"))).toEqual({ kind: "file", value: "logo.svg" });
    expect(logoOf(join(hub, "fav"))).toEqual({ kind: "file", value: "favicon.ico" });
  });
  it("then the first app's emoji, else none", () => {
    expect(logoOf(join(hub, "appicon"))).toEqual({ kind: "emoji", value: "📝" });
    expect(logoOf(join(hub, "none"))).toEqual({ kind: "none", value: "" });
  });
  it("refuses a file over 512 KB, a link out of the folder, and a path that leaves it", () => {
    expect(logoOf(join(hub, "big")).kind).toBe("none");
    expect(logoOf(join(hub, "link")).kind).toBe("none");
    expect(logoOf(join(hub, "esc")).kind).toBe("none");
  });
});

describe("status from HEAD", () => {
  it("wip subject is in progress, a tag at HEAD is checked, anything else has none", async () => {
    expect((await row("wip")).status).toEqual({ state: "wip", version: "v2" });
    expect((await row("done")).status).toEqual({ state: "checked", version: "v2" });
    expect((await row("old")).status).toBeUndefined();
    expect(statusOf("x v3 wip: a", "HEAD -> main")).toEqual({ state: "wip", version: "v3" });
  });
  it("the list carries the logo of each canvas", async () => {
    expect((await row("emoji")).logo).toEqual({ kind: "emoji", value: "🚀" });
    expect((await row("none")).logo.kind).toBe("none");
  });
});

describe("GET /api/canvases/:folder/logo", () => {
  it("serves the file with nosniff, and an svg in a sandbox", async () => {
    const r = await get("/api/canvases/order/logo");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("image/svg+xml");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["content-security-policy"]).toBe("sandbox");
    const f = await get("/api/canvases/fav/logo");
    expect(f.headers["content-type"]).toBe("image/x-icon");
    expect(f.headers["content-security-policy"]).toBeUndefined();
  });
  it("404 for no logo, an oversized file, a link, an emoji; 400 for a bad folder", async () => {
    for (const f of ["none", "big", "link", "emoji", "missing"]) expect((await get(`/api/canvases/${f}/logo`)).statusCode).toBe(404);
    expect((await get("/api/canvases/..%2Fhub/logo")).statusCode).toBeGreaterThanOrEqual(400);
  });
});
