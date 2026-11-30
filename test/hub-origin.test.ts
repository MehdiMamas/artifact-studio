// #59 PR1: `studio serve` (requireOrigin) hides a canvas folder that has its own git repository but no GitHub origin; an old one-repo hub is untouched.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/server/app.ts";

const tmp = realpathTmp();
function realpathTmp() {
  return mkdtempSync(join(tmpdir(), "studio-hub-origin-"));
}
const host = { host: "127.0.0.1:7420" };
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, env });

const hub = join(tmp, "hub");
let srv: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  mkdirSync(hub);
  for (const n of ["linked", "orphan"]) {
    cpSync("test/fixtures/valid", join(hub, n), { recursive: true });
    if (n === "orphan") writeFileSync(join(hub, n, "artifact.json"), readFileSync(join(hub, n, "artifact.json"), "utf8").replace("shop-blueprint", "orphan-blueprint"));
    git(join(hub, n), "init", "-b", "main");
    git(join(hub, n), "add", "-A");
    git(join(hub, n), "commit", "-m", `${n} v1`);
  }
  git(join(hub, "linked"), "remote", "add", "origin", "https://github.com/me/linked-canvas.git");
  srv = await buildApp({ dir: hub, data: join(tmp, "data"), log: () => {}, requireOrigin: true });
});
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("requireOrigin", () => {
  it("says it is a hub, and plans only the folder that has an origin", async () => {
    const local = (await srv.app.inject({ method: "GET", url: "/api/local", headers: host })).json<{ hub?: boolean; owner: string; repo: string }>();
    expect(local.hub).toBe(true);
    const { owner, repo } = local as unknown as { owner: string; repo: string };
    const res = await srv.app.inject({ method: "GET", url: `/api/repos/${owner}/${repo}/artifacts`, headers: host });
    expect(res.statusCode).toBe(200);
    const ids = res.json<{ artifacts: { id: string; folder?: string }[] }>().artifacts.map((x) => JSON.stringify(x));
    expect(ids.join()).toContain("shop-blueprint");
    expect(ids.join()).not.toContain("orphan");
  });
});
