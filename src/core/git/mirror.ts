// Bare, blob-less mirrors of GitHub repositories. git runs with an argument list (never a shell); the token goes in an HTTP header, not in the URL.
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "../child-env.ts";

const run = promisify(execFile);
/** GitHub names: letters, digits, dot, dash, underscore; never starts with a dash. */
export const NAME = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/;

// The header goes in git's environment, not its argument list, so the token does not show in the process list (git 2.31+).
export const authEnv = (token: string) =>
  childEnv({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraheader", GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` });

/** Hides credentials in text that is logged or sent back: Authorization headers (Basic, Bearer, token), git's extraheader, GitHub tokens (ghp_, gho_, ghu_, ghs_, ghr_, github_pat_) and the session cookie's value. */
const SECRETS: [RegExp, string][] = [
  [/(extraheader=)Authorization:\s*Basic\s+[^\s"']+/gi, "$1***"],
  [/(Authorization:\s*)(Basic|Bearer|token)\s+[A-Za-z0-9+/=_.~-]+/gi, "$1$2 ***"],
  // Only a token-shaped value (token=..., or 20+ characters with a digit), so prose like "invalid token signature" stays readable.
  [/(token=)[^\s"'&]{8,}/gi, "$1***"],
  [/\b(Bearer|token)\s+(?=[A-Za-z0-9_.~+/=-]*\d)[A-Za-z0-9_.~+/=-]{20,}/gi, "$1 ***"],
  [/(extraheader=)[^\s"']*/gi, "$1***"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "***"],
  [/(__Host-studio=)[^;\s"']+/g, "$1***"],
];
export const redact = (t: string) => SECRETS.reduce((s, [re, to]) => s.replace(re, to), t);

/** Clones the repository on first use, otherwise fetches every branch and tag into it. */
export async function sync(o: { gitBase: string; owner: string; name: string; dir: string; token: string }): Promise<void> {
  if (!NAME.test(o.owner) || !NAME.test(o.name)) throw new Error("bad repository name");
  const url = `${o.gitBase}/${o.owner}/${o.name}.git`;
  if (existsSync(o.dir)) {
    try {
      await run("git", ["-C", o.dir, "fetch", "--prune", "--quiet", url, "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"], { env: authEnv(o.token), timeout: 600_000 });
    } catch (e) {
      throw new Error(`git fetch failed: ${redact((e as Error).message)}`);
    }
    return;
  }
  mkdirSync(dirname(o.dir), { recursive: true });
  try {
    await run("git", ["clone", "--bare", "--filter=blob:none", "--quiet", url, o.dir], { env: authEnv(o.token), timeout: 600_000 });
  } catch (e) {
    removeMirror(o.dir); // a half clone must not look like a mirror
    throw new Error(`git clone failed: ${redact((e as Error).message)}`);
  }
}

/** Deletes a mirror. Git writes its pack files read-only, which Windows refuses to delete until they are made writable. */
export function removeMirror(dir: string): void {
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) if (f.isFile()) chmodSync(join(f.parentPath, f.name), 0o666);
  rmSync(dir, { recursive: true, force: true });
}
