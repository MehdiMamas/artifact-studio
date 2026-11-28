import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { validate } from "../src/core/format/validate.ts";

const VALID = resolve(import.meta.dirname, "fixtures/valid");
const CLI = resolve(import.meta.dirname, "../src/cli/index.ts");
const tmps: string[] = [];
afterAll(() => tmps.forEach((t) => rmSync(t, { recursive: true, force: true })));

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
