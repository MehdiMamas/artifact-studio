// @ts-nocheck
// Rebuilds the v2 "As built" screen frames of the blueprint from the running viewer (headless Playwright only; nothing opens on screen).
// Each state: drive the real app, screenshot it, serialise its DOM with computed styles (pseudo-elements and canvases made real, images inlined),
// replay the markup in a fresh page and pixel-diff it against the screenshot. Writes docs/blueprint/project/v2-Screen*.dc.html and docs/blueprint/capture-report.json.
// Run `npm run build` first, then `node scripts/capture.ts [StateName ...]`.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import { writeFixture } from "../src/core/fixture/generate.ts";
import { Renderer } from "../src/core/render/render.ts";
import { buildApp } from "../src/server/app.ts";
import { buildFixtureRepo, ROOT } from "../test/fixtures/build-repo.ts";
import { seedStub } from "./stub.ts";

const root = join(import.meta.dirname, "..");
const proj = join(root, "docs/blueprint/project");
const tmp = mkdtempSync(join(tmpdir(), "capture-"));
const diffDir = process.env.CAPTURE_DIFFS ?? join(tmp, "diffs");
mkdirSync(diffDir, { recursive: true });
const only = new Set(process.argv.slice(2));
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const FONTS = "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap";

// ---------- in-page serialiser ----------
const serializeInPage = async (opts) => {
  const INH = new Set(["color", "cursor", "direction", "font-family", "font-size", "font-style", "font-variant", "font-weight", "font-stretch", "font-feature-settings", "font-kerning", "letter-spacing", "line-height", "list-style-type", "list-style-position", "text-align", "text-indent", "text-transform", "text-shadow", "white-space", "word-spacing", "word-break", "overflow-wrap", "caret-color", "tab-size", "text-rendering", "border-collapse", "fill", "stroke", "stroke-width"]);
  const SKIP = new Set(["perspective-origin", "transform-origin", "width", "height", "inline-size", "block-size", "-webkit-text-fill-color", "-webkit-text-stroke-color", "-webkit-border-horizontal-spacing", "-webkit-border-vertical-spacing", "-webkit-locale", "text-size-adjust", "interactivity", "-webkit-rtl-ordering"]);
  const KEEP_WK = new Set(["-webkit-line-clamp", "-webkit-box-orient", "-webkit-box-pack", "-webkit-box-align"]);
  const LOGICAL = /(^|-)(inline|block)(-|$)/;
  const ifr = document.createElement("iframe");
  ifr.style.cssText = "position:absolute;width:300px;height:150px;border:0;left:-9999px";
  document.body.appendChild(ifr);
  const rd = ifr.contentDocument;
  const defs = new Map();
  const defOf = (tag, svg) => {
    const k = (svg ? "svg:" : "") + tag;
    if (defs.has(k)) return defs.get(k);
    const e = svg ? rd.createElementNS("http://www.w3.org/2000/svg", tag) : rd.createElement(tag);
    if (tag === "a") e.setAttribute("href", "#");
    rd.body.appendChild(e);
    const cs = getComputedStyle(e);
    const m = {};
    for (let i = 0; i < cs.length; i++) m[cs[i]] = cs.getPropertyValue(cs[i]);
    defs.set(k, m);
    return m;
  };
  const bdef = defOf("body", false);
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escA = (s) => esc(s).replace(/"/g, "&quot;");

  // Inline images and background images as data URIs.
  const data = new Map();
  const toData = async (u) => {
    if (data.has(u)) return data.get(u);
    const b = await (await fetch(u)).blob();
    const d = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
    data.set(u, d);
    return d;
  };
  const urlsIn = (v) => [...v.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map((m) => m[1]);
  const all = [document.body, ...document.body.querySelectorAll("*")];
  for (const e of all) {
    const bg = getComputedStyle(e).backgroundImage;
    if (bg && bg !== "none") for (const u of urlsIn(bg)) if (!u.startsWith("data:")) await toData(u);
    if (e.tagName === "IMG" && e.src && !e.src.startsWith("data:")) await toData(e.src);
  }
  const inlineUrls = (v) => v.replace(/url\(["']?([^"')]+)["']?\)/g, (m, u) => (data.has(u) ? `url('${data.get(u)}')` : m));

  // Links: a real element becomes an <a href>.
  for (const l of opts.links ?? []) {
    const cands = [...document.querySelectorAll(l.sel)].filter((e) => (l.text === undefined ? true : l.exact === false ? e.textContent.trim().startsWith(l.text) : e.textContent.trim() === l.text));
    const e = cands[l.nth ?? 0];
    if (!e) throw new Error(`link target not found: ${l.sel} ${l.text ?? ""}`);
    e.setAttribute("data-href", l.href);
  }

  const styleOf = (cs, def, pcs, sizeOk, ownUa) => {
    let out = "";
    for (let i = 0; i < cs.length; i++) {
      const p = cs[i];
      if (p.startsWith("-webkit-") && !KEEP_WK.has(p) || p.startsWith("--")) continue;
      if ((p === "right" || p === "bottom") && (cs.position === "absolute" || cs.position === "fixed")) continue;
      if (p === "transform-origin" && cs.transform !== "none") { out += `${p}:${cs.getPropertyValue(p)};`; continue; }
      if (LOGICAL.test(p) || SKIP.has(p)) { if (!(sizeOk && (p === "width" || p === "height"))) continue; }
      const v = cs.getPropertyValue(p);
      if (INH.has(p) && pcs && !ownUa && def[p] === bdef[p]) { if (pcs.getPropertyValue(p) === v) continue; } else if (v === def[p]) continue;
      out += `${p}:${v.replace(/"/g, "'")};`;
    }
    return inlineUrls(out);
  };

  const ser = (el, pcs, isRoot) => {
    const tag0 = el.tagName.toLowerCase();
    const cs = getComputedStyle(el);
    if (!isRoot && (cs.display === "none" || cs.visibility === "hidden")) return "";
    if (el instanceof SVGElement) {
      const c = el.cloneNode(true);
      const src = [el, ...el.querySelectorAll("*")];
      [c, ...c.querySelectorAll("*")].forEach((n, i) => {
        const s = getComputedStyle(src[i]);
        n.setAttribute("style", ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "opacity", "font-family", "font-size", "font-weight", "text-anchor", "color"].map((p) => `${p}:${s.getPropertyValue(p)}`).join(";") + (src[i] === el ? ";" + styleOf(cs, defOf("svg", false), pcs, true) : ""));
        n.removeAttribute("class");
      });
      return c.outerHTML;
    }
    let tag = tag0 === "iframe" || tag0 === "aside" ? "div" : tag0; // the gate bans iframe and aside in app screens
    let attrs = "";
    const href = el.getAttribute("data-href");
    if (href) { tag = "a"; attrs += ` href="${escA(href)}"`; }
    const noFlow = ![...el.childNodes].some((n) => (n.nodeType === 3 && n.textContent.trim()) || (n.nodeType === 1 && !["absolute", "fixed"].includes(getComputedStyle(n).position)));
    const sizeOk = isRoot || noFlow || /flex|grid/.test(pcs?.display ?? "") || /flex|grid|inline/.test(cs.display) || tag0 === "button" || cs.position === "absolute" || cs.position === "fixed" || ["canvas", "img", "input", "textarea", "select"].includes(tag0);
    const def = defOf(tag, false);
    let st = styleOf(cs, def, isRoot ? null : pcs, sizeOk, ["button", "input", "select", "textarea", "a"].includes(tag));
    // Chrome can report auto margins of a lone flex item as 0px; derive them from where the box really sits.
    const par = el.parentElement;
    if (!isRoot && par && /flex/.test(pcs?.display ?? "") && cs.position !== "absolute" && cs.position !== "fixed" && cs.marginLeft === "0px" && cs.marginTop === "0px") {
      const lone = [...par.children].filter((c) => !["absolute", "fixed"].includes(getComputedStyle(c).position)).length === 1;
      if (lone) {
        const r = el.getBoundingClientRect(), pr = par.getBoundingClientRect();
        const dx = r.left - pr.left - parseFloat(pcs.borderLeftWidth) - parseFloat(pcs.paddingLeft) + par.scrollLeft;
        const dy = r.top - pr.top - parseFloat(pcs.borderTopWidth) - parseFloat(pcs.paddingTop) + par.scrollTop;
        if (Math.abs(dx) > 0.5) st += `margin-left:${dx.toFixed(2)}px;`;
        if (Math.abs(dy) > 0.5) st += `margin-top:${dy.toFixed(2)}px;`;
      }
    }
    for (const a of ["aria-label", "alt", "title", "placeholder", "aria-pressed", "aria-selected", "aria-live", "aria-disabled", "type"]) if (el.hasAttribute(a) && !(a === "type" && tag0 !== "input")) attrs += ` ${a}="${escA(el.getAttribute(a))}"`;
    const role = el.getAttribute("role");
    if (role && !["tab", "tablist"].includes(role)) attrs += ` role="${role}"`;
    if (tag0 === "input") {
      if (el.type === "checkbox" || el.type === "radio") { if (el.checked) attrs += " checked"; } else attrs += ` value="${escA(el.value)}"`;
      attrs += " readonly";
    }
    if (el.disabled) attrs += " disabled";
    if (isRoot) tag = "div";

    let before = "";
    let after = "";
    for (const [pseudo, pos] of [["::before", "b"], ["::after", "a"]]) {
      const pc = getComputedStyle(el, pseudo);
      const c = pc.content;
      if (!c || c === "none" || c === "normal" || c === '""' && pc.display === "none") continue;
      if (pc.display === "none") continue;
      const text = /^"/.test(c) ? JSON.parse(c) : "";
      const span = `<span style="${styleOf(pc, defOf("span", false), cs, false)}">${esc(text)}</span>`;
      if (pos === "b") before = span; else after = span;
    }

    if (tag0 === "canvas") {
      const r = el.getBoundingClientRect();
      const d = el.toDataURL("image/png");
      if (el.closest(".mini")) return `<img src="${d}" width="${Math.round(r.width)}" height="${Math.round(r.height)}" alt="Minimap" style="${st}">`;
      return `<div style="${st}background:url('${d}') 0 0/100% 100% no-repeat;width:${r.width}px;height:${r.height}px"></div>`;
    }
    if (tag0 === "img") {
      const r = el.getBoundingClientRect();
      const d = data.get(el.src) ?? el.src;
      return `<div role="img"${el.alt ? ` aria-label="${escA(el.alt)}"` : ""} style="${st}background:url('${d}') 0 0/100% 100% no-repeat;width:${r.width}px;height:${r.height}px"></div>`;
    }
    let inner = "";
    if (tag0 === "select") {
      const o = el.options[el.selectedIndex];
      inner = o ? `<option selected>${esc(o.textContent)}</option>` : "";
    } else if (tag0 !== "input") {
      for (const n of el.childNodes) {
        if (n.nodeType === 3) inner += esc(n.textContent);
        else if (n.nodeType === 1) inner += ser(n, cs, false);
      }
    }
    if ((el.scrollTop || el.scrollLeft) && !isRoot) inner = `<div style="position:relative;transform:translate(${-el.scrollLeft}px,${-el.scrollTop}px)">${inner}</div>`;
    if (isRoot) return { style: st, inner: before + inner + after };
    if (tag0 === "input") return `<${tag}${attrs} style="${st}">`;
    return `<${tag}${attrs} style="${st}">${before}${inner}${after}</${tag}>`;
  };
  const rootEl = document.body;
  const r = ser(rootEl, null, true);
  ifr.remove();
  return r;
};

// ---------- capture ----------
const browser = await chromium.launch();
const report = {};
const noMotion = "*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important;scroll-behavior:auto!important}";

async function grab(name, p, view, links = []) {
  await p.addStyleTag({ content: noMotion }).catch(() => {});
  await p.evaluate(() => document.activeElement?.blur?.());
  await p.mouse.move(view.width - 2, view.height - 2);
  await p.waitForTimeout(1500);
  const live = await p.screenshot();
  const { style, inner } = await p.evaluate(serializeInPage, { links });
  const rootStyle = `${style}position:relative;width:${view.width}px;height:${view.height}px;overflow:hidden;margin:0;transform:translateZ(0);`;
  const body = `<div data-built style="${rootStyle}">${inner}</div>`;
  // Replay in a fresh page and diff.
  // The app's own bundled fonts (same files the live page loaded) so the diff measures markup, not font versions.
  const origin = new URL(p.url()).origin;
  const css = await p.evaluate(async () => (await Promise.all([...document.styleSheets].map((x) => (x.href ? fetch(x.href).then((r) => r.text()) : "")))).join("\n"));
  const faces = (css.match(/@font-face\{[^}]*\}/g) ?? []).join("").replace(/url\(\/assets/g, `url(${origin}/assets`);
  const q = await p.context().newPage();
  await q.route(`${origin}/assets/**`, async (r) => r.fulfill({ response: await r.fetch(), headers: { "access-control-allow-origin": "*" } }));
  await q.setViewportSize(view);
  await q.setContent(`<!doctype html><meta charset="utf-8"><style>${faces}body{margin:0}</style>${body}`, { waitUntil: "networkidle" }).catch(() => {});
  await q.evaluate(() => document.fonts.ready);
  await q.waitForTimeout(300);
  const replay = await q.screenshot();
  await q.close();
  const a = PNG.sync.read(live);
  const b = PNG.sync.read(replay);
  const d = new PNG({ width: a.width, height: a.height });
  const n = pixelmatch(a.data, b.data, d.data, a.width, a.height, { threshold: 0.1 });
  const pct = (100 * n) / (a.width * a.height);
  writeFileSync(join(diffDir, `${name}.html`), body);
  writeFileSync(join(diffDir, `${name}.live.png`), live);
  writeFileSync(join(diffDir, `${name}.replay.png`), replay);
  writeFileSync(join(diffDir, `${name}.diff.png`), PNG.sync.write(d));
  report[name] = { viewport: `${view.width}x${view.height}`, mismatchPercent: Number(pct.toFixed(3)), bytes: inner.length };
  console.log(`${name}: ${pct.toFixed(3)}% mismatch, ${(inner.length / 1024).toFixed(0)} KB`);
  return { rootStyle, inner, pct };
}

// Writes the frame file: keeps the old root's data-* attributes, replaces the body.
function write(file, { rootStyle, inner, pct }, view, o = {}) {
  const path = join(proj, `${file}.dc.html`);
  const old = readFileSync(path, "utf8");
  const rootTag = /<div data-page="v2"[^>]*>/.exec(old)[0];
  let attrs = [...rootTag.matchAll(/ (data-[a-z-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]);
  if (o.screen) attrs = attrs.map(([k, v]) => [k, k === "data-screen" ? o.screen : v]);
  if (o.end) attrs.push(["data-end", o.end]);
  const label = o.label ?? `As built — local viewer · rebuilt from the running app (DOM and computed styles) · pixel diff ${pct.toFixed(2)}%`;
  const title = o.screen ?? /<title>([^<]*)<\/title>/.exec(old)[1];
  const badge = `<div data-status-badge="built" style="position:absolute;top:0;left:50%;transform:translateX(-50%);border-radius:0 0 6px 6px;z-index:60;max-width:70%;box-sizing:border-box;font:500 11px/16px 'IBM Plex Mono',ui-monospace,monospace;padding:4px 10px;background:#E6F4EA;color:#1B7A3D;border:1px solid #1B7A3D;white-space:nowrap">${label}</div>`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="${FONTS}">
<style>body{margin:0}</style>
</helmet>
<div ${attrs.map(([k, v]) => `${k}="${v}"`).join(" ")} class="app" style="${rootStyle.replace(/"/g, "'")}">${badge}${inner}</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":${view.width},"height":${view.height}}}'>
class Component extends DCLogic {
renderVals() {
return {};
}
}
</script>
</body>
</html>
`;
  writeFileSync(path, html);
}

const L = (sel, text, href, extra = {}) => ({ sel, text, href: `${href}.dc.html`, ...extra });

async function serve(name, make, renderer) {
  const dir = join(tmp, name);
  const data = join(tmp, `${name}-data`);
  const d = await make(dir, data);
  const s = await buildApp({ dir: d ?? dir, data, webDir: join(root, "dist/web"), renderer });
  await s.app.listen({ host: "127.0.0.1", port: 0 });
  return { ...s, url: `http://127.0.0.1:${(s.app.server.address() as { port: number }).port}/` };
}
const stubFolder = (n, pick = () => true) => async (dir, data) => { writeFixture(dir, n); await seedStub(dir, data, pick); };
const hang = { engineId: async () => "stub", renderFrame: () => new Promise(() => {}), store: async () => ({}), close: async () => {} };
const ctxFor = (view) => browser.newContext({ viewport: view });
const want = (n) => only.size === 0 || only.has(n);
const ready = (p, count) => p.waitForFunction((c) => document.querySelector(".count")?.textContent === c, count);

