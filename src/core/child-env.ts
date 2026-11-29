// The environment for child processes (Chromium, git, Java): only the variables they need are passed on, so the server's secrets are not
// handed to a process that renders or reads untrusted content. This limits what a child inherits; it is not a sandbox.
// shortcut: an allowlist by name; a child that needs another variable fails visibly, so add its name here.
const ALLOW = /^(PATH|HOME|LANG|LANGUAGE|TZ|TMPDIR|TEMP|TMP|USER|LOGNAME|SHELL|STUDIO_ENGINE|STUDIO_PLANTUML_JAR|LC_.*|XDG_.*|PLAYWRIGHT_.*|GIT_.*|JAVA_.*|LD_LIBRARY_PATH|FONTCONFIG_.*|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA)$/i;

export function childEnv(extra: NodeJS.ProcessEnv = {}, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (ALLOW.test(k)) out[k] = v;
  return { ...out, ...extra };
}
