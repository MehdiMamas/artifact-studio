// The render process: `node render-child.ts <data folder>`. Gets one message per frame, renders it through the cache, writes the result to
// its own SQLite connection (WAL, busy timeout) and the content store, and answers with the RenderResult. Exits when the server goes away.
import { join } from "node:path";
import { openDb } from "../db/db.ts";
import { ContentStore } from "../store/store.ts";
import { renderCached } from "./cache.ts";
import { Renderer } from "./render.ts";

const data = process.argv[2]!;
const db = openDb(join(data, "studio.db"));
const cs = new ContentStore(join(data, "store"));
const renderer = new Renderer();
// A renderer.close() that hangs must not keep the process alive.
const done = () => (setTimeout(() => process.exit(0), 5000).unref(), renderer.close().finally(() => process.exit(0)));
const send = (m: object) => process.connected && process.send!(m, () => {});

process.on("disconnect", done);
process.on("message", async (m: { id: number; op: string; job?: never; at?: never }) => {
  if (m.op === "close") return void done();
  try {
    const value = m.op === "engine" ? await renderer.engineId() : await renderCached(db, cs, renderer, m.job!, m.at!);
    send({ id: m.id, ok: true, value });
  } catch (e) {
    send({ id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});
