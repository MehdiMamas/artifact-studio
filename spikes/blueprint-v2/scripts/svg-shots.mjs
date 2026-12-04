// PNG of each rendered diagram (for the write-up). Usage: node scripts/svg-shots.mjs <outDir>
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
const dir = new URL("../dist/diagrams/", import.meta.url).pathname;
const out = process.argv[2] ?? "shots";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1000, height: 700 } });
for (const n of ["c4", "c4-mmd", "seq", "seq-mmd"]) {
  writeFileSync(`${dir}view-${n}.html`, `<body style="margin:0;background:#fff"><img id="i" src="${n}.svg" style="max-width:1000px">`);
  await p.goto(`file://${dir}view-${n}.html`);
  await p.locator("#i").evaluate((i) => i.decode());
  await p.locator("#i").screenshot({ path: `${out}/diagram-${n}.png` });
}
await b.close();
