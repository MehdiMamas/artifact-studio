// My canvases (#59): the hub is a folder of canvas repositories. The list joins GitHub's repos (topic studio-canvas) with the folders on this laptop; opening a canvas clones it;
// a push watcher sends new commits and their tags to GitHub, and says "queued" (no network, retried) or "rejected" (GitHub refused, never retried).
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { behind, checks, classify, cloneCanvas, createCanvas, folderFor, listCanvases, nameOk, fetchCanvas, originOf, push, repoOfUrl, run, syncCanvas, unpushed, whoami } from "../core/git/repo.ts";
import type { CanvasRepo, Check, PushState, Run, SyncResult } from "../core/git/repo.ts";
import type { Ctx } from "./compare.ts";
import { guard, stop } from "./compare.ts";

export interface CanvasRow {
  /** owner/<name>-canvas; empty for a folder that has no repository yet. */
  repo: string;
  name: string;
  folder: string;
  mine: boolean;
  private: boolean;
  /** The folder exists on this laptop. */
  local: boolean;
  /** The folder is a clone whose repository is no longer in the list (deleted, renamed or no access). */
  remoteMissing: boolean;
  /** The folder is a git repository with no origin: Studio refuses to plan it until it is linked. */
  noOrigin: boolean;
  /** A folder of the old one-repository hub. */
  legacy: boolean;
  lastCommit: string;
  newestTag: string;
  openComments: number;
  /** Commits on this laptop that GitHub does not have. */
  ahead: number;
  /** Commits on GitHub that this laptop lacks, as of the last fetch (every 2 minutes). */
  behind: number;
  /** Both ahead and behind: Sync rebases. */
  diverged: boolean;
  /** What the last Sync did when it did not finish: "waiting" or "conflict", with what to do. */
  sync?: { result: "waiting" | "conflict" | "failed" | "note"; message: string };
  push?: PushState["state"];
  pushError?: string;
  notFastForward?: boolean;
}

export interface CanvasesResponse {
  me: string;
  canvases: CanvasRow[];
  /** The GitHub list could not be read (offline): the rows are the folders on this laptop only. */
  offline: boolean;
}

export interface Canvases {
  /** A commit landed in this repository: send it. */
  pushSoon: (root: string) => void;
  close: () => void;
}

const LIST_TTL = 60_000;
const RETRY = 30_000;
const FETCH = 120_000;

/** A folder name that stays inside the hub: never "..", never a leading dash. */
export const folderOk = (f: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f) && !f.includes("..");

