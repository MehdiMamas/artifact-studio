// Apps (#100): each app is served from its own origin, http://<app>--<canvas>.apps.localhost:<port>, by this same server.
// A request for such a host is answered here and nowhere else: only that app's files, GET and HEAD, never the API, the MCP or the viewer.
// App hosts are not in the Origin allow-list of app.ts, so a page of an app cannot post to /api (the browser sends its own Origin).
// /_studio/ on an app host is the bridge (#100 phase 2): bridge.js and /_studio/api/*, the app's own data. Every api request needs the header x-studio-app: 1,
// which a browser sends cross-origin only after a preflight that nothing here answers; so only the app's own page can call it.
import { isUtf8 } from "node:buffer";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { TYPES } from "../core/render/keys.ts";
import type { HubPlanner } from "../core/render/hub-plan.ts";
import { randomBytes } from "node:crypto";
import { type AppData, DataError, OWNER, type Ref, viewerOf, type Who } from "../mcp/appdata.ts";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, cleanPath, entryOf, MAX_FILE, readAppFile, readManifest } from "../mcp/apps.ts";
import { inside } from "../mcp/write.ts";
import { BRIDGE_JS } from "./bridge.ts";
import { STATUS } from "./errors.ts";
import { WALL_APP } from "./wall.ts";

