import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { gitRoot } from "../src/core/compare/git.ts";

// macOS puts tmpdir() behind a link (/var is /private/var); this makes the same shape on every system.
const real = realpathSync(mkdtempSync(join(tmpdir(), "studio-gitroot-")));
const repo = join(real, "repo");
const link = join(real, "link");
mkdirSync(join(repo, "hub", "canvas"), { recursive: true });
execFileSync("git", ["init", "-q"], { cwd: repo });
symlinkSync(repo, link);
execFileSync("git", ["init", "-q", "--bare", join(real, "bare.git")]);
afterAll(() => rmSync(real, { recursive: true, force: true }));

describe("gitRoot", () => {
  it("spells the top like the path it was given, through a link", async () => {
    expect(await gitRoot(join(link, "hub", "canvas"))).toBe(link);
    expect(await gitRoot(link)).toBe(link);
  });
  it("still finds the top from the real path", async () => {
    expect(await gitRoot(join(repo, "hub"))).toBe(repo);
  });
  it("is undefined outside a work tree", async () => {
    expect(await gitRoot(join(real, "bare.git"))).toBeUndefined();
    expect(await gitRoot(real)).toBeUndefined();
  });
});
