// Hosted viewer: one local-mode Studio per added repository, served from an export of its default branch's tree (the mirror is bare and blob-less).
// The hosted app checks access first and then hands the request to that Studio, so the viewer routes are the same code in both modes.
import { join } from "node:path";
import { checkout, REF, treeAt } from "../../core/compare/git.ts";
import { auth } from "../../core/git/mirror.ts";
import { Renderer } from "../../core/render/render.ts";
import { buildApp } from "../app.ts";
import type { Studio } from "../app.ts";

export interface ViewRepo {
  id: number;
  owner: string;
  name: string;
  defaultBranch: string;
}

export function viewers(o: { data: string; mirror: (id: number) => string }) {
  // shortcut: one Renderer and one Studio per repo stay for the life of the process (a Studio is a db handle and a worker loop); add an idle timeout when many repos are open at once.
  let renderer: Renderer | undefined;
  const open = new Map<number, Promise<{ studio: Studio; tree: string }>>();

  /** The repo's Studio for the tree of its default branch now; a new tree (after a fetch) replaces the old one. Undefined when the branch has no tree. */
  async function get(r: ViewRepo, token: string): Promise<Studio | undefined> {
    const ref = `refs/heads/${r.defaultBranch}`;
    const tree = REF.test(ref) ? await treeAt(o.mirror(r.id), ref, "") : undefined;
    if (!tree) return undefined;
    const have = await open.get(r.id)?.catch(() => undefined);
    if (have?.tree === tree) return have.studio;
    const next = (async () => {
      await have?.studio.close();
      const base = join(o.data, "view", String(r.id));
      const dir = await checkout(o.mirror(r.id), tree, join(base, "tree"), auth(token));
      renderer ??= new Renderer();
      return { studio: await buildApp({ dir, data: join(base, "data"), renderer, repo: { id: r.id, owner: r.owner, name: r.name } }), tree };
    })();
    open.set(r.id, next);
    next.catch(() => open.delete(r.id)); // a failed build is tried again by the next request
    return (await next).studio;
  }

  return {
    get,
    close: async () => {
      for (const p of open.values()) await (await p.catch(() => undefined))?.studio.close();
      open.clear();
      await renderer?.close();
    },
  };
}
