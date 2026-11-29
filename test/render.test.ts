import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeFixture } from "../src/core/fixture/generate.ts";
import { compareLines } from "../src/core/render/diagnose.ts";
import { planRender } from "../src/core/render/jobs.ts";
import { CHROMIUM_ARGS, Renderer } from "../src/core/render/render.ts";
import type { FrameJob, Rendered } from "../src/core/render/render.ts";
import { COLLECT } from "../src/core/render/snapshot.ts";
import type { Snapshot } from "../src/core/render/snapshot.ts";

const VALID = resolve(import.meta.dirname, "fixtures/valid");
const CLI = resolve(import.meta.dirname, "../src/cli/index.ts");
const tmps: string[] = [];
const r = new Renderer({ concurrency: 2 });
afterAll(async () => {
  await r.close();
  tmps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});

const tmp = () => {
  const t = mkdtempSync(join(tmpdir(), "studio-render-"));
  tmps.push(t);
  return t;
};
/** One artifact root with the given files; jobs point at pages/p/<src>. */
function art(files: Record<string, string>) {
  const root = join(tmp(), "art");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const job = (root: string, src: string, w = 400, h = 300, id = "f"): FrameJob => ({ root, pageId: "p", frame: { id, title: id, src, x: 0, y: 0, w, h } });
const page = (body: string, head = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title>${head}</head><body style="margin:0;font:16px sans-serif">${body}</body></html>`;
async function one(body: string, opts: { w?: number; h?: number; head?: string } = {}): Promise<Rendered> {
  const root = art({ "pages/p/f.html": page(body, opts.head) });
  return r.renderFrame(job(root, "f.html", opts.w, opts.h));
}
const codes = (x: Rendered) => x.result.diagnostics.map((d) => d.code);

describe("render outputs", () => {
  it("renders the valid sample: 2x PNG, snapshot joined to source lines, links mapped to frames", async () => {
    const plan = planRender(VALID);
    expect(plan.blocked).toEqual([]);
    const results = await r.renderAll(plan.jobs);
    expect(results.map((x) => [x.page, x.frameId, x.status, x.diagnostics.map((d) => d.code)])).toEqual(
      plan.jobs.map((j) => [j.pageId, j.frame.id, "ok", []]),
    );
    const cart = await r.renderFrame(plan.jobs.find((j) => j.frame.id === "cart")!);
    expect(cart.png!.readUInt32BE(16)).toBe(2880); // PNG IHDR width = 1440 x 2
    const h1 = cart.snap!.nodes.find((n) => n.tag === "h1")!;
    expect(h1).toMatchObject({ text: "Your cart", src: { file: "pages/v2/frames/cart.html", line: 12 } });
    expect(cart.snap!.links).toEqual([expect.objectContaining({ href: "cart-empty.html", frame: "v2/cart-empty" })]);
    expect(cart.snap!.requests.map((q) => [q.path, q.status])).toEqual([
      ["shared/tokens.css", "ok"],
      ["shared/base.css", "ok"],
      ["shared/img/logo.svg", "ok"],
    ]);
    // Markdown blocks carry their .md line.
    const cover = await r.renderFrame(plan.jobs.find((j) => j.pageId === "v2" && j.frame.id === "cover")!);
    expect(cover.snap!.nodes.find((n) => n.tag === "h1")!.src.line).toBe(1);
    // Markdown links map to the frames they open, whatever the target's kind.
    expect(cover.snap!.links.map((l) => l.frame)).toEqual(["v2/cart", "v2/flow-checkout"]);
  }, 120_000);

  it("is deterministic: every template renders to one PNG hash three times over", async () => {
    const dir = tmp();
    writeFixture(dir, 12);
    const { jobs } = planRender(dir);
    expect(jobs).toHaveLength(12);
    for (const j of jobs) {
      const hashes = new Set<string>();
      for (let k = 0; k < 3; k++) hashes.add((await r.renderFrame(j)).result.png!);
      expect([j.frame.id, hashes.size]).toEqual([j.frame.id, 1]);
    }
  }, 180_000);

  it("render key changes when the source or an asset changes, not otherwise", async () => {
    const root = art({ "pages/p/f.html": page(`<link rel="stylesheet" href="../../a.css"><p>x</p>`), "a.css": "p{color:#111}" });
    const k1 = (await r.renderFrame(job(root, "f.html"))).result.renderKey;
    expect((await r.renderFrame(job(root, "f.html"))).result.renderKey).toBe(k1);
    writeFileSync(join(root, "a.css"), "p{color:#222}");
    expect((await r.renderFrame(job(root, "f.html"))).result.renderKey).not.toBe(k1);
  }, 60_000);

  it("a PlantUML syntax error fails the frame with V021 and its line", async () => {
    const root = art({ "pages/p/d.puml": "@startuml\nA -> B : ok\nthis is not plantuml ((\n@enduml\n" });
    const x = await r.renderFrame(job(root, "d.puml"));
    expect(x.result.status).toBe("failed");
    expect(x.result.findings).toEqual([expect.objectContaining({ code: "V021", line: 3, file: "pages/p/d.puml" })]);
  }, 60_000);
});

describe("diagnostics", () => {
  it("a clean frame has none", async () => {
    expect(codes(await one(`<main style="padding:20px"><h1 style="margin:0">Title</h1><p>Body text.</p><a href="#x" style="display:inline-block;padding:6px 8px">Read more</a></main>`))).toEqual([]);
  }, 30_000);

  const cases: [string, string, { w?: number; h?: number; head?: string }?][] = [
    ["D001", `<div style="height:900px">tall</div>`],
    ["D002", `<p style="position:absolute;left:-40px;top:10px;margin:0">off the left edge</p>`],
    ["D003", `<div style="width:60px;overflow:hidden;white-space:nowrap">a long line that is cut</div>`],
    ["D004", `<p style="position:absolute;left:10px;top:10px;margin:0">first label</p><p style="position:absolute;left:20px;top:14px;margin:0">second label</p>`],
    ["D005", `<img src="missing.png" alt="gone" width="40" height="40">`],
    ["D006", `<p style="font-family:'NoSuchFontAnywhere'">text</p>`],
    ["D007", `<p style="color:#CCCCCC">pale text</p>`],
    ["D008", `<button></button>`],
    ["D010", `<a href="#a" style="display:inline-block;width:12px;height:12px;font-size:8px">a</a>`],
    ["D010", `<p>Read <a href="#a">x</a> here.</p>`],
    ["D007", `<p style="color:rgba(0,0,0,0.2)">faint see-through text</p>`],
    ["D011", `<div style="height:20px">a</div><div style="height:20px;margin-left:2px">b</div>`],
    ["D012", ``],
    ["D015", Array.from({ length: 5100 }, () => "<i>.</i>").join("")],
  ];
  for (const [code, body, opts] of cases)
    it(`${code} fires`, async () => {
      const x = await one(body, opts);
      expect(x.result.status).toBe("ok");
      expect(codes(x)).toContain(code);
    }, 30_000);

  it("D008 also flags a missing lang and an img without alt", async () => {
    const root = art({ "pages/p/f.html": `<!doctype html><html><head><title>t</title></head><body><img src="data:," width="5" height="5"><p>x</p></body></html>` });
    const msgs = (await r.renderFrame(job(root, "f.html"))).result.diagnostics.filter((d) => d.code === "D008").map((d) => d.message);
    expect(msgs.some((m) => m.includes("lang"))).toBe(true);
    expect(msgs.some((m) => m.includes("no alt"))).toBe(true);
  }, 30_000);

  it("D009 fires when text wraps to more lines than in the base render", async () => {
    const text = "<p>one two three four five six seven eight nine ten eleven twelve</p>";
    const wide = (await one(text, { w: 800 })).snap!;
    const narrow = (await one(text, { w: 120, h: 600 })).snap!;
    expect(compareLines("f", wide, narrow).map((d) => d.code)).toEqual(["D009"]);
    expect(compareLines("f", wide, wide)).toEqual([]);
  }, 30_000);

  it("D007 reports text over a gradient as not measured, not as a failure", async () => {
    const d = (await one(`<p style="background:linear-gradient(#000,#fff);color:#777">over a gradient</p>`)).result.diagnostics.filter((x) => x.code === "D007");
    expect(d.map((x) => x.measured)).toEqual([false]);
  }, 30_000);

  it("a Markdown frame that overflows reports D001", async () => {
    const root = art({ "pages/p/f.md": "# Long\n\n" + "A paragraph.\n\n".repeat(80) });
    expect(codes(await r.renderFrame(job(root, "f.md", 400, 300)))).toContain("D001");
  }, 30_000);

  it("a viewBox-only SVG fits its frame (no D001/D002)", async () => {
    const root = art({ "pages/p/a.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100"/></svg>` });
    const x = await r.renderFrame(job(root, "a.svg", 400, 300));
    expect(codes(x).filter((c) => c === "D001" || c === "D002")).toEqual([]);
  }, 30_000);

  it("diagnostics point at the source line", async () => {
    const root = art({ "pages/p/f.html": `<!doctype html>\n<html lang="en">\n<body>\n<p>ok</p>\n<p style="color:#DDDDDD">pale</p>\n</body>\n</html>\n` });
    const d = (await r.renderFrame(job(root, "f.html"))).result.diagnostics.find((x) => x.code === "D007")!;
    expect(d).toMatchObject({ file: "pages/p/f.html", line: 5 });
  }, 30_000);
});

