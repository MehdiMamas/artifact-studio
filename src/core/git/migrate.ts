// #59 part 4: split the old one-repository hub into one private GitHub repository per canvas, <owner>/<id>-canvas.
// Planning only reads the old hub. Applying works in a throwaway clone and never writes the old hub (it stays as the backup).
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SUFFIX, TOPIC, nameOk, run, type Run } from "./repo.ts";

export interface PlanRow {
  id: string;
  repo: string;
  /** Already on GitHub: left alone, never pushed over. */
  exists: boolean;
  /** Commits that touch the folder (what the split repository gets). */
  commits: number;
  /** Tags `<id>/*`, carried under the same names. */
  tags: string[];
  /** Bytes of the folder's files at HEAD. */
  bytes: number;
  /** Why this canvas is skipped, when it is. */
  skip?: string;
}

const lines = (s: string) => s.split("\n").filter(Boolean);

/** One row per canvas folder (one with artifact.json) in the old hub. Read-only: `gh repo view` and git reads only. */
export async function plan(hub: string, owner: string, r: Run = run): Promise<PlanRow[]> {
  const rows: PlanRow[] = [];
  for (const e of readdirSync(hub, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory() || !existsSync(join(hub, e.name, "artifact.json"))) continue;
    const id = e.name;
    const repo = `${owner}/${id}${SUFFIX}`;
    const exists = await r("gh", ["repo", "view", repo, "--json", "name"]).then(() => true, () => false);
    const commits = Number((await r("git", ["rev-list", "--count", "HEAD", "--", id], hub)).trim());
    const tags = lines(await r("git", ["tag", "-l", `${id}/*`], hub));
    const bytes = lines(await r("git", ["ls-tree", "-r", "-l", "HEAD", id], hub)).reduce((n, l) => n + (Number(/^\S+ \S+ \S+\s+(\d+)\t/.exec(l)?.[1]) || 0), 0);
    const skip = !nameOk(id) ? "name is not lowercase letters, digits and dashes" : exists ? `${repo} already exists on GitHub` : commits === 0 ? "no commits touch this folder" : undefined;
    rows.push({ id, repo, exists, commits, tags, bytes, ...(skip ? { skip } : {}) });
  }
  return rows;
}

export function render(rows: PlanRow[], apply: boolean): string {
  const out = rows.map((p) => `${p.skip ? "skip" : apply ? "make" : "would make"}  ${p.repo}  exists=${p.exists}  commits=${p.commits}  tags=${p.tags.length}  ${(p.bytes / 1024).toFixed(0)} KiB${p.skip ? `  (${p.skip})` : ""}`);
  const todo = rows.filter((p) => !p.skip);
  out.push(`${todo.length} of ${rows.length} canvases to migrate, ${todo.reduce((n, p) => n + p.tags.length, 0)} tags.${apply ? "" : " Dry run: nothing created. Add --apply to run it."}`);
  return out.join("\n");
}

/**
 * The real run: per canvas that is not skipped, create the private repository with the topic, split the folder's history
 * with `git subtree split` in a throwaway clone, and push main plus every tag. A failure stops at that canvas; re-running skips the ones done (they now exist).
 */
export async function apply(hub: string, rows: PlanRow[], r: Run = run, url = (repo: string) => `https://github.com/${repo}.git`): Promise<string[]> {
  const work = mkdtempSync(join(tmpdir(), "studio-migrate-"));
  const done: string[] = [];
  try {
    const clone = join(work, "hub");
    await r("git", ["clone", "--no-local", "--no-hardlinks", hub, clone]);
    for (const p of rows) {
      if (p.skip) continue;
      await r("gh", ["repo", "create", p.repo, "--private"]);
      await r("gh", ["repo", "edit", p.repo, "--add-topic", TOPIC]);
      await r("git", ["-C", clone, "subtree", "split", `--prefix=${p.id}`, "-b", `split-${p.id}`]);
      const to = url(p.repo);
      await r("git", ["-C", clone, "push", to, `split-${p.id}:refs/heads/main`]);
      // A tag points at a hub commit; the same split of that commit is its commit in the new repository.
      for (const t of p.tags) {
        const sha = (await r("git", ["-C", clone, "subtree", "split", `--prefix=${p.id}`, `refs/tags/${t}`])).trim();
        await r("git", ["-C", clone, "push", to, `${sha}:refs/tags/${t}`]);
      }
      done.push(p.repo);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return done;
}
