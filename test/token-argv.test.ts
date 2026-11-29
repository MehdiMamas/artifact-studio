// The token travels in git's environment (GIT_CONFIG_VALUE_0), never in its argument list, where `ps` would show it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
vi.mock("node:child_process", () => ({
  execFile: (_cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv }, cb: (e: null, r: { stdout: string; stderr: string }) => void) => {
    calls.push({ args, env: opts.env });
    cb(null, { stdout: "", stderr: "" });
  },
}));

const { sync, authEnv } = await import("../src/core/git/mirror.ts");
const { checkout } = await import("../src/core/compare/git.ts");

const TOKEN = "ghs_SECRETtoken123";
const b64 = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");

describe("the token never reaches git's argv", () => {
  beforeEach(() => void (calls.length = 0));

  const check = () => {
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      for (const a of c.args) {
        expect(a).not.toContain(TOKEN);
        expect(a).not.toContain(b64);
        expect(a.toLowerCase()).not.toContain("extraheader");
      }
    }
  };

  it("sync() clone and fetch", async () => {
    const base = mkdtempSync(join(tmpdir(), "studio-argv-"));
    await sync({ gitBase: "https://example.test", owner: "o", name: "n", dir: join(base, "m.git"), token: TOKEN }); // clone (dir missing)
    await sync({ gitBase: "https://example.test", owner: "o", name: "n", dir: base, token: TOKEN }); // fetch (dir exists)
    expect(calls.map((c) => c.args[0] === "-C" ? c.args[2] : c.args[0])).toEqual(["clone", "fetch"]);
    check();
    for (const c of calls) expect(c.env.GIT_CONFIG_VALUE_0).toContain(b64);
  });

  it("checkout() with the token in extraEnv", async () => {
    const base = mkdtempSync(join(tmpdir(), "studio-argv-"));
    await checkout(base, "a".repeat(40), join(base, "out"), authEnv(TOKEN));
    expect(calls.map((c) => c.args.includes("read-tree") || c.args.includes("checkout-index"))).toEqual([true, true]);
    check();
    for (const c of calls) expect(c.env.GIT_CONFIG_VALUE_0).toContain(b64);
  });
});
