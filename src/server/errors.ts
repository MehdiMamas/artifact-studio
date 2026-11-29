// One error body and one code list for the local and the hosted server (blueprint v2 Errors): { error: { code, message, hint?, details?, requestId } }.
// The same codes are used by the MCP tools. Clients switch on `code`; message and hint are for people.
import { randomBytes } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { redact } from "../core/git/mirror.ts";

export const STATUS = {
  UNAUTHENTICATED: 401,
  BAD_SIGNATURE: 401,
  BAD_CSRF: 403,
  FORBIDDEN: 403,
  BAD_HOST: 421,
  PROJECT_NOT_FOUND: 404,
  REF_NOT_FOUND: 404,
  ARTIFACT_NOT_FOUND: 404,
  PAGE_NOT_FOUND: 404,
  FRAME_NOT_FOUND: 404,
  INSTALLATION_GONE: 404,
  TOKEN_NOT_FOUND: 404,
  NOT_FOUND: 404,
  MANIFEST_INVALID: 422,
  INVALID_ARGUMENT: 400,
  NO_DELIVERY: 400,
  RENDER_PENDING: 409,
  CONFLICT: 409,
  REPO_SYNCING: 409,
  TOO_LARGE: 413,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  NOT_IMPLEMENTED: 501,
  GITHUB_UNAVAILABLE: 503,
} as const;
export type ErrorCode = keyof typeof STATUS;

export const newRequestId = () => `req_${randomBytes(8).toString("hex")}`;

export interface ErrorExtra {
  hint?: string;
  details?: unknown;
}

/** The error code each request ended with, for its log line. */
export const codeOf = new WeakMap<FastifyRequest, ErrorCode>();

/** Sends the error body for `code` with its status; the request id is the one the log line of this request carries. */
export function sendError(reply: FastifyReply, code: ErrorCode, message: string, extra: ErrorExtra = {}) {
  codeOf.set(reply.request, code);
  return reply.code(STATUS[code]).send({ error: { code, message, ...extra, requestId: reply.request.id } });
}

/** Fastify's own errors (bad JSON, a body over the limit) in the same shape; anything else is INTERNAL, whose message is never shown, and its stack goes to the log. */
export function handleError(err: unknown, reply: FastifyReply, log?: (o: object) => void) {
  const e = err as Error & { statusCode?: number };
  if (e.statusCode === 413) return sendError(reply, "TOO_LARGE", "The request is too large.");
  if (e.statusCode && e.statusCode < 500) return sendError(reply, "INVALID_ARGUMENT", redact(e.message));
  log?.({ level: "error", requestId: reply.request.id, code: "INTERNAL", message: e.message.slice(0, 500), stack: e.stack });
  return sendError(reply, "INTERNAL", "Something went wrong on the server.");
}
