// One pixel diff per message, run off the main thread; see the pool in compare.ts.
import { parentPort } from "node:worker_threads";
import { pixelStats } from "./compare.ts";

parentPort!.on("message", async (m: { a: Uint8Array; b: Uint8Array; w: number; h: number }) => {
  try {
    parentPort!.postMessage({ px: await pixelStats(Buffer.from(m.a), Buffer.from(m.b), m.w, m.h) });
  } catch (e) {
    parentPort!.postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
});
