// My canvases (#59): the hub is a folder of canvas repositories. The list joins GitHub's repos (topic studio-canvas) with the folders on this laptop; opening a canvas clones it;
// a push watcher sends new commits and their tags to GitHub, and says "queued" (no network, retried) or "rejected" (GitHub refused, never retried).
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accept, invite, joinFolder, LOGIN, pending, people, REPO, remove, ROLES } from "../core/git/people.ts";
import type { Role } from "../core/git/people.ts";
import { behind, checks, classify, cloneCanvas, createCanvas, folderFor, folderOk, keepReason, listCanvases, localReason, nameOk, fetchCanvas, originOf, push, repoOfUrl, run, syncCanvas, unpushed, whoami } from "../core/git/repo.ts";
import type { CanvasRepo, Check, PushState, Run, SyncResult } from "../core/git/repo.ts";
import type { Ctx } from "./compare.ts";
import { guard, stop } from "./compare.ts";
import { LOGO_TYPES, logoOf, statusOf, usable } from "./logo.ts";
import type { Logo, Status } from "./logo.ts";
import { DAY, HOUR, dirSize, moveAway, openState, removeInside } from "./offload.ts";
import type { OffloadSettings } from "./offload.ts";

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
  /** Never offloaded. */
  pinned: boolean;
  lastCommit: string;
  newestTag: string;
  /** Where the card's logo comes from; the bytes of a "file" are at /api/canvases/<folder>/logo. */
  logo: Logo;
  /** "In progress vN" or "Checked vN", read from HEAD; absent when HEAD is neither. */
  status?: Status;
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
  /** Things on this laptop that Studio could not settle itself (a clone left aside, a failed removal): each says what to do. */
  attention: string[];
}

export interface Canvases {
  /** A commit landed in this repository: send it. */
  pushSoon: (root: string) => void;
  /** A viewer loaded this canvas (any way of opening it): its last-opened time moves, at most once an hour. */
  opened: (folder: string) => void;
  close: () => void;
}

const LIST_TTL = 60_000;
const RETRY = 30_000;
const FETCH = 120_000;

export { folderOk };

