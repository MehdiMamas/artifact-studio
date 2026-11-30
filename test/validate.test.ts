import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { realInside, realMemo, realRoots } from "../src/core/format/scan.ts";
import { validate } from "../src/core/format/validate.ts";

const VALID = resolve(import.meta.dirname, "fixtures/valid");
const CLI = resolve(import.meta.dirname, "../src/cli/index.ts");
const tmps: string[] = [];
afterAll(() => tmps.forEach((t) => rmSync(t, { recursive: true, force: true })));

// Wall-clock budget made robust on a loaded machine: the fastest of 3 runs must stay under the limit. A quadratic scan takes many seconds on every run, so the intent holds; one slow scheduler slice no longer fails the test.
const bestMs = <T>(fn: () => T): { ms: number; out: T } => {
  let ms = Infinity;
  let out!: T;
  for (let i = 0; i < 3; i++) {
    const t = performance.now();
    out = fn();
    ms = Math.min(ms, performance.now() - t);
  }
  return { ms, out };
};

// A copy of the valid sample in <tmp>/art, so ../ can leave the artifact root.
function sample() {
  const tmp = mkdtempSync(join(tmpdir(), "studio-"));
  tmps.push(tmp);
  const art = join(tmp, "art");
  cpSync(VALID, art, { recursive: true });
  const w = (rel: string, text: string | Buffer) => {
    mkdirSync(dirname(join(art, rel)), { recursive: true });
    writeFileSync(join(art, rel), text);
  };
  const pageFile = join(art, "pages/v1/page.json");
  const edit = (fn: (p: any) => void) => {
    const p = JSON.parse(readFileSync(pageFile, "utf8"));
    fn(p);
    writeFileSync(pageFile, JSON.stringify(p, null, 2));
  };
  // Adds a frame to page v1 below the existing one so rectangles never overlap.
  let n = 0;
  const addFrame = (src: string, content: string | Buffer, extra: object = {}) => {
    n++;
    w(`pages/v1/${src}`, content);
    edit((p) => p.frames.push({ id: `f${n}`, title: `F${n}`, src, x: 0, y: 700 * n, w: 400, h: 300, ...extra }));
  };
  return { tmp, art, w, edit, addFrame };
}
type S = ReturnType<typeof sample>;
const html = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`;

// One mutation per code; each must produce exactly that code and nothing else.
const cases: Record<string, (s: S) => void> = {
  V001: (s) => s.w("artifact.json", '{\n  "schemaVersion": 1,\n'),
  V002: (s) => s.w("artifact.json", JSON.stringify({ schemaVersion: 2, id: "x", title: "x", pages: ["v1"] })),
  V003: (s) => s.edit((p) => (p.frames[0].w = 5)),
  V004: (s) => s.w("artifact.json", JSON.stringify({ schemaVersion: 1, id: "x", title: "x", pages: ["v1", "v1"] })),
  V005: (s) => rmSync(join(s.art, "pages/v1/page.json")),
  V006: (s) => {
    s.w("pages/v1/frames/b.md", "# b\n");
    s.edit((p) => p.frames.push({ ...p.frames[0], src: "frames/b.md", y: 700 }));
  },
  V007: (s) => s.edit((p) => p.frames.push({ ...p.frames[0], id: "ghost", src: "frames/ghost.md", y: 700 })),
  V008: (s) => s.w("pages/v1/frames/extra.md", "# extra\n"),
  V009: (s) => s.edit((p) => p.frames.push({ ...p.frames[0], id: "twin", y: 700 })),
  V010: (s) => s.edit((p) => (p.frames[0].section = "nope")),
  V011: (s) => s.addFrame("frames/b.md", "# b\n", { x: 100, y: 100 }),
  V012: (s) => s.addFrame("frames/a.html", html("<script>alert(1)</script>")),
  V013: (s) => s.addFrame("frames/a.html", html('<img src="https://example.com/x.png" alt="">')),
  V014: (s) => s.addFrame("frames/a.html", html('<img src="../../../../outside.png" alt="">')),
  V015: (s) => s.addFrame("frames/a.mmd", "graph TD; A-->B"),
  V016: (s) => s.addFrame("frames/a.html", html('<img src="nothere.png" alt="">')),
  V017: (s) => s.addFrame("frames/big.md", Buffer.alloc(2 * 1024 * 1024 + 1, "a")),
  V018: (s) => {
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: s.art, stdio: "ignore" });
    g("init", "-q");
    g("add", ".");
    g("commit", "-q", "-m", "c1");
    s.edit((p) => (p.frames[0].id = "renamed"));
  },
  V019: (s) => s.edit((p) => (p.sections = [{ id: "empty", title: "Empty" }])),
  V020: (s) => cpSync(VALID, join(s.art, "inner"), { recursive: true }),
};

describe("validator", () => {
  it("passes the valid sample with no findings", () => {
    expect(validate(VALID)).toEqual({ findings: [], artifacts: 1 });
  });

  for (const [code, mutate] of Object.entries(cases)) {
    it(`${code} fails with exactly ${code}`, () => {
      const s = sample();
      mutate(s);
      const { findings } = validate(s.art, { base: code === "V018" ? "HEAD" : undefined });
      // V009 names both frames, so it is allowed to appear twice.
      expect([...new Set(findings.map((f) => f.code))]).toEqual([code]);
      expect(findings[0]!.severity).toBe(["V008", "V011", "V018", "V019"].includes(code) ? "warning" : "error");
    });
  }

  it("covers V001-V020 in order", () => {
    expect(Object.keys(cases)).toEqual(Array.from({ length: 20 }, (_, i) => `V${String(i + 1).padStart(3, "0")}`));
  });

  it("V001 carries line and column", () => {
    const s = sample();
    cases.V001!(s);
    expect(validate(s.art).findings[0]).toMatchObject({ code: "V001", file: "artifact.json" });
    expect(validate(s.art).findings[0]!.message).toMatch(/line \d+, column \d+/);
  });
});

describe("studio validate CLI", () => {
  const run = (...a: string[]) => spawnSync(process.execPath, [CLI, "validate", ...a], { encoding: "utf8" });

  it("exits 0 with JSON on the valid sample", () => {
    const r = run(VALID, "--json");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ artifacts: 1, errors: 0, warnings: 0, findings: [] });
  });

  it("exits 1 with findings on a failing artifact", () => {
    const s = sample();
    cases.V013!(s);
    const r = run(s.art, "--json");
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).findings[0]).toMatchObject({ code: "V013", severity: "error", page: "v1", frameId: "f1" });
  });

  it("exits 0 on warnings only, and prints text by default", () => {
    const s = sample();
    cases.V008!(s);
    const r = run(s.art);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("warning V008");
  });

  it("exits 1 when no artifact is found", () => {
    const s = sample();
    expect(run(s.tmp, "--json").status).toBe(0); // tmp contains art/
    expect(run(join(s.art, "shared")).status).toBe(1);
  });
});

describe("hardening", () => {
  const codes = (s: S) => [...new Set(validate(s.art).findings.map((f) => f.code))];

  it("a quote inside an unquoted value does not hide later tags", () => {
    for (const frame of [
      `<p class=a'b>x</p>\n<script>alert(1)</script>`,
      `<p class=a'b>x</p>\n<script>1</script><p title='z'>`,
      `<p class=a"b>x</p>\n<script>1</script>`,
      `<p a=="><script>x</script>">`,
      `<p a=b="><script>x</script>">`,
      `<p ="><script>x</script>">`,
      `<p a="x"=" ><script>x</script>">`,
      `<p="><script>x</script>">`,
      `<p/="><script>x</script>">`,
    ]) {
      const s = sample();
      s.addFrame("frames/a.html", frame);
      expect(codes(s)).toContain("V012");
    }
  });

  it("scans 50k unterminated quoted values in under 1 s", () => {
    const s = sample();
    s.addFrame("frames/a.html", `<a title="`.repeat(50000));
    expect(bestMs(() => validate(s.art)).ms).toBeLessThan(1000 * Number(process.env.STUDIO_PERF_SLACK ?? 1));
  });

  it.each([
    ["frames/a.html", "url(".repeat(40000)],
    ["frames/a.html", "x)" + "url(".repeat(40000)],
    ["frames/a.html", "<style>" + '@import "'.repeat(40000)],
    ["frames/a.md", "[".repeat(40000)],
  ])("scans 40k unclosed CSS/Markdown refs in %s in under 1 s", (path, frame) => {
    const s = sample();
    s.addFrame(path, frame);
    expect(bestMs(() => validate(s.art)).ms).toBeLessThan(1000 * Number(process.env.STUDIO_PERF_SLACK ?? 1));
  });

  it("scans a 60k unterminated-tag frame in under 1 s", () => {
    const s = sample();
    s.addFrame("frames/a.html", "<a ".repeat(60000)); // no ">" anywhere, or the first tag matches to the end
    expect(bestMs(() => validate(s.art)).ms).toBeLessThan(1000 * Number(process.env.STUDIO_PERF_SLACK ?? 1));
  });

  it("reports 40k findings in a big frame in under 1 s, with right line numbers", () => {
    const s = sample();
    s.addFrame("frames/a.html", "<p>x</p>\n" + "<script></script>\n".repeat(40000));
    const { ms, out: lines } = bestMs(() => validate(s.art).findings.filter((f) => f.code === "V012").map((f) => f.line));
    expect(ms).toBeLessThan(1000 * Number(process.env.STUDIO_PERF_SLACK ?? 1));
    expect(lines.length).toBe(40000);
    expect(lines[0]).toBe(2);
    expect(lines.at(-1)).toBe(40001);
  });

  // Bypasses a browser would run but a hand tokenizer misses.
  it.each([
    ["raw-text style", `<style><a x="</style><script>alert(1)</script>`],
    ["raw-text title", `<title><a x="</title><img src=x onerror=alert(1)><p y="">`],
    ["comment", `<!-- <a x=" --><script>alert(1)</script>`],
    ["dot in tag name", `<p.a=" onclick=alert(1) ">`],
    ["nbsp in value", `<p a=b c=" onclick=alert(1) ">`],
    ["vt in value", `<p a=b\u000bc=" onclick=alert(1) ">`],
    ["char-ref scheme", `<form action="&#x6A;avascript:alert(1)"><button>`],
    ["tab in scheme", `<a href="java\tscript:alert(1)">x</a>`],
    ["newline in scheme", `<a href="\u0001 java\nscript:alert(1)">x</a>`],
    ["char-ref refresh", `<meta http-equiv="&#114;efresh" content="0;url=x">`],
    ["formaction", `<button formaction="javascript:alert(1)">`],
    ["template content", `<template><script>1</script></template>`],
  ])("html bypass: %s gives V012", (_n, frame) => {
    const s = sample();
    s.addFrame("frames/a.html", frame);
    expect(codes(s)).toContain("V012");
  });

  it.each([
    ["prefixed script", `<x:script xmlns:x="http://www.w3.org/2000/svg">alert(1)</x:script>`],
    ["script in svg style", `<svg xmlns="http://www.w3.org/2000/svg"><style><script>alert(1)</script></style></svg>`],
    ["entity", `<!DOCTYPE svg [<!ENTITY x "&#60;script ...&#62;">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>`],
    ["doctype", `<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg"/>`],
  ])("svg bypass: %s gives V012", (_n, frame) => {
    const s = sample();
    s.addFrame("frames/a.svg", frame);
    expect(codes(s)).toContain("V012");
  });

  it.each([
    ["UTF-16 LE BOM", Buffer.from("﻿<p>x</p>", "utf16le")],
    ["UTF-16 BE BOM", Buffer.from([0xfe, 0xff, 0, 0x3c, 0, 0x70])],
    ["NUL byte", Buffer.from("<p>x</p>\0<script>1</script>")],
  ])("frame with %s gives V012", (_n, bytes) => {
    for (const f of ["frames/a.html", "frames/a.svg", "frames/a.md"]) {
      const s = sample();
      s.addFrame(f, bytes);
      expect(codes(s)).toContain("V012");
    }
  });

  it("markup text inside an attribute value is not a tag", () => {
    const s = sample();
    s.addFrame("frames/a.html", `<p title="<script>">x</p>`);
    expect(codes(s)).not.toContain("V012");
  });

  it("still finds tags after quotes and attributes", () => {
    const s = sample();
    s.addFrame("frames/a.html", html(`<p title='a>b' onclick="x">hi</p><script>1</script>`));
    expect(validate(s.art).findings.map((f) => f.message).join("\n")).toMatch(/onclick[\s\S]*<script>/);
  });

  it.each([
    // Raw HTML in markdown is not scanned: the renderer uses markdown-it with html:false, so it never runs.
    ["raw <script>", "<script>alert(1)</script>", null],
    ["raw on* handler", '<p onclick="x">hi</p>', null],
    ["raw remote src", '<img src="https://e.com/x.png">', null],
    ["reference definition, remote", "[a][id]\n\n[id]: https://e.com/x\n", "V013"],
    ["reference definition, outside", "[a][id]\n\n[id]: ../../../../x.png\n", "V014"],
    ["autolink", "see <https://e.com/x>\n", "V013"],
    ["broken link", "[gone](nope.html)\n", "V016"],
    ["link to a file that is not a frame", "[css](../../../shared/base.css)\n", "V016"],
  ])("markdown %s gives %s", (_n, md, code) => {
    const s = sample();
    s.addFrame("frames/a.md", md);
    expect(codes(s)).toEqual(code ? [code] : []);
  });

  it("a link may open a frame of another page of the artifact (#57)", () => {
    const s = sample();
    s.addFrame("frames/a.md", "[cart](../../v2/frames/cart.html)\n");
    expect(codes(s)).toEqual([]);
  });

  it("a src under a file (ENOTDIR) is a missing file, not a crash", () => {
    const s = sample();
    s.addFrame("frames/a.html", html("<p>a</p>"));
    s.edit((p) => p.frames.push({ id: "under", title: "U", src: "frames/a.html/x.html", x: 0, y: 1600, w: 400, h: 300 }));
    let res!: ReturnType<typeof validate>;
    expect(() => (res = validate(s.art))).not.toThrow();
    expect(res.findings.map((f) => f.code)).toContain("V007");
  });

  it("a run that throws leaves no cached path answers behind", () => {
    const s = sample();
    expect(() => validate(join(s.tmp, "does-not-exist"))).toThrow();
    expect(realMemo.map).toBeUndefined();
    expect(realMemo.stats).toBeUndefined();
    expect(realRoots.size).toBe(0);
    // a link swapped after an earlier answer gives a fresh answer
    const out = join(s.tmp, "outside");
    mkdirSync(out);
    const inner = join(s.art, "pages/v1/inner");
    mkdirSync(inner);
    const link = join(s.art, "pages/v1/swap");
    symlinkSync(inner, link, "junction");
    expect(realInside(s.art, link)).toBe(true);
    rmSync(link, { recursive: true });
    symlinkSync(out, link, "junction");
    expect(realInside(s.art, link)).toBe(false);
  });

  it("a directory link out of the root gives V014 and leaks nothing", () => {
    const s = sample();
    const out = join(s.tmp, "outside");
    mkdirSync(out);
    writeFileSync(join(out, "secret.md"), "SECRETCONTENT");
    writeFileSync(join(out, "x.png"), "png");
    writeFileSync(join(out, "bad.css"), "a{background:url(https://e.com/SECRETURL)}");
    symlinkSync(out, join(s.art, "pages/v1/frames/link"), "junction");
    s.edit((p) => p.frames.push({ id: "lnk", title: "L", src: "frames/link/secret.md", x: 0, y: 900, w: 400, h: 300 }));
    s.addFrame("frames/a.html", html('<img src="link/x.png"><link rel="stylesheet" href="link/bad.css">'));
    const { findings } = validate(s.art);
    expect(findings.filter((f) => f.code === "V014").length).toBeGreaterThanOrEqual(3);
    expect(findings.map((f) => f.code)).not.toContain("V013");
    expect(JSON.stringify(findings)).not.toMatch(/SECRET/);
  });

  it("--base with a non-object frames list does not crash", () => {
    const s = sample();
    const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: s.art, stdio: "ignore" });
    g("init", "-q");
    s.w("pages/v1/page.json", '{"id":"v1","frames":5}');
    g("add", ".");
    g("commit", "-q", "-m", "old");
    cpSync(join(VALID, "pages/v1/page.json"), join(s.art, "pages/v1/page.json"));
    expect(() => validate(s.art, { base: "HEAD" })).not.toThrow();
  });

  it("rejects a --base that looks like an option", () => {
    expect(() => validate(VALID, { base: "--output=x" })).toThrow(/git revision/);
    const r = spawnSync(process.execPath, [CLI, "validate", VALID, "--base=--output=x"], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/git revision/);
  });

  it("does not read a css asset over 10 MB, caps manifests, strips a BOM", () => {
    const s = sample();
    s.w("pages/v1/shared/big.css", `a{background:url(https://e.com/x)}` + " ".repeat(10 * 1024 * 1024));
    s.addFrame("frames/a.html", html('<link rel="stylesheet" href="../shared/big.css">'));
    expect(codes(s)).toEqual(["V017"]);

    const t = sample();
    t.w("pages/v1/page.json", " ".repeat(1024 * 1024 + 1));
    expect(validate(t.art).findings[0]).toMatchObject({ code: "V001", message: expect.stringContaining("1 MB") });

    const u = sample();
    u.w("artifact.json", "﻿" + readFileSync(join(u.art, "artifact.json"), "utf8"));
    expect(validate(u.art).findings).toEqual([]);
  });
});
