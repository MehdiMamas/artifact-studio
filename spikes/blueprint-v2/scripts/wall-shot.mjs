// Screenshots of the built wall (Storybook manager + stacked Docs page) for the write-up. Needs `vite preview --outDir dist/wall --port 4174`.
import { chromium } from "@playwright/test";

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 1400 } });
await p.goto("http://127.0.0.1:4174/?path=/docs/todos--docs");
await p.frameLocator("#storybook-preview-iframe").getByText("Save fails").first().waitFor({ timeout: 15000 });
await p.waitForTimeout(3000); // let the slow and never-answering stories settle
await p.screenshot({ path: process.argv[2] ?? "shots/wall-docs.png" });
await b.close();