/** `active` is false for a folder that is not a hub (one repository served alone): nothing is pushed for it. */
export function registerCanvases(c: Ctx, r: Run = run, active = true, data: string): Canvases {
  const { app, db } = c;
  const hub = c.dir;
  let me = "";
  let cache: { at: number; list: CanvasRepo[] } | undefined;
  const idOf = (f: string) => {
    try {
      const s = statSync(join(hub, f));
      return `${s.ino}:${Math.round(s.birthtimeMs)}`;
    } catch {
      return undefined;
    }
  };
  const said = new Set<string>();
  const say = (m: string) => { // a problem that stays is logged once per process, not on every pass or snapshot
    if (said.has(m)) return;
    said.add(m);
    app.log.error(m);
  };
  const state = openState(join(data, "canvas-state.json"), Date.now, idOf, say);
  const attention = new Map<string, string>(); // what needs a person, by path; rebuilt from the disk at the start of each pass
  const trash = join(data, "offload-trash");
  const touched = new Map<string, number>(); // when each canvas was last opened or loaded, in memory: a canvas in use is never offloaded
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
  const again = new Set<string>();
  const kick = (root: string) => {
    if (syncing.has(root)) return; // Sync moves the tags after it rebases: a push in between would send the commits alone, and a tag moved onto sent commits is never sent. Sync pushes itself when it is done.
    if (pushes.get(root)?.state === "rejected") return; // a rejected push is never retried by the timer: the person decides
    if (busy.has(root)) return void again.add(root); // a push in flight may have left before this change (a moved tag): send once more after it
    busy.add(root);
    void sendNow(root).finally(() => {
      busy.delete(root);
      if (again.delete(root)) kick(root);
    });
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

  // Offload: a canvas not opened for `days`, or the oldest ones while the clones take more than the cap, are removed from this laptop,
  // but only when nothing would be lost. Pinned canvases stay. GitHub keeps the rest; the list still shows it and the next open clones it again.
  const inUse = (f: string, dir: string) => {
    const t = Math.max(touched.get(f) ?? 0, state.peek(f).openedAt ?? 0);
    return syncing.has(dir) || busy.has(dir) || opening.has(f) || Date.now() - t < 600_000 || c.rendering(dir);
  };
  const asideOf = (f: string) => join(hub, `.offload-${f}`);
  const brokenOf = (f: string) => join(hub, `.broken-${f}`);
  const need = (key: string, m: string) => {
    attention.set(key, m);
    say(m);
  };
  /** A clone left at `.offload-<f>` (a crash, or a restore that could not happen): put it back when the canvas folder is free; otherwise leave both and report it. */
  const recover = () => {
    attention.clear();
    if (!existsSync(hub)) return;
    for (const n of readdirSync(hub)) {
      const f = n.startsWith(".offload-") ? n.slice(9) : "";
      if (!folderOk(f)) continue;
      const from = join(hub, n);
      const dir = join(hub, f);
      if (existsSync(brokenOf(f))) need(from, `${n} is a clone whose removal failed partway, so it may be incomplete. Studio leaves it. Check it, then delete it and .broken-${f} in the hub folder by hand.`);
      else if (existsSync(dir)) need(from, `Both ${f} and ${n} exist in the hub folder. Studio leaves both alone and never merges them: keep the one you want and delete the other by hand.`);
      else {
        try {
          renameSync(from, dir);
          app.log.info(`${n} was put back as ${f}.`);
        } catch (e) {
          need(from, `${n} could not be put back as ${f}: ${(e as Error).message}`);
        }
      }
    }
  };
  /** Removed clones wait 24 hours in the trash folder, so a write that landed late is still found: the last check runs again before the copy is deleted. */
  const purge = async () => {
    if (!existsSync(trash)) return;
    for (const n of readdirSync(trash)) {
      const at = Number(/-(\d{10,})$/.exec(n)?.[1]);
      if (!at || Date.now() - at < DAY) continue;
      const p = join(trash, n);
      try {
        const why = await localReason(p, r).catch(() => "git failed");
        if (why) need(p, `${p} was removed from the hub but now shows work that GitHub does not have (${why}), so it was kept. Look at it, then delete it by hand.`);
        else removeInside(trash, p);
      } catch (e) {
        say(`purging ${p} failed: ${(e as Error).message}`);
      }
    }
  };
  /** The clone is not removed after all: it goes back as the canvas, unless something took its place meanwhile. */
  const putBack = (f: string) => {
    const dir = join(hub, f);
    if (existsSync(dir)) return need(asideOf(f), `${f} was created again while Studio was checking it, so the old clone stays at .offload-${f}. Studio never merges or overwrites: keep the one you want and delete the other by hand.`);
    try {
      renameSync(asideOf(f), dir);
    } catch (e) {
      need(asideOf(f), `${f} was left at .offload-${f}: ${(e as Error).message}`);
    }
  };
  const pass = async (): Promise<string[]> => {
    recover();
    await purge();
    if (!state.ok()) {
      say("canvas-state.json cannot be read: no canvas was offloaded.");
      return [];
    }
    const { days, capMb } = state.settings();
    const here = folders().filter((f) => existsSync(join(hub, f, ".git")));
    try {
      state.seen(here);
    } catch (e) {
      say((e as Error).message);
      return [];
    }
    const sizes = new Map(here.map((f) => [f, dirSize(join(hub, f))]));
    let total = [...sizes.values()].reduce((a, b) => a + b, 0);
    const order = here.map((f) => ({ f, openedAt: state.peek(f).openedAt ?? Date.now(), pinned: state.peek(f).pinned })).filter((x) => !x.pinned).sort((a, b) => a.openedAt - b.openedAt);
    const gone: string[] = [];
    for (const x of order) {
      const dir = join(hub, x.f);
      if (Date.now() - x.openedAt <= days * DAY && total <= capMb * 1048576) break; // oldest first: the rest are newer, and the total only falls
      const aside = asideOf(x.f);
      let moved = false;
      try {
        if (inUse(x.f, dir) || (await keepReason(dir, r).catch(() => "git failed"))) continue;
        if (inUse(x.f, dir)) continue; // the check above waited on GitHub: a session may have opened it meanwhile
        renameSync(dir, aside); // a writer that lands from here on is seen by the check below
        moved = true;
        if (await localReason(aside, r).catch(() => "git failed")) continue;
        try {
          moveAway(aside, join(trash, `${x.f}-${Date.now()}`), trash);
        } catch (e) {
          if (!(e as { partial?: boolean }).partial) throw e; // nothing moved: it is put back below
          moved = false; // part of it is gone: never put back as the canvas
          const m = `Removing ${x.f} stopped partway (${(e as Error).message}). What is left stays at .offload-${x.f} and may be incomplete: GitHub still has the canvas. Check it, then delete it and .broken-${x.f} by hand.`;
          try {
            writeFileSync(brokenOf(x.f), m);
          } catch { /* the message is still shown and logged */ }
          need(aside, m);
          continue;
        }
        moved = false;
        if (existsSync(dir) && !existsSync(join(dir, ".git"))) say(`${dir} was made again while ${x.f} was being removed and has no clone in it: left as it is.`);
        total -= sizes.get(x.f) ?? 0;
        gone.push(x.f);
      } catch (e) {
        app.log.error(`offload of ${x.f} failed: ${(e as Error).message}`);
      } finally {
        if (moved) putBack(x.f);
        if (gone.includes(x.f)) {
          pushes.delete(dir);
          syncs.delete(dir);
        }
      }
    }
    if (gone.length) await c.replan();
    return gone;
  };
  // One pass at a time: the hourly timer and "Free up space now" share a running pass instead of overlapping.
  let passing: Promise<string[]> | undefined;
  const offload = () => (passing ??= pass().finally(() => { passing = undefined; }));
  const sweeper = setInterval(() => { if (active) void offload().catch(() => {}); }, HOUR);
  sweeper.unref();
  if (active) void offload().catch(() => {});

  /** A viewer loaded the canvas: the time moves at most once an hour (the file is not rewritten on every load). */
  const opened = (folder: string, force = false) => {
    if (!folderOk(folder) || !existsSync(join(hub, folder, ".git"))) return;
    touched.set(folder, Date.now());
    try {
      const at = state.peek(folder).openedAt;
      if (force || at === undefined || Date.now() - at >= HOUR) state.touch(folder);
    } catch (e) {
      say((e as Error).message);
    }
  };

  const openComments = (id: string) => (db.prepare("SELECT COUNT(*) AS n FROM comments WHERE repoId = ? AND artifactId = ? AND resolvedAt IS NULL AND parentId IS NULL").get(c.repoId, id) as { n: number }).n;

  const local = async (folder: string, base: Pick<CanvasRow, "repo" | "name" | "mine" | "private">): Promise<CanvasRow> => {
    const dir = join(hub, folder);
    const has = existsSync(join(dir, ".git"));
    const origin = has ? await originOf(dir, r) : undefined;
    const [last = "", subject = "", refs = ""] = has ? (await r("git", ["log", "-1", "--format=%cI%x00%s%x00%D"], dir).catch(() => "")).trim().split("\0") : [];
    const status = statusOf(subject, refs);
    const tag = has ? (await r("git", ["for-each-ref", "--sort=-creatordate", "--count=1", "--format=%(refname:strip=2)", "refs/tags"], dir).catch(() => "")).trim() : "";
    const ahead = origin ? (await unpushed(dir, r).catch(() => ({ commits: [] }))).commits.length : 0;
    const p = pushes.get(dir);
    const bh = origin ? await behind(dir, r) : 0;
    if (bh === 0 && syncs.get(dir)?.result !== "note") syncs.delete(dir); // nothing to sync any more: an old warning would only mislead
    const sy = syncs.get(dir);
    return {
      ...base,
      folder,
      pinned: state.peek(folder).pinned,
      local: true,
      remoteMissing: false,
      noOrigin: has && !origin,
      legacy: !has,
      lastCommit: last,
      newestTag: tag,
      logo: logoOf(dir),
      ...(status ? { status } : {}),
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
      out.push(here ? await local(folder, { repo: x.repo, name: x.name, mine: x.mine, private: x.private }) : { repo: x.repo, name: x.name, folder, mine: x.mine, private: x.private, local: false, remoteMissing: false, noOrigin: false, legacy: false, pinned: state.peek(folder).pinned, lastCommit: x.pushedAt, newestTag: "", logo: { kind: "none", value: "" }, openComments: 0, ahead: 0, behind: 0, diverged: false });
    }
    for (const f of folders()) {
      if (used.has(f)) continue;
      const row = await local(f, { repo: "", name: f, mine: true, private: true });
      // A clone whose repo is gone from a list that did load: the card offers re-linking. Offline, the list proves nothing.
      const origin = existsSync(join(hub, f, ".git")) ? await originOf(join(hub, f), r) : undefined;
      out.push({ ...row, repo: origin ? (repoOfUrl(origin) ?? "") : "", remoteMissing: !offline && !!origin });
    }
    return { me: m, canvases: out, offline, attention: [...attention.values()] };
  }));

  // The logo file of a canvas, by the same lookup the list uses: the request names only the canvas, never a path.
  app.get<{ Params: { folder: string } }>(
    "/api/canvases/:folder/logo",
    { schema: { params: c.params({ folder: c.str(80) }) } },
    guard(async (req, reply) => {
      const dir = join(hub, req.params.folder);
      const l = folderOk(req.params.folder) ? logoOf(dir) : undefined;
      if (l?.kind !== "file" || !usable(dir, l.value)) throw stop("NOT_FOUND", "This canvas has no logo file.");
      const ext = l.value.slice(l.value.lastIndexOf(".")).toLowerCase();
      reply.header("Content-Type", LOGO_TYPES[ext]!).header("X-Content-Type-Options", "nosniff").header("Cache-Control", "private, max-age=60");
      if (ext === ".svg") reply.header("Content-Security-Policy", "sandbox");
      return readFileSync(join(dir, l.value));
    }),
  );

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
      opened(folder, true);
      await c.replan(join(hub, folder));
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
      await c.replan(folder);
      return { folder: name, dir: folder };
    }),
  );

  // ---- people (#85): collaborators and invitations of a canvas repository, through the person's own gh login ----
  /** Maps a gh failure to an error the person can act on. `needsAdmin` is true only where GitHub's 403 means that (invite and remove). */
  const gone = (needsAdmin = false) => (e: Error): never => {
    const m = e.message;
    if (/personal repository|not a collaborator|not a GitHub login|not a canvas repository|role is one of|cannot be a folder|already exists/.test(m)) throw stop("INVALID_ARGUMENT", m.split("\n")[0]!);
    if (/would lower it/.test(m)) throw stop("CONFLICT", m);
    if (/HTTP 422/.test(m)) throw stop("INVALID_ARGUMENT", "GitHub refused: that person is the owner, or already has a pending invitation.");
    if (/HTTP 40[13]|Must have admin|Resource not accessible/i.test(m)) throw stop("FORBIDDEN", needsAdmin ? "GitHub says you need admin rights on this repository." : "GitHub refused this request.");
    if (/HTTP 404/i.test(m)) throw stop("NOT_FOUND", "GitHub does not know that repository or person.");
    throw stop(classify(m) === "offline" ? "GITHUB_UNAVAILABLE" : "INTERNAL", classify(m) === "offline" ? "No network." : "GitHub did not answer.");
  };
  const repoProp = { type: "string", pattern: REPO.source } as const;
  const loginProp = { type: "string", pattern: LOGIN.source } as const;
  app.get<{ Querystring: { repo: string } }>("/api/people", { schema: { querystring: { type: "object", required: ["repo"], properties: { repo: repoProp } } } }, guard(async (req) => (await people(req.query.repo, r).catch(gone()))));
  app.post<{ Body: { repo: string; login: string; role?: Role; force?: boolean } }>(
    "/api/people",
    { schema: { body: { type: "object", required: ["repo", "login"], additionalProperties: false, properties: { repo: repoProp, login: loginProp, role: { enum: [...ROLES] }, force: { type: "boolean" } } } } },
    guard(async (req) => invite(req.body.repo, req.body.login, req.body.role, r, req.body.force).catch(gone(true))),
  );
  app.post<{ Body: { repo: string; login: string } }>(
    "/api/people/remove",
    { schema: { body: { type: "object", required: ["repo", "login"], additionalProperties: false, properties: { repo: repoProp, login: loginProp } } } },
    guard(async (req) => {
      await remove(req.body.repo, req.body.login, r).catch(gone(true));
      return { ok: true };
    }),
  );
  app.get("/api/invitations", guard(async () => ({ invitations: await pending(r).catch(gone()) })));
  app.post<{ Body: { repo: string } }>(
    "/api/invitations/accept",
    { schema: { body: { type: "object", required: ["repo"], additionalProperties: false, properties: { repo: repoProp } } } },
    guard(async (req) => {
      // The folder is checked before the invitation is accepted, so a name clash leaves nothing half done.
      const repos = await list(true).catch(() => { throw stop("GITHUB_UNAVAILABLE", "Accepting an invitation needs the network."); });
      try {
        joinFolder(hub, req.body.repo, repos, await who());
      } catch (e) {
        throw gone()(e as Error);
      }
      await accept(req.body.repo, r).catch(gone());
      cache = undefined; // the accepted canvas is in the list now; the viewer then opens (clones) it like any other
      return { ok: true };
    }),
  );

  app.post<{ Params: { folder: string }; Body: { pinned: boolean } }>(
    "/api/canvases/:folder/pin",
    { schema: { params: c.params({ folder: c.str(80) }), body: { type: "object", required: ["pinned"], additionalProperties: false, properties: { pinned: { type: "boolean" } } } } },
    guard(async (req) => {
      if (!folderOk(req.params.folder)) throw stop("INVALID_ARGUMENT", "That is not a canvas folder.");
      const m = await who().catch(() => "");
      const repos = await list().catch(() => [] as CanvasRepo[]);
      if (!existsSync(join(hub, req.params.folder)) && !repos.some((x) => folderFor(x, repos, m) === req.params.folder)) throw stop("NOT_FOUND", "No such canvas.");
      try {
        state.pin(req.params.folder, req.body.pinned);
      } catch (e) {
        throw stop("INTERNAL", (e as Error).message);
      }
      return { pinned: req.body.pinned };
    }),
  );
  app.get("/api/settings/offload", guard(async (): Promise<OffloadSettings> => state.settings()));
  app.put<{ Body: OffloadSettings }>(
    "/api/settings/offload",
    { schema: { body: { type: "object", required: ["days", "capMb"], additionalProperties: false, properties: { days: { type: "integer", minimum: 1, maximum: 3650 }, capMb: { type: "integer", minimum: 1, maximum: 10485760 } } } } },
    guard(async (req) => {
      try {
        state.setSettings({ days: req.body.days, capMb: req.body.capMb });
      } catch (e) {
        throw stop("INTERNAL", (e as Error).message);
      }
      return state.settings();
    }),
  );
  // "Free up space now": the same pass the hourly timer makes.
  app.post("/api/canvases/offload", guard(async () => {
    if (!active) throw stop("NOT_FOUND", "Offloading needs a hub folder.");
    return { offloaded: await offload() };
  }));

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
      if (out.result === "rebased" || out.result === "fast-forwarded") await c.replan(dir);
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

  return { pushSoon, opened, close: () => { clearInterval(retry); clearInterval(fetcher); clearInterval(sweeper); } };
}
