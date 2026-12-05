// The blueprint wall (#101): the scenarios of a canvas (`blueprint/scenarios/*.scenarios.json`) as tiles, one row per journey. A tile is built when the
// canvas's `wall` app (a Storybook build) has its story `<page>--<scenario>` in index.json; otherwise it is a grey "missing" tile. Everything is read from
// git at a commit, so a version compare is two reads. Approvals live in tile_approvals; comments reuse the comments table (page `wall:<page>`, frame `<scenario>`).
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { relTo, show } from "../core/compare/git.ts";
import { now } from "../core/db/db.ts";
import { appUrl } from "../mcp/apps.ts";
import { git } from "../mcp/write.ts";
import { guard, stop } from "./compare.ts";
import type { Ctx } from "./compare.ts";

export const WALL_APP = "wall";
const SUFFIX = ".scenarios.json";

interface Scenario { frame?: string; frameSha?: string; id: string; label: string; trigger: string; given: string; when: string; then: string; steps?: { action: string; target?: string; value?: string }[] }
interface Tile { page: string; pageTitle: string; journey: string; scenario: Scenario; built: boolean; hash: string }
interface Side { tiles: Tile[]; problems: string[]; hasApp: boolean }
type Tag = "same" | "new" | "changed" | "removed";

const str = (v: unknown) => (typeof v === "string" ? v : "");
// `real` is what git holds for a framed tile (its frame's blob and the shared/ tree at this commit), never the stored frameSha, which anyone can leave stale.
const hashOf = (s: Scenario, built: boolean, real = "") => createHash("sha256").update(JSON.stringify([s, built, real])).digest("hex").slice(0, 16);

interface Helpers {
  refOf: (ref: string, allowWork: boolean, artifactId?: string) => Promise<{ info: { sha: string; short: string } }>;
  root: (artifactId?: string) => Promise<string>;
}

