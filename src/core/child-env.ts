// The environment for child processes (Chromium, git, Java): only the variables they need are passed on, so the server's secrets are not
// handed to a process that renders or reads untrusted content. This limits what a child inherits; it is not a sandbox.
// GIT_TRACE*, GIT_CURL_VERBOSE and GIT_CONFIG_COUNT/KEY/VALUE are not passed on (they can write auth headers to logs or inject config); callers add what they need via `extra`.
// shortcut: an allowlist by name; a child that needs another variable fails visibly, so add its name here.
const ALLOW = /^(PATH|HOME|LANG|LANGUAGE|TZ|TMPDIR|TEMP|TMP|USER|LOGNAME|SHELL|STUDIO_ENGINE|STUDIO_PLANTUML_JAR|LC_.*|XDG_.*|PLAYWRIGHT_.*|GIT_TERMINAL_PROMPT|GIT_CONFIG_GLOBAL|GIT_CONFIG_NOSYSTEM|GIT_OPTIONAL_LOCKS|GIT_SSL_.*|JAVA_.*|LD_LIBRARY_PATH|FONTCONFIG_.*|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA)$/i;

export function childEnv(extra: NodeJS.ProcessEnv = {}, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (ALLOW.test(k)) out[k] = v;
  return { ...out, ...extra };
}
