import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { childEnv } from "../src/core/child-env.ts";

describe("childEnv", () => {
  const env = {
    PATH: "/bin", HOME: "/h", STUDIO_ENGINE: "e", STUDIO_DATA: "/data", GIT_TERMINAL_PROMPT: "0",
    GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: "pem", GITHUB_APP_CLIENT_SECRET: "s", GITHUB_WEBHOOK_SECRET: "w",
    STUDIO_TOKEN_KEY: "k", STUDIO_TOKEN_KEY_FILE: "/run/secrets/k", GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/p",
  };

  it("drops every secret variable and keeps the rest", () => {
    expect(childEnv({}, env)).toEqual({ PATH: "/bin", HOME: "/h", STUDIO_ENGINE: "e", STUDIO_DATA: "/data", GIT_TERMINAL_PROMPT: "0" });
  });

  it("lets the caller add variables", () => {
    expect(childEnv({ GIT_CONFIG_NOSYSTEM: "1" }, env).GIT_CONFIG_NOSYSTEM).toBe("1");
  });

  it("a real child process does not see the server's secrets", () => {
    process.env.STUDIO_TOKEN_KEY = "must-not-leak";
    process.env.GITHUB_APP_CLIENT_SECRET = "must-not-leak";
    try {
      const out = execFileSync(process.execPath, ["-e", "console.log(JSON.stringify(Object.keys(process.env).filter((k) => /TOKEN|GITHUB|SECRET/.test(k))))"], { env: childEnv(), encoding: "utf8" });
      expect(JSON.parse(out)).toEqual([]);
    } finally {
      delete process.env.STUDIO_TOKEN_KEY;
      delete process.env.GITHUB_APP_CLIENT_SECRET;
    }
  });
});
