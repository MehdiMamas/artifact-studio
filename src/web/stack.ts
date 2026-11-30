import type { FrameRow, SnapshotResponse } from "../server/types.ts";

/** World units: a band is the page splitter, GAP the empty space after a page. */
export const BAND_H = 360;
export const GAP = 160;
export const ALL = "all";

export interface Band {
  page: string;
  title: string;
  count: number;
  y: number;
  h: number;
  /** The page could not be loaded: its band shows this instead of frames. */
  error?: string;
}

/** A frame in All pages is named `page/frameId`, so the same id on two pages stays two frames. */
export const allId = (page: string, id: string) => `${page}/${id}`;
export const splitId = (id: string): [string, string] => [id.slice(0, id.indexOf("/")), id.slice(id.indexOf("/") + 1)];

/** Every page one below the other: a band, then its frames shifted down. A page is as tall as its lowest frame bottom; an empty page is only its band. */
export function stackPages(pages: SnapshotResponse[], errors: Record<string, string> = {}): { frames: FrameRow[]; bands: Band[] } {
  const frames: FrameRow[] = [];
  const bands: Band[] = [];
  let top = 0;
  for (const s of pages) {
    // Frames may sit at a negative y: a page spans its lowest top to its lowest bottom, and is shifted so that top lands under the band.
    const minY = s.frames.reduce((m, f) => Math.min(m, f.y), Infinity);
    const height = s.frames.length ? s.frames.reduce((m, f) => Math.max(m, f.y + f.h), -Infinity) - minY : 0;
    bands.push({ page: s.page.id, title: s.page.title, count: s.frames.length, y: top, h: BAND_H, error: errors[s.page.id] });
    for (const f of s.frames) frames.push({ ...f, id: allId(s.page.id, f.id), y: f.y - minY + top + BAND_H + GAP / 2, section: s.page.id });
    top += BAND_H + (height ? GAP / 2 + height : 0) + GAP;
  }
  return { frames, bands };
}

/** The pages as one snapshot: ids are `page/frameId`, each page is a rail section. */
export function combine(pages: SnapshotResponse[], errors: Record<string, string> = {}): { snap: SnapshotResponse; bands: Band[] } {
  const { frames, bands } = stackPages(pages, errors);
  const s0 = pages[0]!;
  return { bands, snap: { ...s0, page: { id: ALL, title: "All pages", sections: pages.map((p) => ({ id: p.page.id, title: p.page.title })) }, frames, findings: pages.flatMap((p) => p.findings) } };
}
