// Screenshot of a running viewer, plus console errors: node scripts/shot.ts <url> <out.png> [width=1440] [height=900]
// Used by .agents/skills/verify/SKILL.md. Uses the repo's own Playwright and Chromium.
import { chromium } from "playwright";

const [url, out, w = "1440", h = "900"] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: node scripts/shot.ts <url> <out.png> [width] [height]");
  process.exit(2);
}
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) } });
const errors: string[] = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(url, { waitUntil: "networkidle" });
await page.screenshot({ path: out });
console.log(JSON.stringify({ title: await page.title(), errors }));
await browser.close();
