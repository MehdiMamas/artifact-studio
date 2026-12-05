// The Studio home (#118): the grid/list and sort choices, no Apps section on the home, and a canvas's own apps in its header.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROMIUM_ARGS } from "../src/core/render/render.ts";
import type { Run } from "../src/core/git/repo.ts";
import { buildApp } from "../src/server/app.ts";

const exec = promisify(execFile);
const tmp = mkdtempSync(join(tmpdir(), "studio-home-"));
const hub = join(tmp, "hub");
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const stub: Run = async (cmd, args, cwd) => {
  if (cmd === "gh") return args[0] === "repo" ? "[]" : args[1] === "user" ? "me\n" : "";
  return (await exec("git", args, { cwd, env })).stdout;
};

/** A canvas with one page and optionally one app; `date` makes the commit order (recent first) predictable. */
function canvas(name: string, date: string, app?: string) {
  const dir = join(hub, name);
  mkdirSync(join(dir, "pages/v1"), { recursive: true });
  writeFileSync(join(dir, "artifact.json"), JSON.stringify({ schemaVersion: 1, id: name, title: name, pages: ["v1"] }));
  writeFileSync(join(dir, "pages/v1/page.json"), JSON.stringify({ id: "v1", title: "v1", sections: [], frames: [] }));
  if (app) {
    mkdirSync(join(dir, "apps", app), { recursive: true });
    writeFileSync(join(dir, "apps", app, "app.json"), JSON.stringify({ id: app, title: app }));
    writeFileSync(join(dir, "apps", app, "index.html"), "<p>x</p>");
  }
  const e = { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, env: e });
  execFileSync("git", ["remote", "add", "origin", `https://example.invalid/me/${name}.git`], { cwd: dir, env: e }); // a canvas with no origin is hidden from the hub
  execFileSync("git", ["add", "-A"], { cwd: dir, env: e });
  execFileSync("git", ["commit", "-m", `${name} v1`], { cwd: dir, env: e });
}

/** The newest modification time under a folder. */
const newest = (d: string): number => readdirSync(d, { withFileTypes: true }).reduce((t, e) => Math.max(t, e.isDirectory() ? newest(join(d, e.name)) : statSync(join(d, e.name)).mtimeMs), 0);
const built = join(process.cwd(), "dist/web/index.html");

let srv: Awaited<ReturnType<typeof buildApp>>;
let browser: Browser;
let base = "";
beforeAll(async () => {
  // The page under test is the built one: build it when it is missing or older than the sources, so a plain `npm test` on a clean checkout passes.
  if (!existsSync(built) || statSync(built).mtimeMs < newest(join(process.cwd(), "src/web"))) await exec("npm", ["run", "build"], { cwd: process.cwd() });
  mkdirSync(hub);
  canvas("zeta", "2026-03-01T00:00:00Z", "zapp");
  canvas("alpha", "2026-01-01T00:00:00Z", "aapp");
  canvas("mid", "2026-02-01T00:00:00Z");
  srv = await buildApp({ dir: hub, data: join(tmp, "data"), log: () => {}, requireOrigin: true, run: stub, webDir: join(process.cwd(), "dist/web") });
  base = await srv.app.listen({ port: 0, host: "127.0.0.1" }).then((a) => a.replace("localhost", "127.0.0.1"));
  browser = await chromium.launch({ args: CHROMIUM_ARGS });
}, 300_000);
afterAll(async () => {
  await browser?.close();
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

const titles = (p: import("playwright").Page) => p.locator(".cards .title").allTextContents();

describe("the Studio home", () => {
  it("keeps grid/list across a reload, sorts by recent and by name, and has no Apps section", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route("**/api/checks", (r) => r.fulfill({ json: [] })); // the machine checks (gh, git) are not what is under test
    await page.goto(base);
    await page.waitForSelector(".cards .title");
    expect(await titles(page)).toEqual(["zeta", "mid", "alpha"]); // recent first
    await page.selectOption('select[aria-label="Sort"]', "name");
    expect(await titles(page)).toEqual(["alpha", "mid", "zeta"]);
    await page.click('button:has-text("List")');
    await page.reload();
    await page.waitForSelector(".cards .title");
    expect(await page.locator("ul.cards.list").count()).toBe(1);
    expect(await page.locator('select[aria-label="Sort"]').inputValue()).toBe("name");
    expect(await titles(page)).toEqual(["alpha", "mid", "zeta"]);
    expect(await page.getByText(/^Apps/).count()).toBe(0);
    expect(await page.locator("main.home").evaluate((e) => e.getBoundingClientRect().width)).toBeGreaterThan(560); // the .wide class lifts the 560px sign-in cap
    const t = page.locator(".cards .title").first();
    expect(await t.getAttribute("title")).toBe(await t.textContent()); // the full title on hover
    expect(await t.evaluate((e) => getComputedStyle(e).webkitLineClamp)).toBe("2");
    await page.close();
  }, 60_000);

  it("keeps the sign-in and set-up pages at 560px", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route("**/api/checks", (r) => r.fulfill({ json: [{ id: "git", ok: false, found: "git 1.0", fix: ["brew install git"] }] }));
    await page.goto(base);
    await page.waitForSelector("main.home");
    expect(await page.locator("main.home:not(.wide)").evaluate((e) => e.getBoundingClientRect().width)).toBe(560);
    await page.close();
  }, 60_000);

  it("lists only the open canvas's own apps in its header", async () => {
    const page = await browser.newPage();
    await page.route("**/api/checks", (r) => r.fulfill({ json: [] }));
    await page.goto(`${base}/?artifact=zeta`);
    await page.waitForSelector(".appsmenu summary");
    expect(await page.locator(".appsmenu summary").textContent()).toBe("Apps (1)");
    const items = await page.locator(".appsmenu li").allTextContents();
    expect(items).toHaveLength(1);
    expect(items[0]).toContain("zapp");
    expect(items.join("")).not.toContain("aapp");
    await page.close();
  }, 60_000);
});
