// Runs `studio export` in a child process, so Chromium and sharp never run on the server's (or the MCP's) main thread (#74).
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "../child-env.ts";
import { acquireExport, releaseExport } from "../db/jobs.ts";

// Kept here, not in export.ts, so the server and MCP do not load pptxgenjs and pdf-lib at start (#74).
export const FORMATS = { pdf: "application/pdf", zip: "application/zip", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" } as const;
export type Format = keyof typeof FORMATS;

/** Most frames in one export, and most bytes in its result (also checked while the frames are collected, so memory stays bounded). */
export const MAX_FRAMES = 200;
export const MAX_BYTES = 200 * 1024 * 1024;
/** How long an export waits for a free render slot before it answers "busy". */
const SLOT_WAIT_MS = 30_000;
/** 60 s of start-up plus 6 s a frame (a frame's render is capped at 2 x 30 s, but a normal one takes well under a second). */
export const timeoutFor = (frames: number) => 60_000 + 6_000 * frames;

const cli = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "../../cli/index.ts" : "../../cli/index.js", import.meta.url));
const busyViewers = new Set<string>();

export class ExportBusy extends Error {}
export class ExportTooLarge extends Error {}
export class ExportHung extends Error {}
export class ExportAborted extends Error {}

export interface ExportRun {
  file: string;
  bytes: number;
  /** Removes the file's folder; call it once the file has been sent. A no-op when the caller gave `dir`. */
  done: () => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `folder` holds the artifact (artifact.json); `db` is the render queue's database, whose cap the export shares (a slot is one render).
 * `viewer` is whoever asked: one export at a time each. `dir`: write the file there (it must exist) instead of a fresh temp folder.
 * `signal`: when it aborts (the client went away) the child's process group is killed and this rejects with ExportAborted, freeing the slot and the viewer lock.
 * Rejects with ExportBusy, ExportTooLarge or ExportHung (the child ran past its time and its whole process group was killed).
 */
export async function runExport(a: { folder: string; artifact: string; page: string; format: Format; data: string; frames: number; viewer: string; db: DatabaseSync; maxRenders: number; dir?: string; name?: string; signal?: AbortSignal; maxBytes?: number; timeoutMs?: number }): Promise<ExportRun> {
  if (a.frames > MAX_FRAMES) throw new ExportTooLarge(`This page has ${a.frames} frames; an export takes at most ${MAX_FRAMES}.`);
  if (busyViewers.has(a.viewer)) throw new ExportBusy("You already have an export running; wait for it to finish.");
  busyViewers.add(a.viewer);
  let slot: number | undefined;
  let tmp: string | undefined;
  try {
    for (const end = Date.now() + SLOT_WAIT_MS; (slot = acquireExport(a.db, a.maxRenders)) === undefined; await sleep(250)) {
      if (a.signal?.aborted) throw new ExportAborted("The request was cancelled.");
      if (Date.now() > end) throw new ExportBusy("The server is busy rendering; try again in a moment.");
    }
    if (a.signal?.aborted) throw new ExportAborted("The request was cancelled.");
    tmp = a.dir ? undefined : mkdtempSync(join(tmpdir(), "studio-export-")); // mkdtemp makes it 0700
    const out = join(a.dir ?? tmp!, a.name ?? `export.${a.format}`);
    await new Promise<void>((ok, err) => {
      const args = [cli, "export", a.folder, "--artifact", a.artifact, "--page", a.page, "--format", a.format, "--out", out, "--data", a.data];
      // Its own process group, so a timeout takes Chromium down with it.
      const child = spawn(process.execPath, args, { env: childEnv(), stdio: ["ignore", "ignore", "pipe"], detached: process.platform !== "win32" });
      let tail = "";
      child.stderr.on("data", (d: Buffer) => (tail = (tail + d.toString()).slice(-2000)));
      const killGroup = (sig: NodeJS.Signals) => {
        try {
          if (process.platform === "win32") child.kill(sig);
          else process.kill(-child.pid!, sig);
        } catch {
          /* already gone */
        }
      };
      let hung = false;
      let aborted = false;
      const kills = new Set<NodeJS.Timeout>(); // the delayed SIGKILLs, cleared when the child has closed
      const later = () => kills.add(setTimeout(() => killGroup("SIGKILL"), 5_000).unref());
      const onAbort = () => {
        aborted = true;
        killGroup("SIGTERM");
        later();
      };
      a.signal?.addEventListener("abort", onAbort, { once: true });
      const limit = a.timeoutMs ?? timeoutFor(a.frames); // timeoutMs and maxBytes are test seams
      const t = setTimeout(() => {
        hung = true;
        killGroup("SIGTERM"); // the child closes Chromium on SIGTERM
        later();
      }, limit);
      child.on("error", (e) => (clearTimeout(t), err(e)));
      child.on("close", (code) => {
        clearTimeout(t);
        for (const k of kills) clearTimeout(k);
        a.signal?.removeEventListener("abort", onAbort);
        killGroup("SIGKILL"); // anything the child left behind
        if (aborted) err(new ExportAborted("The request was cancelled."));
        else if (hung) err(new ExportHung(`The export hung and was stopped after ${Math.round(limit / 1000)} s.`));
        else if (code === 0) ok();
        else err(new Error(tail.trim().split("\n").pop() || `the export exited with code ${code}`));
      });
    });
    const bytes = statSync(out).size;
    const cap = a.maxBytes ?? MAX_BYTES;
    if (bytes > cap) rmSync(out, { force: true });
    if (bytes > cap) throw new ExportTooLarge(`The export is ${(bytes / 1e6).toFixed(0)} MB; the limit is ${(cap / 1024 / 1024).toFixed(0)} MB.`);
    const dirToRemove = tmp;
    return { file: out, bytes, done: () => dirToRemove && rmSync(dirToRemove, { recursive: true, force: true }) };
  } catch (e) {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    throw e;
  } finally {
    if (slot !== undefined) releaseExport(a.db, slot);
    busyViewers.delete(a.viewer);
  }
}
