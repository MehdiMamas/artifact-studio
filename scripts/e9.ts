// E9 (issue #29): hosted mode end to end over real HTTP against a fake GitHub: sign in, list installations, add a repo, wait for the
// clone, open its artifact list and snapshot, and see a second account get 404. Headless; exits 1 on the first broken step.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServerApp } from "../src/server/github/app.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-e9-"));
const slash = (p: string) => p.replaceAll("\\", "/");
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", a, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const must = (ok: unknown, what: string) => {
  if (!ok) throw new Error(`FAIL ${what}`);
  console.log(`ok   ${what}`);
};

// the "remote": a bare repo with the valid fixture artifact
mkdirSync(join(tmp, "remote/alice"), { recursive: true });
const work = join(tmp, "work");
mkdirSync(work);
git(work, "init", "-b", "main");
writeFileSync(join(work, "README.md"), "e9");
cpSync("test/fixtures/valid", work, { recursive: true });
git(work, "add", ".");
git(work, "commit", "-m", "one");
git(tmp, "clone", "--bare", slash(work), slash(join(tmp, "remote/alice/art.git")));

// fake GitHub: alice (tokA) has the App installed on alice/art; bob (tokB) has nothing
const repo = { id: 100, full_name: "alice/art", name: "art", owner: { login: "alice" }, private: true, default_branch: "main" };
const people: Record<string, object> = { tokA: { id: 1, login: "alice", name: "Alice" }, tokB: { id: 2, login: "bob", name: "Bob" } };
const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const fakeFetch: typeof fetch = async (input, init) => {
  const u = new URL(String(input));
  const tok = /^Bearer (.+)$/.exec(String((init?.headers as Record<string, string> | undefined)?.authorization ?? ""))?.[1] ?? "";
  if (u.pathname === "/login/oauth/access_token") {
    const code = JSON.parse(String(init?.body)).code as string;
    return reply({ access_token: code === "codeA" ? "tokA" : "tokB", refresh_token: "r", expires_in: 28800 });
  }
  if (u.pathname === "/user") return people[tok] ? reply({ ...people[tok], avatar_url: null }) : reply({}, 401);
  if (u.pathname === "/user/installations") return reply({ installations: tok === "tokA" ? [{ id: 7, account: { login: "alice", type: "User" } }] : [] });
  if (u.pathname === "/user/installations/7/repositories") return reply({ repositories: [repo] });
  if (u.pathname === "/repos/alice/art") return tok === "tokA" ? reply(repo) : reply({ message: "Not Found" }, 404);
  if (u.pathname === "/app/installations/7/access_tokens") return reply({ token: "inst", expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
  return reply({}, 404);
};

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const srv = await buildServerApp({
  data: join(tmp, "data"),
  cfg: { appId: "1", clientId: "c", clientSecret: "s", webhookSecret: "w", privateKey, tokenKey: Buffer.alloc(32, 7), publicUrl: "https://studio.test", apiBase: "https://api.test", webBase: "https://gh.test", gitBase: slash(join(tmp, "remote")), webhooks: true },
  fetch: fakeFetch,
  background: true,
});
await srv.app.listen({ port: 0, host: "127.0.0.1" });
const base = `http://127.0.0.1:${(srv.app.server.address() as { port: number }).port}`;
const H = { host: "studio.test" }; // the server answers only its own public host

async function signIn(code: string) {
  const start = await fetch(`${base}/auth/github/start`, { headers: H, redirect: "manual" });
  const state = /studio_state=([^;]+)/.exec(start.headers.get("set-cookie") ?? "")![1]!;
  const cb = await fetch(`${base}/auth/github/callback?code=${code}&state=${state}`, { headers: { ...H, cookie: `studio_state=${state}` }, redirect: "manual" });
  const cookie = cb.headers.getSetCookie().find((c) => c.startsWith("__Host-studio="))!.split(";")[0]!;
  const me = (await (await fetch(`${base}/api/me`, { headers: { ...H, cookie } })).json()) as { csrf: string; login: string };
  return { cookie, csrf: me.csrf, login: me.login };
}

let failed = false;
try {
  const a = await signIn("codeA");
  const b = await signIn("codeB");
  must(a.login === "alice", "sign in as alice");
  const get = (u: string, who = a) => fetch(`${base}${u}`, { headers: { ...H, cookie: who.cookie } });

  const inst = (await (await get("/api/installations")).json()) as { repos: { fullName: string; added: boolean }[] }[];
  must(inst[0]?.repos[0]?.fullName === "alice/art" && !inst[0].repos[0].added, "installations list alice/art, not yet added");

  const add = await fetch(`${base}/api/repos`, { method: "POST", headers: { ...H, cookie: a.cookie, "x-studio-csrf": a.csrf, "content-type": "application/json" }, body: JSON.stringify({ fullNames: ["alice/art"] }) });
  must(add.status === 201, `add repo (${add.status})`);
  for (const end = Date.now() + 20_000; ; ) {
    const r = ((await (await get("/api/repos")).json()) as { repos: { state: string }[] }).repos[0];
    if (r?.state === "ready") break;
    if (Date.now() > end) throw new Error("FAIL clone did not finish");
    await new Promise((r) => setTimeout(r, 100));
  }
  must(true, "clone finished (state ready)");

  const list = await get("/api/repos/alice/art/artifacts");
  const body = (await list.json()) as { artifacts: { id: string; frameCount: number }[] };
  must(list.status === 200 && body.artifacts.length > 0 && body.artifacts[0]!.frameCount > 0, `artifact list from the clone (${body.artifacts.map((x) => x.id).join(", ")})`);
  const snap = await get(`/api/repos/alice/art/artifacts/${body.artifacts[0]!.id}/snapshot`);
  must(snap.status === 200, `snapshot of ${body.artifacts[0]!.id}`);

  must((await get("/api/repos/alice/art/artifacts", b)).status === 404, "bob gets 404 on alice/art");
  must((await fetch(`${base}/api/repos/alice/art/artifacts`, { headers: H })).status === 401, "no cookie gets 401");
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  failed = true;
}
await srv.close();
rmSync(tmp, { recursive: true, force: true });
console.log(failed ? "E9 FAILED" : "E9 passed");
process.exit(failed ? 1 : 0);
