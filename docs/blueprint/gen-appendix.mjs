// Generates docs/blueprint/project/v2-Appendix.dc.html from the repo (routes, codes, env vars, CLI, constants, schema, CI).
// Run from the repo root: node docs/blueprint/gen-appendix.mjs. Literal values are never hand-copied; re-run after code changes.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";

const read = (p) => readFileSync(p, "utf8");
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sha = execSync("git rev-parse --short HEAD").toString().trim();
const lines = (p) => read(p).split("\n");
const rows = (hd, body) => `<table><tr>${hd.map((h) => `<th>${h}</th>`).join("")}</tr>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>`;

// Routes
const routeFiles = ["src/server/app.ts", "src/server/compare.ts", "src/server/github/app.ts"];
const routes = [];
for (const f of routeFiles) {
  const L = lines(f);
  L.forEach((l, i) => {
    const m = l.match(/app\.(get|post|delete|put|patch)(?:<[^(]*>)?\(\s*([`"])([^`"]+)\2/);
    if (m) routes.push([m[1].toUpperCase(), m[3].replace(/\$\{R\}/g, "/api/repos/:owner/:repo").replace(/\$\{A\}/g, "/api/repos/:owner/:repo/artifacts/:artifact"), f.includes("github") ? "server mode" : "local mode", `${f}:${i + 1}`]);
    else if (/app\.(get|post|delete)<[^]*$/.test(l) && !m) {
      // multi-line registration: the path is on the next lines
      for (let j = i + 1; j < Math.min(i + 4, L.length); j++) {
        const p = L[j].match(/^\s*([`"])([^`"]+)\1/);
        if (p) { routes.push([l.match(/app\.(\w+)/)[1].toUpperCase(), p[2].replace(/\$\{R\}/g, "/api/repos/:owner/:repo").replace(/\$\{A\}/g, "/api/repos/:owner/:repo/artifacts/:artifact"), f.includes("github") ? "server mode" : "local mode", `${f}:${j + 1}`]); break; }
      }
    }
  });
}
// Error ids and statuses in code
const errs = new Set();
for (const f of [...routeFiles, "src/server/types.ts"]) {
  const t = read(f);
  for (const m of t.matchAll(/err\(\s*\w+,\s*(\d{3}),\s*"([A-Z_]+)",\s*"([^"]+)"/g)) errs.add(`${m[1]}|${m[2]}|${m[3]}|${f}`);
  for (const m of t.matchAll(/code\((\d{3})\)\.send\(\{ error: "([a-z_]+)", message: "([^"]+)"/g)) errs.add(`${m[1]}|${m[2]}|${m[3]}|${f}`);
}
// Validator and diagnostic codes: after the code, read the first string literal (template literals keep their ${...} parts).
const literal = (t, from) => {
  for (let i = from; i < t.length; i++) {
    const q = t[i];
    if (q !== "`" && q !== '"') continue;
    let j = i + 1, depth = 0, out = "";
    for (; j < t.length; j++) {
      const c = t[j];
      if (c === "\\") { out += t[j + 1]; j++; continue; }
      if (q === "`" && c === "$" && t[j + 1] === "{") { depth++; out += "{…}"; j++; while (depth) { j++; if (t[j] === "{") depth++; if (t[j] === "}") depth--; } continue; }
      if (c === q) break;
      out += c;
    }
    return out;
  }
  return "";
};
const codeMap = (files, re) => {
  const m = new Map();
  for (const f of files) {
    const t = read(f);
    for (const x of t.matchAll(re)) {
      const lineEnd = t.indexOf(String.fromCharCode(10), x.index);
      const after = t.slice(x.index + x[0].length, lineEnd < 0 ? t.length : lineEnd + 400);
      const sev = after.slice(0, 20).match(/^, "(error|warning)"/)?.[1];
      let msg = literal(after, sev ? after.indexOf(sev) + sev.length + 1 : 0);
      if (msg === "error") msg = literal(after, after.indexOf('"error"') + 7).replace(/^[^]*?message: /, ""); // V021: severity key comes first
      const k = x[1] + msg;
      if (!m.has(k)) m.set(k, [x[1], sev ?? "error", msg]);
    }
  }
  return [...m.values()].sort();
};
const vcodes = codeMap(["src/core/format/validate.ts", "src/core/format/scan.ts", "src/core/render/render.ts"], /"(V\d{3})"/g);
const dcodes = codeMap(["src/core/render/diagnose.ts", "src/core/render/render.ts"], /"(D\d{3})"/g);
// Env vars
const env = new Set();
for (const f of ["src/server/github/config.ts", "src/cli/index.ts", "src/core/render/render.ts", "src/core/render/plantuml.ts", ".github/workflows/ci.yml"]) for (const m of read(f).matchAll(/(?:env\.|need\(env, "|secret\(env, "|process\.env\.|^\s+)([A-Z][A-Z0-9_]{4,})(?:\b|")/gm)) if (/^(GITHUB|STUDIO)_/.test(m[1])) env.add(m[1]);
const envList = [...env].sort();
// CLI
const usage = read("src/cli/index.ts").match(/const usage = "([^"]+)"/)[1].split("\\n").map((s) => s.trim());
// Constants
const consts = [];
for (const f of ["src/server/github/client.ts", "src/server/github/config.ts", "src/core/git/mirror.ts", "src/core/compare/git.ts", "src/core/compare/compare.ts", "src/core/fixture/generate.ts", "src/core/render/cache.ts", "src/core/render/jobs.ts", "src/server/compare.ts", "src/web/inspect-lib.ts", "src/core/db/jobs.ts", "src/core/db/gc.ts", "src/core/format/validate.ts", "src/core/format/scan.ts", "src/core/render/render.ts", "src/core/render/plantuml.ts", "src/core/render/snapshot.ts", "src/core/compare/compare.ts", "src/server/github/app.ts", "src/mcp/server.ts", "src/web/Canvas.tsx", "src/web/App.tsx", "src/web/inspect.tsx", "src/web/compare.tsx", "src/core/store/store.ts", "src/core/db/db.ts", "src/server/github/tokens.ts", "src/server/github/webhook.ts", "src/server/app.ts"])
  lines(f).forEach((l, i) => { const m = l.match(/^(?:export )?const ([A-Z][A-Z0-9_]+) = ([^;]+);/); if (m && !m[2].startsWith("`") && m[2].length < 90) consts.push([m[1], m[2], `${f}:${i + 1}`]); });
// MCP tools
const tools = [...read("src/mcp/server.ts").matchAll(/tool\("([a-z_]+)", "([^"]+)"/g)].map((m) => [m[1], m[2]]);
// Schema and migrations
const sql = readdirSync("src/core/db/migrations").map((f) => `-- ${f}\n${read(`src/core/db/migrations/${f}`)}`).join("\n");
const pkg = JSON.parse(read("package.json"));
const scripts = Object.entries(pkg.scripts);
const deps = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies });
const ci = read(".github/workflows/ci.yml").match(/STUDIO_ENGINE: (\S+)/)[1];
const runs = [...read(".github/workflows/ci.yml").matchAll(/- run: (.+)/g)].map((m) => m[1]);
const manifest = read("deploy/app-manifest.json");

// Lines of a file matching a regex, with file:line, for sections where the value is an expression, not a const.
const grepLines = (files, re, max = 170) => {
  const out = [];
  for (const f of files) lines(f).forEach((l, i) => { if (re.test(l)) out.push([`${f}:${i + 1}`, l.trim().slice(0, max)]); });
  return out;
};
const defaults = grepLines(["src/core/db/jobs.ts", "src/server/github/config.ts", "src/cli/index.ts", "src/server/app.ts", "src/server/github/app.ts", "src/core/render/render.ts", "src/core/render/plantuml.ts", "src/mcp/server.ts"], /\?\? ("[^"]*"|\d|process\.env|join\()/);
const exits = [];
{
  const L = lines("src/cli/index.ts");
  L.forEach((l, i) => {
    const m = l.match(/process\.exit\((.+?)\);/);
    if (!m || /stop\b|=> void/.test(l)) return;
    let ctx = "";
    for (let j = i - 1; j >= Math.max(0, i - 4); j--) { const c = L[j].match(/console\.error\((.*)\);?\s*$/); if (c) { ctx = c[1]; break; } }
    exits.push([`src/cli/index.ts:${i + 1}`, m[1], ctx || "end of the command"]);
  });
}
const mcpErr = [];
lines("src/mcp/server.ts").forEach((l, i) => { for (const m of l.matchAll(/"((?:ARTIFACT|FRAME|PAGE|PROJECT|REF|RENDER)_[A-Z_]+|INVALID_ARGUMENT|MANIFEST_INVALID|TOO_LARGE|NOT_COMMITTED|INTERNAL)"(?:,\s*("[^"]*"|`[^`]*`))?/g)) mcpErr.push([m[1], `src/mcp/server.ts:${i + 1}`, (m[2] ?? "").slice(1, -1).slice(0, 150)]); });
const cliMsg = grepLines(["src/cli/index.ts"], /console\.(error|log)\(|std(err|out)\.write\(/, 210);
const pkgFields = [["engines", JSON.stringify(pkg.engines)], ["bin", JSON.stringify(pkg.bin)], ["files", JSON.stringify(pkg.files)], ["type", pkg.type ?? ""], ["scripts.build", pkg.scripts.build]];
const timings = grepLines(["src/server/app.ts", "src/server/compare.ts", "src/server/github/app.ts", "src/server/github/client.ts", "src/mcp/server.ts", "src/core/render/render.ts", "src/core/compare/compare.ts", "src/core/git/mirror.ts", "src/core/db/db.ts", "src/web/App.tsx", "src/web/compare.tsx", "src/web/Canvas.tsx"], /setTimeout|setInterval|_MS|Date\.now\(\) - |\* 1000|deadline|AbortSignal\.timeout|debounce/);
const sqlite = grepLines(["src/core/db/db.ts", "src/core/db/jobs.ts"], /PRAGMA|timeout|BEGIN IMMEDIATE|KEEP_FINISHED|MAX_ATTEMPTS|<< attempts|setTimeout/);
const keyRows = (() => { const t = read("src/web/inspect.tsx"); const s = t.indexOf("export const KEYS"); const b = t.slice(s, t.indexOf("];", s)); return [...b.matchAll(/\["([^"]+)", "([^"]+)"\]/g)].map((m) => ["help dialog (inspect.tsx KEYS)", m[1], m[2]]); })();
const keyHandlers = grepLines(["src/web/Canvas.tsx", "src/web/App.tsx", "src/web/compare.tsx"], /e\.key ===|k === "|"iIsShH"|key\.toLowerCase/);
const security = grepLines(["src/server/app.ts", "src/server/github/app.ts"], /Set-Cookie|Referrer-Policy|nosniff|trustProxy|bodyLimit|Content-Security|x-studio-csrf|lastSeenAt >|SameSite|421|Cache-Control/);
const storeLines = grepLines(["src/core/store/store.ts"], /join\(|\.tmp|renameSync|slice\(0, 2\)|unlinkSync/);
const head = read("docs/blueprint/project/v2-Errors.dc.html").split("<div data-page")[0].replace(/<title>[^<]*<\/title>/, "<title>Appendix from the repo</title>");
const tail = (h) => `<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":1400,"height":${h}}}'>
class Component extends DCLogic {
renderVals() {
return {};
}
}
</script>
</body>
</html>
`;

// Web UI strings: row labels, titles, empty states, disabled reasons and button text, read from src/web/*.tsx.
const uiStr = [];
for (const f of readdirSync("src/web").filter((x) => x.endsWith(".tsx")).sort()) {
  const seen = new Set();
  lines("src/web/" + f).forEach((l, i) => {
    const add = (t) => { t = t.trim(); if (t.length < 3 || !/[A-Za-z]/.test(t) || seen.has(t)) return; seen.add(t); uiStr.push([`${f}:${i + 1}`, t]); };
    for (const m of l.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)) add(m[1]);
    for (const m of l.matchAll(/(?:placeholder|title|aria-label|alt)="([^"]+)"/g)) add(m[1]);
    for (const m of l.matchAll(/"([A-Z‹−+~][^"]*(?: |…)[^"]*)"/g)) add(m[1]);
    for (const m of l.matchAll(/`([A-Z][^`$]*(?: )[^`$]*)(?:${|`)/g)) add(m[1]);
  });
}
const HEIGHT1 = 3850, HEIGHT2 = 3400 + (defaults.length + exits.length + sqlite.length) * 27 + 4 * 110, HEIGHT3A = 1400 + uiStr.length * 31 + (keyRows.length + keyHandlers.length + security.length + storeLines.length + mcpErr.length + cliMsg.length + timings.length + pkgFields.length) * 27 + 8 * 110 + 1500;
const open = (title, kicker) => `${head.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)}<div data-page="v2" data-section="architecture" data-created="2026-11-28" data-updated="2026-11-29" data-status="in-progress" style="width:1400px;box-sizing:border-box;padding:48px 56px;background:var(--bg);color:var(--ink);font-family:var(--font-body);font-size:14px;line-height:1.55">
<p class="k">${kicker} · v2 · created 2026-11-28 · updated 2026-11-29 · generated from commit ${sha} by docs/blueprint/gen-appendix.mjs</p>`;
const html1 = `${open("Appendix from the repo", "Appendix part 1")}
<h1>Appendix: every literal value, read from the code</h1>
<p style="max-width:1180px">Nothing here is typed by hand. The script reads the repository and writes these frames, so a limit, path, flag or message is what the code says at commit ${sha}. Where a frame elsewhere in this canvas disagrees, this page wins and that frame has a bug to report. Run <code>node docs/blueprint/gen-appendix.mjs</code> after any code change. Planned (not yet built) routes are on the <a href="v2-Endpoints.dc.html">Endpoints</a> frame. <a href="v2-AppendixData.dc.html">Part 2</a> has commands, variables, constants, schema and CI.</p>
<h2>1 · HTTP routes as built (${routes.length})</h2>
${rows(["Method", "Path", "Mode", "Defined at"], routes.map((r) => [r[0], esc(r[1]), r[2], r[3]]))}

<h2>2 · Error bodies as built</h2>
<p>Local mode answers <code>{ error: "&lt;id&gt;", message }</code>; server mode answers <code>{ error: "&lt;CODE&gt;", code: "&lt;CODE&gt;", message }</code>. The nested <code>{ error: { code, message, hint, details, requestId } }</code> shape on the Errors frame is the target for the hosted API and is what MCP tool errors already use.</p>
${rows(["Status", "Id", "Message", "Defined at"], [...errs].sort().map((e) => e.split("|").map(esc)))}

<h2>3 · Validator codes (studio validate)</h2>
${rows(["Code", "Severity", "Message (template)"], vcodes.map((v) => [v[0], v[1], esc(v[2])]))}

<h2>4 · Render diagnostics (D codes)</h2>
${rows(["Code", "Message (template)"], dcodes.map((v) => [v[0], esc(v[2])]))}

</div>
</x-dc>
${tail(HEIGHT1)}`;
const html2 = `${open("Appendix: commands, limits, schema", "Appendix part 2")}
<h1>Appendix part 2: commands, variables, constants, schema, CI</h1>
<p><a href="v2-Appendix.dc.html">Part 1</a> has routes and codes. Generated from the repo, never typed by hand.</p>
<h2>5 · Command line</h2>
<pre>${lines_(usage)}</pre>
<h2>6 · Environment variables</h2>
<p>A <code>_FILE</code> suffix on a secret (<code>STUDIO_TOKEN_KEY</code>, <code>GITHUB_APP_CLIENT_SECRET</code>, <code>GITHUB_WEBHOOK_SECRET</code>, <code>GITHUB_APP_PRIVATE_KEY</code>) reads it from a file. Defaults are in <code>src/server/github/config.ts</code>.</p>
<pre>${esc(envList.join("\n"))}</pre>

<h2>7 · MCP tools (${tools.length})</h2>
${rows(["Tool", "Description"], tools.map((t) => [t[0], esc(t[1])]))}

<h2>8 · Constants</h2>
${rows(["Name", "Value", "Defined at"], consts.map((c) => [c[0], esc(c[1]), c[2]]))}

<h2>9 · Database schema (migrations)</h2>
<pre>${esc(sql)}</pre>

<h2>10 · Defaults written in code (the ?? operator)</h2>
${rows(["Defined at", "Line"], defaults.map((d) => [d[0], `<code>${esc(d[1])}</code>`]))}

<h2>11 · CLI exit codes, every process.exit in the command line</h2>
<p>0 is success; 1 is a failed check (an error finding, a failed frame, or nothing found); 2 is a bad invocation or missing input (no such directory, bad port, bad config, non-empty fixture folder, no studio.db).</p>
${rows(["Defined at", "Exit", "Message or context"], exits.map((d) => [d[0], esc(d[1]), `<code>${esc(d[2])}</code>`]))}

<h2>12 · SQLite setup, migrations and job retry</h2>
${rows(["Defined at", "Line"], sqlite.map((d) => [d[0], `<code>${esc(d[1])}</code>`]))}

</div>
</x-dc>
${tail(HEIGHT2)}`;
const html3 = `${open("Appendix part 3: keys, headers, build", "Appendix part 3")}
<h1>Appendix part 3: keys, headers, store, build, error codes, messages</h1>
<p><a href="v2-Appendix.dc.html">Part 1</a> has routes and codes; <a href="v2-AppendixData.dc.html">part 2</a> has commands, variables, constants and schema. Generated from the repo, never typed by hand.</p>
<h2>13 · Key map as built</h2>
<p>The help dialog lists these keys; the handlers below bind them. A key in the dialog with no handler (M) is not built.</p>
${rows(["Source", "Keys", "Action"], keyRows.map((d) => [d[0], esc(d[1]), esc(d[2])]))}
${rows(["Handler at", "Line"], keyHandlers.map((d) => [d[0], `<code>${esc(d[1])}</code>`]))}

<h2>14 · Headers, cookies and session rules in code</h2>
${rows(["Defined at", "Line"], security.map((d) => [d[0], `<code>${esc(d[1])}</code>`]))}

<h2>15 · Content store paths</h2>
${rows(["Defined at", "Line"], storeLines.map((d) => [d[0], `<code>${esc(d[1])}</code>`]))}

<h2>16 · Build, test and CI</h2>

<p>Pinned render engine (CI image digest, also <code>STUDIO_ENGINE</code>): <code>${esc(ci)}</code>. CI steps in order: ${runs.map((r) => `<code>${esc(r)}</code>`).join(", ")}.</p>
${rows(["npm script", "Command"], scripts.map((s) => [s[0], esc(s[1])]))}
${rows(["Package", "Version"], deps.map((d) => [d[0], esc(d[1])]))}

<h2>17 · MCP error codes and where each is raised</h2>
${rows(["Code", "Raised at", "Message"], mcpErr.map((d) => [d[0], d[1], `<code>${esc(d[2])}</code>`]))}

<h2>18 · Command-line messages (every console.error, console.log and stream write)</h2>
${rows(["Defined at", "Message"], cliMsg.map((d) => [d[0], `<code>${esc(d[1])}</code>`]))}

<h2>19 · package.json fields that decide install and build</h2>
${rows(["Field", "Value"], pkgFields.map((d) => [d[0], `<code>${esc(d[1])}</code>`]))}

<h2>20 · Timings and limits written as expressions</h2>
${rows(["Defined at", "Line"], timings.map((d) => [d[0], `<code>${esc(d[1])}</code>`]))}

<h2>21b · Web UI strings (src/web, ${uiStr.length} strings: labels, titles, empty states, disabled reasons, button text)</h2>
${rows(["Defined at", "Text"], uiStr.map((d) => [d[0], `<code>${esc(d[1])}</code>`]))}

<h2>21 · GitHub App manifest (deploy/app-manifest.json)</h2>
<pre>${esc(manifest)}</pre>
</div>
</x-dc>
${tail(HEIGHT3A)}`;
function lines_(a) { return esc(a.join("\n")); }
writeFileSync("docs/blueprint/project/v2-Appendix.dc.html", html1);
writeFileSync("docs/blueprint/project/v2-AppendixData.dc.html", html2);
writeFileSync("docs/blueprint/project/v2-AppendixKeys.dc.html", html3);
console.log(`routes ${routes.length}, errors ${errs.size}, V ${vcodes.length}, D ${dcodes.length}, env ${envList.length}, tools ${tools.length}, consts ${consts.length}`);

// Coverage: every file of the product mapped to the frames that describe it. A file with no mapping stops the script.
import { GROUPS } from "./coverage-facts.mjs";
const MAP = [
  [/^src\/web\/(App|Canvas)\.tsx$/, ["ScreenDashboard", "ScreenCanvas", "ScreenCanvasLong", "ScreenSearch", "UiComponents"]],
  [/^src\/web\/api\.ts$/, ["Endpoints"]],
  [/^src\/web\/auth\.tsx$/, ["ScreenSignIn", "ScreenSessionExpired", "Endpoints"]],
  [/^src\/web\/compare\.tsx$/, ["ScreenCompare", "ScreenSlider", "Diffing"]],
  [/^src\/web\/history\.tsx$/, ["ScreenTimeline", "ScreenBranches"]],
  [/^src\/web\/inspect(-lib)?\.(tsx|ts)$/, ["ScreenInspector", "ScreenSource", "ScreenComments"]],
  [/^src\/web\/(main\.tsx|index\.html|tsconfig\.json)$/, ["UiComponents"]],
  [/^src\/web\/(app|tokens)\.css$/, ["DesignTokens", "UiComponents"]],
  [/^src\/server\/app\.ts$/, ["Endpoints", "Security", "Performance"]],
  [/^src\/server\/compare\.ts$/, ["Diffing", "Endpoints", "SeqCompare"]],
  [/^src\/server\/types\.ts$/, ["Errors", "Endpoints"]],
  [/^src\/server\/github\/(app|client)\.ts$/, ["Endpoints", "SeqGitHub", "Security"]],
  [/^src\/server\/github\/config\.ts$/, ["Deploy", "AppendixData"]],
  [/^src\/server\/github\/(tokens|webhook)\.ts$/, ["Security", "SeqGitHub"]],
  [/^src\/mcp\//, ["Mcp"]],
  [/^src\/core\/compare\//, ["Diffing", "SeqCompare"]],
  [/^src\/core\/db\/(db|gc|jobs)\.ts$/, ["Performance", "ErSchema", "StateRender"]],
  [/^src\/core\/db\/migrations\//, ["ErSchema", "AppendixData"]],
  [/^src\/core\/fixture\//, ["Performance", "Poc"]],
  [/^src\/core\/format\//, ["Format", "Manifest", "Errors"]],
  [/^src\/core\/git\//, ["SeqGitHub", "Deploy"]],
  [/^src\/core\/render\//, ["RenderSpec", "SeqRender", "StateRender", "Security"]],
  [/^src\/core\/store\//, ["RenderSpec", "ErSchema"]],
  [/^src\/cli\//, ["Deploy", "AppendixData"]],
  [/^scripts\//, ["Poc", "Performance"]],
  [/^deploy\//, ["Deploy", "Deployment"]],
  [/^\.github\/workflows\//, ["Deploy", "Performance"]],
  [/^package\.json$/, ["Deploy", "AppendixData"]],
  [/^test\//, ["Plan", "Poc"]],
];
const files = execSync("git ls-files src scripts deploy .github test package.json").toString().trim().split("\n");
const unmapped = [], covRows = [];
for (const f of files) {
  const hit = MAP.find(([re]) => re.test(f));
  if (!hit) { unmapped.push(f); continue; }
  hit[1].forEach((n) => { if (!existsSync(`docs/blueprint/project/v2-${n}.dc.html`)) { console.error(`Coverage: frame v2-${n} does not exist (for ${f})`); process.exit(1); } });
  const n = read(f).split("\n").length;
  covRows.push([f, String(n), hit[1].map((x) => `<a href="v2-${x}.dc.html">${x}</a>`).join(" · ")]);
}
if (unmapped.length) { console.error("Coverage: unmapped files:\n" + unmapped.join("\n")); process.exit(1); }
const modules = covRows.filter((r) => !r[0].startsWith("test/fixtures/"));
const HEIGHT3 = 1100 + covRows.length * 31;
const fresh = (h) => h.replace('data-created="2026-11-28"', 'data-created="2026-11-29"').replace("created 2026-11-28", "created 2026-11-29");
const htmlCov = `${fresh(open("Coverage by module", "F · Coverage"))}
<h1>Coverage: every file of the product, and the frames that describe it</h1>
<p style="max-width:1180px">Generated from <code>git ls-files</code> at commit ${sha}: <b>${files.length} files</b> (${modules.length} excluding test fixtures), <b>${unmapped.length} unmapped</b>. The script stops when a file has no row here, so a new file cannot ship without a frame. Behaviour that decides how the product acts, file by file, is on <a href="v2-CoverageBuilt.dc.html">Coverage: behaviour as built</a>; every literal value is in <a href="v2-Appendix.dc.html">Appendix part 1</a> and <a href="v2-AppendixData.dc.html">part 2</a>.</p>
${rows(["File", "Lines", "Frames that describe it"], covRows)}
</div>
</x-dc>
${tail(HEIGHT3)}`;
const groupHtml = (gs) => gs.map(([g, mods]) => `<h2 class="ab">${esc(g)}</h2>
${rows(["Module", "Behaviour as built"], mods.map(([m, fs]) => [`<code>${esc(m)}</code>`, `<ul style="margin:0;padding-left:18px">${fs.map((x) => `<li>${x}</li>`).join("")}</ul>`]))}`).join("\n\n");
const hOf = (gs) => 900 + gs.reduce((a, [, ms]) => a + ms.reduce((b, [, fs]) => b + 60 + fs.reduce((c, x) => c + 22 * Math.ceil(x.length / 95) + 6, 0), 0), 0);
const built = (title, n, gs, other) => `${fresh(open(title, "F · Coverage"))}
<h1>${title}, part ${n}</h1>
<p style="max-width:1180px">Every decision-carrying behaviour of every module, read from the code at commit ${sha}: inputs, limits, defaults, validation, error mapping, selection and tie-break rules, what is skipped, and timings. Lists of values (constants, MCP error codes, command-line messages, package fields, timings) are generated in <a href="v2-AppendixData.dc.html">Appendix part 2</a> and <a href="v2-AppendixKeys.dc.html">part 3</a>. File index: <a href="v2-Coverage.dc.html">Coverage by module</a>. Other part: <a href="${other}">${n === 1 ? "part 2" : "part 1"}</a>.</p>
${groupHtml(gs)}
</div>
</x-dc>
${tail(hOf(gs))}`;
const G1 = GROUPS.slice(0, 3), G2 = GROUPS.slice(3);
const HEIGHT4 = hOf(G1), HEIGHT5 = hOf(G2);
writeFileSync("docs/blueprint/project/v2-CoverageBuilt.dc.html", built("Coverage: behaviour as built", 1, G1, "v2-CoverageBuiltCore.dc.html"));
writeFileSync("docs/blueprint/project/v2-CoverageBuiltCore.dc.html", built("Coverage: behaviour as built", 2, G2, "v2-CoverageBuilt.dc.html"));
writeFileSync("docs/blueprint/project/v2-Coverage.dc.html", htmlCov);
console.log(`coverage: ${files.length} files, ${unmapped.length} unmapped; heights ${HEIGHT1}/${HEIGHT2}/${HEIGHT3A}/${HEIGHT3}/${HEIGHT4}/${HEIGHT5}`);
