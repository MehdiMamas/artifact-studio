// #59 part 4: split the old one-repository hub into one private GitHub repository per canvas, <owner>/<id>-canvas.
// Planning only reads the old hub. Applying works in a throwaway clone and never writes the old hub (it stays as the backup).
// A run that stopped halfway is finished by running it again: a repository that exists but lacks main, the topic or tags is completed, never force-pushed.
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SUFFIX, TOPIC, nameOk, run, type Run } from "./repo.ts";

export interface PlanRow {
  id: string;
  repo: string;
  exists: boolean;
  /** The branch pushed in the canvas repository: main, or master when an existing repository's default is master. */
  target: string;
  /** Existing repository has that branch / the topic. A new one has neither. */
  hasMain: boolean;
  hasTopic: boolean;
  /** Approximate: commits that touch the folder (merges and renames can shift it); the split repository gets the folder's own history. */
  commits: number;
  /** Tags `<id>/*` that can be carried, under the same names. */
  tags: string[];
  /** Carried tags the repository does not have yet (all of them for a new repository). */
  missingTags: string[];
  /** Tags left behind, with why: the folder did not exist at that commit, or the commit is not on the hub's branch. */
  skippedTags: { tag: string; why: string }[];
  /** Bytes of the folder's files at HEAD. */
  bytes: number;
  /** Why nothing is done for this canvas, when so. */
  skip?: string;
}
export interface Plan {
  branch: string;
  /** Count of uncommitted files in the old hub. */
  dirty: number;
  rows: PlanRow[];
}

const lines = (s: string) => s.split("\n").filter(Boolean);
const JUNK = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]); // files the OS makes; they are not uncommitted work
const ghUrl = (repo: string) => `https://github.com/${repo}.git`;

/** Read-only: `gh repo view`, `git ls-remote` and git reads. Nothing is created and the hub's objects are not touched. */
export async function plan(hub: string, owner: string, r: Run = run, url = ghUrl): Promise<Plan> {
  const branch = (await r("git", ["rev-parse", "--abbrev-ref", "HEAD"], hub)).trim();
  const dirty = lines(await r("git", ["status", "--porcelain"], hub)).filter((l) => !JUNK.has(l.slice(3).split("/").pop()!)).length;
  const rows: PlanRow[] = [];
  for (const e of readdirSync(hub, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory() || !existsSync(join(hub, e.name, "artifact.json"))) continue;
    const id = e.name;
    const repo = `${owner}/${id}${SUFFIX}`;
    const view = await r("gh", ["repo", "view", repo, "--json", "name,repositoryTopics"]).then((o) => JSON.parse(o || "{}") as { repositoryTopics?: { name?: string; topic?: { name?: string } }[] }, (e: Error) => {
      if (/Could not resolve/i.test(e.message)) return undefined; // not found: the repository is to be created
      throw e; // anything else (sign-in, network) must not look like "missing"
    });
    const exists = !!view;
    const hasTopic = !!view?.repositoryTopics?.some((t) => (t.name ?? t.topic?.name) === TOPIC);
    const refs = exists ? lines(await r("git", ["ls-remote", url(repo)])).map((l) => l.split(/\s+/)[1]!) : [];
    const remoteTags = new Set(refs.filter((f) => f.startsWith("refs/tags/")).map((f) => f.slice(10).replace(/\^\{\}$/, "")));
    const commits = Number((await r("git", ["rev-list", "--count", "HEAD", "--", id], hub)).trim());
    const tags: string[] = [];
    const skippedTags: PlanRow["skippedTags"] = [];
    for (const tag of lines(await r("git", ["tag", "-l", `${id}/*`], hub))) {
      const here = (await r("git", ["ls-tree", "--name-only", `refs/tags/${tag}`, "--", id], hub).catch(() => "")).trim();
      const onBranch = await r("git", ["merge-base", "--is-ancestor", `refs/tags/${tag}^{commit}`, "HEAD"], hub).then(() => true, () => false);
      if (!here) skippedTags.push({ tag, why: `${id}/ did not exist at that commit` });
      else if (!onBranch) skippedTags.push({ tag, why: `not on ${branch}` });
      else tags.push(tag);
    }
    const missingTags = exists ? tags.filter((t) => !remoteTags.has(t)) : tags;
    const target = refs.includes("refs/heads/master") && !refs.includes("refs/heads/main") ? "master" : "main";
    const hasMain = refs.includes(`refs/heads/${target}`);
    const bytes = lines(await r("git", ["ls-tree", "-r", "-l", "HEAD", id], hub)).reduce((n, l) => n + (Number(/^\S+ \S+ \S+\s+(\d+)\t/.exec(l)?.[1]) || 0), 0);
    const heads = refs.filter((f) => f.startsWith("refs/heads/"));
    const skip = !nameOk(id) ? "name is not lowercase letters, digits and dashes" : heads.length && !heads.some((h) => h === "refs/heads/main" || h === "refs/heads/master") ? `its branch is ${heads[0]!.slice(11)}, not main or master; refused, fix it by hand` : commits === 0 ? "no commits touch this folder" : exists && hasMain && hasTopic && !missingTags.length ? "already complete on GitHub" : undefined;
    rows.push({ id, repo, exists, target, hasMain, hasTopic, commits, tags, missingTags, skippedTags, bytes, ...(skip ? { skip } : {}) });
  }
  return { branch, dirty, rows };
}

