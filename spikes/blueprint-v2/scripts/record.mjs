// Rough proof of "record a running app into scenarios" (plan phase 5, as-is recorder).
// Drives the real app in Playwright, captures /api traffic with page.route, and emits scenario entries
// in the same schema as todos.scenarios.json. States the real server will not produce on demand (500,
// offline, never answers) are injected with page.route and flagged "injected": true.
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { startDemoServer } from "./demo-server.mjs";

const PORT = 4180, URL_ = `http://127.0.0.1:${PORT}/`;
const srv = await startDemoServer(PORT);
const browser = await chromium.launch();
const out = [];

// Open the app with a fresh page; `fault` decides what happens to /api/todos requests.
async function visit(id, fault, act) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const seen = [];
  await page.route("**/api/todos", async (route) => {
    const req = route.request();
    const key = `${req.method()} /api/todos`;
    const f = fault?.[key];
    if (f?.abort) { seen.push({ key, reply: { networkError: true }, injected: true }); return route.abort("internetdisconnected"); }
    if (f?.never) { seen.push({ key, reply: { never: true }, injected: true }); return; } // request just hangs
    if (f?.status) { seen.push({ key, reply: { status: f.status, body: f.body }, injected: true }); return route.fulfill({ status: f.status, json: f.body }); }
    const t0 = Date.now();
    const res = await route.fetch(); // pass through to the real server and record what it said
    seen.push({ key, reply: { status: res.status(), body: await res.json(), delayMs: Date.now() - t0 > 500 ? Date.now() - t0 : undefined } });
    return route.fulfill({ response: res });
  });
  await page.goto(URL_);
  await act?.(page);
  await page.waitForTimeout(600);
  const text = (await page.locator("main").innerText()).replace(/\s+/g, " ").trim();
  await page.screenshot({ path: `shots/recorded-${id}.png` });
  const replies = Object.fromEntries(seen.map((s) => [s.key, s.reply]));
  out.push({
    id, label: id, trigger: `recorded: ${seen.map((s) => `${s.key} -> ${s.reply.status ?? Object.keys(s.reply)[0]}`).join(", ")}`,
    replies, given: "(not recorded)", when: "(not recorded)", then: "(not recorded)",
    action: "load", expectText: "(fill in)", observedText: text, injected: seen.some((s) => s.injected) || undefined,
  });
  await page.close();
}

await visit("rec-ideal", null);
await visit("rec-bad-input", null, (p) => p.getByRole("button", { name: "Add" }).click()); // real server answers 422
await visit("rec-server-error", { "GET /api/todos": { status: 500, body: { error: "boom" } } });
await visit("rec-offline", { "GET /api/todos": { abort: true } });
await visit("rec-loading", { "GET /api/todos": { never: true } });

await browser.close();
srv.close();
writeFileSync(new URL("../recorded.scenarios.json", import.meta.url), JSON.stringify({ page: "Todos", recordedFrom: URL_, scenarios: out }, null, 2) + "\n");
console.log(`recorded ${out.length} scenarios -> recorded.scenarios.json`);
for (const s of out) console.log(`  ${s.id}: ${s.trigger}${s.injected ? " [injected]" : ""} | text: ${s.observedText.slice(0, 70)}`);
