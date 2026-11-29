// Server-mode settings. Secrets are read from the environment or from files outside the data folder; none is stored in the repository.
import { readFileSync } from "node:fs";

export interface GithubConfig {
  appId: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  /** PEM text of the App's private key. */
  privateKey: string;
  /** 32 bytes: AES-256-GCM key for user tokens at rest and the CSRF signing key. */
  tokenKey: Buffer;
  /** Where people open this install, e.g. http://127.0.0.1:7420 or https://studio.example.org. */
  publicUrl: string;
  /** Overridable so tests (and GitHub Enterprise) can point elsewhere. */
  apiBase: string;
  webBase: string;
  /** Git remote base: <gitBase>/<owner>/<repo>.git. */
  gitBase: string;
  /** True when the operator has set the App's webhook URL (a public HTTPS address); polling then slows to every 6 hours. */
  webhooks: boolean;
  /** The App's URL name (github.com/apps/<slug>), for the "Install the App" link; without it the link opens the person's installations page. */
  appSlug?: string;
}

const need = (env: NodeJS.ProcessEnv, k: string) => {
  const v = env[k];
  if (!v) throw new Error(`${k} is not set (see deploy/README.md)`);
  return v;
};
/** The value of K, or the contents of the file K_FILE names (so a secret can stay in a 0600 file). */
const secret = (env: NodeJS.ProcessEnv, k: string) => (env[`${k}_FILE`] ? readFileSync(env[`${k}_FILE`]!, "utf8").trim() : need(env, k));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GithubConfig {
  const keyText = secret(env, "STUDIO_TOKEN_KEY");
  const tokenKey = /^[0-9a-f]{64}$/i.test(keyText) ? Buffer.from(keyText, "hex") : Buffer.from(keyText, "base64");
  if (tokenKey.length !== 32) throw new Error("STUDIO_TOKEN_KEY must be 32 bytes (64 hex characters)");
  const privateKey = env.GITHUB_APP_PRIVATE_KEY_FILE ? readFileSync(env.GITHUB_APP_PRIVATE_KEY_FILE, "utf8") : need(env, "GITHUB_APP_PRIVATE_KEY").replace(/\\n/g, "\n");
  return {
    appId: need(env, "GITHUB_APP_ID"),
    clientId: need(env, "GITHUB_APP_CLIENT_ID"),
    clientSecret: secret(env, "GITHUB_APP_CLIENT_SECRET"),
    webhookSecret: secret(env, "GITHUB_WEBHOOK_SECRET"),
    privateKey,
    tokenKey,
    publicUrl: (env.STUDIO_PUBLIC_URL ?? "http://127.0.0.1:7420").replace(/\/$/, ""),
    apiBase: env.GITHUB_API_URL ?? "https://api.github.com",
    webBase: env.GITHUB_WEB_URL ?? "https://github.com",
    gitBase: env.GITHUB_GIT_URL ?? "https://github.com",
    webhooks: env.STUDIO_WEBHOOKS === "1",
    appSlug: env.GITHUB_APP_SLUG,
  };
}
