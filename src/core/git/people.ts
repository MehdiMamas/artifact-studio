// Invitations (#85): who can see or change a canvas is who GitHub says can, so people are GitHub collaborators on the canvas repository.
// Runs `gh api` as the signed-in person (the same login Studio already uses to list canvases): no new token, nothing stored by Studio.
// The host needs admin on the repo (GitHub enforces it); a member needs only their own invitation.
import { existsSync } from "node:fs";
import { join as pathJoin } from "node:path";
import { cloneCanvas, folderFor, folderOk, listCanvases, SUFFIX, run, whoami } from "./repo.ts";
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

const RANK: Record<Role | "admin", number> = { viewer: 0, commenter: 1, editor: 2, admin: 3 };
const ownerType = async (repo: string, r: Run) => (await r("gh", ["api", `repos/${repo}`, "--jq", ".owner.type"])).trim();
/** What a new person gets when no role is named: GitHub only has editor on a personal repository; on an organisation repository the safe default is commenter. */
export const defaultRoleFor = (type: string): Role => (type === "Organization" ? "commenter" : "editor");

export interface PeopleList {
  people: Person[];
  /** The role to preselect when inviting, from who owns the repository. */
  defaultRole: Role;
  /** Set when the pending invitations could not be listed (GitHub wants admin for that), so the list is not silently incomplete. */
  invitesNote?: string;
}

/** Collaborators and pending invitations of a canvas repository. Needs write or admin on it, as GitHub decides. */
export async function people(repo: string, r: Run = run): Promise<PeopleList> {
  checkRepo(repo);
  const c = lines<{ login: string; role_name: string }>(await r("gh", ["api", `repos/${repo}/collaborators`, "--paginate", "--jq", ".[] | {login, role_name}"]));
  let invitesNote: string | undefined;
  const inv = lines<{ id: number; login: string; permissions: string }>(
    await r("gh", ["api", `repos/${repo}/invitations`, "--paginate", "--jq", ".[] | {id, login: .invitee.login, permissions}"]).catch((e: Error) => {
      invitesNote = /HTTP 40[13]|admin|not accessible/i.test(e.message) ? "Can't list pending invites (needs admin)." : "Can't list pending invites right now.";
      return "";
    }),
  );
  const defaultRole = defaultRoleFor(await ownerType(repo, r).catch(() => "User"));
  return { people: [...c.map((x): Person => ({ login: x.login, role: roleOf(x.role_name), pending: false })), ...inv.map((x): Person => ({ login: x.login, role: roleOf(x.permissions), pending: true, invitation: x.id }))], defaultRole, ...(invitesNote ? { invitesNote } : {}) };
}

/**
 * Invites a login (or changes the role of an existing collaborator). GitHub only has read-only and triage roles on organisation repositories;
 * on a personal repository every collaborator can write, so a viewer or commenter there is refused instead of silently becoming an editor.
 * A role lower than the one the person already has is refused unless `force`, so a re-invite never demotes by accident.
 */
export async function invite(repo: string, login: string, role: Role | undefined, r: Run = run, force = false): Promise<{ state: "invited" | "updated"; role: Role }> {
  checkRepo(repo);
  checkLogin(login);
  if (role && !ROLES.includes(role)) throw new Error(`role is one of ${ROLES.join(", ")}.`);
  const type = await ownerType(repo, r);
  const want = role ?? defaultRoleFor(type);
  if (type !== "Organization" && want !== "editor") throw new Error(`${repo} is a personal repository, where GitHub gives every collaborator write access. Move it to an organisation to invite a ${want}, or invite this person as editor.`);
  if (!force) {
    const have = (await people(repo, r)).people.find((p) => p.login.toLowerCase() === login.toLowerCase());
    if (have && RANK[have.role] > RANK[want]) throw new Error(`${login} is already ${have.role} on ${repo}; inviting as ${want} would lower it. Confirm to change it anyway.`);
  }
  const out = await r("gh", ["api", "-X", "PUT", `repos/${repo}/collaborators/${login}`, "-f", `permission=${PERMISSION[want]}`]);
  return { state: out.trim() ? "invited" : "updated", role: want };
}

/** Removes a collaborator, or cancels their pending invitation. */
export async function remove(repo: string, login: string, r: Run = run): Promise<void> {
  checkRepo(repo);
  checkLogin(login);
  const mine = (await people(repo, r)).people.filter((p) => p.login.toLowerCase() === login.toLowerCase());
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

/** The folder a joined canvas gets in the hub, or an error when it cannot be cloned there. Asked BEFORE the invitation is accepted, so a failure leaves nothing half done. */
export function joinFolder(hub: string, repo: string, all: { owner: string; name: string }[], me: string): string {
  checkRepo(repo);
  const [owner, rest] = repo.split("/") as [string, string];
  const folder = folderFor({ owner, name: rest.slice(0, -SUFFIX.length) }, all, me);
  if (!folderOk(folder)) throw new Error(`${repo} cannot be a folder name in the hub.`);
  if (existsSync(pathJoin(hub, folder))) throw new Error(`${pathJoin(hub, folder)} already exists, so ${repo} cannot be cloned there. Move or rename that folder, then join again.`);
  return folder;
}

/** Accepts the invitation (when one waits) and clones the canvas into the hub. Returns the folder. */
export async function join(hub: string, repo: string, r: Run = run): Promise<string> {
  checkRepo(repo);
  const me = await whoami(r);
  joinFolder(hub, repo, await listCanvases(me, r), me); // fail before accepting
  await accept(repo, r);
  const all = await listCanvases(me, r);
  const x = all.find((y) => y.repo.toLowerCase() === repo.toLowerCase());
  if (!x) throw new Error(`${repo} is not in your canvas list yet: it needs the topic studio-canvas and an accepted invitation.`);
  const folder = folderFor(x, all, me);
  await cloneCanvas(hub, x.repo, folder, r);
  return folder;
}
