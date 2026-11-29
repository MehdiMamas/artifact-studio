// E11 (PR #36): reviews in a real browser against the fixture git repository (real renders): a draft survives a reload, a comment needs a pin and shows its marker,
// the approve dialog counts the open comments, approving, a source change turning the approval stale with "See what changed" opening compare, and the phone layout keeping
// the zoom control clear of the bottom sheet. Exits 1 on the first broken step. Run `npm run build` first. With E11_SHOTS=<dir> it also saves a screenshot of each screen.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { buildApp } from "../src/server/app.ts";
import { buildFixtureRepo } from "../test/fixtures/build-repo.ts";

const shots = process.env.E11_SHOTS;
const must = (ok: unknown, what: string) => {
  if (!ok) throw new Error(`FAIL ${what}`);
  console.log(`ok   ${what}`);
};
const tmp = mkdtempSync(join(tmpdir(), "e11-"));
const repo = join(tmp, "fixture");
buildFixtureRepo(repo);
const { app, close } = await buildApp({ dir: repo, data: join(tmp, "data"), webDir: join(import.meta.dirname, "../dist/web") });
await app.listen({ host: "127.0.0.1", port: 0 });
const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}/`;
const browser = await chromium.launch();
const shot = (p: Page, name: string) => (shots ? p.screenshot({ path: join(shots, `${name}.png`) }) : undefined);
// Frames are drawn on a canvas at low zoom, so the rail is the way to select one.
async function pick(p: Page) {
  await p.waitForSelector("[data-testid=canvas]");
  await p.locator(".rail").getByText("Frame 1", { exact: true }).click();
  await p.getByRole("tab", { name: "Comments" }).click();
}
async function open(p: Page) {
  await p.goto(url);
  await pick(p);
}

let failed = false;
let current: Page | undefined;
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  current = p;
  p.on("pageerror", (e) => console.error("page error:", e.message));
  await open(p);

  // A draft survives a reload.
  await p.getByRole("button", { name: "Add comment" }).click();
  await p.getByLabel("Comment").fill("Spacing is off");
  await p.reload();
  await pick(p);
  must((await p.getByLabel("Comment").inputValue()) === "Spacing is off", "the draft is still there after a reload");
  must(await p.getByRole("button", { name: "Review…" }).isVisible(), "Review… stays visible while a draft is open");

  // No pin, no post; a click on the frame places the pin and a marker.
  must(await p.getByRole("button", { name: "Post comment" }).isDisabled(), "Post is disabled until the comment is pinned");
  await p.locator(".zoom").getByText("100%").waitFor(); // the view has finished moving to the frame
  await p.locator("[data-testid=canvas].pinning").waitFor(); // the canvas takes the next click as the pin
  const cv = (await p.locator("[data-testid=canvas]").boundingBox())!;
  await p.mouse.click(cv.x + cv.width / 2, cv.y + cv.height / 2);
  await p.locator('[data-testid=pin]').waitFor();
  await p.locator("button:has-text(\"Post comment\"):enabled").waitFor(); // enabled once pinned and the comment list (its sha) has loaded
  await shot(p, "pin");
  await p.getByRole("button", { name: "Post comment" }).click();
  await p.locator(".cmt").getByText("Spacing is off").waitFor();
  must(/on point x \d+, y \d+/.test((await p.locator(".cmt").innerText())), "the posted comment shows its point");
  must(!/x 0, y 0/.test(await p.locator(".cmt").innerText()), "the point is not the silent 0,0");
  must((await p.locator("[data-testid=pin]").count()) === 1, "the posted comment keeps a pin marker on the canvas");

  // The approve dialog counts the open comments.
  await p.getByRole("button", { name: "Review…" }).click();
  await p.getByText("1 open comment on this commit").waitFor();
  await shot(p, "approve");
  // Approving is refused while the commit still renders: the dialog says so and stays open, so approve again as a user would.
  const chip = p.getByRole("button", { name: /Approved at/ });
  const refused = p.getByRole("dialog").getByRole("alert");
  for (let i = 0; i < 120; i++) {
    await p.getByRole("button", { name: "Approve", exact: true }).click();
    await chip.or(refused).first().waitFor({ timeout: 60_000 });
    if (await chip.isVisible()) break;
    must(/still rendering/.test(await refused.innerText()), "a refused approval says the commit is still rendering");
    await p.waitForTimeout(500);
  }
  await chip.waitFor({ timeout: 5_000 });
  must(true, "approving at HEAD shows the Approved chip");

  // A pixel change turns it stale; the banner opens compare with the approved commit against HEAD.
  const css = join(repo, "design/shared/tokens.css");
  writeFileSync(css, readFileSync(css, "utf8").replace("#B3261E", "#0B6E4F"));
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=E", "-c", "user.email=e@example.invalid", ...a], { cwd: repo, stdio: "ignore" });
  g("commit", "-q", "-am", "recolour");
  // The page is reloaded only once the server has seen the new commit, so the test does not race its HEAD detection.
  for (let i = 0; i < 300; i++) {
    const s = await fetch(`${url}api/repos/local/fixture/artifacts/fixture/reviews?ref=HEAD`).then((r) => r.json() as Promise<{ status: string }>);
    if (s.status === "stale") break;
    await new Promise((x) => setTimeout(x, 300));
  }
  await p.reload();
  await p.getByText(/frames changed since/).first().waitFor({ timeout: 90_000 });
  await shot(p, "stale");
  await p.getByRole("button", { name: "See what changed" }).click();
  await p.getByRole("button", { name: "Exit compare" }).waitFor();
  must(true, "See what changed opens compare");
  await ctx.close();

  // Phone: the zoom control is not under the bottom sheet.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const m = await phone.newPage();
  await m.goto(url);
  await m.waitForSelector("[data-testid=canvas]");
  // The rail is hidden on a phone: tap the first frame on the canvas, which starts at the left edge when everything fits.
  const mc = (await m.locator("[data-testid=canvas]").boundingBox())!;
  await m.mouse.click(mc.x + 28, mc.y + mc.height / 2);
  await m.locator(".panel").waitFor();
  const hit = await m.evaluate(() => {
    const b = document.querySelector<HTMLElement>('[aria-label="Zoom out"]')!.getBoundingClientRect();
    return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.getAttribute("aria-label");
  });
  must(hit === "Zoom out", "on a phone the zoom out button is not covered by the sheet");
  await shot(m, "phone");
  await phone.close();
} catch (e) {
  failed = true;
  console.error(await fetch(`${url}api/repos/local/fixture/artifacts/fixture/reviews?ref=HEAD`).then((r) => r.text()).catch(String));
  if (current) console.error("alerts:", await current.locator("[role=alert]").allInnerTexts().catch(String));
  if (shots && current) await current.screenshot({ path: join(shots, "failure.png") }).catch(() => {});
  console.error(e instanceof Error ? e.message : e);
} finally {
  await browser.close();
  await close();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
