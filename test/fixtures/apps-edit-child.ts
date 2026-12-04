// Child of the apps race test: loads the module, says it is ready, waits for the start file, then edits one app (no server) and prints the outcome as JSON.
import { existsSync, writeFileSync } from "node:fs";
import { edit } from "../../src/mcp/apps.ts";
import { WriteError } from "../../src/mcp/write.ts";

const [root, app, base, start, from, to] = process.argv.slice(2) as [string, string, string, string, string, string];
writeFileSync(`${start}.ready-${process.pid}`, "");
while (!existsSync(start)) await new Promise((r) => setTimeout(r, 2));
try {
  console.log(JSON.stringify({ ok: true, ...(await edit(root, { app, base_version: base, edits: [{ old_text: from, new_text: to }] })) }));
} catch (e) {
  console.log(JSON.stringify({ ok: false, code: e instanceof WriteError ? e.code : "OTHER", message: String(e) }));
}
