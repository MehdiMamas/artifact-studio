// Runs `studio export` in a child process, so Chromium and sharp never run on the server's (or the MCP's) main thread (#74).
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "../child-env.ts";

// Kept here, not in export.ts, so the server and MCP do not load pptxgenjs and pdf-lib at start (#74).
export const FORMATS = { pdf: "application/pdf", zip: "application/zip", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" } as const;
export type Format = keyof typeof FORMATS;

const cli = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "../../cli/index.ts" : "../../cli/index.js", import.meta.url));
const MAX_AT_ONCE = 2;
let running = 0;

export class ExportBusy extends Error {}

/** `folder` holds the artifact (artifact.json). Rejects with ExportBusy when two exports already run. */
export async function runExport(a: { folder: string; artifact: string; page: string; format: Format; data: string }): Promise<Buffer> {
  if (running >= MAX_AT_ONCE) throw new ExportBusy("Two exports are already running; try again in a moment.");
  running++;
  const tmp = mkdtempSync(join(tmpdir(), "studio-export-"));
  const out = join(tmp, `export.${a.format}`);
  try {
    await new Promise<void>((ok, err) =>
      execFile(process.execPath, [cli, "export", a.folder, "--artifact", a.artifact, "--page", a.page, "--format", a.format, "--out", out, "--data", a.data], { env: childEnv(), timeout: 300_000 }, (e, _o, stderr) =>
        e ? err(new Error(stderr.trim().split("\n").pop() || e.message)) : ok(),
      ),
    );
    return readFileSync(out);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    running--;
  }
}
