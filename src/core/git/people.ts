// Invitations (#85): who can see or change a canvas is who GitHub says can, so people are GitHub collaborators on the canvas repository.
// Runs `gh api` as the signed-in person (the same login Studio already uses to list canvases): no new token, nothing stored by Studio.
// The host needs admin on the repo (GitHub enforces it); a member needs only their own invitation.
import { cloneCanvas, folderFor, listCanvases, SUFFIX, run, whoami } from "./repo.ts";
import type { Run } from "./repo.ts";

export const ROLES = ["viewer", "commenter", "editor"] as const;
export type Role = (typeof ROLES)[number];
/** GitHub's repository permission for each Studio role. */
export const PERMISSION: Record<Role, "pull" | "triage" | "push"> = { viewer: "pull", commenter: "triage", editor: "push" };
/** What GitHub calls the role in collaborator and invitation listings. */
const FROM_GITHUB: Record<string, Role | "admin"> = { read: "viewer", pull: "viewer", triage: "commenter", write: "editor", push: "editor", maintain: "admin", admin: "admin" };
export const roleOf = (githubName: string): Role | "admin" => FROM_GITHUB[githubName] ?? "viewer";
/** True when this GitHub permission may write comments (triage and up); a viewer may only read. */
export const canComment = (p: { pull?: boolean; triage?: boolean; push?: boolean; maintain?: boolean; admin?: boolean } | undefined) => !!(p && (p.triage || p.push || p.maintain || p.admin));

export const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*-canvas$/;

export interface Person {
  login: string;
  role: Role | "admin";
  /** An invitation not yet accepted. */
  pending: boolean;
  /** The invitation id, for cancelling it. */
  invitation?: number;
}
export interface Invitation {
  id: number;
  repo: string;
  inviter: string;
  role: Role | "admin";
}

const lines = <T>(out: string) => out.split("\n").filter(Boolean).map((l) => JSON.parse(l) as T);
const checkRepo = (repo: string) => {
  if (!REPO.test(repo)) throw new Error(`${repo} is not a canvas repository (owner/<name>-canvas).`);
};
const checkLogin = (login: string) => {
  if (!LOGIN.test(login)) throw new Error(`${login} is not a GitHub login.`);
};

/** Collaborators and pending invitations of a canvas repository. Needs write or admin on it, as GitHub decides. */
export async function people(repo: string, r: Run = run): Promise<Person[]> {
  checkRepo(repo);
  const c = lines<{ login: string; role_name: string }>(await r("gh", ["api", `repos/${repo}/collaborators`, "--paginate", "--jq", ".[] | {login, role_name}"]));
  const inv = lines<{ id: number; login: string; permissions: string }>(await r("gh", ["api", `repos/${repo}/invitations`, "--paginate", "--jq", ".[] | {id, login: .invitee.login, permissions}"]).catch(() => ""));
  return [...c.map((x): Person => ({ login: x.login, role: roleOf(x.role_name), pending: false })), ...inv.map((x): Person => ({ login: x.login, role: roleOf(x.permissions), pending: true, invitation: x.id }))];
}

/**
 * Invites a login (or changes the role of an existing collaborator). GitHub only has read-only and triage roles on organisation repositories;
 * on a personal repository every collaborator can write, so a viewer or commenter there is refused instead of silently becoming an editor.
 */
export async function invite(repo: string, login: string, role: Role, r: Run = run): Promise<{ state: "invited" | "updated" }> {
  checkRepo(repo);
  checkLogin(login);
  if (!ROLES.includes(role)) throw new Error(`role is one of ${ROLES.join(", ")}.`);
  const type = (await r("gh", ["api", `repos/${repo}`, "--jq", ".owner.type"])).trim();
  if (type !== "Organization" && role !== "editor") throw new Error(`${repo} is a personal repository, where GitHub gives every collaborator write access. Move it to an organisation to invite a ${role}, or invite this person as editor.`);
  const out = await r("gh", ["api", "-X", "PUT", `repos/${repo}/collaborators/${login}`, "-f", `permission=${PERMISSION[role]}`]);
  return { state: out.trim() ? "invited" : "updated" };
}

/** Removes a collaborator, or cancels their pending invitation. */
export async function remove(repo: string, login: string, r: Run = run): Promise<void> {
  checkRepo(repo);
  checkLogin(login);
  const mine = (await people(repo, r)).filter((p) => p.login.toLowerCase() === login.toLowerCase());
  if (!mine.length) throw new Error(`${login} is not a collaborator on ${repo}.`);
  for (const p of mine) await r("gh", ["api", "-X", "DELETE", p.pending ? `repos/${repo}/invitations/${p.invitation}` : `repos/${repo}/collaborators/${login}`]);
}

/** Canvas invitations waiting for the signed-in person. */
export async function pending(r: Run = run): Promise<Invitation[]> {
  const all = lines<{ id: number; repo: string; inviter: string; permissions: string }>(await r("gh", ["api", "user/repository_invitations", "--paginate", "--jq", ".[] | {id, repo: .repository.full_name, inviter: .inviter.login, permissions}"]));
  return all.filter((x) => x.repo.endsWith(SUFFIX) && REPO.test(x.repo)).map((x) => ({ id: x.id, repo: x.repo, inviter: x.inviter, role: roleOf(x.permissions) }));
}

/** Accepts the waiting invitation to this repository. Returns false when there is none (already accepted, or never sent). */
export async function accept(repo: string, r: Run = run): Promise<boolean> {
  checkRepo(repo);
  const inv = (await pending(r)).find((x) => x.repo.toLowerCase() === repo.toLowerCase());
  if (!inv) return false;
  await r("gh", ["api", "-X", "PATCH", `user/repository_invitations/${inv.id}`]);
  return true;
}

/** Accepts the invitation (when one waits) and clones the canvas into the hub. Returns the folder. */
export async function join(hub: string, repo: string, r: Run = run): Promise<string> {
  await accept(repo, r);
  const me = await whoami(r);
  const all = await listCanvases(me, r);
  const x = all.find((y) => y.repo.toLowerCase() === repo.toLowerCase());
  if (!x) throw new Error(`${repo} is not in your canvas list yet: it needs the topic studio-canvas and an accepted invitation.`);
  const folder = folderFor(x, all, me);
  await cloneCanvas(hub, x.repo, folder, r);
  return folder;
}
