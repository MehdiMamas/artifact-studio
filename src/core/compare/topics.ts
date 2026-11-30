// Topics from tags: `<project>/topic/<slug>/start` and `.../end`; a reopened topic adds `start-2` and `end-2`.
import type { Topic, TopicEnd, TopicPair } from "../../server/types.ts";

export interface TagAt {
  name: string;
  sha: string;
  date: string;
}
/** The canvas commits from `from` (included) to `to` (a sha, or "HEAD" while open), by ancestry. */
export type Members = (from: string, to: string) => Promise<string[]>;

const NAME = /^(.+)\/topic\/([a-z0-9-]{1,60})\/(start|end)(?:-(\d+))?$/;
const at = (t: TagAt): TopicEnd => ({ tag: t.name, sha: t.sha, short: t.sha.slice(0, 7), date: t.date });
const time = (d: string) => Date.parse(d); // NaN when the date is unknown: it never swaps a pair

const newest = (d: string) => (Number.isNaN(time(d)) ? -Infinity : time(d));

/** Groups tags into topics (one per slug, pairs by number) and counts each pair's canvas commits through `members`. A tag that does not fit the pattern is ignored. */
export async function topicsOf(tags: TagAt[], members: Members): Promise<Topic[]> {
  const by = new Map<string, Map<number, { start?: TagAt; end?: TagAt }>>();
  for (const t of tags) {
    const m = NAME.exec(t.name);
    if (!m) continue;
    const pairs = by.get(m[2]!) ?? new Map();
    by.set(m[2]!, pairs);
    const n = m[4] ? Number(m[4]) : 1;
    pairs.set(n, { ...pairs.get(n), [m[3] as "start" | "end"]: t });
  }
  const sets = new Map<string, Set<string>>();
  const topics: Topic[] = [];
  for (const [slug, pairs] of by) {
    const out: TopicPair[] = [];
    const set = new Set<string>();
    for (const [n, p] of [...pairs].sort((a, b) => a[0] - b[0])) {
      if (!p.start) continue; // an end tag with no start tag names no run of work
      const swapped = !!p.end && time(p.end.date) < time(p.start.date); // false when either date is unknown
      const inside = await members(swapped ? p.end!.sha : p.start.sha, p.end ? (swapped ? p.start.sha : p.end.sha) : "HEAD");
      inside.forEach((x) => set.add(x));
      out.push({ n, start: at(p.start), ...(p.end ? { end: at(p.end) } : {}), commits: inside.length, ...(swapped ? { swapped } : {}) });
    }
    if (!out.length) continue;
    sets.set(slug, set);
    const open = out.some((p) => !p.end);
    topics.push({
      slug,
      state: out.some((p) => p.swapped) ? "check" : open ? "open" : "done",
      reopened: out.length > 1,
      pairs: out,
      commits: out.reduce((n, p) => n + p.commits, 0),
      sharesWith: [],
      date: out.flatMap((p) => [p.start.date, p.end?.date ?? ""]).sort((a, b) => newest(b) - newest(a))[0]!,
    });
  }
  for (const t of topics) t.sharesWith = topics.filter((o) => o !== t && [...sets.get(o.slug)!].some((s) => sets.get(t.slug)!.has(s))).map((o) => o.slug);
  return topics.sort((a, b) => newest(b.date) - newest(a.date));
}
