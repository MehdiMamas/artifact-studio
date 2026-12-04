// #85: invite, list, remove and accept against a fake gh (nothing reaches GitHub), and the role to permission mapping.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { accept, canComment, invite, join as joinCanvas, joinFolder, PERMISSION, pending, people, remove, roleOf } from "../src/core/git/people.ts";
import type { Run } from "../src/core/git/repo.ts";
import { registerCanvases } from "../src/server/canvases.ts";

const REPO = "acme/shop-canvas";
const jl = (...x: object[]) => x.map((o) => JSON.stringify(o)).join("\n");

/** A gh that answers from `answers` (keyed by the args joined with a space) and records every call. */
function fake(answers: Record<string, string>, ownerType = "Organization") {
  const calls: string[] = [];
  const r: Run = async (_cmd, args) => {
    const k = args.join(" ");
    calls.push(k);
    if (k === `api repos/${REPO} --jq .owner.type`) return ownerType;
    for (const [pat, out] of Object.entries(answers)) if (k.startsWith(pat)) return out.startsWith("!") ? Promise.reject(new Error(out.slice(1))) : out;
    return "";
  };
  return { r, calls };
}

describe("roles", () => {
  it("maps viewer, commenter and editor to GitHub read, triage and write", () => {
    expect(PERMISSION).toEqual({ viewer: "pull", commenter: "triage", editor: "push" });
    expect([roleOf("read"), roleOf("triage"), roleOf("write"), roleOf("admin"), roleOf("maintain")]).toEqual(["viewer", "commenter", "editor", "admin", "admin"]);
  });
  it("lets triage and up comment, and a reader not", () => {
    expect(canComment({ pull: true })).toBe(false);
    expect(canComment({ pull: true, triage: true })).toBe(true);
    expect(canComment({ pull: true, push: true })).toBe(true);
    expect(canComment(undefined)).toBe(false);
  });
});

describe("host side", () => {
  it("lists collaborators and pending invitations", async () => {
    const { r } = fake({
      [`api repos/${REPO}/collaborators`]: jl({ login: "me", role_name: "admin" }, { login: "bob", role_name: "triage" }),
      [`api repos/${REPO}/invitations`]: jl({ id: 9, login: "carol", permissions: "read" }),
    });
    expect(await people(REPO, r)).toEqual({
      people: [
        { login: "me", role: "admin", pending: false },
        { login: "bob", role: "commenter", pending: false },
        { login: "carol", role: "viewer", pending: true, invitation: 9 },
      ],
      defaultRole: "commenter",
    });
  });
  it("says so when the pending invitations cannot be listed, instead of showing an incomplete list silently", async () => {
    const { r } = fake({ [`api repos/${REPO}/collaborators`]: jl({ login: "me", role_name: "admin" }), [`api repos/${REPO}/invitations`]: "!gh: Must have admin rights (HTTP 403)" });
    const got = await people(REPO, r);
    expect(got.people).toHaveLength(1);
    expect(got.invitesNote).toBe("Can't list pending invites (needs admin).");
  });
  it("defaults to commenter on an organisation repository and editor on a personal one", async () => {
    expect((await people(REPO, fake({}, "Organization").r)).defaultRole).toBe("commenter");
    expect((await people("me/shop-canvas", fake({}, "User").r)).defaultRole).toBe("editor");
    expect(await invite(REPO, "bob", undefined, fake({}, "Organization").r)).toMatchObject({ role: "commenter" });
    expect(await invite("me/shop-canvas", "bob", undefined, fake({}, "User").r)).toMatchObject({ role: "editor" });
  });
  it("refuses to lower a role by re-inviting unless forced", async () => {
    const { r, calls } = fake({ [`api repos/${REPO}/collaborators`]: jl({ login: "bob", role_name: "write" }) });
    await expect(invite(REPO, "bob", "viewer", r)).rejects.toThrow(/already editor.*would lower it/);
    expect(calls.some((c) => c.includes("PUT"))).toBe(false);
    expect(await invite(REPO, "bob", "viewer", r, true)).toEqual({ state: "updated", role: "viewer" });
    expect(await invite(REPO, "bob", "editor", r)).toEqual({ state: "updated", role: "editor" });
  });
  it("invites with the role's permission", async () => {
    const { r, calls } = fake({ [`api -X PUT repos/${REPO}/collaborators/bob`]: '{"id":9}' });
    expect(await invite(REPO, "bob", "commenter", r)).toEqual({ state: "invited", role: "commenter" });
    expect(calls).toContain(`api -X PUT repos/${REPO}/collaborators/bob -f permission=triage`);
  });
  it("reports a changed role when the person is already a collaborator (GitHub answers 204, no body)", async () => {
    const { r } = fake({});
    expect(await invite(REPO, "bob", "viewer", r)).toEqual({ state: "updated", role: "viewer" });
  });
  it("refuses a viewer or commenter on a personal repository instead of silently giving write access", async () => {
    const { r, calls } = fake({}, "User");
    await expect(invite("me/shop-canvas", "bob", "viewer", r)).rejects.toThrow(/personal repository/);
    expect(calls.some((c) => c.includes("PUT"))).toBe(false);
    expect((await invite("me/shop-canvas", "bob", "editor", r)).state).toBe("updated");
  });
  it("refuses a bad login or a repository that is not a canvas, before any call", async () => {
    const { r, calls } = fake({});
    await expect(invite(REPO, "-x", "editor", r)).rejects.toThrow(/not a GitHub login/);
    await expect(invite(REPO, "a/b", "editor", r)).rejects.toThrow(/not a GitHub login/);
    await expect(invite("acme/other", "bob", "editor", r)).rejects.toThrow(/not a canvas repository/);
    expect(calls).toEqual([]);
  });
  it("removes a collaborator and cancels a pending invitation", async () => {
    const { r, calls } = fake({
      [`api repos/${REPO}/collaborators`]: jl({ login: "bob", role_name: "write" }),
      [`api repos/${REPO}/invitations`]: jl({ id: 9, login: "carol", permissions: "read" }),
    });
    await remove(REPO, "bob", r);
    await remove(REPO, "carol", r);
    expect(calls).toContain(`api -X DELETE repos/${REPO}/collaborators/bob`);
    expect(calls).toContain(`api -X DELETE repos/${REPO}/invitations/9`);
    await expect(remove(REPO, "dave", r)).rejects.toThrow(/not a collaborator/);
  });
});

