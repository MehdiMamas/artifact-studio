// X-Hub-Signature-256: HMAC-SHA256 of the raw body with the webhook secret, compared in constant time before the body is parsed.
import { createHmac } from "node:crypto";
import { same } from "./tokens.ts";

export const signature = (secret: string, body: Uint8Array) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

export function verifySignature(secret: string, body: Uint8Array, header: string | string[] | undefined): boolean {
  return typeof header === "string" && same(header, signature(secret, body));
}
