// A hosted server on a fake GitHub, for the browser checks (scripts/e10.ts) and for uicheck. Real HTTP on 127.0.0.1, real clone from a local bare repo.
// alice (codeA) has the App on alice/art; bob (codeB) has no installation; carol (codeC) has an installation with no repository.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServerApp } from "../src/server/github/app.ts";

const slash = (p: string) => p.replaceAll("\\", "/");
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", a, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

export async function startHosted() {
  const tmp = mkdtempSync(join(tmpdir(), "studio-hosted-"));
  mkdirSync(join(tmp, "remote/alice"), { recursive: true });
  const work = join(tmp, "work");
  mkdirSync(work);
  git(work, "init", "-b", "main");
  writeFileSync(join(work, "README.md"), "hosted");
  cpSync("test/fixtures/valid", work, { recursive: true });
  git(work, "add", ".");
  git(work, "commit", "-m", "one");
  git(tmp, "clone", "--bare", slash(work), slash(join(tmp, "remote/alice/art.git")));

  const repo = { id: 100, full_name: "alice/art", name: "art", owner: { login: "alice" }, private: true, default_branch: "main" };
  const people: Record<string, object> = { tokA: { id: 1, login: "alice", name: "Alice" }, tokB: { id: 2, login: "bob", name: "Bob" }, tokC: { id: 3, login: "carol", name: "Carol" } };
  const fakeFetch: typeof fetch = async (input, init) => {
    const u = new URL(String(input));
    const tok = /^Bearer (.+)$/.exec(String((init?.headers as Record<string, string> | undefined)?.authorization ?? ""))?.[1] ?? "";
    if (u.pathname === "/login/oauth/access_token") return reply({ access_token: { codeA: "tokA", codeB: "tokB", codeC: "tokC" }[JSON.parse(String(init?.body)).code as string], refresh_token: "r", expires_in: 28800 });
    if (u.pathname === "/user") return people[tok] ? reply({ ...people[tok], avatar_url: null }) : reply({}, 401);
    if (u.pathname === "/user/installations") return reply({ installations: tok === "tokA" ? [{ id: 7, account: { login: "alice", type: "User" } }] : tok === "tokC" ? [{ id: 8, account: { login: "carol", type: "User" } }] : [] });
    if (u.pathname === "/user/installations/7/repositories") return reply({ repositories: [repo] });
    if (u.pathname === "/user/installations/8/repositories") return reply({ repositories: [] });
    if (u.pathname === "/repos/alice/art") return tok === "tokA" ? reply(repo) : reply({ message: "Not Found" }, 404);
    if (u.pathname === "/app/installations/7/access_tokens") return reply({ token: "inst", expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
    return reply({}, 404);
  };
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const srv = await buildServerApp({
    data: join(tmp, "data"),
    webDir: join(import.meta.dirname, "../dist/web"),
    cfg: { appId: "1", clientId: "c", clientSecret: "s", webhookSecret: "w", privateKey, tokenKey: Buffer.alloc(32, 7), publicUrl: "https://studio.test", apiBase: "https://api.test", webBase: "https://gh.test", gitBase: slash(join(tmp, "remote")), webhooks: true },
    fetch: fakeFetch,
    background: true,
  });
  await srv.app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(srv.app.server.address() as { port: number }).port}`;
  const H = { host: "studio.test" };

  /** The session cookie for a fake GitHub account, as the callback sets it. */
  async function signIn(code: "codeA" | "codeB" | "codeC") {
    const start = await fetch(`${base}/auth/github/start`, { headers: H, redirect: "manual" });
    const state = /studio_state=([^;]+)/.exec(start.headers.get("set-cookie") ?? "")![1]!;
    const cb = await fetch(`${base}/auth/github/callback?code=${code}&state=${state}`, { headers: { ...H, cookie: `studio_state=${state}` }, redirect: "manual" });
    const value = cb.headers.getSetCookie().find((c) => c.startsWith("__Host-studio="))!.split(";")[0]!.split("=")[1]!;
    return { name: "__Host-studio", value, domain: "127.0.0.1", path: "/", httpOnly: true, secure: true };
  }
  return {
    base,
    db: srv.db,
    signIn,
    async close() {
      await srv.close();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}
