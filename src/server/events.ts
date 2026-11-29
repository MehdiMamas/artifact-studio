// The event stream of one repository (blueprint v2 Endpoints): named events with ids, the last 500 kept in memory so a browser that
// reconnects with Last-Event-ID gets what it missed, and a keep-alive comment every 25 s.
import { randomBytes } from "node:crypto";
import type { FastifyReply } from "fastify";
import type { ServerEvent } from "./types.ts";

export interface Wire {
  name: string;
  data: object;
}

/** Studio's in-process events under their v2 wire names. */
export function toWire(e: ServerEvent, sha: string, failed = 0): Wire {
  switch (e.type) {
    case "progress":
      return { name: "render.progress", data: { sha, done: e.done, total: e.total, failed } };
    case "frame":
      return { name: "render.frame", data: { sha, artifact: e.artifact, page: e.page, frame: e.frameId, status: e.render.status, png: e.render.png, ...(e.render.reason ? { reason: e.render.reason } : {}) } };
    case "compare":
      return { name: "compare.ready", data: { ...(e.base ? { base: e.base } : {}), ...(e.head ? { head: e.head } : {}), ...(e.page ? { page: e.page } : {}) } };
    case "review":
      return { name: "review.changed", data: { artifact: e.artifact, sha: e.sha, status: e.status } };
    case "commit":
      return { name: "commit.new", data: { sha: e.sha } };
    case "reload":
      return { name: "reload", data: {} };
    case "reset":
      return { name: "reset", data: {} };
  }
}

export class EventLog {
  private log: { id: number; name: string; data: object }[] = [];
  private next = 1;
  private subs = new Set<(id: number, w: Wire) => void>();
  private keep = 500;
  /** Ids go out as "<epoch>:<n>": a browser that returns with another epoch (the server restarted) or an id the buffer no longer holds is sent `reset` and must fetch everything again. */
  readonly epoch = randomBytes(4).toString("hex");

  add(w: Wire) {
    const id = this.next++;
    this.log.push({ id, ...w });
    if (this.log.length > this.keep) this.log.shift();
    for (const s of this.subs) s(id, w);
  }

  /** Writes the stream head, replays what `lastId` missed (or sends `reset` when it cannot), then follows live; returns the stop function. */
  attach(reply: FastifyReply, lastId: string | undefined, hello?: Wire): () => void {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
    const send = (id: number | undefined, w: Wire) => res.write(`${id ? `id: ${this.epoch}:${id}\n` : ""}event: ${w.name}\ndata: ${JSON.stringify(w.data)}\n\n`);
    const [ep, n] = (lastId ?? "").split(":");
    const from = Number(n);
    if (ep && from > 0) {
      if (ep === this.epoch && from < this.next && from + 1 >= this.next - this.log.length) {
        for (const m of this.log) if (m.id > from) send(m.id, m);
      } else {
        send(undefined, { name: "reset", data: {} });
        if (hello) send(undefined, hello);
      }
    } else if (hello) send(undefined, hello);
    this.subs.add(send);
    const beat = setInterval(() => res.write(": keep-alive\n\n"), 25_000);
    return () => {
      clearInterval(beat);
      this.subs.delete(send);
      res.end();
    };
  }
}
