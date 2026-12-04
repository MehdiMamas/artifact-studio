import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it } from "vitest";
import { validate } from "../src/core/format/validate.ts";
import { planRender } from "../src/core/render/jobs.ts";
import { Renderer } from "../src/core/render/render.ts";
import { buildApp } from "../src/server/app.ts";
import type { FrameRow } from "../src/server/types.ts";
import { ScriptPlayer, ScriptSandbox } from "../src/web/anim.tsx";

const tmps: string[] = [];
const host = { host: "127.0.0.1:7420" };
afterAll(() => tmps.forEach((t) => rmSync(t, { recursive: true, force: true })));

/** A folder with one artifact per id; each has a script frame `s` (script src `x.js`) and a secret file only it holds. */
function make(ids: string[], extra: Record<string, string> = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "studio-fsec-"));
  tmps.push(tmp);
  const dir = join(tmp, "w");
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  for (const id of ids) {
    put(`${id}/artifact.json`, `{"schemaVersion":1,"id":"${id}","title":"${id}","pages":["p"]}`);
    put(`${id}/pages/p/page.json`, `{"id":"p","title":"P","frames":[{"id":"s","title":"S","src":"frames/s.html","x":0,"y":0,"w":300,"h":200,"scripts":true}]}`);
    put(`${id}/pages/p/frames/s.html`, `<!doctype html><body><div id=o style="font:40px sans-serif">${id}</div><script>document.getElementById("o").textContent="ran"</script></body>`);
    put(`${id}/pages/p/frames/x.js`, `// ${id}`);
  }
  for (const [rel, text] of Object.entries(extra)) put(rel, text);
  return { dir, data: join(tmp, "data") };
}
const frameRow = { id: "s", title: "S", kind: "html", src: "frames/s.html", x: 0, y: 0, w: 300, h: 200, section: "", render: { status: "queued" } } as unknown as FrameRow;

describe("frames origin: one token per artifact", () => {
  it("a token of artifact A cannot read the files of artifact B, and a page on another site gets no CORS header", async () => {
    const srv = await buildApp({ ...make(["a", "b"]), worker: false });
    try {
      const l = (await srv.app.inject({ method: "GET", url: "/api/local", headers: host })).json<{ framesPort: number; framesTokens: Record<string, string> }>();
      const [ta, tb] = [l.framesTokens.a!, l.framesTokens.b!];
      expect(ta).not.toBe(tb);
      const at = (token: string, art: string, init?: RequestInit) => fetch(`http://127.0.0.1:${l.framesPort}/${token}/${art}/pages/p/frames/x.js`, init);
      expect(await (await at(ta, "a")).text()).toBe("// a");
      expect((await at(ta, "b")).status).toBe(404);
      expect((await at(tb, "a")).status).toBe(404);
      expect(await (await at(tb, "b")).text()).toBe("// b");
      expect((await at(ta, "a", { headers: { origin: "https://evil.example" } })).headers.get("access-control-allow-origin")).toBeNull();
      expect((await at(ta, "a", { headers: { origin: "null" } })).headers.get("access-control-allow-origin")).toBe("null");
    } finally {
      await srv.close();
    }
  });

  it("the app origin never serves an artifact's .js as JavaScript", async () => {
    const srv = await buildApp({ ...make(["a"]), worker: false });
    try {
      const r = await srv.app.inject({ method: "GET", url: "/local/a/a/live/pages/p/frames/x.js", headers: host });
      expect(r.statusCode).toBe(200);
      expect(r.headers["content-type"]).toBe("application/octet-stream");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
    } finally {
      await srv.close();
    }
  });
});

describe("frames origin start", () => {
  it("a failed start answers /api/local without frames info and is tried again, not cached", async () => {
    const taken = createServer();
    await new Promise<void>((ok) => taken.listen(0, "127.0.0.1", ok));
    const port = (taken.address() as { port: number }).port;
    const srv = await buildApp({ ...make(["a"]), worker: false, framesPort: port });
    try {
      const bad = await srv.app.inject({ method: "GET", url: "/api/local", headers: host });
      expect(bad.statusCode).toBe(200);
      expect(bad.json()).not.toHaveProperty("framesPort");
      await new Promise<void>((ok) => taken.close(() => ok()));
      const good = await srv.app.inject({ method: "GET", url: "/api/local", headers: host });
      expect(good.json<{ framesPort: number }>().framesPort).toBe(port);
    } finally {
      taken.close();
      await srv.close();
    }
  });

  it("is not started for a folder without a script frame", async () => {
    const f = make([]);
    mkdirSync(f.dir, { recursive: true });
    writeFileSync(join(f.dir, "artifact.json"), `{"schemaVersion":1,"id":"n","title":"N","pages":["p"]}`);
    mkdirSync(join(f.dir, "pages/p/frames"), { recursive: true });
    writeFileSync(join(f.dir, "pages/p/page.json"), `{"id":"p","title":"P","frames":[{"id":"n","title":"N","src":"frames/n.html","x":0,"y":0,"w":300,"h":200}]}`);
    writeFileSync(join(f.dir, "pages/p/frames/n.html"), "<!doctype html><body>plain</body>");
    const srv = await buildApp({ ...f, worker: false });
    try {
      expect((await srv.app.inject({ method: "GET", url: "/api/local", headers: host })).json()).not.toHaveProperty("framesPort");
    } finally {
      await srv.close();
    }
  });
});

