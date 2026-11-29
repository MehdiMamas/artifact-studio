// Bare, blob-less mirrors of GitHub repositories. git runs with an argument list (never a shell); the token goes in an HTTP header, not in the URL.
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
/** GitHub names: letters, digits, dot, dash, underscore; never starts with a dash. */
export const NAME = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/;

/** git arguments that send the installation token with every request. */
export const auth = (token: string) => ["-c", `http.extraheader=Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`];

/** Hides every authorization value in text that came from a git failure (execFile puts the whole command line in the message). */
export const redact = (t: string) => t.replace(/(extraheader=)Authorization:\s*Basic\s+[^\s"']+/gi, "$1***").replace(/(Authorization:\s*Basic\s+)[A-Za-z0-9+/=_-]+/gi, "$1***").replace(/(extraheader=)[^\s"']*/gi, "$1***");

/** Clones the repository on first use, otherwise fetches every branch into it. */
export async function sync(o: { gitBase: string; owner: string; name: string; dir: string; token: string }): Promise<void> {
  if (!NAME.test(o.owner) || !NAME.test(o.name)) throw new Error("bad repository name");
  const url = `${o.gitBase}/${o.owner}/${o.name}.git`;
  if (existsSync(o.dir)) {
    try {
      await run("git", [...auth(o.token), "-C", o.dir, "fetch", "--prune", "--quiet", url, "+refs/heads/*:refs/heads/*"], { env: ENV, timeout: 600_000 });
    } catch (e) {
      throw new Error(`git fetch failed: ${redact((e as Error).message)}`);
    }
    return;
  }
  mkdirSync(dirname(o.dir), { recursive: true });
  try {
    await run("git", [...auth(o.token), "clone", "--bare", "--filter=blob:none", "--quiet", url, o.dir], { env: ENV, timeout: 600_000 });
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
