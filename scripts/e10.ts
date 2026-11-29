// E10 (PR #31): the hosted chooser in a real browser against a fake GitHub (scripts/hosted.ts): install link, empty state, adding a repo, polling while it
// clones, the not-found message, a 401 sending the user back to sign-in (chooser and viewer), and the reload event. Exits 1 on the first broken step.
// Run `npm run build` first. With E10_SHOTS=<dir> it also saves a screenshot of each screen.
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { startHosted } from "./hosted.ts";

const shots = process.env.E10_SHOTS;
const must = (ok: unknown, what: string) => {
  if (!ok) throw new Error(`FAIL ${what}`);
  console.log(`ok   ${what}`);
};
const hosted = await startHosted();
const browser = await chromium.launch();
const shot = (p: Page, name: string) => (shots ? p.screenshot({ path: join(shots, `${name}.png`) }) : undefined);
async function page(who: "codeA" | "codeB" | "codeC", viewport = { width: 1280, height: 800 }) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addCookies([await hosted.signIn(who)]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => console.error("page error:", e.message));
  return { ctx, p };
}
/** Makes /api/repos report every repo as still cloning for the first n answers that list one. */
async function cloningFor(p: Page, n: number) {
  const seen = { lists: 0, cloning: 0 };
  await p.route("**/api/repos", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    seen.lists++;
    const res = await route.fetch();
    const body = (await res.json()) as { repos: { state: string }[] };
    if (body.repos?.length && seen.cloning < n) {
      seen.cloning++;
      body.repos.forEach((r) => (r.state = "cloning"));
    }
    return route.fulfill({ response: res, json: body });
  });
  return seen;
}

let failed = false;
try {
  {
    const { ctx, p } = await page("codeB");
    await p.goto(hosted.base);
    const link = p.getByRole("link", { name: "Install the App on GitHub" });
    await link.waitFor();
    must((await link.getAttribute("href")) === "https://gh.test/settings/installations", "no installation: the install link points at GitHub");
    await shot(p, "chooser-install");
    await ctx.close();
  }
  {
    const { ctx, p } = await page("codeC");
    await p.goto(hosted.base);
    await p.getByRole("heading", { name: "No repository is shared with the App" }).waitFor();
    must(await p.getByRole("link", { name: "Choose repositories on GitHub" }).isVisible(), "installation without repositories: the empty state shows");
    await shot(p, "chooser-empty");
    await ctx.close();
  }
  {
    const { ctx, p } = await page("codeA");
    const seen = await cloningFor(p, 2);
    await p.goto(hosted.base);
    await p.getByText("alice/art", { exact: true }).waitFor();
    await shot(p, "chooser-add");
    await p.getByRole("button", { name: "Add" }).click();
    await p.getByText("Copying from GitHub…").waitFor();
    await shot(p, "chooser-cloning");
    const before = seen.lists;
    await p.getByRole("link", { name: "alice/art" }).waitFor({ timeout: 15_000 });
    must(seen.lists >= before + 1 && seen.cloning === 2, `adding a repo polls while it clones (${seen.lists} list calls), then it opens as a link`);
    await p.getByRole("link", { name: "alice/art" }).click();
    await p.waitForSelector("[data-testid=canvas]", { timeout: 15_000 });
    must(new URL(p.url()).pathname === "/p/alice/art","the link opens the viewer at /p/alice/art");
    await shot(p, "viewer");
    await ctx.close();
  }
  {
    const { ctx, p } = await page("codeA");
    await p.goto(`${hosted.base}/p/alice/nope`);
    const alert = p.getByRole("alert");
    await alert.waitFor();
    must(/No project alice\/nope was found/.test((await alert.textContent()) ?? ""), "/p/alice/nope shows the not-found message");
    await shot(p, "chooser-not-found");
    await ctx.close();
  }
  {
    const { ctx, p } = await page("codeA");
    await cloningFor(p, 99);
    await p.goto(`${hosted.base}/p/alice/art`);
    await p.getByRole("status").filter({ hasText: "alice/art: Copying from GitHub…" }).waitFor();
    must(true, "/p/alice/art while cloning shows the clone status, not the viewer");
    await ctx.close();
  }
  {
    const { ctx, p } = await page("codeA");
    const seen = await cloningFor(p, 99);
    await p.goto(hosted.base);
    await p.getByText("Copying from GitHub…").waitFor();
    await ctx.clearCookies(); // the session ends while the chooser polls
    await p.getByRole("link", { name: "Sign in with GitHub" }).waitFor({ timeout: 10_000 });
    must(seen.cloning >= 1, "a 401 while the chooser polls sends the user back to sign-in");
    await ctx.close();
  }
  {
    const { ctx, p } = await page("codeA");
    await p.route("**/api/repos/alice/art/artifacts*", async (route) => {
      await ctx.clearCookies();
      await route.continue();
    });
    await p.goto(`${hosted.base}/p/alice/art`);
    await p.getByRole("link", { name: "Sign in with GitHub" }).waitFor({ timeout: 10_000 });
    must(new URL(p.url()).pathname === "/", "a 401 inside the viewer sends the user back to sign-in");
    await shot(p, "signed-out");
    await ctx.close();
  }
  {
    const { ctx, p } = await page("codeA");
    let streams = 0;
    await p.route("**/api/repos/alice/art/events", (route) => (streams++ ? route.continue() : route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: 'event: reload\ndata: {"type":"reload"}\n\n' })));
    let loads = 0;
    p.on("load", () => loads++);
    await p.goto(`${hosted.base}/p/alice/art`);
    await p.waitForFunction(() => performance.getEntriesByType("navigation").length > 0);
    for (const end = Date.now() + 15_000; (loads < 2 || streams < 2) && Date.now() < end; ) await p.waitForTimeout(100);
    must(loads >= 2 && streams >= 2, `a reload event reloads the page (${loads} loads, ${streams} event streams)`);
    await ctx.close();
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  failed = true;
}
await browser.close();
await hosted.close();
console.log(failed ? "E10 FAILED" : "E10 passed");
process.exit(failed ? 1 : 0);