export function registerWall(c: Ctx, h: Helpers, me: (req: { headers: Record<string, string | string[] | undefined> }) => number) {
  const { app, db, A } = c;
  const cache = new Map<string, Promise<Side | undefined>>();

  const read = async (artifact: string, g: string, sha: string): Promise<Side | undefined> => {
    const rel = relTo(g, c.artifactOf(artifact)!.root).split("\\").join("/");
    const at = (...p: string[]) => posix.join(rel, ...p);
    let names: string[];
    try {
      names = (await git(g, ["ls-tree", "--name-only", `${sha}:${at("blueprint/scenarios")}`])).split("\n").filter((n) => n.endsWith(SUFFIX)).sort();
    } catch {
      return undefined;
    }
    if (!names.length) return undefined;
    const built = new Set<string>();
    let hasApp = false;
    const idx = await show(g, sha, at("apps", WALL_APP, "index.json"));
    if (idx !== undefined) {
      hasApp = true;
      try {
        const j = JSON.parse(idx) as { entries?: Record<string, { type?: string }>; stories?: Record<string, unknown> };
        for (const [id, e] of Object.entries(j.entries ?? j.stories ?? {})) if ((e as { type?: string }).type !== "docs") built.add(id);
      } catch { /* an index that is not JSON builds nothing: every tile stays grey */ }
    }
    const tiles: Tile[] = [];
    const problems: string[] = [];
    for (const n of names) {
      try {
        const p = JSON.parse((await show(g, sha, at("blueprint/scenarios", n))) ?? "") as { page?: unknown; title?: unknown; journey?: unknown; scenarios?: unknown };
        const page = str(p.page);
        if (!page || !Array.isArray(p.scenarios)) throw new Error("no page or scenarios");
        for (const s of p.scenarios as Scenario[]) {
          if (!str(s?.id)) continue;
          const bad = (["label", "trigger", "given", "when", "then"] as const).find((k) => typeof s[k] !== "string") ?? (s.steps !== undefined && !(Array.isArray(s.steps) && s.steps.every((x) => typeof x?.action === "string" && [x.target, x.value].every((v) => v === undefined || typeof v === "string"))) ? "steps" : undefined);
          if (bad) { problems.push(`${n}: scenario "${s.id}" has a bad "${bad}"`); continue; }
          const isBuilt = built.has(`${page}--${s.id}`);
          tiles.push({ page, pageTitle: str(p.title) || page, journey: str(p.journey) || str(p.title) || page, scenario: s, built: isBuilt, hash: hashOf(s, isBuilt) });
        }
      } catch (e) {
        problems.push(`${n}: ${(e as Error).message}`);
      }
    }
    // A framed tile hashes what git holds for its frame and for shared/ at this commit; the stored frameSha is never trusted.
    const framed = tiles.filter((t) => typeof t.scenario.frame === "string");
    if (framed.length) {
      const paths = [...new Set(framed.map((t) => at(t.scenario.frame!)))];
      const real = new Map<string, string>();
      try {
        const out = await git(g, ["ls-tree", sha, "--", ...paths, at("shared")]);
        for (const line of out.split("\n")) { const m = /^\d+ \w+ ([0-9a-f]+)\t(.*)$/.exec(line); if (m) real.set(m[2]!, m[1]!); }
      } catch { /* nothing readable: every framed tile hashes as missing */ }
      const shared = real.get(at("shared")) ?? "";
      for (const t of framed) t.hash = hashOf(t.scenario, t.built, `${real.get(at(t.scenario.frame!)) ?? ""}:${shared}`);
    }
    return { tiles, problems, hasApp };
  };
  /** The wall as a commit has it; undefined when the canvas has no scenario folder there. A commit never changes, so the answer is kept. */
  const sideAt = (artifact: string, g: string, sha: string): Promise<Side | undefined> => {
    const key = `${artifact}@${sha}`;
    if (!cache.has(key)) {
      cache.set(key, read(artifact, g, sha));
      if (cache.size > 40) cache.delete(cache.keys().next().value!);
    }
    return cache.get(key)!;
  };

  const shaOf = async (artifact: string, ref: string) => (await h.refOf(ref, false, artifact)).info;
  const known = (artifact: string) => { if (!c.artifactOf(artifact)) throw stop("ARTIFACT_NOT_FOUND", "No such artifact."); };
  const key = (t: Tile) => `${t.page}/${t.scenario.id}`;

  app.get<{ Params: { artifact: string }; Querystring: { ref?: string; base?: string } }>(
    `${A}/wall`,
    { schema: { params: c.params({ artifact: c.str() }), querystring: { type: "object", properties: { ref: c.str(100), base: c.str(100) } } } },
    guard(async (req) => {
      const artifact = req.params.artifact;
      known(artifact);
      const g = await h.root(artifact);
      const at = await shaOf(artifact, req.query.ref ?? "HEAD");
      const head = await sideAt(artifact, g, at.sha);
      if (!head) throw stop("NOT_FOUND", "This canvas has no blueprint/scenarios folder at that commit.", { hint: "Add blueprint/scenarios/<page>.scenarios.json and commit." });
      const baseInfo = req.query.base && req.query.base !== "none" ? await shaOf(artifact, req.query.base) : undefined;
      const base = baseInfo ? await sideAt(artifact, g, baseInfo.sha) : undefined;
      const was = new Map((base?.tiles ?? []).map((t) => [key(t), t]));
      const approvals = new Map(
        (db.prepare("SELECT a.pageId, a.scenarioId, a.tileHash, a.sha, a.createdAt, u.login, u.name FROM tile_approvals a JOIN users u ON u.id = a.authorId WHERE a.repoId = ? AND a.artifactId = ?").all(c.repoId, artifact) as unknown as { pageId: string; scenarioId: string; tileHash: string; sha: string; createdAt: number; login: string; name: string | null }[]).map((r) => [`${r.pageId}/${r.scenarioId}`, r]),
      );
      const counts = new Map<string, { open: number; resolved: number }>();
      for (const r of db.prepare("SELECT pageId, frameId, resolvedAt FROM comments WHERE repoId = ? AND artifactId = ? AND parentId IS NULL AND pageId LIKE 'wall:%'").all(c.repoId, artifact) as unknown as { pageId: string; frameId: string; resolvedAt: number | null }[]) {
        const k = `${r.pageId.slice(5)}/${r.frameId}`;
        const n = counts.get(k) ?? { open: 0, resolved: 0 };
        n[r.resolvedAt === null ? "open" : "resolved"]++;
        counts.set(k, n);
      }
      const url = (t: Tile) => `${appUrl(WALL_APP, artifact, /:(\d+)$/.exec(req.headers.host ?? "")?.[1])}iframe.html?${new URLSearchParams({ id: `${t.page}--${t.scenario.id}`, viewMode: "story" })}`;
      const out = (t: Tile, change?: Tag) => {
        const a = approvals.get(key(t));
        const { id, label, trigger, given, when, then, steps } = t.scenario;
        return {
          page: t.page, pageTitle: t.pageTitle, id, label, trigger, given, when, then, steps: steps ?? [],
          state: t.built ? "built" : "missing", hash: t.hash, ...(t.built && change !== "removed" ? { url: url(t) } : {}), ...(change ? { change } : {}),
          approval: a ? { by: a.name ?? a.login, sha: a.sha.slice(0, 7), at: a.createdAt, stale: a.tileHash !== t.hash } : null,
          comments: counts.get(key(t)) ?? { open: 0, resolved: 0 },
        };
      };
      const rows = new Map<string, ReturnType<typeof out>[]>();
      const put = (journey: string, tile: ReturnType<typeof out>) => rows.set(journey, [...(rows.get(journey) ?? []), tile]);
      for (const t of head.tiles) put(t.journey, out(t, base ? (!was.has(key(t)) ? "new" : was.get(key(t))!.hash !== t.hash ? "changed" : "same") : undefined));
      if (base) {
        const here = new Set(head.tiles.map(key));
        for (const t of base.tiles) if (!here.has(key(t))) put(t.journey, out(t, "removed"));
      }
      const flat = [...rows.values()].flat();
      const all = head.tiles;
      return {
        ref: at,
        ...(baseInfo ? { base: baseInfo } : {}),
        app: { id: WALL_APP, built: head.hasApp },
        problems: head.problems,
        counts: { total: all.length, built: all.filter((t) => t.built).length, missing: all.filter((t) => !t.built).length, approved: all.filter((t) => approvals.get(key(t))?.tileHash === t.hash).length },
        ...(base ? { changes: { new: flat.filter((t) => t.change === "new").length, changed: flat.filter((t) => t.change === "changed").length, removed: flat.filter((t) => t.change === "removed").length } } : {}),
        rows: [...rows].map(([journey, tiles]) => ({ journey, tiles })),
      };
    }),
  );

  app.post<{ Params: { artifact: string }; Body: { page: string; scenario: string; approved: boolean; ref?: string } }>(
    `${A}/wall/approve`,
    { schema: { params: c.params({ artifact: c.str() }), body: { type: "object", required: ["page", "scenario", "approved"], additionalProperties: false, properties: { page: c.str(100), scenario: c.str(100), approved: { type: "boolean" }, ref: c.str(100) } } } },
    guard(async (req) => {
      const { artifact } = req.params;
      const b = req.body;
      known(artifact);
      const user = me(req); // before any write, so a withdraw is signed in too (hosted)
      if (!b.approved) {
        db.prepare("DELETE FROM tile_approvals WHERE repoId = ? AND artifactId = ? AND pageId = ? AND scenarioId = ?").run(c.repoId, artifact, b.page, b.scenario);
        return { page: b.page, scenario: b.scenario, approved: false };
      }
      const g = await h.root(artifact);
      const at = await shaOf(artifact, b.ref ?? "HEAD");
      const tile = (await sideAt(artifact, g, at.sha))?.tiles.find((t) => t.page === b.page && t.scenario.id === b.scenario);
      if (!tile) throw stop("NOT_FOUND", "No such tile at that commit.");
      if (!tile.built) throw stop("INVALID_ARGUMENT", "A missing tile has nothing to approve.", { hint: "Build the state first." });
      db.prepare(
        "INSERT INTO tile_approvals (repoId, artifactId, pageId, scenarioId, tileHash, sha, authorId, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (repoId, artifactId, pageId, scenarioId) DO UPDATE SET tileHash = excluded.tileHash, sha = excluded.sha, authorId = excluded.authorId, createdAt = excluded.createdAt",
      ).run(c.repoId, artifact, b.page, b.scenario, tile.hash, at.sha, user, now());
      return { page: b.page, scenario: b.scenario, approved: true, hash: tile.hash, sha: at.sha };
    }),
  );

  return {
    /** The hash of a tile at a commit (undefined: no such tile), so a comment on it can tell that the tile changed since. */
    async tileHash(artifact: string, sha: string, page: string, scenario: string): Promise<string | undefined> {
      const side = await sideAt(artifact, await h.root(artifact), sha).catch(() => undefined);
      return side?.tiles.find((t) => t.page === page && t.scenario.id === scenario)?.hash;
    },
  };
}
