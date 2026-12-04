import type { LinkRow } from "../core/render/links.ts";
import type { Snapshot } from "../core/render/snapshot.ts";
import type { ArtifactRow, BranchesResponse, CommitsResponse, CompareResponse, FrameDetail, RenderInfo, SearchResponse, ServerEvent, SnapshotResponse, SourceDiffResponse, SourceResponse, TopicsResponse } from "../server/types.ts";

/** Hosted mode: the token /api/me gave this session; every write sends it back (local mode has none). */
let csrf = "";
export const setCsrf = (t: string) => (csrf = t);

export async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init?.method && init.method !== "GET" && csrf ? { ...init, headers: { ...init.headers, "x-studio-csrf": csrf } } : init);
  const body = await res.json().catch(() => ({}));
  // The server's error body is { error: { code, message, details?, requestId } }; the screens read message, code and findings from the error.
  if (!res.ok) {
    const e = (body as { error?: { code?: string; message?: string; details?: { findings?: unknown } } }).error;
    throw Object.assign(new Error(e?.message ?? `${res.status}`), { status: res.status, retryAfter: Number(res.headers.get("retry-after")) || undefined, body: { ...e, findings: e?.details?.findings } });
  }
  return body as T;
}

export interface Local {
  owner: string;
  repo: string;
  repoId: number;
  /** `studio serve`: the folder is a hub of canvas repositories (#59). */
  hub?: boolean;
  /** Local mode: the loopback port script frames are served from, and per artifact the token its URLs start with (#92). Absent when no frame runs scripts. */
  framesPort?: number;
  framesTokens?: Record<string, string>;
}

/** `commit` reads the canvas as it was at that commit (read-only); without it, the working tree. */
export const api = (l: Local, commit?: string) => {
  const R = `/api/repos/${encodeURIComponent(l.owner)}/${encodeURIComponent(l.repo)}`;
  const A = (a: string) => `${R}/artifacts/${encodeURIComponent(a)}`;
  // Detail, search and source read the working tree only: at a commit they are off rather than showing the wrong files.
  const live = <T,>(f: () => Promise<T>) => (commit ? Promise.reject(new Error("Not available when viewing a commit.")) : f());
  return {
    /** The artifact's API root; the review screens build their own URLs from it. */
    A,
    /** One page as pdf, zip or pptx (the working tree only): the file's bytes and name; an error carries the server's message. */
    exportPage: async (a: string, page: string, format: "pdf" | "zip" | "pptx") => {
      const res = await fetch(`${A(a)}/pages/${encodeURIComponent(page)}/export?format=${format}`, { method: "POST", ...(csrf ? { headers: { "x-studio-csrf": csrf } } : {}) });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw Object.assign(new Error(body.error?.message ?? `The export failed (${res.status}).`), { status: res.status });
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `export.${format}`;
      return { blob: await res.blob(), name };
    },
    artifacts: () => json<{ artifacts: ArtifactRow[] }>(`${R}/artifacts`),
    snapshot: (a: string, page?: string) => json<SnapshotResponse>(`${A(a)}/snapshot?${new URLSearchParams({ ...(page ? { page } : {}), ...(commit ? { ref: commit } : {}) })}`),
    frame: (a: string, page: string, id: string) => live(() => json<FrameDetail>(`${A(a)}/frames/${encodeURIComponent(id)}?page=${encodeURIComponent(page)}`)),
    // A commit's missing frames are queued by the snapshot itself.
    render: (a: string, page: string, frames?: string[]) =>
      commit ? Promise.resolve({ queued: 0, cached: 0 }) : json<{ queued: number; cached: number }>(`${A(a)}/render`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(frames ? { page, frames } : { page, priority: "all" }),
      }),
    commits: (a: string, o: { ref?: string; all?: boolean; light?: boolean } = {}) => json<CommitsResponse>(`${A(a)}/commits?${new URLSearchParams({ limit: "50", ...(o.ref ? { ref: o.ref } : {}), ...(o.all ? { all: "true" } : {}), ...(o.light ? { light: "true" } : {}) })}`),
    topics: (a: string) => json<TopicsResponse>(`${A(a)}/topics`),
    branches: (a: string) => json<BranchesResponse>(`${A(a)}/branches`),
    compare: (a: string, base: string, head: string, page: string) => json<CompareResponse>(`${A(a)}/compare?${new URLSearchParams({ base, head, page })}`),
    sourceDiff: (a: string, base: string, head: string, page: string, frame: string) => json<SourceDiffResponse>(`${A(a)}/source-diff?${new URLSearchParams({ base, head, page, frame })}`),
    search: (a: string, page: string, q: string, signal?: AbortSignal) => live(() => json<SearchResponse>(`${A(a)}/search?${new URLSearchParams({ page, q })}`, { signal })),
    frameSnapshot: (a: string, page: string, id: string) => live(() => json<Snapshot>(`${A(a)}/frames/${encodeURIComponent(id)}/snapshot?${new URLSearchParams({ page })}`)),
    links: (a: string, page: string) => live(() => json<{ links: LinkRow[] }>(`${A(a)}/pages/${encodeURIComponent(page)}/links`)),
    source: (a: string, page: string, id: string, file?: string) => live(() => json<SourceResponse>(`${A(a)}/frames/${encodeURIComponent(id)}/source?${new URLSearchParams({ page, ...(file ? { file } : {}) })}`)),
    events: (on: (e: ServerEvent) => void) => {
      const es = new EventSource(`${R}/events`);
      // The wire names are the server's (render.progress, render.frame, compare.ready); the screens keep their own event shapes.
      const data = (m: Event) => JSON.parse((m as MessageEvent<string>).data);
      es.addEventListener("render.progress", (m) => on({ type: "progress", done: data(m).done, total: data(m).total }));
      es.addEventListener("render.frame", (m) => {
        const d = data(m);
        on({ type: "frame", artifact: d.artifact, page: d.page, frameId: d.frame, render: { status: d.status, png: d.png, reason: d.reason } });
      });
      es.addEventListener("review.changed", (m) => on({ type: "review", artifact: data(m).artifact, sha: data(m).sha, status: data(m).status }));
      es.addEventListener("commit.new", (m) => on({ type: "commit", sha: data(m).sha }));
      es.addEventListener("compare.ready", () => on({ type: "compare" }));
      es.addEventListener("reload", () => on({ type: "reload" }));
      // The server lost track of what this tab missed, or the stream (re)opened: the screens fetch the snapshot again.
      es.addEventListener("reset", () => on({ type: "reset" }));
      // The first open too: the viewer re-subscribes after every snapshot, and renders that finished in that gap sent their events to nobody; the render route then answers "cached" with no event, so the frame would stay grey.
      es.onopen = () => on({ type: "reset" });
      return () => es.close();
    },
  };
};

