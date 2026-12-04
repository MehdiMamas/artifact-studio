// Deterministic render: one frame source -> PNG (2x, 1x, thumbnail), DOM snapshot, diagnostics.
// One browser, a fresh context per frame, page JavaScript off, every request answered from the artifact or aborted.
import { childEnv } from "../child-env.ts";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { extname, join, posix, relative, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import MarkdownIt from "markdown-it";
import { chromium } from "playwright";
import type { Browser, BrowserContext, Page as PwPage, Route } from "playwright";
import sharp from "sharp";
import { realInside } from "../format/scan.ts";
import type { Finding, Frame } from "../format/types.ts";
import { diag, diagnose } from "./diagnose.ts";
import type { Diagnostic } from "./diagnose.ts";
import type { ContentStore } from "../store/store.ts";
import { compilePuml } from "./plantuml.ts";
import { COLLECT, htmlLines } from "./snapshot.ts";
import type { SnapNode, Snapshot } from "./snapshot.ts";
import { ASSET_MAX, blobSha, CSP, depBlob, ENGINE_VERSION, KIT_DEP, parseAnimTimes, parseStates, readDep, renderKey, scriptCsp, scriptSuffix, sha256, SCRIPT_TYPES, TYPES, usesKit } from "./keys.ts";
import type { Dep, ReqStatus, StateSpec, Variants } from "./keys.ts";
export { ASSET_MAX, blobSha, CSP, depBlob, ENGINE_VERSION, readDep, renderKey, sha256 } from "./keys.ts";
export type { Dep } from "./keys.ts";

export const ORIGIN = "http://frame.invalid";
const CLOCK_START = Date.UTC(2026, 0, 1);
const IDLE_MS = 1000;
/** Runs in every script frame before its own code: a fixed Math.random sequence, and the CSP blocks the page ran into. */
const SCRIPT_INIT = `(() => { let a = 0x9e3779b9; Math.random = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  window.__studioCsp = []; document.addEventListener("securitypolicyviolation", (e) => { if (e.violatedDirective.startsWith("connect-src")) window.__studioCsp.push(e.blockedURI); }); })();`;
const SETTLE_MS = 10_000;
const HARD_KILL_MS = 30_000;
const ASSETS_MAX = 200;
const RESTART_EVERY = 200;
const SELF_CHECK_EVERY = 50;
export const CHROMIUM_ARGS = ["--font-render-hinting=none", "--disable-lcd-text", "--disable-gpu", "--hide-scrollbars", "--force-color-profile=srgb"];

export interface FrameJob {
  root: string;
  /** Artifact id, used for the output folder. */
  artifact?: string;
  pageId: string;
  frame: Frame;
  /** Artifact-relative path ("pages/v2/frames/cart.html") -> "v2/cart", for snapshot links. */
  frameIndex?: Map<string, string>;
  /** The artifact's font kit (artifact-relative CSS path), linked into HTML and Markdown frames. */
  fonts?: string;
}

export interface RenderResult {
  artifact?: string;
  page: string;
  frameId: string;
  status: "ok" | "failed";
  renderKey?: string;
  engine: string;
  png?: string;
  png1x?: string;
  /** Half and quarter of the 1x width; the quarter only for frames wider than 1600 px (below that the 256 px thumb is as small). */
  png05x?: string;
  png025x?: string;
  thumb?: string;
  snapshot?: string;
  /** Frames with `data-anim-times` or `data-states`: "t=<ms>" per time, "motion=reduce", "state=<spec>" per state, each with its images. */
  variants?: Variants;
  width: number;
  height: number;
  diagnostics: Diagnostic[];
  /** Validator errors that stopped the render (V001-V021). */
  findings: Finding[];
  cached: boolean;
  ms: number;
}

/** What one render produced, before it is stored. */
export interface Rendered {
  result: RenderResult;
  png?: Buffer;
  snap?: Snapshot;
  /** Variant key -> PNG; the first declared time is also the main `png`. */
  variants?: Record<string, Buffer>;
  /** Source blob and what the render read, for the render cache. */
  srcBlob?: string;
  deps?: Dep[];
}

const md = new MarkdownIt({ html: false, linkify: false });
// Every block carries its source line, so snapshot nodes join to the .md line.
md.core.ruler.push("src_line", (state) => {
  for (const t of state.tokens) if (t.map && t.nesting >= 0 && t.type !== "inline") t.attrSet("data-src-line", String(t.map[0] + 1));
});
const MD_CSS =
  "body{margin:0;padding:32px 40px;font:16px/1.6 system-ui,sans-serif;color:#17181A;background:#FFFFFF}img{max-width:100%}table{border-collapse:collapse}th,td{border:1px solid #DDDEDA;padding:4px 8px;text-align:left}code,pre{font-family:ui-monospace,monospace}";
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const centred = (img: string, title: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>html,body{margin:0;height:100%;background:#FFFFFF}body{display:grid;place-items:center}img{max-width:100vw;max-height:100vh}</style></head><body><img src="${esc(img)}" alt="${esc(title)}"></body></html>`;

interface Prepared {
  /** Artifact-relative path the main document is served at. */
  mainPath: string;
  main: Buffer;
  /** Derived files (PlantUML output) served from memory, keyed by artifact-relative path. */
  virtual: Map<string, Buffer>;
  lines: (n: SnapNode, byPath: Map<string, number>) => number | undefined;
  byPath: Map<string, number>;
}

async function prepare(job: FrameJob, srcRel: string, bytes: Buffer): Promise<Prepared | Finding> {
  const ext = extname(srcRel).toLowerCase();
  const noLines = () => undefined;
  const kit = job.fonts && usesKit(srcRel) ? `<link rel="stylesheet" href="/${job.fonts.split("/").map(encodeURIComponent).join("/")}">` : "";
  if (ext === ".html") {
    // Before </head>; without one, after the doctype so the page keeps standards mode.
    const text = bytes.toString("utf8");
    const main = !kit ? bytes : /<\/head\s*>/i.test(text) ? Buffer.from(text.replace(/<\/head\s*>/i, (m) => kit + m)) : Buffer.from(text.replace(/^(\s*<!doctype[^>]*>)?/i, (m) => m + kit));
    return { mainPath: srcRel, main, virtual: new Map(), byPath: htmlLines(bytes.toString("utf8")), lines: (n, m) => m.get(n.path) };
  }
  if (ext === ".md") {
    const css = existsSync(join(job.root, "shared", "markdown.css")) ? `<link rel="stylesheet" href="/shared/markdown.css">` : `<style>${MD_CSS}</style>`;
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(job.frame.title)}</title>${css}${kit}</head><body><main>${md.render(bytes.toString("utf8"))}</main></body></html>`;
    // Nearest block with a data-src-line gives the .md line.
    return { mainPath: srcRel, main: Buffer.from(html), virtual: new Map(), byPath: new Map(), lines: (n) => n.facts.srcLine };
  }
  if (ext === ".svg") {
    return { mainPath: `${srcRel}.html`, main: Buffer.from(centred(posix.basename(srcRel), job.frame.title)), virtual: new Map(), byPath: new Map(), lines: noLines };
  }
  // .puml
  const r = await compilePuml(bytes.toString("utf8"));
  if (!r.ok) {
    if (r.crashed) throw new ProcessExit(r.message);
    return { code: "V021", severity: "error", file: srcRel, line: r.line, page: job.pageId, frameId: job.frame.id, message: `${r.message}. Fix the diagram source.` };
  }
  return {
    mainPath: `${srcRel}.html`,
    main: Buffer.from(centred(`${posix.basename(srcRel)}.svg`, job.frame.title)),
    virtual: new Map([[`${srcRel}.svg`, r.svg]]),
    byPath: new Map(),
    lines: noLines,
  };
}

/** The sandbox every frame is rendered in: JavaScript off, no permissions, no service workers, UTC, light, reduced motion. */
const sandboxContext = (frame: Frame) => ({
  viewport: { width: frame.w, height: frame.h },
  deviceScaleFactor: 2,
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light" as const,
  reducedMotion: "reduce" as const,
  javaScriptEnabled: !!frame.scripts,
  permissions: [],
  serviceWorkers: "block" as const,
  acceptDownloads: false,
});

class ProcessExit extends Error {}
class SettleTimeout extends Error {}

const withTimeout = <T>(p: Promise<T>, ms: number, err: () => Error): Promise<T> => {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<T>((_, rej) => (t = setTimeout(() => rej(err()), ms)))]).finally(() => clearTimeout(t));
};

export interface RendererOptions {
  /** Folder for PNGs and snapshots; nothing is written when unset. */
  outDir?: string;
  /** Frames rendered at once; default CPU count - 1. */
  concurrency?: number;
}

const PLAYWRIGHT_VERSION = (createRequire(import.meta.url)("playwright/package.json") as { version: string }).version;

export class Renderer {
  private browser: Browser | undefined;
  private launching: Promise<Browser> | undefined;
  private launched = 0;
  engine = "";
  private opts: RendererOptions;
  constructor(opts: RendererOptions = {}) {
    this.opts = opts;
  }

  private open(): Promise<Browser> {
    if (this.browser?.isConnected()) return Promise.resolve(this.browser);
    // Workers start together; one shared launch keeps it to one browser.
    this.launching ??= this.launch().finally(() => (this.launching = undefined));
    return this.launching;
  }

  private async launch(): Promise<Browser> {
    // The npm package ships no browser (no postinstall download): say how to get one instead of a raw Playwright stack.
    this.browser = await chromium.launch({ args: CHROMIUM_ARGS, env: childEnv() as Record<string, string> }).catch((e: unknown) => {
      if (/Executable doesn't exist/.test(String(e))) throw new Error(`Chromium is not installed. Run once: npx playwright@${PLAYWRIGHT_VERSION} install chromium (installs into your user cache).`);
      throw e;
    });
    this.launched = 0;
    // A pinned image sets STUDIO_ENGINE (image digest); anything else is an unpinned local engine with its own id.
    this.engine = process.env.STUDIO_ENGINE ? `${process.env.STUDIO_ENGINE}+r${ENGINE_VERSION}` : `local-${process.platform}-chromium-${this.browser.version()}+r${ENGINE_VERSION}`;
    return this.browser;
  }

  /** Engine id; launches the browser when no pinned image names it. */
  async engineId(): Promise<string> {
    if (!this.engine) await this.open();
    return this.engine;
  }

  async close(): Promise<void> {
    await this.browser?.close().catch(() => {});
    this.browser = undefined;
  }

  /** Renders one frame. Timeouts and crashes are retried once, then the frame fails. */
  async renderFrame(job: FrameJob): Promise<Rendered> {
    const t0 = performance.now();
    let last: Diagnostic | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await withTimeout(this.attempt(job, t0), HARD_KILL_MS, () => new ProcessExit(`render took over ${HARD_KILL_MS / 1000} s`));
        if (r.result.status === "ok" || r.result.findings.length) return r;
      } catch (e) {
        if (e instanceof SettleTimeout) last = diag("D013", job.frame.id, `The page did not settle within ${SETTLE_MS / 1000} s (load and fonts); retried once.`);
        else if (e instanceof ProcessExit || (this.browser && !this.browser.isConnected())) {
          last = diag("D016", job.frame.id, `The ${e instanceof ProcessExit ? "renderer" : "browser"} process exited (${(e as Error).message}); retried once.`);
          if (!(e instanceof ProcessExit) || /took over/.test(e.message)) await this.close();
        } else throw e;
      }
    }
    return { result: this.failed(job, t0, last ? [last] : [], []) };
  }

  private failed(job: FrameJob, t0: number, diagnostics: Diagnostic[], findings: Finding[]): RenderResult {
    return {
      artifact: job.artifact, page: job.pageId, frameId: job.frame.id, status: "failed", engine: this.engine, width: job.frame.w, height: job.frame.h,
      diagnostics, findings, cached: false, ms: Math.round(performance.now() - t0),
    };
  }

  private async attempt(job: FrameJob, t0: number): Promise<Rendered> {
    const { root, frame } = job;
    const srcAbs = resolve(root, "pages", job.pageId, frame.src);
    const srcRel = relative(root, srcAbs).split(sep).join("/");
    if (!realInside(root, srcAbs)) {
      const f: Finding = { code: "V014", severity: "error", file: srcRel, page: job.pageId, frameId: frame.id, message: "Frame source resolves outside the artifact root." };
      return { result: this.failed(job, t0, [], [f]) };
    }
    const srcBytes = readFileSync(srcAbs);
    const prep = await prepare(job, srcRel, srcBytes);
    if ("code" in prep) return { result: this.failed(job, t0, [], [prep]) };

    const browser = await this.open();
    const engine = this.engine + scriptSuffix(frame);
    this.launched++;
    const ctx = await browser.newContext(sandboxContext(frame));
    try {
      const requests: Snapshot["requests"] = [];
      const deps: Dep[] = [];
      // The markdown wrapper looks for shared/markdown.css before any request, so its absence is an input too.
      if (extname(srcRel).toLowerCase() === ".md" && !existsSync(join(root, "shared", "markdown.css"))) deps.push({ path: "shared/markdown.css", blob: "", local: true });
      if (job.fonts && usesKit(srcRel)) deps.push({ path: KIT_DEP + job.fonts, blob: depBlob(root, job.fonts), local: false });
      const nav = { done: false };
      await ctx.route("**/*", (route) => this.serve(route, root, prep, requests, deps, nav, frame));
      // A script frame runs on a paused fake clock with a seeded Math.random, so two renders see the same page.
      if (frame.scripts) {
        await ctx.addInitScript(SCRIPT_INIT);
        await ctx.clock.install({ time: CLOCK_START });
        await ctx.clock.pauseAt(CLOCK_START + 1);
      }
      const page = await ctx.newPage();
      await this.settle(page, `${ORIGIN}/${prep.mainPath}`);
      const shot = (animations: "disabled" | "allow") => page.screenshot({ clip: { x: 0, y: 0, width: frame.w, height: frame.h }, animations, caret: "hide", type: "png" });
      const anim = await this.animTimes(page);
      const extra: Diagnostic[] = typeof anim === "string" ? [diag("D018", frame.id, `${anim} The frame is rendered without animation.`, undefined, srcRel)] : [];
      const states = await this.stateSpecs(page);
      if (typeof states === "string") extra.push(diag("D019", frame.id, `${states} The frame is rendered without states.`, undefined, srcRel));
      const times = typeof anim === "string" ? [] : anim;
      let at = 0; // virtual ms the page's timers have run to
      const runTo = async (t: number) => {
        if (frame.scripts && t > at) await ctx.clock.runFor(t - at);
        at = Math.max(at, t);
      };
      if (frame.scripts && !times.length) await runTo(IDLE_MS); // no times asked for: run the page's timers to idle, then shoot
      const variants: Record<string, Buffer> = {};
      let png = await shot("disabled");
      if (times.length) variants["motion=reduce"] = png; // the context asks for reduced motion, so @media (prefers-reduced-motion) rules apply
      const collect = async () => {
        const raw = (await page.evaluate(COLLECT)) as Omit<Snapshot, "v" | "frame" | "requests" | "links"> & { frame: { scrollW: number; scrollH: number } };
        const nodes = raw.nodes.map((n) => this.withSource(n, raw.nodes, srcRel, prep));
        const snap: Snapshot = {
          v: 1,
          frame: { w: frame.w, h: frame.h, ...raw.frame },
          lang: raw.lang,
          nodes,
          links: this.links(nodes, prep.mainPath, job.frameIndex),
          requests,
          fonts: raw.fonts,
          truncated: raw.truncated,
        };
        return snap;
      };
      let snap: Snapshot;
      if (times.length) {
        // Page JavaScript is off, so the seek runs in Playwright's own world and the page's timers never move it.
        await page.emulateMedia({ reducedMotion: "no-preference" });
        const seek = async (t: number) => { await runTo(t); return page.evaluate(`(() => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = ${t}; } })()`); };
        await seek(times[0]!);
        snap = await collect(); // Inspect and diagnostics describe the main image, so they are read at the first time
        for (const t of times) {
          await seek(t);
          variants[`t=${t}`] = await shot("allow");
        }
        png = variants[`t=${times[0]}`]!; // the first time is the main image
        await page.emulateMedia({ reducedMotion: "reduce" });
      } else snap = await collect();
      if (typeof states !== "string") for (const [k, buf] of await this.stateShots(ctx, page, states, shot, frame.id, srcRel, extra)) variants[k] = buf;
      const nodes = snap.nodes;
      const platformFonts = await this.platformFonts(ctx, page, nodes);
      const stats = await sharp(png, { limitInputPixels: false }).stats();
      const blank = stats.channels.every((c) => c.min === c.max);
      if (frame.scripts) {
        const blocked = (await page.evaluate(`window.__studioCsp || []`)) as string[];
        for (const u of [...new Set(blocked)].slice(0, 5)) extra.push(diag("D020", frame.id, `The script asked for ${u}, which the frame does not declare. Add its origin to "network" on the frame, or remove the request.`, undefined, srcRel));
      }
      const diagnostics = [...diagnose({ frameId: frame.id, snapshot: snap, blank, platformFonts }), ...extra];
      const srcBlob = blobSha(srcBytes);
      return {
        png,
        snap,
        ...(Object.keys(variants).length ? { variants } : {}),
        srcBlob,
        deps,
        result: {
          artifact: job.artifact, page: job.pageId, frameId: frame.id, status: "ok", renderKey: renderKey(engine, frame.w, frame.h, srcBlob, deps), engine, png: `sha256:${sha256(png)}`,
          width: frame.w, height: frame.h, diagnostics, findings: [], cached: false, ms: Math.round(performance.now() - t0),
        },
      };
    } finally {
      await ctx.close().catch(() => {});
    }
  }

  /** The frame root's `data-anim-times` (on <html> or <body>): the times to snapshot, [] when absent, or a message when invalid. */
  private async animTimes(page: PwPage): Promise<number[] | string> {
    const attr = (await page.evaluate(`document.documentElement.getAttribute("data-anim-times") ?? document.body?.getAttribute("data-anim-times") ?? null`)) as string | null;
    return attr === null ? [] : parseAnimTimes(attr);
  }

  private async stateSpecs(page: PwPage): Promise<StateSpec[] | string> {
    const attr = (await page.evaluate(`document.documentElement.getAttribute("data-states") ?? document.body?.getAttribute("data-states") ?? null`)) as string | null;
    return attr === null ? [] : parseStates(attr);
  }

  /** One image per `data-states` entry: CDP forces the pseudo-class (page JavaScript stays off), emulateMedia switches the colour scheme. */
  private async stateShots(ctx: BrowserContext, page: PwPage, states: StateSpec[], shot: (a: "disabled") => Promise<Buffer>, frameId: string, file: string, extra: Diagnostic[]) {
    const out = new Map<string, Buffer>();
    if (!states.length) return out;
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    for (const s of states) {
      if (s.scheme) {
        await page.emulateMedia({ colorScheme: s.scheme });
        out.set(s.key, await shot("disabled"));
        await page.emulateMedia({ colorScheme: "light" });
        continue;
      }
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: s.selector! }).catch(() => ({ nodeId: 0 }));
      if (!nodeId) {
        extra.push(diag("D019", frameId, `data-states "${s.pseudo}:${s.selector}" matches no element, so that state is not rendered.`, undefined, file));
        continue;
      }
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [s.pseudo!] });
      out.set(s.key, await shot("disabled"));
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
    }
    return out;
  }

  private async settle(page: PwPage, url: string) {
    const start = performance.now();
    try {
      await page.goto(url, { waitUntil: "load", timeout: SETTLE_MS });
    } catch (e) {
      if ((e as Error).name === "TimeoutError") throw new SettleTimeout();
      throw e;
    }
    // Page JavaScript is off, so timers and animation frames never run; the screenshot itself waits for a fresh compositor frame.
    await withTimeout(page.evaluate("document.fonts.ready.then(() => 1)"), Math.max(1, SETTLE_MS - (performance.now() - start)), () => new SettleTimeout());
  }

  /** Answers http://frame.invalid/<path> from the artifact (or derived files) with the CSP; aborts everything else. */
  private async serve(route: Route, root: string, prep: Prepared, log: Snapshot["requests"], deps: Dep[], nav: { done: boolean }, frame: Frame) {
    const req = route.request();
    const url = new URL(req.url());
    const deny = (status: ReqStatus, path: string, local = false) => {
      log.push({ path, blob: "", status });
      deps.push({ path, blob: "", local });
      return route.abort("blockedbyclient");
    };
    // A second top-level navigation (meta refresh, form, target=_top) is answered 204, which leaves the rendered page in place; an abort would swap in an error page.
    if (req.isNavigationRequest() && req.frame() === req.frame().page().mainFrame()) {
      if (nav.done) {
        log.push({ path: url.href.slice(0, 200), blob: "", status: "blocked" });
        deps.push({ path: url.href.slice(0, 200), blob: "", local: false });
        return route.fulfill({ status: 204, body: "" });
      }
      nav.done = true;
    }
    if (url.origin !== ORIGIN) return deny("blocked", url.href.slice(0, 200));
    // URL parsing already removed "..", so the path stays under the origin root.
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname.slice(1));
    } catch {
      return deny("blocked", url.pathname.slice(0, 200)); // a malformed %-escape would otherwise throw inside Playwright's route handler
    }
    const headers = { "content-security-policy": frame.scripts ? scriptCsp(frame) : CSP, "cache-control": "no-store", "x-content-type-options": "nosniff" };
    const type = (frame.scripts ? SCRIPT_TYPES : TYPES)[extname(rel).toLowerCase()] ?? "application/octet-stream";
    if (rel === prep.mainPath) return route.fulfill({ status: 200, body: prep.main, headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
    const v = prep.virtual.get(rel);
    if (v) return route.fulfill({ status: 200, body: v, headers: { ...headers, "content-type": type } });
    const d = readDep(root, rel);
    if (!d.body) return deny(d.status, rel, true);
    // Past the cap a file is denied, so its key entry reads "" while a cache check reads the real blob: such frames miss and re-render.
    if (log.filter((q) => q.status === "ok").length >= ASSETS_MAX) return deny("too-large", rel, true);
    const body = d.body;
    const blob = blobSha(body);
    log.push({ path: rel, blob, status: "ok" });
    deps.push({ path: rel, blob, local: true });
    return route.fulfill({ status: 200, body, headers: { ...headers, "content-type": type } });
  }

  private withSource(n: SnapNode, all: SnapNode[], file: string, prep: Prepared): SnapNode {
    let line: number | undefined;
    // Nodes the source does not hold directly (implied tags, markdown inline) take the nearest ancestor's line.
    for (let p: SnapNode | undefined = n; p && line === undefined; p = p.parent === null ? undefined : all[p.parent]) line = prep.lines(p, prep.byPath);
    return { ...n, src: line === undefined ? { file } : { file, line } };
  }

  private links(nodes: SnapNode[], mainPath: string, index?: Map<string, string>): Snapshot["links"] {
    const out: Snapshot["links"] = [];
    for (const n of nodes) {
      const href = n.facts.href;
      if (href === undefined) continue;
      let target: string | undefined;
      try {
        const u = new URL(href, `${ORIGIN}/${mainPath}`);
        if (u.origin === ORIGIN) target = index?.get(decodeURIComponent(u.pathname.slice(1)));
      } catch {
        /* unparsable href: kept without a frame */
      }
      out.push({ node: n.i, href, ...(target ? { frame: target } : {}), box: n.box });
    }
    return out;
  }

  /** Fonts the browser used, per requested non-generic family without a web font (one node each). */
  private async platformFonts(ctx: BrowserContext, page: PwPage, nodes: SnapNode[]): Promise<Map<string, string[]>> {
    const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z]+|emoji|math|fangsong)$/i;
    const pick = new Map<string, SnapNode>();
    for (const n of nodes) {
      if (!n.text) continue;
      const fam = n.style.fontFamily.split(",")[0]!.trim().replace(/^["']|["']$/g, "");
      if (!GENERIC.test(fam) && !pick.has(fam)) pick.set(fam, n);
    }
    const out = new Map<string, string[]>();
    if (!pick.size) return out;
    const cdp = await ctx.newCDPSession(page);
    try {
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
      for (const [fam, n] of pick) {
        const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: n.path });
        if (!nodeId) continue;
        const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
        out.set(fam, fonts.map((f) => f.familyName));
      }
    } finally {
      await cdp.detach().catch(() => {});
    }
    return out;
  }

  /** One frame as a one-page PDF of the frame's size (text stays text), in the same sandbox as the PNG render; `blocked` lists what the sandbox refused. Hangs and crashes are retried once, like renderFrame. */
  async pdfFrame(job: FrameJob): Promise<{ pdf: Buffer; blocked: string[] }> {
    const { root, frame } = job;
    const srcAbs = resolve(root, "pages", job.pageId, frame.src);
    const srcRel = relative(root, srcAbs).split(sep).join("/");
    if (!realInside(root, srcAbs)) throw new Error(`${frame.id}: the frame source resolves outside the artifact root`);
    const prep = await prepare(job, srcRel, readFileSync(srcAbs));
    if ("code" in prep) throw new Error(`${frame.id}: ${prep.message}`);
    let last = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await withTimeout(this.pdfAttempt(job, prep), HARD_KILL_MS, () => new ProcessExit(`PDF took over ${HARD_KILL_MS / 1000} s`));
      } catch (e) {
        if (e instanceof SettleTimeout) last = `the page did not settle within ${SETTLE_MS / 1000} s`;
        else if (e instanceof ProcessExit || (this.browser && !this.browser.isConnected())) {
          last = `the renderer process exited (${(e as Error).message})`;
          await this.close();
        } else throw e;
      }
    }
    throw new Error(`${frame.id}: ${last}; retried once`);
  }

  private async pdfAttempt(job: FrameJob, prep: Prepared): Promise<{ pdf: Buffer; blocked: string[] }> {
    const { root, frame } = job;
    const ctx = await (await this.open()).newContext(sandboxContext(frame));
    try {
      const requests: Snapshot["requests"] = [];
      await ctx.route("**/*", (route) => this.serve(route, root, prep, requests, [], { done: false }, frame));
      // The same deterministic setup as the PNG: seeded Math.random, a paused fake clock, then the page's timers run to idle.
      if (frame.scripts) {
        await ctx.addInitScript(SCRIPT_INIT);
        await ctx.clock.install({ time: CLOCK_START });
        await ctx.clock.pauseAt(CLOCK_START + 1);
      }
      const page = await ctx.newPage();
      await this.settle(page, `${ORIGIN}/${prep.mainPath}`);
      if (frame.scripts) await ctx.clock.runFor(IDLE_MS);
      await page.emulateMedia({ media: "screen" });
      const pdf = await page.pdf({ width: `${frame.w}px`, height: `${frame.h}px`, printBackground: true, pageRanges: "1", margin: { top: "0", right: "0", bottom: "0", left: "0" } });
      return { pdf, blocked: requests.filter((r) => r.status !== "ok").map((r) => `${r.path} (${r.status})`) };
    } finally {
      await ctx.close().catch(() => {});
    }
  }

  /** Makes the 1x PNG, 256 px thumbnail and gzipped snapshot; fills their SHA-256 into the result and writes all four to the content store and/or outDir. */
  async store(r: Rendered, cs?: ContentStore): Promise<RenderResult> {
    const res = r.result;
    if (!r.png || !r.snap) return res;
    const png1x = await sharp(r.png, { limitInputPixels: false }).resize({ width: res.width }).png().toBuffer();
    const thumb = await sharp(r.png, { limitInputPixels: false }).resize({ width: 256 }).png().toBuffer();
    const snap = gzipSync(JSON.stringify(r.snap), { level: 9 });
    const half = await sharp(r.png, { limitInputPixels: false }).resize({ width: Math.round(res.width / 2) }).png().toBuffer();
    const quarter = res.width > 1600 ? await sharp(r.png, { limitInputPixels: false }).resize({ width: Math.round(res.width / 4) }).png().toBuffer() : undefined;
    res.png05x = `sha256:${sha256(half)}`;
    if (quarter) res.png025x = `sha256:${sha256(quarter)}`;
    res.png1x = `sha256:${sha256(png1x)}`;
    res.thumb = `sha256:${sha256(thumb)}`;
    res.snapshot = `sha256:${sha256(snap)}`;
    if (r.variants) {
      res.variants = {};
      for (const [k, buf] of Object.entries(r.variants)) {
        const small = (w: number) => sharp(buf, { limitInputPixels: false }).resize({ width: w }).png().toBuffer();
        const [v1, vt] = buf === r.png ? [png1x, thumb] : await Promise.all([small(res.width), small(256)]);
        res.variants[k] = { png: `sha256:${sha256(buf)}`, png1x: `sha256:${sha256(v1)}`, thumb: `sha256:${sha256(vt)}` };
        if (cs) for (const b of [buf, v1, vt]) cs.put(b);
      }
    }
    if (cs) for (const b of [r.png, png1x, half, thumb, snap, ...(quarter ? [quarter] : [])]) cs.put(b);
    // `studio render --out` keeps readable page/frame names for people; the server reads the content store.
    if (this.opts.outDir) {
      const dir = join(this.opts.outDir, res.artifact ?? "", res.page);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${res.frameId}.png`), r.png);
      writeFileSync(join(dir, `${res.frameId}.1x.png`), png1x);
      writeFileSync(join(dir, `${res.frameId}.thumb.png`), thumb);
      writeFileSync(join(dir, `${res.frameId}.snapshot.json.gz`), snap);
    }
    return res;
  }

  /**
   * Renders jobs on a pool (CPU count - 1 at once), restarting the browser every 200 frames.
   * One frame in 50 is rendered twice; different PNGs add D014.
   */
  async renderAll(jobs: FrameJob[], onResult?: (r: RenderResult) => void): Promise<RenderResult[]> {
    const n = Math.max(1, this.opts.concurrency ?? availableParallelism() - 1);
    const results: RenderResult[] = new Array(jobs.length);
    for (let start = 0; start < jobs.length; start += RESTART_EVERY) {
      const chunk = jobs.slice(start, start + RESTART_EVERY);
      let next = 0;
      const worker = async () => {
        while (next < chunk.length) {
          const k = next++;
          const idx = start + k;
          const job = chunk[k]!;
          const r = await this.renderFrame(job);
          if (idx % SELF_CHECK_EVERY === 0 && r.result.status === "ok") {
            const again = await this.renderFrame(job);
            if (again.result.png !== r.result.png)
              r.result.diagnostics.push(diag("D014", job.frame.id, `Rendering twice gave different images (${r.result.png} vs ${again.result.png ?? "failed"}); the engine is not deterministic here.`));
          }
          results[idx] = await this.store(r);
          onResult?.(results[idx]!);
        }
      };
      await Promise.all(Array.from({ length: Math.min(n, chunk.length) }, worker));
      await this.close();
    }
    return results;
  }
}
