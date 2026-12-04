import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkout } from "../src/core/compare/git.ts";

// Two requests (e.g. the version picker and the History tab) checking out the same tree at once used to share one temp folder and fail.
it("checks out the same tree from parallel calls", async () => {
  const repo = mkdtempSync(join(tmpdir(), "studio-race-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-q");
  for (let i = 0; i < 200; i++) writeFileSync(join(repo, `f${i}.html`), `<p>${i}</p>`);
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
  const tree = git("rev-parse", "HEAD^{tree}");
  const dir = join(repo, ".co");
  const outs = await Promise.all(Array.from({ length: 6 }, () => checkout(repo, tree, dir)));
  expect(new Set(outs).size).toBe(1);
  expect(readFileSync(join(outs[0]!, "f199.html"), "utf8")).toBe("<p>199</p>");
  expect(existsSync(join(outs[0]!, "f0.html"))).toBe(true);
});