/** `active` is false for a folder that is not a hub (one repository served alone): nothing is pushed for it. */
export function registerCanvases(c: Ctx, r: Run = run, active = true): Canvases {
  const { app, db } = c;
  const hub = c.dir;
  let me = "";
  let cache: { at: number; list: CanvasRepo[] } | undefined;
  const pushes = new Map<string, PushState>();
  const opening = new Map<string, Promise<void>>();

  const who = async () => (me ||= await whoami(r));
  const list = async (fresh = false): Promise<CanvasRepo[]> => {
    if (!fresh && cache && Date.now() - cache.at < LIST_TTL) return cache.list;
    cache = { at: Date.now(), list: await listCanvases(await who(), r) };
    return cache.list;
  };

  const sendNow = async (root: string) => {
    const s = await push(root, r).catch((e: Error): PushState => ({ state: "queued", error: e.message })); // a git failure here must never stop the server
    if (s.state === "pushed" || s.state === "detached") pushes.delete(root);
    else pushes.set(root, s);
  };
  const syncs = new Map<string, { result: "waiting" | "conflict" | "failed" | "note"; message: string }>();
  const fetches = new Map<string, Promise<unknown>>(); // the poller's fetch in flight, per folder: Sync waits for it, so two fetches never fight over a ref lock
  const syncing = new Set<string>();
  const busy = new Set<string>();
  const kick = (root: string) => {
    if (busy.has(root) || pushes.get(root)?.state === "rejected") return; // a rejected push is never retried by the timer: the person decides
    busy.add(root);
    void sendNow(root).finally(() => busy.delete(root));
  };
  // A new commit is the person's next try: it clears an earlier rejection.
  const pushSoon = (root: string) => {
    if (pushes.get(root)?.state === "rejected") pushes.delete(root);
    kick(root);
  };

  const folders = () =>
    existsSync(hub)
      ? readdirSync(hub).filter((n) => !n.startsWith(".") && statSync(join(hub, n)).isDirectory() && existsSync(join(hub, n, "artifact.json")))
      : [];

  // At start and every 30 s: any canvas ahead of its remote is sent (commits made while the server was down, or while offline).
  const sweep = async () => {
    for (const f of folders()) {
      const dir = join(hub, f);
      if (!existsSync(join(dir, ".git")) || !(await originOf(dir, r))) continue;
      if ((await unpushed(dir, r).catch(() => ({ commits: [] as string[] }))).commits.length) kick(dir);
    }
  };
  const retry = setInterval(() => { if (active) void sweep().catch(() => {}); }, RETRY);
  retry.unref();
  if (active) void sweep().catch(() => {});

  // Every 2 minutes (and at start): one fetch per canvas that has an origin. Offline ends the round: the rest would fail the same way.
  let polling = false;
  const fetchAll = async () => {
    if (polling) return; // a slow round is not stacked under the next one
    polling = true;
    try {
      for (const f of folders()) {
        const dir = join(hub, f);
        if (!existsSync(join(dir, ".git")) || !(await originOf(dir, r)) || syncing.has(dir)) continue;
        const p = fetchCanvas(dir, r);
        fetches.set(dir, p);
        const res = await p.finally(() => fetches.delete(dir));
        if (res === "offline") return;
      }
    } finally {
      polling = false;
    }
  };
  const fetcher = setInterval(() => { if (active) void fetchAll().catch(() => {}); }, FETCH);
  fetcher.unref();
  if (active) void fetchAll().catch(() => {});

  const openComments = (id: string) => (db.prepare("SELECT COUNT(*) AS n FROM comments WHERE repoId = ? AND artifactId = ? AND resolvedAt IS NULL AND parentId IS NULL").get(c.repoId, id) as { n: number }).n;

  const local = async (folder: string, base: Pick<CanvasRow, "repo" | "name" | "mine" | "private">): Promise<CanvasRow> => {
    const dir = join(hub, folder);
    const has = existsSync(join(dir, ".git"));
    const origin = has ? await originOf(dir, r) : undefined;
    const last = has ? (await r("git", ["log", "-1", "--format=%cI"], dir).catch(() => "")).trim() : "";
    const tag = has ? (await r("git", ["for-each-ref", "--sort=-creatordate", "--count=1", "--format=%(refname:strip=2)", "refs/tags"], dir).catch(() => "")).trim() : "";
    const ahead = origin ? (await unpushed(dir, r).catch(() => ({ commits: [] }))).commits.length : 0;
    const p = pushes.get(dir);
    const bh = origin ? await behind(dir, r) : 0;
    if (bh === 0 && syncs.get(dir)?.result !== "note") syncs.delete(dir); // nothing to sync any more: an old warning would only mislead
    const sy = syncs.get(dir);
    return {
      ...base,
      folder,
      local: true,
      remoteMissing: false,
      noOrigin: has && !origin,
      legacy: !has,
      lastCommit: last,
      newestTag: tag,
      openComments: openComments(folder),
      ahead,
      behind: bh,
      diverged: ahead > 0 && bh > 0,
      ...(sy ? { sync: sy } : {}),
      ...(p ? { push: p.state, ...("error" in p ? { pushError: p.error.replaceAll(hub, "<hub>") } : {}), ...(p.state === "rejected" ? { notFastForward: p.notFastForward } : {}) } : {}),
    };
  };

  app.get("/api/checks", guard(async (): Promise<Check[]> => checks(r)));

  app.get<{ Querystring: { fresh?: string } }>("/api/canvases", guard(async (req): Promise<CanvasesResponse> => {
    let repos: CanvasRepo[] = [];
    let offline = false;
    try {
      repos = await list(req.query.fresh === "1");
    } catch (e) {
      if (classify((e as Error).message) !== "offline") throw stop("GITHUB_UNAVAILABLE", "GitHub did not answer the canvas list.", { hint: "Run the first-run checks: gh auth status." });
      offline = true;
    }
    const m = await who().catch(() => "");
    const out: CanvasRow[] = [];
    const used = new Set<string>();
    for (const x of repos) {
      const folder = folderFor(x, repos, m);
      const dir = join(hub, folder);
      const origin = existsSync(dir) ? await originOf(dir, r) : undefined;
      const here = existsSync(join(dir, "artifact.json")) && (!origin || repoOfUrl(origin)?.toLowerCase() === x.repo.toLowerCase());
      if (here) used.add(folder);
      out.push(here ? await local(folder, { repo: x.repo, name: x.name, mine: x.mine, private: x.private }) : { repo: x.repo, name: x.name, folder, mine: x.mine, private: x.private, local: false, remoteMissing: false, noOrigin: false, legacy: false, lastCommit: x.pushedAt, newestTag: "", openComments: 0, ahead: 0, behind: 0, diverged: false });
    }
    for (const f of folders()) {
      if (used.has(f)) continue;
      const row = await local(f, { repo: "", name: f, mine: true, private: true });
      // A clone whose repo is gone from a list that did load: the card offers re-linking. Offline, the list proves nothing.
      const origin = existsSync(join(hub, f, ".git")) ? await originOf(join(hub, f), r) : undefined;
      out.push({ ...row, repo: origin ? (repoOfUrl(origin) ?? "") : "", remoteMissing: !offline && !!origin });
    }
    return { me: m, canvases: out, offline };
  }));

  app.post<{ Body: { repo: string } }>(
    "/api/canvases/open",
    { schema: { body: { type: "object", required: ["repo"], additionalProperties: false, properties: { repo: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9][A-Za-z0-9._-]*-canvas$" } } } } },
    guard(async (req) => {
      const repos = await list(true).catch(() => { throw stop("GITHUB_UNAVAILABLE", "Opening a canvas the first time needs the network.", { hint: "Connect, then open it again." }); });
      const x = repos.find((y) => y.repo.toLowerCase() === req.body.repo.toLowerCase());
      if (!x) throw stop("NOT_FOUND", `${req.body.repo} is not in your canvas list (it needs the topic studio-canvas and your access).`);
      const folder = folderFor(x, repos, await who());
      if (!folderOk(folder)) throw stop("INVALID_ARGUMENT", "That repository name cannot be a folder.");
      if (!existsSync(join(hub, folder))) {
        // Two opens of one canvas share one clone.
        let p = opening.get(folder);
        if (!p) {
          p = cloneCanvas(hub, x.repo, folder, r).then(() => undefined).finally(() => opening.delete(folder));
          opening.set(folder, p);
        }
        try {
          await p;
        } catch (e) {
          throw stop(classify((e as Error).message) === "offline" ? "GITHUB_UNAVAILABLE" : "INTERNAL", classify((e as Error).message) === "offline" ? "The clone stopped: no network." : "The clone failed.", { hint: "Nothing was left on disk. Try again." });
        }
      }
      c.replan();
      return { folder };
    }),
  );

  app.post<{ Body: { name: string } }>(
    "/api/canvases",
    { schema: { body: { type: "object", required: ["name"], additionalProperties: false, properties: { name: { type: "string", maxLength: 60 } } } } },
    guard(async (req) => {
      const name = req.body.name;
      if (!nameOk(name)) throw stop("INVALID_ARGUMENT", "A canvas name is lowercase letters, digits and dashes.");
      const folder = await createCanvas(hub, await who(), name, await list(true).catch(() => { throw stop("GITHUB_UNAVAILABLE", "A new canvas needs the network."); }), r).catch((e: Error) => {
        throw stop(/already exists/.test(e.message) ? "CONFLICT" : "INTERNAL", /already exists/.test(e.message) ? e.message : "The canvas could not be created.");
      });
      cache = undefined;
      c.replan();
      return { folder: name, dir: folder };
    }),
  );

  // Sync: fast-forward when only behind, rebase when diverged; a conflict is put back exactly as it was. Never --force.
  app.post<{ Params: { folder: string } }>(
    "/api/canvases/:folder/sync",
    { schema: { params: c.params({ folder: c.str(80) }) } },
    guard(async (req): Promise<{ result: SyncResult["result"]; message?: string }> => {
      const dir = join(hub, req.params.folder);
      if (!active || !folderOk(req.params.folder) || !existsSync(join(dir, ".git")) || !(await originOf(dir, r))) throw stop("NOT_FOUND", "No such canvas folder with a GitHub repository.");
      if (syncing.has(dir) || busy.has(dir)) throw stop("CONFLICT", "This canvas is being synced or pushed. Try again in a moment.");
      syncing.add(dir);
      let out: SyncResult;
      try {
        await fetches.get(dir)?.catch(() => {});
        out = await syncCanvas(dir, r);
      } finally {
        syncing.delete(dir);
      }
      if (out.result === "offline") throw stop("GITHUB_UNAVAILABLE", "No network, so Studio did not sync.", { hint: "Connect, then sync again." });
      if (out.result === "refused") throw stop("FORBIDDEN", "GitHub refused the fetch: check your access to that repository.");
      if (out.result === "waiting" || out.result === "conflict" || out.result === "failed") syncs.set(dir, { result: out.result, message: out.message });
      else if (out.result === "rebased" && out.message) syncs.set(dir, { result: "note", message: out.message });
      else syncs.delete(dir);
      if (out.result === "rebased") pushSoon(dir); // the rebased commits are new to GitHub; a rejected (non-fast-forward) mark is what this Sync just fixed
      if (out.result === "rebased" || out.result === "fast-forwarded") c.replan();
      return out;
    }),
  );

  // Re-link: a clone whose repository is gone points at another repo, or the repo is created again and the history pushed.
  app.post<{ Params: { folder: string }; Body: { repo?: string; create?: boolean } }>(
    "/api/canvases/:folder/relink",
    { schema: { params: c.params({ folder: c.str(80) }), body: { type: "object", additionalProperties: false, properties: { repo: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9][A-Za-z0-9._-]*$" }, create: { type: "boolean" } } } } },
    guard(async (req) => {
      const dir = join(hub, req.params.folder);
      if (!folderOk(req.params.folder) || !existsSync(join(dir, ".git"))) throw stop("NOT_FOUND", "No such canvas folder.");
      const target = req.body.create ? `${await who()}/${req.params.folder}-canvas` : req.body.repo;
      if (!target) throw stop("INVALID_ARGUMENT", "Say which repository, or create one.");
      if (req.body.create) {
        await r("gh", ["repo", "create", target, "--private"]).catch((e: Error) => { throw stop("CONFLICT", `${target} could not be created: ${e.message.split("\n")[0]}`); });
        await r("gh", ["repo", "edit", target, "--add-topic", "studio-canvas"]);
      } else {
        if (!(await r("gh", ["repo", "view", target, "--json", "name"]).then(() => true, () => false))) throw stop("NOT_FOUND", `${target} does not exist, or you cannot see it.`);
        await r("gh", ["repo", "edit", target, "--add-topic", "studio-canvas"]).catch(() => {}); // so it shows in the list; the push below is what matters
      }
      const url = `https://github.com/${target}.git`;
      const has = await originOf(dir, r);
      await r("git", ["remote", has ? "set-url" : "add", "origin", url], dir).catch(() => r("git", ["remote", "add", "origin", url], dir));
      const branch = (await r("git", ["symbolic-ref", "--short", "HEAD"], dir)).trim();
      try {
        await r("git", ["push", "--atomic", "-u", "origin", branch, "--tags"], dir); // never --force: a repo with other history is refused and says so
      } catch (e) {
        const m = (e as Error).message;
        const kind = classify(m);
        const hint = (m.split("\n")[0] ?? "").replaceAll(hub, "<hub>");
        if (kind === "offline") throw stop("GITHUB_UNAVAILABLE", "No network, so Studio did not push.", { hint: "Connect, then re-link again." });
        if (kind === "refused") throw stop("FORBIDDEN", "GitHub refused the push: check your access to that repository.", { hint });
        throw stop("CONFLICT", "That repository has other history, so Studio did not push.", { hint });
      }
      pushes.delete(dir);
      cache = undefined;
      return { repo: target };
    }),
  );

  return { pushSoon, close: () => { clearInterval(retry); clearInterval(fetcher); } };
}
