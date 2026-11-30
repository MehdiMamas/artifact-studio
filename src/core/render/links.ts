import type { Snapshot } from "./snapshot.ts";

/** One link out of a frame, as the arrow layer needs it. `to` is a frame id on `page` (the href itself for a missing one). */
export interface LinkRow {
  from: string;
  to: string;
  page: string;
  /** frame: same page; page: another page; missing: a relative href that is no frame; external: a scheme, host or fragment. */
  kind: "frame" | "page" | "missing" | "external";
  href: string;
  /** Frame-local CSS px: x, y, w, h. */
  box: [number, number, number, number];
}

const EXTERNAL = /^([a-z][a-z0-9+.-]*:|\/\/|#|$)/i;

/** The links of one rendered frame. The snapshot keeps `frame` ("page/frame") only when the href is a frame, so a missing frame and an external href are told apart by the href. */
export function linksOf(from: string, page: string, links: Snapshot["links"]): LinkRow[] {
  return links.map((l): LinkRow => {
    if (l.frame) {
      const i = l.frame.indexOf("/");
      const pg = l.frame.slice(0, i);
      return { from, to: l.frame.slice(i + 1), page: pg, kind: pg === page ? "frame" : "page", href: l.href, box: l.box };
    }
    return { from, to: l.href, page, kind: EXTERNAL.test(l.href.trim()) ? "external" : "missing", href: l.href, box: l.box };
  });
}
