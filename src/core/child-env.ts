// The environment for child processes (Chromium, git, Java): the server's secrets are not passed on, so a crafted frame or repository cannot read them.
// shortcut: matched by name (GITHUB_*, STUDIO_TOKEN_KEY*, anything with SECRET, TOKEN, PRIVATE_KEY or PASSWORD); a secret under another name must be added here.
const SECRET = /^GITHUB_|^STUDIO_TOKEN_KEY|SECRET|TOKEN|PRIVATE_KEY|PASSWORD/i;

export function childEnv(extra: NodeJS.ProcessEnv = {}, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!SECRET.test(k)) out[k] = v;
  return { ...out, ...extra };
}
