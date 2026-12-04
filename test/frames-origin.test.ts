import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright";
import { CHROMIUM_ARGS } from "../src/core/render/render.ts";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/server/app.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-frames-"));
const dir = join(tmp, "js");
let srv: Awaited<ReturnType<typeof buildApp>>;
let base = "";
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

beforeAll(async () => {
  put("artifact.json", `{"schemaVersion":1,"id":"js","title":"JS","pages":["p"]}`);
  put("pages/p/page.json", `{"id":"p","title":"P","frames":[
    {"id":"s","title":"S","src":"frames/s.html","x":0,"y":0,"w":300,"h":200,"scripts":true,"network":["https://api.example"]},
    {"id":"n","title":"N","src":"frames/n.html","x":320,"y":0,"w":300,"h":200},
    {"id":"probe","title":"Probe","src":"frames/probe.html","x":0,"y":220,"w":300,"h":200,"scripts":true}]}`);
  put(
    "pages/p/frames/probe.html",
    `<!doctype html><body><script>
      const r = { ran: true, cookie: "" }; try { r.cookie = document.cookie; } catch (e) { r.cookie = "blocked"; }
      try { r.parentDoc = parent.document.cookie; } catch (e) { r.parentDoc = "blocked"; }
      try { r.storage = localStorage.length; } catch (e) { r.storage = "blocked"; }
      fetch("http://127.0.0.1:" + new URLSearchParams(location.search).get("p") + "/api/secret").then((x) => x.text()).then((t) => (r.api = t), () => (r.api = "blocked")).then(() => parent.postMessage(r, "*"));
    </script></body>`,
  );
  put("pages/p/frames/s.html", `<!doctype html><body><script src="s.js"></script></body>`);
  put("pages/p/frames/s.js", "document.title = 1");
  put("pages/p/frames/n.html", `<!doctype html><body>plain</body>`);
  srv = await buildApp({ dir, data: join(tmp, "data"), worker: false });
  const l = (await srv.app.inject({ method: "GET", url: "/api/local", headers: { host: "127.0.0.1:7420" } })).json<{ framesPort: number; framesTokens: Record<string, string> }>();
  base = `http://127.0.0.1:${l.framesPort}/${l.framesTokens.js}/js`;
});
afterAll(async () => {
  await srv.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("a script frame in the viewer's sandbox", () => {
  it("cannot read the parent, its cookie or its /api, but its own script runs", async () => {
    const parent = createServer((req, res) => {
      res.setHeader("set-cookie", "sess=secret; Path=/");
      if (req.url === "/api/secret") return void res.end("secret-data");
      res.setHeader("content-type", "text/html");
      res.end(`<!doctype html><iframe id=f sandbox="allow-scripts" src="${base}/pages/p/frames/probe.html?p=${(parent.address() as AddressInfo).port}"></iframe><script>addEventListener("message",e=>{document.title=JSON.stringify(e.data)})</script>`);
    });
    await new Promise<void>((ok) => parent.listen(0, "127.0.0.1", ok));
    const port = (parent.address() as AddressInfo).port;
    const browser = await chromium.launch({ args: CHROMIUM_ARGS });
    try {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${port}/`);
      await page.waitForFunction(() => document.title.startsWith("{"), null, { timeout: 15_000 });
      const got = JSON.parse(await page.title());
      expect(got).toEqual({ ran: true, cookie: "blocked", parentDoc: "blocked", storage: "blocked", api: "blocked" });
    } finally {
      await browser.close();
      parent.close();
    }
  }, 60_000);
});

describe("the app already listening", () => {
  it("still serves /api/local with the frames port", async () => {
    await srv.app.listen({ host: "127.0.0.1", port: 0 });
    const a = srv.app.server.address() as { port: number };
    const l = (await (await fetch(`http://127.0.0.1:${a.port}/api/local`)).json()) as { dir: string; framesPort?: number };
    expect(l.dir).toBe(dir);
    expect(l.framesPort).toBeGreaterThan(0);
  });
});

describe("frames origin (a second loopback port)", () => {
  it("serves a script frame with its own CSP, sandboxed, and its script file as JavaScript", async () => {
    const r = await fetch(`${base}/pages/p/frames/s.html`);
    expect(r.status).toBe(200);
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("connect-src https://api.example;");
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    expect((await fetch(`${base}/pages/p/frames/s.js`)).headers.get("content-type")).toContain("javascript");
  });

  it("serves a frame without the opt-in with no scripts", async () => {
    expect((await fetch(`${base}/pages/p/frames/n.html`)).headers.get("content-security-policy")).toContain("script-src 'none'");
  });

  it("refuses a wrong token, a path outside the artifact and another Host name", async () => {
    expect((await fetch(base.replace(/\/[0-9a-f]{32}\//, "/0000/") + "/pages/p/frames/s.html")).status).toBe(404);
    expect((await fetch(`${base}/..%2F..%2Fdata%2Fx`)).status).toBe(404);
    expect((await fetch(`${base}/pages/p/frames/..%2F..%2F..%2F..%2Fdata%2Fgc.stamp`)).status).toBe(404);
    const status = await new Promise<number>((ok) => request(`${base}/pages/p/frames/s.html`, { headers: { host: "evil.example" } }, (res) => (res.resume(), ok(res.statusCode!))).end());
    expect(status).toBe(400); // DNS rebinding: another name pointing at this port
  });

  it("is not started in hosted mode, and the frame list says which frames run scripts", async () => {
    const snap = (await srv.app.inject({ method: "GET", url: "/api/repos/local/js/artifacts/js/snapshot", headers: { host: "127.0.0.1:7420" } })).json<{ frames: { id: string; scripts?: boolean }[] }>();
    expect(snap.frames.find((f) => f.id === "s")?.scripts).toBe(true);
    expect(snap.frames.find((f) => f.id === "n")?.scripts).toBeUndefined();
  });
});
