// One JSON line per request and per job (blueprint v2 Errors, Logging). Never logged: tokens, cookies, webhook bodies, frame source, comment text.
import type { FastifyInstance } from "fastify";
import { redact } from "../core/git/mirror.ts";
import { codeOf } from "./errors.ts";

export type Sink = (line: string) => void;
export const stdout: Sink = (l) => void process.stdout.write(`${l}\n`);
export const stderr: Sink = (l) => void process.stderr.write(`${l}\n`);

export function logger(sink: Sink | undefined) {
  return (o: object) => sink?.(redact(JSON.stringify({ time: new Date().toISOString(), level: "info", ...o })));
}

/** Who a request was for, set by the route once known; goes on the request line. */
export const whoOf = new WeakMap<object, { userId?: number; repoId?: number }>();

/** A request line after every response. */
export function logRequests(app: FastifyInstance, log: (o: object) => void) {
  app.addHook("onResponse", async (req, reply) => {
    const code = codeOf.get(req);
    log({ level: reply.statusCode >= 500 ? "error" : "info", requestId: req.id, route: `${req.method} ${req.routeOptions?.url ?? "unmatched"}`, status: reply.statusCode, ms: Math.round(reply.elapsedTime), ...whoOf.get(req), ...(code ? { code } : {}) });
  });
}
