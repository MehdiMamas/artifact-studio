import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv } from "../src/core/child-env.ts";

describe("childEnv", () => {
  const env = {
    PATH: "/bin", HOME: "/h", LANG: "C", LC_ALL: "C", TZ: "UTC", STUDIO_ENGINE: "e", GIT_TERMINAL_PROMPT: "0", PLAYWRIGHT_BROWSERS_PATH: "/ms",
    STUDIO_DATA: "/data", NODE_OPTIONS: "--x", RANDOM_API_KEY: "k",
    GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: "pem", GITHUB_APP_CLIENT_SECRET: "s", GITHUB_WEBHOOK_SECRET: "w",
    STUDIO_TOKEN_KEY: "k", STUDIO_TOKEN_KEY_FILE: "/run/secrets/k", GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/p",
  };

  it("passes only what children need, and nothing else", () => {
    expect(childEnv({}, env)).toEqual({ PATH: "/bin", HOME: "/h", LANG: "C", LC_ALL: "C", TZ: "UTC", STUDIO_ENGINE: "e", GIT_TERMINAL_PROMPT: "0", PLAYWRIGHT_BROWSERS_PATH: "/ms" });
  });

  it("drops GIT_TRACE*, GIT_CURL_VERBOSE and injected GIT_CONFIG_* values", () => {
    const e = childEnv({}, { PATH: "/bin", GIT_TRACE_CURL: "/tmp/t", GIT_TRACE: "1", GIT_CURL_VERBOSE: "1", GIT_CONFIG_COUNT: "1", GIT_CONFIG_VALUE_0: "Authorization: x", GIT_SSL_CAINFO: "/ca" });
    expect(e).toEqual({ PATH: "/bin", GIT_SSL_CAINFO: "/ca" });
  });

  it("lets the caller add variables", () => {
    expect(childEnv({ GIT_CONFIG_NOSYSTEM: "1" }, env).GIT_CONFIG_NOSYSTEM).toBe("1");
  });

  it("a real child process does not see the server's other variables", () => {
    process.env.SOME_UNLISTED_SECRET = "must-not-leak";
    try {
      const out = execFileSync(process.execPath, ["-e", "console.log(process.env.SOME_UNLISTED_SECRET ?? 'none')"], { env: childEnv(), encoding: "utf8" });
      expect(out.trim()).toBe("none");
    } finally {
      delete process.env.SOME_UNLISTED_SECRET;
    }
  });

  it("every place in src that starts a process passes childEnv", () => {
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith(".ts") ? [join(d, e.name)] : []));
    const starts = /from "node:child_process"|chromium\.launch\(/;
    const bad = files("src").filter((f) => {
      const t = readFileSync(f, "utf8").replace(/^\s*(\/\/|\*).*$/gm, "");
      return f !== join("src", "core", "child-env.ts") && starts.test(t) && !/\bchildEnv\b/.test(t);
    });
    expect(bad).toEqual([]);
  });
});
