// Token handling: AES-256-GCM for user tokens at rest, SHA-256 for sessions and agent tokens, an HMAC for the CSRF value.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const random = (bytes = 32) => randomBytes(bytes).toString("base64url");

/** iv (12) + tag (16) + ciphertext. */
export function seal(key: Buffer, text: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

export function open(key: Buffer, blob: Uint8Array): string {
  const b = Buffer.from(blob);
  const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

export const csrfOf = (key: Buffer, sessionId: string) => createHmac("sha256", key).update(`csrf:${sessionId}`).digest("hex");

/** Constant-time string compare (false for different lengths without comparing). */
export function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