/** A snapshot fetched again after a reset: it wins, except that a frame this tab already saw finish does not go back to queued (its render event may have landed while the snapshot was in flight; a real change sends its own event). */
export const mergeRenders = <R extends { status: string }>(now: Map<string, R>, fresh: Map<string, R>) =>
  new Map([...fresh].map(([id, r]) => [id, r.status === "queued" && now.get(id) && now.get(id)?.status !== "queued" ? (now.get(id) as R) : r]));

export const getLocal = () => json<Local>("/api/local");

/** The stored sizes; the browser caches each for a year because the hash names the content. */
export const imgUrl = (repoId: number, hash: string, size: "thumb" | "0.25x" | "0.5x" | "1x" | "2x") => `/img/${repoId}/${hash}?size=${size}`;
/** Widths the server resizes to, 8% apart: the browser then shrinks an image by at most 8%, where its own filter goes soft. */
export const bucket = (px: number) => Math.round(256 * 1.08 ** Math.ceil(Math.log(Math.max(px, 16) / 256) / Math.log(1.08)));
/** The 2x PNG resized with Lanczos to `w` pixels wide; the 2x itself once that is as wide. */
export const widthUrl = (repoId: number, hash: string, frameW: number, w: number) => (w >= frameW * 2 ? imgUrl(repoId, hash, "2x") : `/img/${repoId}/${hash}?w=${w}`);
/** The bucket at or above `px` device pixels. */
export const sizedUrl = (repoId: number, hash: string, frameW: number, px: number) => widthUrl(repoId, hash, frameW, bucket(px));

/** A render event for a frame that did not finish ok has no `prev`; it keeps the image this tab already had (the old render, or its prev), so a failure does not turn the frame grey. */
export const keepPrev = (old: RenderInfo | undefined, r: RenderInfo): RenderInfo =>
  r.status === "ok" || r.prev || !old ? r : { ...r, ...(old.status === "ok" && old.png ? { prev: { png: old.png, key: old.key ?? "" } } : old.prev ? { prev: old.prev } : {}) };
