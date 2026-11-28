// Content store: bytes on disk addressed by SHA-256 ("sha256:<hex>"), at <dir>/<2 hex>/<hex>. The one seam where a bucket can replace the disk later.
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { ReadStream } from "node:fs";
import { join } from "node:path";

const HASH = /^sha256:([0-9a-f]{64})$/;

export class ContentStore {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  /** Path of a stored hash; throws on anything that is not a SHA-256 hash, so a hash can never name a path outside the store. */
  path(hash: string): string {
    const hex = HASH.exec(hash)?.[1];
    if (!hex) throw new Error(`not a content hash: ${hash.slice(0, 80)}`);
    return join(this.dir, hex.slice(0, 2), hex);
  }

  /** Stores bytes and returns their hash. Safe to repeat and to race: the file appears whole (temp file, then rename) or not at all. */
  put(bytes: Uint8Array): string {
    const hash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const p = this.path(hash);
    if (existsSync(p)) {
      // A repeat write counts as new for gc's grace period, so a row about to point at this file keeps it.
      const t = new Date();
      utimesSync(p, t, t);
      return hash;
    }
    mkdirSync(join(p, ".."), { recursive: true });
    const tmp = `${p}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, p);
    return hash;
  }

  has(hash: string): boolean {
    return existsSync(this.path(hash));
  }

  get(hash: string): ReadStream {
    return createReadStream(this.path(hash));
  }

  /** Every stored hash with its modification time (ms), for `studio gc`. Leftover temp files are listed too, by path. */
  *list(): Generator<{ hash?: string; file: string; mtimeMs: number; size: number }> {
    if (!existsSync(this.dir)) return;
    for (const sub of readdirSync(this.dir)) {
      if (!/^[0-9a-f]{2}$/.test(sub)) continue;
      for (const name of readdirSync(join(this.dir, sub))) {
        const file = join(this.dir, sub, name);
        const st = statSync(file);
        yield { ...(/^[0-9a-f]{64}$/.test(name) ? { hash: `sha256:${name}` } : {}), file, mtimeMs: st.mtimeMs, size: st.size };
      }
    }
  }

  remove(file: string): void {
    unlinkSync(file);
  }
}
