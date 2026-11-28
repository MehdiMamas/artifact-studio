import type { ArtifactRow, FrameDetail, ServerEvent, SnapshotResponse } from "../server/types.ts";

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((body as { message?: string }).message ?? `${res.status}`), { status: res.status, body });
  return body as T;
}

export interface Local {
  owner: string;
  repo: string;
  repoId: number;
}

export const api = (l: Local) => {
  const R = `/api/repos/${encodeURIComponent(l.owner)}/${encodeURIComponent(l.repo)}`;
  const A = (a: string) => `${R}/artifacts/${encodeURIComponent(a)}`;
  return {
    artifacts: () => json<{ artifacts: ArtifactRow[] }>(`${R}/artifacts`),
    snapshot: (a: string, page?: string) => json<SnapshotResponse>(`${A(a)}/snapshot${page ? `?page=${encodeURIComponent(page)}` : ""}`),
    frame: (a: string, page: string, id: string) => json<FrameDetail>(`${A(a)}/frames/${encodeURIComponent(id)}?page=${encodeURIComponent(page)}`),
    render: (a: string, page: string, frames?: string[]) =>
      json<{ queued: number; cached: number }>(`${A(a)}/render`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(frames ? { page, frames } : { page, priority: "all" }),
      }),
    events: (on: (e: ServerEvent) => void) => {
      const es = new EventSource(`${R}/events`);
      for (const t of ["progress", "frame"]) es.addEventListener(t, (m) => on(JSON.parse((m as MessageEvent<string>).data) as ServerEvent));
      return () => es.close();
    },
  };
};

export const getLocal = () => json<Local>("/api/local");

/** The three stored sizes; the browser caches each for a year because the hash names the content. */
export const imgUrl = (repoId: number, hash: string, size: "thumb" | "1x" | "2x") => `/img/${repoId}/${hash}?size=${size}`;
