// The page bridge (#100 phase 2): served at /_studio/bridge.js on every app host, one ES module with no build step; it sets window.studio.
// Kept as a string so it ships inside dist without a copy step. No backticks or ${} in it.
export const BRIDGE_VERSION = "1.0.0";

export const BRIDGE_JS = `// Studio bridge ${BRIDGE_VERSION}: window.studio. Same-origin fetch to /_studio/api with the header x-studio-app (a browser preflights it, and this server never answers a preflight).
const H = { "x-studio-app": "1" };
async function call(path, method, body, type) {
  const r = await fetch("/_studio/api/" + path, { method, credentials: "omit", cache: "no-store", headers: type ? { ...H, "content-type": type } : H, body });
  if (r.ok) return r;
  let e = {};
  try { e = (await r.json()).error || {}; } catch (_) {}
  const err = new Error(e.message || "Request failed (" + r.status + ")");
  err.code = e.code || "INTERNAL";
  err.status = r.status;
  if (e.hint) err.hint = e.hint;
  throw err;
}
const json = async (path, body) => (await call(path, "POST", JSON.stringify(body || {}), "application/json")).json();
const opt = (o) => ({ shared: !!(o && o.shared) });
const file = (n) => "files/" + encodeURIComponent(n);
window.studio = Object.freeze({
  version: ${JSON.stringify(BRIDGE_VERSION)},
  storage: Object.freeze({
    get: async (key, o) => (await json("storage/get", { key, ...opt(o) })).value,
    set: async (key, value, o) => { await json("storage/set", { key, value, ...opt(o) }); },
    delete: async (key, o) => { await json("storage/delete", { key, ...opt(o) }); },
    list: async (prefix, o) => (await json("storage/list", { prefix: prefix || "", ...opt(o) })).keys,
  }),
  db: Object.freeze({
    get: (collection, id) => json("db/get", { collection, id }),
    list: (collection, o) => json("db/list", { collection, ...(o || {}) }),
    query: (sql, params) => json("db/query", { sql, params: params || [] }),
    write: async (collection, id, doc) => { await json("db/write", { collection, id, doc }); },
    strReplace: async (collection, id, field, old, next) => { await json("db/str-replace", { collection, id, field, old, new: next }); },
    whoami: () => json("db/whoami"),
    usage: () => json("db/usage"),
    rules: () => json("db/rules"),
  }),
  files: Object.freeze({
    upload: async (name, blob) => { await call(file(name), "PUT", blob, "application/octet-stream"); },
    download: async (name) => (await call(file(name), "GET")).blob(),
    list: async () => (await (await call("files", "GET")).json()).files,
    delete: async (name) => { await call(file(name), "DELETE"); },
  }),
});
`;
