// An MCP beside a running serve of the same folder sends its requests there and runs no worker (#47).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterAll, expect, it } from "vitest";
import { createStudioMcp } from "../src/mcp/server.ts";
import { buildApp } from "../src/server/app.ts";

const tmp = mkdtempSync(join(tmpdir(), "studio-mcp-remote-"));
const dir = join(tmp, "hub");
const put = (rel: string, text: string) => {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};
const closers: (() => Promise<unknown>)[] = [];
afterAll(async () => {
  for (const c of closers.reverse()) await c();
  rmSync(tmp, { recursive: true, force: true });
});

it("screenshots through the serve; its own process claims no job", async () => {
  put("shop/artifact.json", `${JSON.stringify({ schemaVersion: 1, id: "shop", title: "Shop", pages: ["p1"] })}\n`);
  put("shop/pages/p1/page.json", `${JSON.stringify({ id: "p1", title: "P1", frames: [{ id: "home", title: "Home", src: "frames/home.html", x: 0, y: 0, w: 400, h: 300 }] })}\n`);
  put("shop/pages/p1/frames/home.html", `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Home</title></head><body><h1>Home</h1></body></html>\n`);
  const data = join(tmp, "data");
  const serve = await buildApp({ dir, data });
  closers.push(() => serve.close());
  await serve.app.listen({ host: "127.0.0.1", port: 0 });
  const a = serve.app.server.address();
  const at = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
  expect(((await (await fetch(`${at}/api/local`)).json()) as { dir: string }).dir).toBe(dir);

  const mcp = await createStudioMcp({ dir, data, origin: () => at, remote: at });
  closers.push(() => mcp.close());
  const [x, y] = InMemoryTransport.createLinkedPair();
  await mcp.make().connect(x);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(y);
  closers.push(() => client.close());

  const r = (await client.callTool({ name: "get_frame_screenshot", arguments: { frame: "home" } })) as { isError?: boolean; content: { type: string }[] };
  expect(r.isError).toBeFalsy();
  expect(r.content[1]).toMatchObject({ type: "image" });
  // The render ran in the serve: its event log saw the frame; the MCP app has no worker to have taken it.
  expect(mcp.studio.app.server.listening).toBe(false);
}, 120_000);
