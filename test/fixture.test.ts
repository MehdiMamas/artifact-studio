import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { TEMPLATES, writeFixture } from "../src/core/fixture/generate.ts";
import { validate } from "../src/core/format/validate.ts";
import { buildFixtureRepo, ROOT } from "./fixtures/build-repo.ts";

const CLI = resolve(import.meta.dirname, "../src/cli/index.ts");
const tmps: string[] = [];
afterAll(() => tmps.forEach((t) => rmSync(t, { recursive: true, force: true })));
const tmp = () => {
  const t = mkdtempSync(join(tmpdir(), "studio-fx-"));
  tmps.push(t);
  return t;
};
const digest = (dir: string) => {
  const h = createHash("sha256");
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort())
    h.update(f.slice(dir.length)).update(readFileSync(f));
  return h.digest("hex");
};

describe("studio fixture --frames N", () => {
  it("has 12 templates, three of each kind", () => {
    expect(TEMPLATES.length).toBe(12);
    for (const k of ["text-heavy", "image-heavy", "table", "diagram"]) expect(TEMPLATES.filter((t) => t.kind === k).length).toBe(3);
  });

  it.each([1, 12, 100])("writes a valid artifact of %i frames", (n) => {
    const d = tmp();
    writeFixture(d, n);
    expect(validate(d)).toEqual({ findings: [], artifacts: 1 });
    expect(JSON.parse(readFileSync(join(d, "pages/p1/page.json"), "utf8")).frames.length).toBe(n);
  });

  it("writes the same bytes every time", () => {
    const a = tmp(), b = tmp();
    writeFixture(a, 30);
    writeFixture(b, 30);
    expect(digest(a)).toBe(digest(b));
  });

  // shortcut: Windows file calls swing 0.8-2.4 s here (antivirus), so the target is asserted on Linux CI only; measure Windows in M7.
  it.skipIf(process.platform === "win32")("validates 1,000 generated frames in under 1 s", () => {
    const d = tmp();
    writeFixture(d, 1000);
    validate(d); // warm the OS file cache: the target is the validator, not a cold disk
    expect(validate(d).findings).toEqual([]);
    // best of 3: one slow run on a busy shared CI runner is noise, not the validator
    const ms = Math.min(...[0, 1, 2].map(() => { const t = performance.now(); validate(d); return performance.now() - t; }));
    expect(ms).toBeLessThan(1000 * Number(process.env.STUDIO_PERF_SLACK ?? 1));
  });

  it("CLI writes the artifact, then refuses a non-empty folder and a bad N", () => {
    const out = join(tmp(), "out");
    const run = (...a: string[]) => spawnSync(process.execPath, [CLI, "fixture", ...a], { encoding: "utf8" });
    expect(run("--frames", "5", out).status).toBe(0);
    expect(spawnSync(process.execPath, [CLI, "validate", out], { encoding: "utf8" }).status).toBe(0);
    expect(run("--frames", "5", out).status).toBe(2);
    expect(run("--frames", "0", join(tmp(), "x")).status).toBe(2);
    expect(run(join(tmp(), "y")).status).toBe(2);
  });
});

describe("fixture repository c1-c10", () => {
  const dir = join(tmp(), "repo");
  const shas = buildFixtureRepo(dir);
  const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();

  it("gives the same commit SHAs when built twice", () => {
    expect(buildFixtureRepo(join(tmp(), "repo"))).toEqual(shas);
  });

  // Pinned so a change on another OS (line endings, config leaking in) fails here, not in a later milestone.
  it("matches the pinned c10 SHA", () => {
    expect(shas.c10).toBe("b6dd8e999caaecd1591b46eb2c237538644936ca");
  });

  it("c10 is a merge of c9 and the feature branch", () => {
    expect(git("rev-parse", "c10^1", "c10^2").split("\n")).toEqual([shas.c9, shas.b1]);
  });

  // Validator findings per commit, as the Diffing frame's table expects (V018 on c8, V012 from c9 on).
  it.each([
    ["c1", "", []],
    ["c2", "c1", []],
    ["c3", "c2", []],
    ["c4", "c3", []],
    ["c5", "c4", []],
    ["c6", "c5", []],
    ["c7", "c6", []],
    ["c8", "c7", ["V018"]],
    ["c9", "c8", ["V012"]],
    ["c10", "c9", ["V012"]],
  ])("%s validates with the expected findings", (tag, base, codes) => {
    git("checkout", "-q", tag);
    const { findings } = validate(join(dir, ROOT), { base: base || undefined });
    expect(findings.map((f) => f.code)).toEqual(codes);
  });
});
