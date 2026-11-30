// Offload (#59): a canvas not opened for a while is removed from this laptop when removing it loses nothing; GitHub keeps it and the next open clones it again.
// Last-opened times, pins and the two limits live in one small file in the data folder, read on each use (a few hundred bytes).
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";

export interface OffloadSettings {
  /** Days without an open before a canvas is offloaded. */
  days: number;
  /** Most disk the canvases may take on this laptop, in MB. */
  capMb: number;
}
interface Entry {
  /** Absent until the canvas is first seen on disk. */
  openedAt?: number;
  pinned: boolean;
  /** Which folder this is (inode and birth time): a folder made again by hand is a new clone and starts as opened now. */
  id?: string;
}
interface File {
  settings: OffloadSettings;
  canvases: Record<string, Entry>;
}
export const DEFAULTS: OffloadSettings = { days: 14, capMb: 2048 };
export const DAY = 86_400_000;
export const HOUR = 3_600_000;

/** `idOf` names the folder on disk now (undefined when it is not there). `onError` hears every refusal to write. */
export function openState(path: string, now: () => number = Date.now, idOf: (folder: string) => string | undefined = () => undefined, tellEach: (m: string) => void = () => {}) {
  const told = new Set<string>(); // one process says each problem once, not on every snapshot or pass
  const onError = (m: string) => {
    if (told.has(m)) return;
    told.add(m);
    tellEach(m);
  };
  /** A limit that is not a finite positive number would make every canvas look old (or none): the default is used instead. */
  const sane = (v: unknown, name: keyof OffloadSettings) => {
    if (v === undefined) return DEFAULTS[name];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
    onError(`canvas-state.json has an invalid "${name}" (${JSON.stringify(v)}): the default ${DEFAULTS[name]} is used.`);
    return DEFAULTS[name];
  };
  /** `corrupt`: the file exists but does not parse. Nothing is written over it, so pins are never lost to a bad write. */
  const read = (): File & { corrupt: boolean } => {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return { settings: { ...DEFAULTS }, canvases: {}, corrupt: false }; // none yet
    }
    try {
      const j = JSON.parse(text) as Partial<File>;
      return { settings: { days: sane(j.settings?.days, "days"), capMb: sane(j.settings?.capMb, "capMb") }, canvases: j.canvases ?? {}, corrupt: false };
    } catch {
      return { settings: { ...DEFAULTS }, canvases: {}, corrupt: true };
    }
  };
  const write = (f: File & { corrupt: boolean }) => {
    if (f.corrupt) {
      onError(`${path} cannot be read, so it was left as it is. Fix or delete it.`);
      throw new Error("The offload settings file is unreadable, so nothing was saved. Fix or delete canvas-state.json in the data folder.");
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, JSON.stringify({ settings: f.settings, canvases: f.canvases }));
    renameSync(`${path}.tmp`, path);
  };
  /** A folder that is not the one the entry was made for starts over: opened now, same pin. */
  const fresh = (e: Entry, folder: string) => {
    const id = idOf(folder);
    if (e.openedAt === undefined || e.id !== id) {
      e.openedAt = now();
      e.id = id;
      return true;
    }
    return false;
  };
  return {
    /** False when the file is unreadable: a pass must not run then, because the pins are unknown. */
    ok: () => !read().corrupt,
    settings: () => read().settings,
    setSettings: (s: OffloadSettings) => write({ ...read(), settings: s }),
    /** Reads only. A canvas with no entry is unpinned and has no open time. */
    peek: (folder: string): Entry => ({ pinned: false, ...read().canvases[folder] }),
    /** Records the canvases on disk: a first sight or a different folder counts as opened now (nothing goes the day this ships); entries of folders that are gone are dropped unless pinned. */
    seen: (present: string[]) => {
      const f = read();
      if (f.corrupt) return;
      let changed = false;
      for (const folder of present) {
        const e = (f.canvases[folder] ??= { pinned: false });
        changed = fresh(e, folder) || changed;
      }
      for (const [folder, e] of Object.entries(f.canvases)) {
        if (present.includes(folder)) continue;
        if (!e.pinned) {
          delete f.canvases[folder];
          changed = true;
        } else if (e.openedAt !== undefined) {
          f.canvases[folder] = { pinned: true }; // the pin stays; the open time goes with the folder
          changed = true;
        }
      }
      if (changed) write(f);
    },
    touch: (folder: string) => {
      const f = read();
      const e = (f.canvases[folder] ??= { pinned: false });
      e.openedAt = now();
      e.id = idOf(folder);
      write(f);
    },
    pin: (folder: string, pinned: boolean) => {
      const f = read();
      (f.canvases[folder] ??= { pinned }).pinned = pinned;
      write(f);
    },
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

/** The file operations `moveAway` uses; a test replaces them to make the delete fail partway. */
export const fsOps = { rename: renameSync, cp: cpSync, rm: rmSync };

/** Moves a clone to `to` (inside `root`, made if needed): a rename, and a copy then delete only across devices.
 *  Throws `{ partial: true }` when the copy path failed partway, so the caller must not treat `from` as a whole clone. */
export function moveAway(from: string, to: string, root: string, io = fsOps) {
  mkdirSync(root, { recursive: true });
  try {
    io.rename(from, to);
    return;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e; // nothing moved: the caller can put it back
  }
  try {
    io.cp(from, to, { recursive: true, verbatimSymlinks: true });
    io.rm(from, { recursive: true });
  } catch (e) {
    throw Object.assign(new Error((e as Error).message), { partial: true });
  }
}

/** Removes a folder, only when it is inside `root`. */
export function removeInside(root: string, dir: string) {
  const real = realpathSync(root);
  if (!existsSync(dir) || !realpathSync(dir).startsWith(real + sep)) throw new Error(`not a folder inside ${root}`);
  rmSync(dir, { recursive: true });
}
