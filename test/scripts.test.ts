import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { validate } from "../src/core/format/validate.ts";
import { engineFits, scriptCsp, scriptSuffix } from "../src/core/render/keys.ts";
import { Renderer } from "../src/core/render/render.ts";
import type { FrameJob } from "../src/core/render/render.ts";

const r = new Renderer({ concurrency: 1 });
const tmps: string[] = [];
afterAll(async () => {
  await r.close();
  tmps.forEach((t) => rmSync(t, { recursive: true, force: true }));
});
function art(files: Record<string, string>) {
  const root = join(mkdtempSync(join(tmpdir(), "studio-js-")), "art");
  tmps.push(dirname(root));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const job = (root: string, extra: Record<string, unknown> = {}): FrameJob => ({ root, pageId: "p", frame: { id: "f", title: "f", src: "f.html", x: 0, y: 0, w: 300, h: 200, ...extra } });
const page = (script: string) => `<!doctype html><body style="margin:0"><div id=o style="font:40px sans-serif"></div><script>${script}</script></body>`;
const DRAW = `const o=document.getElementById("o"); o.textContent="r="+Math.random().toFixed(6)+" d="+new Date().toISOString(); setTimeout(()=>{o.textContent+=" late"},500);`;
const texts = (a: { snap?: { nodes: { text?: string }[] } }) => (a.snap?.nodes ?? []).map((n) => n.text).join(" ");
const d020 = (a: { result: { diagnostics: { code: string; message: string }[] } }) => a.result.diagnostics.filter((d) => d.code === "D020").map((d) => d.message).join("\n");

describe("script frames", () => {
  it("renders the same bytes twice, with fixed time and seed, after timers ran", async () => {
    const root = art({ "pages/p/f.html": page(DRAW) });
    const a = await r.renderFrame(job(root, { scripts: true }));
    const b = await r.renderFrame(job(root, { scripts: true }));
    expect(a.result.status).toBe("ok");
    expect(a.png!.equals(b.png!)).toBe(true);
    expect(a.result.renderKey).toBe(b.result.renderKey);
    expect(texts(a)).toContain("d=2026-01-01T00:00:00");
    expect(texts(a)).toContain("late");
  }, 60_000);

  it("does not run a script without the opt-in, and keeps its key apart", async () => {
    const root = art({ "pages/p/f.html": page(DRAW) });
    const off = await r.renderFrame(job(root));
    expect(texts(off)).not.toContain("r=");
    const on = await r.renderFrame(job(root, { scripts: true }));
    expect(off.result.renderKey).not.toBe(on.result.renderKey);
    expect(off.result.engine).not.toContain("+js[");
    expect(on.result.engine).toContain("+js[");
  }, 60_000);

  it("flags a fetch to an undeclared origin (D020) and not a declared one", async () => {
    const root = art({ "pages/p/f.html": page(`fetch("https://evil.example/x").catch(()=>{}); fetch("https://ok.example/y").catch(()=>{});`) });
    const a = await r.renderFrame(job(root, { scripts: true }));
    expect(d020(a)).toContain("evil.example");
    expect(d020(a)).toContain("ok.example");
    const b = await r.renderFrame(job(root, { scripts: true, network: ["https://ok.example"] }));
    expect(d020(b)).toContain("evil.example");
    expect(d020(b)).not.toContain("ok.example");
  }, 60_000);

  it("shows no cookie and no app api to the frame", async () => {
    const root = art({ "pages/p/f.html": page(`o.textContent="c="+(document.cookie==="")+" "; fetch("/api/local").then(()=>o.textContent+="api-open",()=>o.textContent+="api-blocked")`) });
    const a = await r.renderFrame(job(root, { scripts: true }));
    expect(texts(a)).toContain("c=true");
    expect(texts(a)).not.toContain("api-open");
  }, 60_000);
});

describe("script keys and CSP", () => {
  it("keeps non-script engine ids apart from script ones", () => {
    expect(scriptSuffix({})).toBe("");
    expect(scriptSuffix({ scripts: true, network: ["https://b.x", "https://a.x"] })).toBe("+js[https://a.x,https://b.x]");
    expect(engineFits("e+r2", {})).toBe(true);
    expect(engineFits("e+r2+js[]", {})).toBe(false);
    expect(engineFits("e+r2+js[]", { scripts: true })).toBe(true);
    expect(engineFits("e+r2", { scripts: true })).toBe(false);
  });
  it("script CSP denies the network unless declared", () => {
    expect(scriptCsp({ scripts: true })).toContain("connect-src 'none'");
    expect(scriptCsp({ scripts: true, network: ["https://a.x"] })).toContain("connect-src https://a.x;");
  });
});

describe("validation", () => {
  const files = (artExtra: string, frameExtra: string) => ({
    "artifact.json": `{"schemaVersion":1,"id":"a","title":"A","pages":["p"]${artExtra}}`,
    "pages/p/page.json": `{"id":"p","title":"P","frames":[{"id":"f","title":"F","src":"frames/f.html","x":0,"y":0,"w":300,"h":200${frameExtra}}]}`,
    "pages/p/frames/f.html": page("1"),
  });
  const errors = (f: Record<string, string>) => validate(art(f)).findings.filter((x) => x.severity === "error");
  it("accepts a script on an opted-in frame and rejects it otherwise", () => {
    expect(errors(files("", ',"scripts":true'))).toEqual([]);
    expect(errors(files("", "")).some((f) => f.code === "V012")).toBe(true);
  });
  it("lets the artifact opt in for every frame", () => {
    expect(errors(files(',"scripts":true', ""))).toEqual([]);
  });
});
