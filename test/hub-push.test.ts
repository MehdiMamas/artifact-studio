import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = join(import.meta.dirname, "../scripts/hub-push.sh");
let root = "";
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("hub-push.sh", () => {
  it("skips a canvas the hub has no commits for and still pushes the ones after it", () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "hub-push-")));
    const hub = join(root, "hub");
    const remotes = join(root, "remotes");
    const bin = join(root, "bin");
    for (const d of [hub, remotes, bin]) mkdirSync(d);
    // A stand-in gh (every repo exists), and GitHub URLs sent to local bare repos.
    writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "gh"), 0o755);
    const config = join(root, "gitconfig");
    writeFileSync(config, `[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[url "file://${remotes}/"]\n\tinsteadOf = https://github.com/o/\n`);
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: root, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
    const canvas = (id: string) => {
      mkdirSync(join(hub, id));
      writeFileSync(join(hub, id, "artifact.json"), JSON.stringify({ id }));
      git(remotes, "init", "-q", "--bare", `${id}-canvas.git`);
    };

    git(hub, "init", "-q");
    canvas("a");
    canvas("c");
    git(hub, "add", ".");
    git(hub, "commit", "-qm", "canvases");
    // b is its own repository inside the hub folder, so the hub never committed it.
    canvas("b");
    git(join(hub, "b"), "init", "-q");

    const run = spawnSync("bash", [script, hub, "o"], { env, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    for (const id of ["a", "c"]) expect(git(join(remotes, `${id}-canvas.git`), "show", "main:artifact.json")).toBe(JSON.stringify({ id }));
    expect(git(join(remotes, "b-canvas.git"), "branch", "--list")).toBe("");
  });
});