/** <app>--<canvas>: an app id has no double hyphen, so the first one ends it. */
const HOST = /^([a-z0-9]+(?:-[a-z0-9]+)*)--([a-z0-9][a-z0-9-]*)\.apps\.localhost(?::\d+)?$/;
const EXTRA: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8", ".xml": "application/xml; charset=utf-8", ".wasm": "application/wasm", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".map": "application/json",
};
const type = (p: string) => {
  const ext = p.slice(p.lastIndexOf(".")).toLowerCase();
  return TYPES[ext] ?? EXTRA[ext] ?? "application/octet-stream";
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A favicon from app.json's icon: an emoji as it is, a word as its first letter. */
const faviconOf = (m: { icon?: string; title: string }) => {
  const icon = m.icon ?? m.title;
  const glyph = /\p{Extended_Pictographic}/u.test(icon) ? icon : (icon.trim()[0] ?? "A").toUpperCase();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><text x="16" y="25" font-size="24" text-anchor="middle" font-family="system-ui,sans-serif">${esc(glyph)}</text></svg>`;
};

/** The headers of every app response; connect-src is the app's declared https origins and nothing else. frame-ancestors lets the viewer (loopback, any port) embed it. */
export const appHeaders = (network: string[] = []) => ({
  "Content-Security-Policy": `default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'self'${network.map((n) => ` ${n}`).join("")}; base-uri 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:*`,
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
});

/** A fixed "Studio" link before </body>: inline styles only (the app CSP allows them), no script. */
const withStudioLink = (html: string, href: string) => {
  const a = `<a href="${href}" style="position:fixed;bottom:8px;left:8px;z-index:2147483647;padding:4px 10px;border-radius:6px;background:#17181A;color:#fff;font:500 13px/20px system-ui,sans-serif;text-decoration:none">\u2190 Studio</a>`;
  const m = [...html.matchAll(/<\/body\s*>/gi)].at(-1); // on the original string: lower-casing can change its length
  return m ? html.slice(0, m.index) + a + html.slice(m.index) : html + a;
};

const MAX_JSON = 1024 * 1024;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
/** The owner is a request that came straight from loopback; one forwarded by a proxy (a tailnet host in front) or from another address is a viewer.
 * A viewer is told apart by a random id in an HttpOnly cookie on the app origin, minted here when the browser has none (`set` is then the Set-Cookie value). */
export const whoOf = (req: FastifyRequest): { who: Who; set?: string } => {
  const direct = LOOPBACK.has(req.raw.socket.remoteAddress ?? "") && !Object.keys(req.headers).some((h) => h === "forwarded" || h === "x-real-ip" || h.startsWith("x-forwarded-") || h.startsWith("tailscale-"));
  if (direct) return { who: OWNER };
  const have = /(?:^|;\s*)studio_viewer=([0-9a-f]{32})(?:;|$)/.exec(req.headers.cookie ?? "")?.[1];
  const id = have ?? randomBytes(16).toString("hex");
  return { who: viewerOf(id), ...(have ? {} : { set: `studio_viewer=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000` }) };
};

async function readBody(req: FastifyRequest, cap: number): Promise<Buffer> {
  const big = () => new DataError("TOO_LARGE", `The request body is at most ${cap} bytes.`);
  if (Number(req.headers["content-length"]) > cap) throw big();
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req.raw) {
    if ((n += (c as Buffer).length) > cap) throw big();
    parts.push(c as Buffer);
  }
  return Buffer.concat(parts);
}

/** One bridge call: the verb after /_studio/api/ and its JSON body (or the raw bytes for a file upload). Returns the status, headers and body to send. */
async function api(data: AppData, ref: Ref, req: FastifyRequest, sub: string): Promise<{ type: string; body: Buffer | string }> {
  const json = (v: unknown) => ({ type: "application/json; charset=utf-8", body: JSON.stringify(v ?? null) });
  const m = req.method;
  if (sub === "files" && m === "GET") return json({ files: data.filesList(ref) });
  if (sub.startsWith("files/")) {
    const name = decodeURIComponent(sub.slice(6));
    if (m === "GET") {
      const b = data.filesRead(ref, name);
      if (!b) throw new DataError("NOT_FOUND", `No file ${name}.`);
      return { type: type(name), body: b };
    }
    if (m === "PUT") return json(data.filesWrite(ref, name, await readBody(req, MAX_FILE)));
    if (m === "DELETE") return json(data.filesDelete(ref, name));
  } else if (m === "POST" && /^(db|storage)\/[a-z-]+$/.test(sub)) {
    let b: Record<string, any> = {};
    const raw = (await readBody(req, MAX_JSON)).toString("utf8");
    if (raw) try { b = JSON.parse(raw); } catch { throw new DataError("INVALID_ARGUMENT", "The body is not valid JSON."); }
    if (typeof b !== "object" || b === null || Array.isArray(b)) throw new DataError("INVALID_ARGUMENT", "The body must be a JSON object.");
    switch (sub) {
      case "db/get": return json(data.get(ref, b.collection, b.id));
      case "db/list": return json(data.list(ref, b.collection, b));
      case "db/query": return json(await data.query(ref, b.sql, b.params));
      case "db/write": return json(data.write(ref, b.collection, b.id, b.doc));
      case "db/str-replace": return json(data.strReplace(ref, b.collection, b.id, b.field, b.old, b.new));
      case "db/whoami": return json(data.whoami(ref));
      case "db/usage": return json(data.usage(ref));
      case "db/rules": return json(data.rules(ref));
      case "storage/get": return json(data.storageGet(ref, b.key, b.shared));
      case "storage/set": return json(data.storageSet(ref, b.key, b.value, b.shared));
      case "storage/delete": return json(data.storageDelete(ref, b.key, b.shared));
      case "storage/list": return json(data.storageList(ref, b.prefix, b.shared));
    }
  }
  throw new DataError("NOT_FOUND", "No such bridge route.");
}

/** /_studio/canvas/<path>: read-only files of the canvas an app belongs to, so a wall can show its frames without a copy. Only `pages/<page>/frames/*.html`
 * and `shared/**` (what frames load; their `../../../shared/` resolves to /_studio/canvas/shared/). Anything else, a symlink or a path out of the root is undefined. */
// The same pattern as `frame` in schema/scenarios.v1.json; cleanPath adds the segment rule that blueprint/scripts/gen.mjs also checks.
const CANVAS_FRAME = /^pages\/[^/]+\/frames\/[^/]+\.html$/;
export function canvasFile(root: string, encoded: string): { body: Buffer; path: string } | undefined {
  try {
    const path = decodeURIComponent(encoded);
    if (path.includes("\\") || path.includes("\0") || !(CANVAS_FRAME.test(path) || path.startsWith("shared/"))) return undefined;
    cleanPath(path);
    const abs = join(root, ...path.split("/"));
    const st = lstatSync(abs, { throwIfNoEntry: false });
    return st?.isFile() && st.size <= MAX_FILE && inside(root, abs) ? { body: readFileSync(abs), path } : undefined;
  } catch {
    return undefined;
  }
}

/** Register before the host check of app.ts: an app host is answered in this hook and never reaches the other routes. */
export function registerApps(app: FastifyInstance, ctx: { planner: HubPlanner; rootOf: (canvas: string) => string | undefined; hosted: boolean; data: AppData }) {
  if (ctx.hosted) return; // a hosted server has no local canvas folders
  app.addHook("onRequest", async (req, reply) => {
    const m = HOST.exec((req.headers.host ?? "").toLowerCase());
    if (!m) return;
    const [, id, canvas] = m as unknown as [string, string, string];
    const none = () => reply.code(404).headers(appHeaders()).type("text/plain; charset=utf-8").send("Not found");
    const studio = (req.raw.url ?? "").startsWith("/_studio/");
    if (!studio && req.method !== "GET" && req.method !== "HEAD") return reply.code(405).headers({ ...appHeaders(), Allow: "GET, HEAD" }).type("text/plain; charset=utf-8").send("Method not allowed");
    await ctx.planner.ready(canvas, true);
    const root = ctx.rootOf(canvas);
    const manifest = root ? readManifest(appDir(root, id)) : undefined;
    if (!root || !manifest || manifest.id !== id) return none();

    if (studio) {
      const url = (req.raw.url ?? "").split(/[?#]/)[0]!;
      if (url === "/_studio/bridge.js") {
        if (req.method !== "GET" && req.method !== "HEAD") return reply.code(405).headers({ ...appHeaders(), Allow: "GET, HEAD" }).type("text/plain; charset=utf-8").send("Method not allowed");
        return reply.code(200).headers(appHeaders(manifest.network)).type("text/javascript; charset=utf-8").send(req.method === "HEAD" ? undefined : BRIDGE_JS);
      }
      if (url.startsWith("/_studio/canvas/") && id === WALL_APP) { // only the wall app shows a canvas's frames; any other app gets the 404 below
        if (req.method !== "GET" && req.method !== "HEAD") return reply.code(405).headers({ ...appHeaders(), Allow: "GET, HEAD" }).type("text/plain; charset=utf-8").send("Method not allowed");
        const f = canvasFile(root, url.slice("/_studio/canvas/".length));
        return f ? reply.code(200).headers(appHeaders(manifest.network)).type(type(f.path)).send(req.method === "HEAD" ? undefined : f.body) : none();
      }
      const fail = (code: keyof typeof STATUS, message: string, hint?: string) => reply.code(STATUS[code]).headers(appHeaders()).type("application/json; charset=utf-8").send(JSON.stringify({ error: { code, message, ...(hint ? { hint } : {}) } }));
      if (!url.startsWith("/_studio/api/")) return none();
      if (req.headers["x-studio-app"] !== "1") return fail("FORBIDDEN", "Missing x-studio-app header.", "Use window.studio from /_studio/bridge.js.");
      if (req.headers.origin !== undefined && req.headers.origin !== `http://${req.headers.host}`) return fail("FORBIDDEN", "Requests from other origins are refused.");
      try {
        const { who, set } = whoOf(req);
        const r = await api(ctx.data, { canvas, app: id, root, who }, req, url.slice("/_studio/api/".length));
        return reply.code(200).headers({ ...appHeaders(), ...(set ? { "Set-Cookie": set } : {}) }).type(r.type).send(r.body);
      } catch (e) {
        if (e instanceof DataError) return fail(e.code, e.message, e.hint);
        if (e instanceof URIError) return fail("INVALID_ARGUMENT", "Bad percent-encoding in the path.");
        throw e;
      }
    }
    let path: string;
    try {
      const raw = (req.raw.url ?? "/").split(/[?#]/)[0]!;
      path = raw === "/" ? entryOf(manifest) : decodeURIComponent(raw.slice(1));
      if (path.includes("\\") || path.includes("\0")) return none();
      cleanPath(path); // no .., no dot parts, no empty part
    } catch {
      return none();
    }
    const send = (body: Buffer | string, ctype: string) => reply.code(200).headers(appHeaders(manifest.network)).type(ctype).send(req.method === "HEAD" ? undefined : body);
    let file: Buffer | undefined;
    try {
      file = inside(root, appDir(root, id)) ? readAppFile(root, id, path) : undefined;
    } catch {
      file = undefined;
    }
    if (file) {
      const t = type(path);
      const dest = req.headers["sec-fetch-dest"];
      const port = /:(\d+)$/.exec(req.headers.host ?? "")?.[1];
      // A page opened in its own tab (not inside the viewer's iframe) gets a way back to its canvas; app.json "studioLink": false opts out.
      if (t.startsWith("text/html") && manifest.studioLink !== false && (dest === undefined || dest === "document") && isUtf8(file)) return send(withStudioLink(file.toString("utf8"), `http://127.0.0.1${port ? ":" + port : ""}/?${new URLSearchParams({ artifact: canvas })}`), t);
      return send(file, t);
    }
    if (path === "favicon.svg") return send(faviconOf(manifest as { icon?: string; title: string }), "image/svg+xml");
    return none();
  });
}
