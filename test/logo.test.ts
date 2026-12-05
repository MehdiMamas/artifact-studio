// The home card's logo and status (#118): the lookup order, the logo route's limits, and the status read from HEAD.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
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
  it("a changed artifact.json shows its new icon at once, not after the cache expires", () => {
    const dir = canvas("cached", {}, ["cached v1"], undefined, "🚀");
    expect(logoOf(dir)).toEqual({ kind: "emoji", value: "🚀" });
    const f = join(dir, "artifact.json");
    writeFileSync(f, JSON.stringify({ schemaVersion: 1, id: "cached", title: "cached", pages: ["v1"], icon: "🌱" }));
    utimesSync(f, new Date(Date.now() + 5000), new Date(Date.now() + 5000)); // a different mtime, as a real edit gives
    expect(logoOf(dir)).toEqual({ kind: "emoji", value: "🌱" });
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
    expect(r.headers["cache-control"]).toBe("private, max-age=60");
    const f = await get("/api/canvases/fav/logo");
    expect(f.headers["content-type"]).toBe("image/x-icon");
    expect(f.headers["content-security-policy"]).toBeUndefined();
  });
  it("404 for no logo, an oversized file, a link, an emoji; 400 for a bad folder", async () => {
    for (const f of ["none", "big", "link", "emoji", "missing"]) expect((await get(`/api/canvases/${f}/logo`)).statusCode).toBe(404);
    expect((await get("/api/canvases/..%2Fhub/logo")).statusCode).toBeGreaterThanOrEqual(400);
  });
});

// The card's stand-in logo (#118): the same project always has the same colour, and every colour holds white text at 4.5:1.
import { readFileSync } from "node:fs";
import { MONO_TOKENS, monogram, sorted } from "../src/web/logo.ts";

describe("monogram and sort", () => {
  const tokens = readFileSync("src/web/tokens.css", "utf8");
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  it("every monogram colour is a token that holds the --on-accent text at 4.5:1", () => {
    const on = /--on-accent:\s*(#[0-9A-Fa-f]{6})/.exec(tokens)![1]!;
    for (const t of MONO_TOKENS) {
      const bg = new RegExp(`--${t}:\\s*(#[0-9A-Fa-f]{6})`).exec(tokens)?.[1];
      expect(bg, t).toBeDefined();
      const [a, b] = [lum(on), lum(bg!)].sort((x, y) => y - x);
      expect((a! + 0.05) / (b! + 0.05), t).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("initials come from the title, the colour from the id and never changes", () => {
    expect(monogram("Shop Blueprint", "shop").text).toBe("SB");
    expect(monogram("alpha", "alpha").text).toBe("AL");
    expect(monogram("", "x").text).toBe("?");
    expect(monogram("A B", "same").token).toBe(monogram("Other", "same").token);
  });
  it("sorts by newest commit or by name, canvases with no time last", () => {
    const r = [{ name: "b", repo: "", lastCommit: "2026-01-01T00:00:00Z" }, { name: "a", repo: "", lastCommit: "" }, { name: "c", repo: "me/c", lastCommit: "2026-02-01T00:00:00Z" }];
    expect(sorted(r, "recent").map((x) => x.name)).toEqual(["c", "b", "a"]);
    expect(sorted(r, "name").map((x) => x.name)).toEqual(["a", "b", "c"]);
  });
});

describe("local mode serves the card logo", () => {
  const one = async (dir: string, name: string) => {
    const s = await buildApp({ dir, data: join(tmp, `data-${name}`), log: () => {}, run: stub });
    const { owner, repo } = (await s.app.inject({ method: "GET", url: "/api/local", headers: host })).json();
    const rows = (await s.app.inject({ method: "GET", url: `/api/repos/${owner}/${repo}/artifacts`, headers: host })).json().artifacts;
    return { s, rows, res: () => s.app.inject({ method: "GET", url: `/api/repos/${owner}/${repo}/artifacts/${name}/logo`, headers: host }) };
  };
  it("lists the logo on the row and serves the file with the safe headers", async () => {
    const a = await one(canvas("solo", { "logo.svg": svg }), "solo");
    expect(a.rows[0].logo).toEqual({ kind: "file", value: "logo.svg" });
    const r = await a.res();
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("image/svg+xml");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["content-security-policy"]).toBe("sandbox");
    expect(r.headers["cache-control"]).toBe("private, max-age=60");
    await a.s.close();
  });
  it("404 when there is no logo file, the file is over 512 KB, or it is a link", async () => {
    const link = canvas("llink", {});
    symlinkSync(join(tmp, "secret.png"), join(link, "logo.png"));
    for (const [name, dir] of [["lnone", canvas("lnone", {})], ["lbig", canvas("lbig", { "logo.svg": svg + " ".repeat(513 * 1024) })], ["llink", link]] as const) {
      const x = await one(dir, name);
      expect(x.rows[0].logo.kind, name).toBe("none");
      expect((await x.res()).statusCode, name).toBe(404);
      await x.s.close();
    }
  });
});
