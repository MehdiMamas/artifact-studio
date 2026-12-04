// One Play test and one wall test per scenario, both generated at load time from todos.scenarios.json.
// Play: clicks the scenario's own button (so the button and the MSW handlers are tested), screenshots.
// Wall: opens the scenario's story (so the generated story is tested).
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const { scenarios } = JSON.parse(readFileSync(new URL("../todos.scenarios.json", import.meta.url), "utf8"));

for (const s of scenarios) {
  test(`play: ${s.label}: ${s.given} / ${s.when} / ${s.then}`, async ({ page }) => {
    await page.goto("http://127.0.0.1:4173/");
    await page.getByTestId(`scn-${s.id}`).click();
    await expect(page.getByText(s.expectText, { exact: false }).first()).toBeVisible({ timeout: 5000 });
    await page.screenshot({ path: `shots/${s.id}.png` });
  });

  test(`wall: ${s.label} story shows "${s.expectText}"`, async ({ page }) => {
    await page.goto(`http://127.0.0.1:4174/iframe.html?id=todos--${s.id}&viewMode=story`);
    await expect(page.getByText(s.expectText, { exact: false }).first()).toBeVisible({ timeout: 8000 });
    await page.screenshot({ path: `shots/wall-${s.id}.png` });
  });
}

// The side-by-side wall: all tiles on one page at once, each must still show its own state (no leaking fake replies).
test("wall: all tiles on one page each show their own state", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.goto("http://127.0.0.1:4174/wall.html");
  for (const s of scenarios) {
    await expect(page.frameLocator(`iframe[title="${s.label}"]`).getByText(s.expectText, { exact: false }).first()).toBeVisible({ timeout: 8000 });
  }
  await page.screenshot({ path: "shots/wall.png" });
});
