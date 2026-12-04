// Fonts never fall back silently: V022 (curly quotes), D017 (unresolved), D006 (failed face), the artifact "fonts" kit, and validate_artifact's render check.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validate } from "../src/core/format/validate.ts";
import { planRender, renderErrors } from "../src/core/render/jobs.ts";
import type { RenderResult } from "../src/core/render/render.ts";
import { Renderer } from "../src/core/render/render.ts";
import { createStudioMcp } from "../src/mcp/server.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
const tmp = mkdtempSync(join(tmpdir(), "studio-fonts-"));
const r = new Renderer({ concurrency: 2 });
afterAll(async () => {
  await r.close();
  rmSync(tmp, { recursive: true, force: true });
});

let n = 0;
/** An artifact at <tmp>/aN with one page p1 holding one frame `f` (the given html), plus extra files and manifest keys. */
function art(frame: string | Buffer, extra: Record<string, string | Buffer> = {}, manifest: object = {}) {
  const root = join(tmp, `a${n++}`);
  const put = (rel: string, data: string | Buffer) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), data);
  };
  put("artifact.json", JSON.stringify({ schemaVersion: 1, id: "fonts", title: "Fonts", pages: ["p1"], ...manifest }));
  put("pages/p1/page.json", JSON.stringify({ id: "p1", title: "P", frames: [{ id: "f", title: "F", src: "frames/f.html", x: 0, y: 0, w: 400, h: 200 }] }));
  put("pages/p1/frames/f.html", frame);
  for (const [k, v] of Object.entries(extra)) put(k, v);
  return root;
}
const fixture = (name: string) => readFileSync(join(FIX, name));
const codes = (root: string) => validate(root).findings.map((f) => f.code);
const rendered = async (root: string) => (await r.renderAll(planRender(root).jobs))[0]!;
const doc = (head: string, body = "x") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title>${head}</head><body>${body}</body></html>`;

describe("V022: typographic quote in a font-family", () => {
  it("is an error that names the line and the fixed value", () => {
    const f = validate(art(fixture("fonts-curly.html"))).findings.find((x) => x.code === "V022")!;
    expect(f).toMatchObject({ severity: "error", line: 3, frameId: "f" });
    expect(f.message).toContain(`"'Barlow Semi Condensed', Barlow, sans-serif"`);
  });
  it("is found in <style> and linked CSS, not with straight quotes", () => {
    expect(codes(art(doc(`<style>\n p{font-family:“Barlow”}</style>`)))).toContain("V022");
    expect(codes(art(doc(`<link rel="stylesheet" href="../../../c.css">`), { "c.css": "p{font-family:‘Barlow’, serif}" }))).toContain("V022");
    expect(codes(art(doc("", `<p style="font-family:'Barlow'">ok</p>`)))).not.toContain("V022");
  });
});

describe("V022 reads CSS only", () => {
  it("prose is not a finding; a multi-line value and the font shorthand are", () => {
    expect(codes(art(doc("", `<p>write font-family: “Barlow” in CSS</p>`)))).not.toContain("V022");
    const multi = validate(art(doc("", `<p style="color:red;\n font-family: 'Barlow',\n ‘Fallback’ , serif">x</p>`))).findings.find((x) => x.code === "V022")!;
    expect(multi.message).toContain(`"'Barlow', 'Fallback' , serif"`);
    expect(codes(art(doc(`<style>p{font:12px “Barlow”, serif}</style>`)))).toContain("V022");
  });
  it("the fixed value stops at the end of the declaration, not at a closing quote", () => {
    const f = validate(art(doc("", `<p style="font-family:‘Barlow’, serif">x</p>`))).findings.find((x) => x.code === "V022")!;
    expect(f.message).toContain(`"'Barlow', serif" with straight quotes`);
  });
  it("shared CSS is reported once, at the CSS file and line", () => {
    const frame = doc(`<link rel="stylesheet" href="../../../c.css">`);
    const page = JSON.stringify({ id: "p1", title: "P", frames: ["f", "g"].map((id, i) => ({ id, title: id, src: `frames/${id}.html`, x: i * 500, y: 0, w: 400, h: 200 })) });
    const hits = validate(art(frame, { "c.css": "a{}\np{font-family:‘X’}", "pages/p1/page.json": page, "pages/p1/frames/g.html": frame })).findings.filter((x) => x.code === "V022");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ file: "c.css", line: 2 });
  });
});

describe("V022 in shared CSS and Markdown", () => {
  const two = (frame: string, extra: Record<string, string>) =>
    art(frame, { "pages/p1/page.json": JSON.stringify({ id: "p1", title: "P", frames: ["f", "g"].map((id, i) => ({ id, title: id, src: `frames/${id}.${id === "g" && "g.md" in extra ? "md" : "html"}`, x: i * 500, y: 0, w: 400, h: 200 })) }), "pages/p1/frames/g.html": frame, ...extra });
  it("a hit in shared CSS does not stop the artifact from rendering", () => {
    const root = two(doc(`<link rel="stylesheet" href="../../../c.css">`), { "c.css": "p{font-family:‘X’}" });
    expect(validate(root).findings.filter((x) => x.code === "V022")).toHaveLength(1);
    const plan = planRender(root);
    expect(plan.manifests[0]!.valid).toBe(true);
    expect(plan.jobs).toHaveLength(2);
  });
  it("a Markdown frame is still scanned", () => {
    const root = two(doc(""), { "g.md": "x", "pages/p1/frames/g.md": "<style>p{font-family:“X”}</style>\n\nhello" });
    expect(validate(root).findings.some((x) => x.code === "V022" && x.frameId === "g")).toBe(true);
  });
});

describe("renderErrors", () => {
  const res = (status: "ok" | "failed", codes: string[]) => ({ page: "p1", frameId: "f", status, diagnostics: codes.map((code) => ({ code, message: code })) }) as unknown as RenderResult;
  it("a failed frame with only other diagnostics is RENDER_FAILED; a reported render error is not doubled", () => {
    expect(renderErrors(res("failed", ["D001"])).map((x) => x.code)).toEqual(["RENDER_FAILED"]);
    expect(renderErrors(res("failed", ["D013"])).map((x) => x.code)).toEqual(["D013"]);
    expect(renderErrors(res("ok", ["D017", "D001"])).map((x) => x.code)).toEqual(["D017"]);
    expect(renderErrors(res("ok", []))).toEqual([]);
  });
});

describe("D017 / D006 at render time", () => {
  it("a web font named before a system one still fires: Inter, Arial, sans-serif", async () => {
    const x = await rendered(art(doc("", `<p style="font-family:Inter, Arial, sans-serif">x</p>`)));
    expect(x.diagnostics.map((y) => y.code)).toContain("D017");
  }, 60_000);
  it("system stacks are never findings, whatever the machine has", async () => {
    const x = await rendered(art(doc("", `<p style="font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">x</p><p style="font-family:'Lucida Console', monospace">y</p>`)));
    expect(x.diagnostics.map((y) => y.code)).not.toContain("D017");
  }, 60_000);
  it("web-safe first families are never findings: Georgia, 'Times New Roman', serif", async () => {
    const x = await rendered(art(doc("", `<p style="font-family:Georgia, 'Times New Roman', serif">x</p><p style="font-family:Verdana, sans-serif">y</p><p style="font-family:'Trebuchet MS', sans-serif">z</p>`)));
    expect(x.diagnostics.map((y) => y.code)).not.toContain("D017");
  }, 60_000);
  it("a failed @font-face is D006 even for a system name", async () => {
    const x = await rendered(art(doc(`<style>@font-face{font-family:"Arial";src:url("../../../bad.woff2")}</style>`, `<p style="font-family:Arial, sans-serif">x</p>`), { "bad.woff2": "not a font" }));
    expect(x.diagnostics.map((y) => y.code)).toContain("D006");
  }, 60_000);
  it("D017: a declared family with no @font-face and no installed font", async () => {
    const x = await rendered(art(fixture("fonts-missing.html")));
    const d = x.diagnostics.find((y) => y.code === "D017")!;
    expect(d).toMatchObject({ kind: "objective", frameId: "f" });
    expect(d.message).toContain("Barlow Semi Condensed");
    expect(x.diagnostics.map((y) => y.code)).not.toContain("D006");
  }, 60_000);
  it("D006: an @font-face whose file fails to load", async () => {
    const x = await rendered(art(doc(`<style>@font-face{font-family:"Gone";src:url("../../../bad.woff2")}</style>`, `<p style="font-family:'Gone', sans-serif">x</p>`), { "bad.woff2": "not a font" }));
    expect(x.diagnostics.map((y) => y.code)).toContain("D006");
    expect(x.diagnostics.map((y) => y.code)).not.toContain("D017");
  }, 60_000);
});

describe("artifact fonts kit", () => {
  const kitFiles = () => ({ "shared/fonts.css": readFileSync(join(FIX, "fonts-kit/shared/fonts.css")), "shared/kit-mono.woff2": readFileSync(join(FIX, "fonts-kit/shared/kit-mono.woff2")) });
  it("renders the kit font with no per-frame link", async () => {
    const root = art(fixture("fonts-kit/frame.html"), kitFiles(), { fonts: "shared/fonts.css" });
    expect(validate(root).findings.filter((f) => f.severity === "error")).toEqual([]);
    const x = await rendered(root);
    expect(x.status).toBe("ok");
    expect(x.diagnostics.map((y) => y.code)).not.toContain("D017");
    expect(x.diagnostics.map((y) => y.code)).not.toContain("D006");
  }, 60_000);
  it("without the kit the same frame is an unresolved font", async () => {
    expect((await rendered(art(fixture("fonts-kit/frame.html"), kitFiles()))).diagnostics.map((y) => y.code)).toContain("D017");
  }, 60_000);
  it("adding the kit changes the render key", async () => {
    const a = await rendered(art(fixture("fonts-kit/frame.html"), kitFiles()));
    const b = await rendered(art(fixture("fonts-kit/frame.html"), kitFiles(), { fonts: "shared/fonts.css" }));
    expect(a.renderKey).not.toBe(b.renderKey);
  }, 60_000);
  it("the kit must exist and stay inside the root", () => {
    expect(codes(art(doc(""), {}, { fonts: "shared/missing.css" }))).toContain("V016");
    expect(codes(art(doc(""), {}, { fonts: "../outside.css" }))).toContain("V014");
  });
  it("a curly quote inside the kit is V022", () => {
    const root = art(doc(""), { "shared/fonts.css": "p{font-family:‘X’}" }, { fonts: "shared/fonts.css" });
    expect(validate(root).findings.find((f) => f.code === "V022")).toMatchObject({ file: "shared/fonts.css", line: 1 });
  });
});

describe("validate_artifact renders by default", () => {
  const repo = join(tmp, "repo");
  let client: Client;
  let mcp: Awaited<ReturnType<typeof createStudioMcp>>;
  type Out = { valid: boolean; findings: { code: string; severity: string; file: string; line: number | null; frameId: string | null }[] };
  const check = async (args: Record<string, unknown> = {}) => (await client.callTool({ name: "validate_artifact", arguments: args })).structuredContent as Out;
  const setFrame = (data: string | Buffer) => writeFileSync(join(repo, "pages/p1/frames/f.html"), data);

  beforeAll(async () => {
    cpSync(art(fixture("fonts-missing.html")), repo, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    mcp = await createStudioMcp({ dir: repo, data: join(tmp, "data"), origin: () => "http://127.0.0.1:7420", disk: () => 0.5 });
    const [x, y] = InMemoryTransport.createLinkedPair();
    await mcp.make().connect(x);
    client = new Client({ name: "test", version: "1" });
    await client.connect(y);
  }, 60_000);
  afterAll(async () => {
    await client?.close();
    await mcp?.close();
  });

  it("D017 fails the artifact, in the findings shape", async () => {
    const out = await check();
    expect(out.valid).toBe(false);
    expect(out.findings.find((f) => f.code === "D017")).toMatchObject({ severity: "error", file: "pages/p1/frames/f.html", frameId: "f" });
  }, 90_000);
  it("V022 fails it before any render", async () => {
    setFrame(fixture("fonts-curly.html"));
    const out = await check();
    expect(out.valid).toBe(false);
    expect(out.findings.map((f) => f.code)).toContain("V022");
  }, 90_000);
  it("adding then removing the fonts kit re-renders", async () => {
    const kit = (on: boolean) => {
      const m = JSON.parse(readFileSync(join(repo, "artifact.json"), "utf8"));
      if (on) m.fonts = "shared/fonts.css"; else delete m.fonts;
      writeFileSync(join(repo, "artifact.json"), JSON.stringify(m));
    };
    mkdirSync(join(repo, "shared"), { recursive: true });
    cpSync(join(FIX, "fonts-kit/shared"), join(repo, "shared"), { recursive: true });
    setFrame(fixture("fonts-kit/frame.html"));
    expect((await check()).findings.map((f) => f.code)).toContain("D017");
    kit(true);
    expect((await check()).findings.map((f) => f.code)).not.toContain("D017");
    kit(false);
    expect((await check()).findings.map((f) => f.code)).toContain("D017");
  }, 150_000);
  it("render:false stays static", async () => {
    setFrame(fixture("fonts-missing.html"));
    const out = await check({ render: false });
    expect(out.valid).toBe(true);
    expect(out.findings).toEqual([]);
  }, 30_000);
});

describe("validate_artifact when a render does not finish or fails", () => {
  type Out = { valid: boolean; complete?: boolean; findings: { code: string; severity: string; frameId: string | null }[] };
  const open = async (extra: Partial<Parameters<typeof createStudioMcp>[0]>, renderer: unknown, release = () => {}) => {
    const repo = join(tmp, `mcp${n++}`);
    cpSync(art(doc("")), repo, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    const mcp = await createStudioMcp({ dir: repo, data: join(tmp, `data${n++}`), origin: () => "http://127.0.0.1:7420", renderer: renderer as Renderer, ...extra });
    const [x, y] = InMemoryTransport.createLinkedPair();
    await mcp.make().connect(x);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(y);
    const out = (await client.callTool({ name: "validate_artifact", arguments: {} })).structuredContent as Out;
    release();
    await client.close();
    await mcp.close();
    return out;
  };
  it("a render that does not finish is not a pass: valid false, complete false, static findings kept", async () => {
    let go!: () => void;
    const slow = { engineId: async () => "x", renderFrame: () => new Promise((res) => (go = () => res({ status: "ok" }))), close: async () => {} };
    const out = await open({ renderWaitMs: 500, disk: () => 0.5 }, slow, () => go?.());
    expect(out).toMatchObject({ valid: false, complete: false });
    expect(out.findings.map((f) => f.code)).toContain("RENDER_PENDING");
  }, 60_000);
  it("a frame that does not render is a RENDER_FAILED error and valid false", async () => {
    const idle = { engineId: async () => "x", renderFrame: async () => ({ status: "ok" }), close: async () => {} };
    const out = await open({ disk: () => 0.96 }, idle);
    expect(out.valid).toBe(false);
    expect(out.findings.find((f) => f.code === "RENDER_FAILED")).toMatchObject({ severity: "error", frameId: "f" });
  }, 60_000);
});