/** Why a real run must not start, or undefined. */
export const refusal = (p: Plan): string | undefined =>
  p.branch === "HEAD" ? "the hub is on a detached HEAD; check out main or master first" : p.branch !== "main" && p.branch !== "master" ? `the hub is on "${p.branch}"; only main or master can be migrated, switch it first` : p.dirty ? `the hub has ${p.dirty} uncommitted file${p.dirty === 1 ? "" : "s"}; commit them first (the split only sees committed work)` : undefined;

export function render(p: Plan, applying: boolean): string {
  const out: string[] = [];
  const bad = refusal(p);
  if (bad) out.push(`${applying ? "refusing" : "warning"}: ${bad}`);
  for (const r of p.rows) {
    const what = r.skip ?? (r.exists ? `complete it: ${[!r.hasMain && r.target, !r.hasTopic && "topic", r.missingTags.length && `${r.missingTags.length} tags`].filter(Boolean).join(", ")}` : "create it");
    out.push(`${r.skip ? "skip" : applying ? "do  " : "would"}  ${r.repo}  exists=${r.exists}  ~commits=${r.commits}  tags=${r.tags.length}  ${(r.bytes / 1024).toFixed(0)} KiB  (${what})${r.target === "main" ? "" : `  pushes to ${r.target}, the existing default`}`);
    for (const t of r.skippedTags) out.push(`        tag ${t.tag} left behind: ${t.why}`);
  }
  const todo = p.rows.filter((r) => !r.skip);
  out.push(`${todo.length} of ${p.rows.length} canvases to do, ${todo.reduce((n, r) => n + r.missingTags.length, 0)} tags to push.${applying ? "" : " Dry run: nothing created. Add --apply to run it."}`);
  return out.join("\n");
}

/**
 * The real run. Per canvas that is not skipped: create the private repository if missing, make sure it has the topic, split the folder's history with
 * `git subtree split` in a throwaway clone, push the branch (never forced: a rejected push stops the run) and every tag it lacks.
 * A failure names the finished canvases and the incomplete repository; running again completes it.
 */
export async function apply(hub: string, p: Plan, r: Run = run, url = ghUrl): Promise<{ done: string[]; skippedTags: string[]; refused: string[] }> {
  const bad = refusal(p);
  if (bad) throw new Error(`refusing to migrate: ${bad}.`);
  const work = mkdtempSync(join(tmpdir(), "studio-migrate-"));
  const clean = () => rmSync(work, { recursive: true, force: true });
  const sigs = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
  const onSig = (s: keyof typeof sigs) => () => (clean(), process.exit(sigs[s]));
  const handlers = (Object.keys(sigs) as (keyof typeof sigs)[]).map((s) => [s, onSig(s)] as const);
  for (const [s, h] of handlers) process.once(s, h);
  const done: string[] = [];
  const skippedTags: string[] = [];
  const refused: string[] = [];
  let at = "";
  try {
    const clone = join(work, "hub");
    await r("git", ["clone", "--no-local", "--no-hardlinks", hub, clone]);
    for (const row of p.rows) {
      if (row.skip) continue;
      at = row.repo;
      if (!row.exists) await r("gh", ["repo", "create", row.repo, "--private"]);
      await r("git", ["-C", clone, "subtree", "split", `--prefix=${row.id}`, "-b", `split-${row.id}`]);
      const to = url(row.repo);
      const push = () => r("git", ["-C", clone, "push", to, `split-${row.id}:refs/heads/${row.target}`]);
      if (!row.hasMain) await push();
      else {
        // The branch is there: ahead of or equal to our split means nothing to push (tags may still be missing), behind means a fast-forward, anything else is not ours.
        const ref = `refs/remotes/canvas/${row.id}`;
        await r("git", ["-C", clone, "fetch", to, `refs/heads/${row.target}:${ref}`]);
        const ours = (await r("git", ["-C", clone, "rev-parse", `split-${row.id}`])).trim();
        const theirs = (await r("git", ["-C", clone, "rev-parse", ref])).trim();
        const isAnc = (a: string, b: string) => r("git", ["-C", clone, "merge-base", "--is-ancestor", a, b]).then(() => true, () => false);
        if (!(await isAnc(ours, theirs))) {
          if (await isAnc(theirs, ours)) await push();
          else {
            refused.push(`${row.repo}: its ${row.target} (${theirs.slice(0, 7)}) does not share history with this canvas's split (${ours.slice(0, 7)}); not ours or diverged. Nothing changed; rename or fix by hand.`);
            at = "";
            continue;
          }
        }
      }
      // The topic comes after a push that worked, so a refused push never tags a repository that is not ours.
      if (!row.hasTopic) await r("gh", ["repo", "edit", row.repo, "--add-topic", TOPIC]);
      // A tag points at a hub commit; the same split of that commit is its commit in the new repository.
      for (const t of row.missingTags) {
        let sha = "";
        try {
          sha = (await r("git", ["-C", clone, "subtree", "split", `--prefix=${row.id}`, `refs/tags/${t}`])).trim();
        } catch {}
        if (sha) await r("git", ["-C", clone, "push", to, `${sha}:refs/tags/${t}`]); // a push error stops the run
        else skippedTags.push(t);
      }
      done.push(row.repo);
      at = "";
    }
  } catch (e) {
    throw new Error(`${(e as Error).message.split("\n")[0]}\nfinished: ${done.join(", ") || "none"}\nincomplete: ${at || "none (stopped before the first repository)"}. Run it again to complete it.`);
  } finally {
    for (const [s, h] of handlers) process.off(s, h);
    clean();
  }
  return { done, skippedTags, refused };
}