describe("member side", () => {
  const waiting = jl({ id: 5, repo: REPO, inviter: "me", permissions: "triage" }, { id: 6, repo: "acme/website", inviter: "me", permissions: "write" });
  it("lists only canvas invitations", async () => {
    const { r } = fake({ "api user/repository_invitations": waiting });
    expect(await pending(r)).toEqual([{ id: 5, repo: REPO, inviter: "me", role: "commenter" }]);
  });
  it("accepts the invitation, and says so when none waits", async () => {
    const { r, calls } = fake({ "api user/repository_invitations": waiting });
    expect(await accept(REPO, r)).toBe(true);
    expect(calls).toContain("api -X PATCH user/repository_invitations/5");
    expect(await accept("acme/other-canvas", r)).toBe(false);
  });
});

describe("join checks the folder before accepting", () => {
  const tmp = mkdtempSync(join(tmpdir(), "studio-join-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const answers = { "api user --jq .login": "me", "repo list": "[]", "api user/repos?": "", "api user/repository_invitations": jl({ id: 5, repo: REPO, inviter: "x", permissions: "triage" }) };
  it("names the folder and refuses one that exists", () => {
    expect(joinFolder(tmp, REPO, [], "me")).toBe("shop");
    mkdirSync(join(tmp, "shop"));
    expect(() => joinFolder(tmp, REPO, [], "me")).toThrow(/already exists/);
  });
  it("never sends the PATCH when the folder is taken", async () => {
    const { r, calls } = fake(answers);
    await expect(joinCanvas(tmp, REPO, r)).rejects.toThrow(/already exists/);
    expect(calls.some((c) => c.includes("PATCH"))).toBe(false);
  });
});

describe("viewer routes", () => {
  const tmp = mkdtempSync(join(tmpdir(), "studio-people-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  it("registers the people and invitation routes on the local server", async () => {
    const Fastify = (await import("fastify")).default;
    const app = Fastify();
    const { r, calls } = fake({
      "api user --jq .login": "me",
      [`api repos/${REPO}/collaborators`]: jl({ login: "bob", role_name: "triage" }),
      "api user/repository_invitations": jl({ id: 5, repo: REPO, inviter: "me", permissions: "triage" }),
    });
    const ctx = { app, db: undefined, dir: tmp, params: () => ({}), str: () => ({}) } as never;
    registerCanvases(ctx, r, false, tmp);
    const ok = await app.inject({ method: "GET", url: `/api/people?repo=${REPO}` });
    expect([ok.statusCode, ok.json().people[0].role, ok.json().defaultRole]).toEqual([200, "commenter", "commenter"]);
    expect((await app.inject({ method: "GET", url: "/api/people?repo=acme/other" })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/people", payload: { repo: REPO, login: "bob", role: "owner" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/invitations" })).json().invitations).toHaveLength(1);
    expect(calls.some((c) => c.includes("PUT"))).toBe(false);
    await app.close();
  });
  it("maps GitHub's 403 to needs-admin on invite and remove only, and 422 to a clear message", async () => {
    const Fastify = (await import("fastify")).default;
    const app = Fastify();
    const { r } = fake({
      [`api repos/${REPO}/collaborators`]: jl({ login: "bob", role_name: "triage" }),
      [`api -X PUT repos/${REPO}/collaborators/zed`]: "!gh: Validation Failed (HTTP 422)",
      [`api -X PUT repos/${REPO}/collaborators/amy`]: "!gh: Must have admin rights to Repository. (HTTP 403)",
      "api user/repository_invitations": "!gh: Forbidden (HTTP 403)",
    });
    registerCanvases({ app, db: undefined, dir: tmp, params: () => ({}), str: () => ({}) } as never, r, false, tmp);
    const put = (login: string) => app.inject({ method: "POST", url: "/api/people", payload: { repo: REPO, login, role: "editor" } });
    const admin = await put("amy");
    expect([admin.statusCode, admin.json().error.message]).toEqual([403, "GitHub says you need admin rights on this repository."]);
    const taken = await put("zed");
    expect([taken.statusCode, taken.json().error.message]).toEqual([400, expect.stringMatching(/owner, or already has a pending invitation/)]);
    const list = await app.inject({ method: "GET", url: "/api/invitations" });
    expect([list.statusCode, list.json().error.message]).toEqual([403, "GitHub refused this request."]);
    const lower = await app.inject({ method: "POST", url: "/api/people", payload: { repo: REPO, login: "bob", role: "viewer" } });
    expect(lower.statusCode).toBe(409);
    await app.close();
  });
});
