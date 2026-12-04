// Apps (#100): each app is served from its own origin, http://<app>--<canvas>.apps.localhost:<port>, by this same server.
// A request for such a host is answered here and nowhere else: only that app's files, GET and HEAD, never the API, the MCP or the viewer.
// App hosts are not in the Origin allow-list of app.ts, so a page of an app cannot post to /api (the browser sends its own Origin).
import type { FastifyInstance } from "fastify";
import { TYPES } from "../core/render/keys.ts";
import type { HubPlanner } from "../core/render/hub-plan.ts";
import { appDir, cleanPath, entryOf, readAppFile, readManifest } from "../mcp/apps.ts";
import { inside } from "../mcp/write.ts";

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

/** Register before the host check of app.ts: an app host is answered in this hook and never reaches the other routes. */
export function registerApps(app: FastifyInstance, ctx: { planner: HubPlanner; rootOf: (canvas: string) => string | undefined; hosted: boolean }) {
  if (ctx.hosted) return; // a hosted server has no local canvas folders
  app.addHook("onRequest", async (req, reply) => {
    const m = HOST.exec((req.headers.host ?? "").toLowerCase());
    if (!m) return;
    const [, id, canvas] = m as unknown as [string, string, string];
    const none = () => reply.code(404).headers(appHeaders()).type("text/plain; charset=utf-8").send("Not found");
    if (req.method !== "GET" && req.method !== "HEAD") return reply.code(405).headers({ ...appHeaders(), Allow: "GET, HEAD" }).type("text/plain; charset=utf-8").send("Method not allowed");
    await ctx.planner.ready(canvas, true);
    const root = ctx.rootOf(canvas);
    const manifest = root ? readManifest(appDir(root, id)) : undefined;
    if (!root || !manifest || manifest.id !== id) return none();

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
    if (file) return send(file, type(path));
    if (path === "favicon.svg") return send(faviconOf(manifest as { icon?: string; title: string }), "image/svg+xml");
    return none();
  });
}