describe("hosted mode never runs author JavaScript", () => {
  it("a frame with scripts:true is planned and rendered with JavaScript off", async () => {
    const f = make(["a"]);
    const r = new Renderer({ concurrency: 1 });
    const srv = await buildApp({ ...f, renderer: r, disk: () => 0.5, repo: { id: 7, owner: "alice", name: "shop" } });
    try {
      const A = "/api/repos/alice/shop/artifacts/a";
      expect((await srv.app.inject({ method: "POST", url: `${A}/render`, headers: host, payload: { frames: ["s"] } })).statusCode).toBe(202);
      let png: string | undefined;
      for (let i = 0; i < 300 && !png; i++) {
        await new Promise((ok) => setTimeout(ok, 100));
        png = (await srv.app.inject({ method: "GET", url: `${A}/snapshot`, headers: host })).json<{ frames: { id: string; render: { png?: string } }[] }>().frames.find((x) => x.id === "s")?.render.png;
      }
      expect(png).toMatch(/^[0-9a-f]{64}$/);
      const snap = (await srv.app.inject({ method: "GET", url: `${A}/frames/s/snapshot`, headers: host })).json<{ nodes: { text?: string }[] }>();
      const text = snap.nodes.map((n) => n.text).join(" ");
      expect(text).toContain("a"); // the static text
      expect(text).not.toContain("ran"); // the script did not run
      const row = (await srv.app.inject({ method: "GET", url: `${A}/snapshot`, headers: host })).json<{ frames: { id: string; scripts?: boolean }[] }>().frames.find((x) => x.id === "s");
      expect(row?.scripts).toBeUndefined();
      expect((await srv.app.inject({ method: "GET", url: "/api/local", headers: host })).json()).not.toHaveProperty("framesPort");
    } finally {
      await srv.close();
      await r.close();
    }
  }, 60_000);

  it("planRender ignores the opt-in (frame and artifact level) only when asked", () => {
    const f = make(["a"]);
    expect(planRender(f.dir).jobs[0]!.frame.scripts).toBe(true);
    const off = planRender(f.dir, { noScripts: true }).jobs[0]!.frame;
    expect(off.scripts).toBeUndefined();
    expect(off.network).toBeUndefined();
  });
});

describe("network origins in page.json", () => {
  const check = (origin: string) => {
    const f = make(["a"]);
    writeFileSync(join(f.dir, "a/pages/p/page.json"), `{"id":"p","title":"P","frames":[{"id":"s","title":"S","src":"frames/s.html","x":0,"y":0,"w":300,"h":200,"scripts":true,"network":["${origin}"]}]}`);
    return validate(join(f.dir, "a")).findings.filter((x) => x.severity === "error");
  };
  it("accepts a public https host", () => expect(check("https://api.example.com")).toEqual([]));
  it.each(["https://localhost", "https://127.0.0.1", "https://10.0.0.5:8443", "https://192.168.1.1", "https://[::1]", "https://nas.local", "https://app.localhost", "https://169.254.169.254", "https://intranet", "https://db.internal"])("rejects %s", (o) => expect(check(o).length).toBeGreaterThan(0));
});

describe("ScriptPlayer", () => {
  it("renders its iframe with sandbox=allow-scripts and without allow-same-origin", () => {
    const html = renderToStaticMarkup(createElement(ScriptSandbox, { src: "http://127.0.0.1:1/t/a/pages/p/frames/s.html", frame: frameRow, scale: 1 }));
    expect(html).toContain('sandbox="allow-scripts"');
    expect(html).not.toContain("allow-same-origin");
  });

  it("shows nothing (the PNG stays) unless the viewer is on loopback", () => {
    const p = { artifact: "a", page: "p", frame: frameRow, live: true };
    expect(renderToStaticMarkup(createElement(ScriptPlayer, { ...p, host: "viewer.tail98d85a.ts.net" }))).toBe("");
    expect(renderToStaticMarkup(createElement(ScriptPlayer, { ...p, host: "127.0.0.1" }))).toContain("Play");
    expect(renderToStaticMarkup(createElement(ScriptPlayer, { ...p, host: "localhost" }))).toContain("Play");
    expect(renderToStaticMarkup(createElement(ScriptPlayer, { ...p, host: "127.0.0.1", live: false }))).toBe("");
  });
});
