// Turns GitHub's reply to the App-manifest code (JSON on stdin) into the secret files compose mounts, and prints the two plain values for .env.
// Used by the Docker quickstart in deploy/README.md: node convert-app.mjs <secrets-dir> < reply.json >> .env
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) throw new Error("usage: node convert-app.mjs <secrets-dir> < reply.json");
const a = JSON.parse(readFileSync(0, "utf8"));
if (!a.pem || !a.client_secret || !a.id || !a.client_id) throw new Error(`GitHub did not return an App (${a.message ?? "unknown reply"}); the code works once, for one hour.`);
// 0644 inside a 0700 folder: the container user (uid 1000) must read the files whoever owns them on the host.
const put = (name, text) => writeFileSync(join(dir, name), text, { mode: 0o644 });
put("private-key.pem", a.pem);
put("client-secret", a.client_secret);
put("webhook-secret", a.webhook_secret || randomBytes(32).toString("hex"));
console.log(`GITHUB_APP_ID=${a.id}\nGITHUB_APP_CLIENT_ID=${a.client_id}`);