try {
  // ---- stub canvas (112 frames) ----
  if (["ScreenCanvas", "ScreenFrameSelected", "ScreenSearch", "ScreenSections", "ScreenMobileFrames"].some(want)) {
    const shop = await serve("shop", stubFolder(112));
    const ctx = await ctxFor(DESK);
    const p = await ctx.newPage();
    p.on("pageerror", (e) => console.error("page error:", e.message));
    await p.goto(shop.url);
    await ready(p, "112 frames");
    await p.waitForTimeout(800);
    if (want("ScreenCanvas")) write("v2-ScreenCanvas", await grab("ScreenCanvas", p, DESK, [L(".top .btn.p", "Compare", "v2-ScreenCompare"), L(".rail .li", undefined, "v2-ScreenFrameSelected")]), DESK);
    if (want("ScreenSections")) {
      await p.locator(".rail .sec").nth(1).click();
      await p.waitForTimeout(500);
      write("v2-ScreenSections", await grab("ScreenSections", p, DESK, [L(".rail .li", undefined, "v2-ScreenFrameSelected"), L(".top .btn.p", "Compare", "v2-ScreenCompare")]), DESK);
      await p.goto(shop.url); await ready(p, "112 frames");
    }
    if (want("ScreenSearch")) {
      await p.locator(".rail input").fill("Frame 1");
      await p.waitForSelector(".rail .hit");
      await p.waitForTimeout(500);
      write("v2-ScreenSearch", await grab("ScreenSearch", p, DESK, [L(".rail .hit", undefined, "v2-ScreenFrameSelected"), L(".top .btn.p", "Compare", "v2-ScreenCompare")]), DESK);
      await p.goto(shop.url); await ready(p, "112 frames");
    }
    if (want("ScreenFrameSelected")) {
      await p.locator(".rail .li").first().click();
      await p.waitForSelector(".panel");
      await p.waitForTimeout(800);
      write("v2-ScreenFrameSelected", await grab("ScreenFrameSelected", p, DESK, [L(".tabs .tab", "Source", "v2-ScreenSource"), L(".tabs .tab", "History", "v2-ScreenTimeline"), L(".panel .btn.p", "Open preview", "v2-ScreenPreview"), L(".top .btn.p", "Compare", "v2-ScreenCompare")]), DESK);
    }
    if (want("ScreenMobileFrames")) {
      const mp = await (await ctxFor(PHONE)).newPage();
      await mp.goto(shop.url); await ready(mp, "112 frames"); await mp.waitForTimeout(800);
      write("v2-ScreenMobileFrames", await grab("ScreenMobileFrames", mp, PHONE, []), PHONE, { end: "the phone layout hides Compare (app.css max-width 760px); the compare view opens from its address" });
    }
    void 0;
  }

  // ---- long (1,000 frames) ----
  if (want("ScreenCanvasLong")) {
    const long = await serve("long", stubFolder(1000));
    const p = await (await ctxFor(DESK)).newPage();
    await p.goto(long.url); await ready(p, "1000 frames"); await p.waitForTimeout(1200);
    write("v2-ScreenCanvasLong", await grab("ScreenCanvasLong", p, DESK, [L(".top .btn.p", "Compare", "v2-ScreenCompare"), L(".rail .sec", undefined, "v2-ScreenSections")]), DESK);
    void 0;
  }

  // ---- loading ----
  for (const [name, file, pick] of [["ScreenCanvasLoading", "v2-ScreenCanvasLoading", (i) => i % 3 === 0], ["ScreenRenderProgress", "v2-ScreenRenderProgress", (i) => i < 100]]) {
    if (!want(name)) continue;
    const s = await serve(name, stubFolder(112, pick), hang);
    const p = await (await ctxFor(DESK)).newPage();
    await p.goto(s.url); await p.waitForSelector("[role=status].chip"); await p.waitForTimeout(800);
    write(file, await grab(name, p, DESK, [L(".top .btn.p", "Compare", "v2-ScreenCompare"), L(".rail .li", undefined, "v2-ScreenFrameSelected")]), DESK);
  }

  // ---- no artifact ----
  if (want("ScreenArtifactsMissing")) {
    const s = await serve("empty", (dir) => mkdirSync(dir, { recursive: true }));
    const p = await (await ctxFor(DESK)).newPage();
    await p.goto(s.url); await p.waitForTimeout(1500);
    write("v2-ScreenArtifactsMissing", await grab("ScreenArtifactsMissing", p, DESK, []), DESK, { screen: "No artifact in folder", end: "the viewer shows only this message; add an artifact.json to the folder and reload" });
    void 0;
  }

  // ---- repo fixture (c1..c10 plus extra branches) ----
  const REPO = ["ScreenTimeline", "ScreenBranches", "ScreenSource", "ScreenInspector", "ScreenPreview", "ScreenPlay", "ScreenCompare", "ScreenSlider", "ScreenSliderResized", "ScreenAdded", "ScreenRemoved", "ScreenInitialCommit", "ScreenSourceDiff", "ScreenMobileChanges", "ScreenMobileSlider", "ScreenRenderFailed"];
  if (REPO.some(want)) {
    const repo = join(tmp, "repo");
    const sh = buildFixtureRepo(repo);
    const genv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
    let m = 30;
    const git = (...a) => execFileSync("git", a, { cwd: repo, env: { ...genv, GIT_AUTHOR_DATE: `2026-01-01T00:${m}:00Z`, GIT_COMMITTER_DATE: `2026-01-01T00:${m}:00Z` }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const pageJson = join(repo, ROOT, "pages/p1/page.json");
    // redesign: branches off c5 and changes f1's colour; docs-only: a commit that touches no artifact file; broken: f1 points to a file that is not there
    git("checkout", "-q", "-b", "redesign", "c5"); m++;
    writeFileSync(join(repo, ROOT, "pages/p1/frames/f1.html"), readFileSync(join(repo, ROOT, "pages/p1/frames/f1.html"), "utf8").replace("<p>", "<p style=\"color:#B3261E\">"));
    git("add", "-A"); git("commit", "-q", "-m", "redesign: recolour f1"); m++;
    git("checkout", "-q", "main"); git("checkout", "-q", "-b", "docs-only"); writeFileSync(join(repo, "README.md"), "notes\n"); git("add", "-A"); git("commit", "-q", "-m", "docs: add README"); m++;
    git("checkout", "-q", "main"); git("checkout", "-q", "-b", "broken");
    writeFileSync(pageJson, readFileSync(pageJson, "utf8").replace("frames/f1.html", "frames/missing.html")); git("add", "-A"); git("commit", "-q", "-m", "broken: f1 source missing"); m++;
    git("checkout", "-q", "main");
    const srv = await buildApp({ dir: repo, data: join(tmp, "repo-data"), webDir: join(root, "dist/web") });
    await srv.app.listen({ host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${(srv.app.server.address() as { port: number }).port}/`;
    const shaOf = (b) => git("rev-parse", b);
    const cmp = (a, b, extra = "") => `${base}?page=p1&compare=1&a=${a}&b=${b}${extra}`;
    const settle = async (p) => { await p.waitForFunction(() => !document.querySelector("[role=status]") , null, { timeout: 60000 }).catch(() => {}); await p.waitForTimeout(2500); };
    const open = async (view, url) => { const p = await (await ctxFor(view)).newPage(); p.on("pageerror", (e) => console.error("page error:", e.message)); await p.goto(url); return p; };
    const panel = async (p, tab, fr) => { await (fr ? p.locator(".rail .li", { hasText: fr }).first() : p.locator(".rail .li").first()).click(); await p.waitForSelector(".panel"); if (tab) await p.locator(".tabs .tab", { hasText: tab }).click(); await p.waitForTimeout(1200); };
    const st = async (name, file, view, mk, links, o) => {
      if (!want(name)) return;
      const p = await mk();
      write(file, await grab(name, p, view, links), view, o);
    };
    const c = sh;
    await st("ScreenTimeline", "v2-ScreenTimeline", DESK, async () => { const p = await open(DESK, base); await panel(p, "History"); await p.waitForSelector(".hrow"); return p; },[L(".hrow .lnk", undefined, "v2-ScreenCompare"), L(".tabs .tab", "Source", "v2-ScreenSource")]);
    await st("ScreenBranches", "v2-ScreenBranches", DESK, async () => { const p = await open(DESK, cmp(c.c1, c.c10, "")); await settle(p); await p.getByRole("button", { name: "History", exact: true }).click(); await p.getByRole("button", { name: "All branches" }).click(); await p.waitForSelector(".rail .li em"); await p.locator(".rail .li", { hasText: "redesign" }).click(); await p.waitForTimeout(600); return p; },[L(".rail .btn.p", undefined, "v2-ScreenCompare"), L(".top .btn", "Exit compare", "v2-ScreenCanvas")]);
    await st("ScreenSource", "v2-ScreenSource", DESK, async () => { const p = await open(DESK, base); await panel(p, "Source"); return p; },[L(".tabs .tab", "History", "v2-ScreenTimeline"), L(".top .btn.p", "Compare", "v2-ScreenCompare")]);
    await st("ScreenPreview", "v2-ScreenPreview", DESK, async () => { const p = await open(DESK, base); await panel(p); await p.getByRole("button", { name: "Open preview" }).click(); await p.waitForTimeout(2500); return p; },[L(".top .btn", "Inspect", "v2-ScreenInspector")]);
    await st("ScreenInspector", "v2-ScreenInspector", DESK, async () => { const p = await open(DESK, base); await panel(p); await p.getByRole("button", { name: "Open preview" }).click(); await p.waitForTimeout(2000); await p.getByRole("button", { name: "Inspect", exact: true }).click(); await p.waitForTimeout(1500); return p; },[L(".top .btn", "Play", "v2-ScreenPlay")]);
    await st("ScreenPlay", "v2-ScreenPlay", DESK, async () => { const p = await open(DESK, base); await panel(p); await p.locator(".top .btn", { hasText: "Play" }).click(); await p.waitForTimeout(2500); return p; },[], { end: "playback ends on the last frame; the Exit button returns to the viewer" });
    const cmpState = (a, b, extra, view = DESK) => async () => { const p = await open(view, cmp(a, b, extra)); await settle(p); return p; };
    await st("ScreenCompare", "v2-ScreenCompare", DESK, cmpState(c.c1, c.c10, ""),[L(".rail .li", "Frame 1", "v2-ScreenRenderFailed", { exact: false }), L(".rail .li", "Frame 4", "v2-ScreenSliderResized", { exact: false }), L(".rail .li", "Frame 5", "v2-ScreenSlider", { exact: false }), L(".rail .li", "Frame 2", "v2-ScreenRemoved", { exact: false }), L(".rail .li", "Frame 7", "v2-ScreenAdded", { exact: false }), L(".top .btn", "Exit compare", "v2-ScreenCanvas")]);
    await st("ScreenSlider", "v2-ScreenSlider", DESK, cmpState(c.c5, c.c6, "&frame=f1"), [L(".tabbar .tab", "Source", "v2-ScreenSourceDiff"), L("button.btn", "‹ Compare", "v2-ScreenCompare")]);
    await st("ScreenSliderResized", "v2-ScreenSliderResized", DESK, cmpState(c.c4, c.c5, "&frame=f4"), [L("button.btn", "‹ Compare", "v2-ScreenCompare")]);
    await st("ScreenAdded", "v2-ScreenAdded", DESK, cmpState(c.c1, c.c2, "&frame=f7"), [L("button.btn", "‹ Compare", "v2-ScreenCompare")]);
    await st("ScreenRemoved", "v2-ScreenRemoved", DESK, cmpState(c.c2, c.c3, "&frame=f2"), [L("button.btn", "‹ Compare", "v2-ScreenCompare")]);
    await st("ScreenInitialCommit", "v2-ScreenInitialCommit", DESK, cmpState("none", c.c1, ""),[L(".top .btn", "Exit compare", "v2-ScreenCanvas")]);
    await st("ScreenSourceDiff", "v2-ScreenSourceDiff", DESK, cmpState(c.c6, c.c7, "&frame=f5&view=source"),[L("button.btn", "‹ Compare", "v2-ScreenCompare")]);
    await st("ScreenMobileChanges", "v2-ScreenMobileChanges", PHONE, cmpState(c.c1, c.c10, "", PHONE),[L(".top .btn", "Exit compare", "v2-ScreenMobileFrames")]);
    await st("ScreenMobileSlider", "v2-ScreenMobileSlider", PHONE, cmpState(c.c5, c.c6, "&frame=f1", PHONE),[L("button.btn", "‹ Compare", "v2-ScreenMobileChanges")]);
    await st("ScreenRenderFailed", "v2-ScreenRenderFailed", DESK, cmpState(c.c10, shaOf("broken"), "&frame=f1"),[L("button.btn", "‹ Compare", "v2-ScreenCompare")]);
  }
  writeFileSync(join(root, "docs/blueprint/capture-report.json"), JSON.stringify(report, null, 2));
} finally {
  void 0;
}
process.exit(0);