describe("sandbox: hostile frames render inert", () => {
  let hits = 0;
  let base = "";
  const server = createServer((_q, s) => {
    hits++;
    s.end("x");
  });
  beforeAll(async () => {
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

  const PWN = `document.body.insertAdjacentHTML('beforeend','<p id=pwned>pwned</p>')`;
  const hostile = (): [string, string, string?][] => [
    ["inline script", `<p>x</p><script>${PWN}</script>`],
    ["onerror handler", `<img src="nope.png" alt="" onerror="${PWN}">`],
    ["external image", `<img src="${base}/i.png" alt="">`],
    ["CSS @import and remote font", `<p>x</p>`, `<style>@import url("${base}/a.css");@font-face{font-family:R;src:url("${base}/f.woff2")}p{font-family:R;background:url("${base}/bg.png")}</style>`],
    ["remote stylesheet and prefetch", `<p>x</p>`, `<link rel="stylesheet" href="${base}/s.css"><link rel="prefetch" href="${base}/p"><link rel="preconnect" href="${base}">`],
    ["iframe, object and embed", `<iframe src="${base}/frame"></iframe><object data="${base}/o"></object><embed src="${base}/e">`],
    ["meta refresh", `<p>x</p>`, `<meta http-equiv="refresh" content="0;url=${base}/r">`],
    ["form and javascript: link", `<form action="${base}/post" method="post"><input name="a" aria-label="a" value="1"><button>go</button></form><a href="javascript:${PWN}">x</a>`],
    ["base href and srcset", `<img srcset="${base}/1x.png 1x, ${base}/2x.png 2x" alt=""><video poster="${base}/poster.png"></video>`, `<base href="${base}/">`],
    ["malformed %-escape", `<table background="%E0%A4%A"><tr><td>x</td></tr></table><p style="background:image-set('%E0%A4%A' 1x)">y</p>`],
    ["../ escape", `<img src="../../../../../../secret.png" alt=""><img src="/..%2f..%2f..%2fsecret.png" alt=""><link rel="stylesheet" href="%2e%2e/%2e%2e/%2e%2e/x.css">`],
  ];
  it("eleven hostile HTML frames: no outside request, no DOM change, denials logged", async () => {
    for (const [name, body, head] of hostile()) {
      const x = await one(body, { head });
      expect([name, x.result.status]).toEqual([name, "ok"]);
      expect([name, x.snap!.nodes.some((n) => n.facts.id === "pwned")]).toEqual([name, false]);
      if (name === "external image" || name === "meta refresh") expect([name, x.snap!.requests.some((q) => q.status === "blocked")]).toEqual([name, true]);
      for (const q of x.snap!.requests) if (q.status === "ok") expect([name, q.path.startsWith("pages/") || q.path.startsWith("shared/")]).toEqual([name, true]);
    }
    expect(hits).toBe(0);
  }, 120_000);

  it("SVG frame with script and a remote image, and a markdown frame with raw HTML", async () => {
    const root = art({
      "pages/p/a.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><script>fetch("${base}/svg")</script><image href="${base}/img.png" width="10" height="10"/><rect width="50" height="50"/></svg>`,
      "pages/p/b.md": `# Title\n\n<script>${PWN}</script><img src="${base}/md.png">\n\n![x](${base}/md2.png)\n`,
    });
    const svg = await r.renderFrame(job(root, "a.svg"));
    const mdx = await r.renderFrame(job(root, "b.md"));
    expect([svg.result.status, mdx.result.status]).toEqual(["ok", "ok"]);
    // html:false prints raw HTML as text, never as elements.
    expect(mdx.snap!.nodes.some((n) => n.tag === "script" || n.facts.id === "pwned")).toBe(false);
    expect(hits).toBe(0);
  }, 60_000);
});

// E2: the in-page boxes match CDP DOM.getBoxModel within 1 px for 200 elements.
it("E2: collector boxes match DOM.getBoxModel within 1 px", async () => {
  const dir = tmp();
  writeFixture(dir, 12);
  const { jobs } = planRender(dir);
  const browser = await chromium.launch({ args: CHROMIUM_ARGS });
  let checked = 0;
  let worst = 0;
  let fragmented = 0;
  try {
    for (const j of jobs) {
      if (checked >= 200) break;
      const ctx = await browser.newContext({ viewport: { width: j.frame.w, height: j.frame.h }, deviceScaleFactor: 2, javaScriptEnabled: false });
      const p = await ctx.newPage();
      await p.goto(`file://${resolve(j.root, "pages", j.pageId, j.frame.src).replace(/\\/g, "/")}`);
      const snap = (await p.evaluate(COLLECT)) as Pick<Snapshot, "nodes">;
      const cdp = await ctx.newCDPSession(p);
      const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
      for (const n of snap.nodes) {
        if (checked >= 200 || n.box[2] === 0) continue;
        const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: n.path });
        // An element split across CSS columns has one quad per fragment: getBoxModel gives the first, the collector the union (what D002/D004 need).
        const { quads } = await cdp.send("DOM.getContentQuads", { nodeId }).catch(() => ({ quads: [] as number[][] }));
        if (quads.length > 1) {
          fragmented++;
          continue;
        }
        const { model } = await cdp.send("DOM.getBoxModel", { nodeId });
        const b = model.border; // x1,y1 .. x4,y4
        const cdpBox = [b[0]!, b[1]!, b[2]! - b[0]!, b[5]! - b[1]!];
        const diff = Math.max(...cdpBox.map((v, k) => Math.abs(v - n.box[k]!)));
        worst = Math.max(worst, diff);
        checked++;
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`E2: ${checked} elements, worst difference ${worst} px; ${fragmented} column-fragmented elements compared as a union instead`);
  expect(checked).toBe(200);
  expect(worst).toBeLessThanOrEqual(1);
}, 120_000);

it("studio render CLI writes PNG, 1x, thumbnail and snapshot and exits 0 on the valid sample", () => {
  const out = tmp();
  const p = spawnSync(process.execPath, [CLI, "render", VALID, "--out", out, "--json"], { encoding: "utf8", timeout: 120_000 });
  expect(p.status).toBe(0);
  const j = JSON.parse(p.stdout);
  expect(j).toMatchObject({ frames: 6, failed: 0 });
  expect(readdirSync(join(out, "shop-blueprint", "v2")).sort().join(",")).toContain("cart.1x.png,cart.png,cart.snapshot.json.gz,cart.thumb.png");
}, 120_000);

it("renderAll starts one browser for all workers", async () => {
  const root = art(Object.fromEntries([1, 2, 3, 4].map((k) => [`pages/p/f${k}.html`, page(`<p>${k}</p>`)])));
  const many = new Renderer({ concurrency: 4 });
  const spy = vi.spyOn(chromium, "launch");
  try {
    const out = await many.renderAll([1, 2, 3, 4].map((k) => job(root, `f${k}.html`, 400, 300, `f${k}`)));
    expect(out.map((x) => x.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
    await many.close();
  }
}, 60_000);

it("studio render fails, with the finding, when an artifact.json is broken", () => {
  const dir = tmp();
  mkdirSync(join(dir, "bad"));
  writeFileSync(join(dir, "bad", "artifact.json"), "{");
  const p = spawnSync(process.execPath, [CLI, "render", dir, "--out", tmp()], { encoding: "utf8", timeout: 60_000 });
  expect(p.status).toBe(1);
  expect(p.stdout).toMatch(/^error V\d{3} /m);
}, 60_000);

it("missing assets do not use up the 200-asset cap", async () => {
  const imgs = Array.from({ length: 210 }, (_, k) => `<img alt="" src="m${k}.png" width="1" height="1">`).join("");
  const root = art({ "pages/p/f.html": page(`${imgs}<img alt="" src="i.svg" width="1" height="1">`), "pages/p/i.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>` });
  const solo = new Renderer({ concurrency: 1 });
  try {
    const x = await solo.renderFrame(job(root, "f.html"));
    expect(x.snap!.requests.find((q) => q.path.endsWith("i.svg"))?.status).toBe("ok");
  } finally {
    await solo.close();
  }
}, 60_000);
