// Offload (#59): a canvas not opened for a while is removed from this laptop when removing it loses nothing; GitHub keeps it and the next open clones it again.
// Last-opened times, pins and the two limits live in one small file in the data folder, read on each use (a few hundred bytes).
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";

export interface OffloadSettings {
  /** Days without an open before a canvas is offloaded. */
  days: number;
  /** Most disk the canvases may take on this laptop, in MB. */
  capMb: number;
}
interface File {
  settings: OffloadSettings;
  canvases: Record<string, { openedAt: number; pinned: boolean }>;
}
export const DEFAULTS: OffloadSettings = { days: 14, capMb: 2048 };
export const DAY = 86_400_000;

export function openState(path: string, now: () => number = Date.now) {
  const read = (): File => {
    try {
      const j = JSON.parse(readFileSync(path, "utf8")) as Partial<File>;
      return { settings: { ...DEFAULTS, ...j.settings }, canvases: j.canvases ?? {} };
    } catch {
      return { settings: { ...DEFAULTS }, canvases: {} }; // none yet, or unreadable
    }
  };
  const write = (f: File) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, JSON.stringify(f));
    renameSync(`${path}.tmp`, path);
  };
  /** Changes one canvas's entry; a canvas first seen counts as opened now, so nothing is offloaded the day this ships. */
  const change = (folder: string, fn: (e: File["canvases"][string]) => void) => {
    const f = read();
    const e = (f.canvases[folder] ??= { openedAt: now(), pinned: false });
    fn(e);
    write(f);
    return { ...e };
  };
  return {
    settings: () => read().settings,
    setSettings: (s: OffloadSettings) => write({ ...read(), settings: s }),
    get: (folder: string) => read().canvases[folder] ?? change(folder, () => {}),
    touch: (folder: string) => change(folder, (e) => { e.openedAt = now(); }),
    pin: (folder: string, pinned: boolean) => change(folder, (e) => { e.pinned = pinned; }),
  };
}

/** Bytes under a folder (links are not followed). */
export function dirSize(dir: string): number {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    n += e.isDirectory() ? dirSize(p) : lstatSync(p).size;
  }
  return n;
}

/** Removes one canvas clone, only when it is a folder inside the hub. */
export function removeClone(hub: string, dir: string) {
  const root = realpathSync(hub);
  if (!existsSync(dir) || !realpathSync(dir).startsWith(root + sep)) throw new Error("not a folder inside the hub");
  rmSync(dir, { recursive: true });
}
