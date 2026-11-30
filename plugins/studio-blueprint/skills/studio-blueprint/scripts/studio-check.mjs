#!/usr/bin/env node
// Studio gate: structural checks for a blueprint canvas kept in Artifact Studio. Zero dependencies. Extracted from the group
// blueprint-check.mjs (Studio mode only; a dir without artifact.json fails). The Design (claude.ai) loader was dropped, so
// the `studio ? A : B` branches left in check() are dead Design arms (shortcut: kept to keep the content checks byte-identical).
//  - Artifact Studio: the dir holds artifact.json, pages/<id>/page.json and pages/<id>/frames/*.html. One page per section
//    (cover, plan, flow, screens, architecture, design, decisions, research; only what the kind needs), the cover first, its
//    cover frame data-status="in-progress|checked" (checked + data-checked date). No versions: history is git, and
//    --base <git ref> fails when a page or frame of that ref is gone. --url is https://<host>/local/a/<artifact id>/c/<sha>.
//    The Studio validator runs first (env STUDIO_CLI, else this repo's dist/cli/index.js, else ~/Projects/artifact-studio/dist/cli/index.js). A same-page link
//    is <a href>, a cross-page or external one <a data-href>; .dc.html and #page-/#artboard- links are errors.
//  - claude.ai Design (used when there is no artifact.json): project/canvas.json and one project/<Name>.dc.html per artboard,
//    one page per version (described below).
// Usage: node studio-check.mjs <canvas root dir> [--profile product|change|research] [--previous-ref <git ref> | --base <git ref>]
//        [--issue owner/repo#N --url <claude.ai artifact link | Studio link>] [--today YYYY-MM-DD] [--json]
// (Design) <canvas root dir> holds project/canvas.json and one project/<Name>.dc.html per artboard.
// A canvas page is a VERSION: its id or name holds a vN token (v1, "v2 (2026-11-24)"); the newest is the highest N.
// Each version page holds every section (cover, play, flows, ...) as frames side by side. A section is found by
// content (data-scenario/is_interactive = play, data-node diagrams = flows, data-decision, data-token, data-change
// ...) merged across the frames of the newest version; data-section on a frame root is an optional hint that wins.
// A board's version is the canvas.json page it sits on, never its data-page. Older versions are superseded (name says
// superseded/archive, or every board has data-status="superseded"). Section checks run on the newest version only.
// Screens: every app screen, step and state is its own static frame (root data-screen) linked to the next by real <a href>
// buttons; screens carry no commentary; explanations live on scenario/flow diagram frames (c20 screens, c21 one state per frame, c22 play flow).
// Diagrams follow the owner's A2E style (c23): a flow frame has swimlanes, numbered steps, a red failure branch, a legend
// and note cards; the cover is a "Start here" sitemap linking every screen; a product has an edge-case evidence table.
// Screen sizes (c25, #2032): Phone 414x896 and Desktop 1920x920 presets (PRESETS), each screen in both, slash titles, one diagram width per page, a components page.
// With --base <ref>, c25 judges only frames added or changed since that ref (frame file or its page.json entry); without it, every frame.
// Palette (c24): the design page names where its colours and type come from (data-palette-source); a canvas about a product
// uses that product's own palette, so every colour on its diagram, cover and other frames is one of the token values.
// App screens are rebuilt markup, never a screenshot: an <img> wider than 320px fails in a screen (c20), and so does an
// icon-font glyph (Private Use Area char or content:"\eXXX"), which shows as a square on the canvas; screenshots
// belong only on edge-case and evidence frames (data-case / data-evidence).
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, posix } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const PROFILES = { // section ids per profile
  product: ['cover', 'play', 'flows', 'architecture', 'screens', 'design', 'decisions', 'plan', 'deploy', 'questions', 'history'],
  change: ['cover', 'play', 'flows', 'architecture', 'design', 'decisions', 'plan', 'questions', 'history'],
  research: ['cover', 'findings', 'options', 'decision', 'plan', 'sources', 'history'],
};
// Artifact Studio canvases: one page per section, history is git. Same content checks, other loader.
const STUDIO_PAGES = { // pages each kind needs (cover first); the rest are not allowed
  product: ['cover', 'flow', 'screens', 'architecture', 'design', 'decisions', 'plan'],
  change: ['cover', 'flow', 'architecture', 'design', 'decisions', 'plan'],
  research: ['cover', 'research', 'decisions', 'plan'],
};
const STUDIO_ALL = ['cover', 'plan', 'flow', 'screens', 'components', 'architecture', 'design', 'decisions', 'research'];
const PAGE_SECTIONS = { cover: ['cover'], screens: ['screens'], architecture: ['architecture'], design: ['design'], decisions: ['decisions', 'decision'], plan: ['plan'] };
// Mehdi 2026-11-30: a small canvas is one page; section pages only past this many frames (extra clicks need a reason).
const ONE_PAGE_MAX_FRAMES = 12;
const STUDIO_STATUSES = ['current', 'in-progress', 'checked', 'na'];
const STUDIO_URL = /^https:\/\/([^/\s?#]+)\/local\/a\/([a-z0-9][a-z0-9-]*)\/c\/([0-9a-f]{7,64})(?:[/?#]\S*)?$/;
const NA_ALLOWED = ['architecture', 'screens', 'design', 'deploy'];
const STATUSES = ['current', 'in-progress', 'superseded', 'na'];
const DIAGRAMS = ['flow', 'state', 'sequence', 'er', 'c4', 'usecase', 'class', 'component', 'deployment'];
// Frame sizes are CSS-px viewports (#2032), one viewport per frame; long screens scroll inside it. Phone 414x896: most common
// mobile size, StatCounter, fetched 2026-11-30, https://gs.statcounter.com/screen-resolution-stats/mobile/worldwide.
// Desktop 1920x920: most common desktop viewport (1920x1080 is a screen resolution, not a viewport), ScreenSize.net 2026
// viewport report, fetched 2026-11-30, https://zeli.app/story/49693226.
export const PRESETS = { Phone: { w: 414, h: 896 }, Desktop: { w: 1920, h: 920 } };
const NOT_STUDIO = 'not an Artifact Studio canvas: the folder needs artifact.json, pages/<id>/page.json and pages/<id>/frames/*.html';

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const isDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const VERSION = /\bv(\d{1,3})\b/i;
const versionOf = (p) => { const m = VERSION.exec(String(p.id)) || VERSION.exec(String(p.name)); return m ? parseInt(m[1], 10) : null; };
const titleCase = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const slug = (path) => path.replace(/\.dc\.html$/, '').replace(/[^A-Za-z0-9_-]/g, '-');
const stemOf = (path) => posix.basename(path).replace(/\.dc\.html$/, '');
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

// ---------- html helpers ----------
function parseAttrs(str) {
  const a = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(str))) a[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  return a;
}
function scanTags(s) {
  const out = [];
  const re = /<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let m;
  while ((m = re.exec(s))) out.push({ tag: m[1].toLowerCase(), attrs: parseAttrs(m[2]), start: m.index, openEnd: re.lastIndex });
  return out;
}
function closeOf(s, t) {
  const re = new RegExp(`<(/?)${t.tag}\\b[^>]*>`, 'gi');
  re.lastIndex = t.openEnd;
  let depth = 1;
  let m;
  while ((m = re.exec(s))) {
    if (m[1]) {
      depth--;
      if (!depth) return { inner: s.slice(t.openEnd, m.index), end: re.lastIndex };
    } else if (!/\/>$/.test(m[0])) depth++;
  }
  return { inner: s.slice(t.openEnd), end: s.length };
}
function stripNoise(html) {
  const styles = [];
  let clean = html.replace(/<!--[\s\S]*?-->/g, '');
  clean = clean.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (m, c) => { styles.push(c); return ''; });
  clean = clean.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  return { clean, styles };
}
const textOf = (s) => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

// ---------- colour ----------
function parseColor(str) {
  const s = str.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
  }
  m = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(s);
  if (!m) return null;
  const parts = m[2].trim().split(/\s*[,/]\s*|\s+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const num = (p, scale) => (p.endsWith('%') ? (parseFloat(p) / 100) * scale : parseFloat(p));
  const alpha = parts[3] === undefined ? 1 : num(parts[3], 1);
  let r, g, b;
  if (m[1].startsWith('rgb')) {
    [r, g, b] = parts.slice(0, 3).map((p) => num(p, 255));
  } else {
    const h = (((parseFloat(parts[0]) % 360) + 360) % 360) / 360;
    const sat = num(parts[1], 1) / (parts[1].endsWith('%') ? 1 : 100);
    const lig = num(parts[2], 1) / (parts[2].endsWith('%') ? 1 : 100);
    const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
    const p = 2 * lig - q;
    const f = (t) => {
      t = (t + 1) % 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    r = f(h + 1 / 3) * 255; g = f(h) * 255; b = f(h - 1 / 3) * 255;
  }
  if ([r, g, b, alpha].some((x) => Number.isNaN(x))) return null;
  return { r, g, b, a: alpha };
}
const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
function luminance(c) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}
const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

// ---------- canvas reading ----------
function resolveHref(from, href) {
  const hi = href.indexOf('#');
  const hash = hi < 0 ? '' : href.slice(hi);
  const h = (hi < 0 ? href : href.slice(0, hi)).split('?')[0];
  if (/^(https?:|mailto:)/i.test(h)) return { external: true, hash };
  if (!h) return { hash };
  const p = posix.normalize(h.startsWith('/') ? h.slice(1) : posix.join(posix.dirname(from), h));
  return { path: p, hash };
}

// ---------- Artifact Studio loader ----------
function parseFrame(raw) {
  const { clean } = stripNoise(raw);
  const bm = /<body\b[^>]*>/i.exec(clean);
  const body = (bm ? clean.slice(bm.index + bm[0].length) : clean.replace(/<head\b[\s\S]*?<\/head>/i, '')).replace(/<\/body>[\s\S]*$/i, '');
  const tags = scanTags(body);
  // a cross-page or external link is parked in data-href (a same-page one is href); both read as href here
  for (const t of tags) if (t.tag === 'a' && t.attrs['data-href']) t.attrs.href = t.attrs['data-href'];
  const root = tags[0] || null;
  return { raw, clean, body, tags, root, attrs: root ? root.attrs : {}, text: textOf(body), ok: !!root };
}

function runStudioValidator(dir, opts) {
  const repoCli = fileURLToPath(new URL('../../../../../dist/cli/index.js', import.meta.url)); // plugin lives at <repo>/plugins/studio-blueprint/skills/studio-blueprint/scripts
  const homeCli = join(homedir(), 'Projects', 'artifact-studio', 'dist', 'cli', 'index.js');
  const cli = opts.studioCli || process.env.STUDIO_CLI || (existsSync(repoCli) ? repoCli : homeCli);
  if (!existsSync(cli)) return { missing: cli };
  const r = spawnSync(process.execPath, [cli, 'validate', String(dir), '--json'], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  try { return { findings: JSON.parse(r.stdout).findings || [] }; } catch { return { crashed: String(r.stderr || r.stdout || r.error || 'no output').split('\n')[0] }; }
}

function loadStudio(rootDir, fail, opts) {
  const v = runStudioValidator(rootDir, opts);
  if (v.missing) { fail('studio', 'validator', `the Studio validator was not found at ${v.missing}. Set STUDIO_CLI=<path to artifact-studio dist/cli/index.js> (build it with npm run build in the artifact-studio repo).`); return { stop: true }; }
  if (v.crashed) fail('studio', 'validator', `the Studio validator gave no JSON: ${v.crashed}`);
  const skipped = [];
  for (const x of v.findings || []) {
    if (x.severity === 'error') fail('studio', `${x.file}${x.line ? `:${x.line}` : ''}`, `${x.code} ${x.message}`);
    else skipped.push(`studio validator warning ${x.code} ${x.file}: ${x.message}`);
  }
  const stop = (why) => { fail('c0', 'canvas', `not a Studio canvas (${why}).`); return { stop: true }; };
  const readJson = (rel) => { try { return JSON.parse(readFileSync(join(rootDir, ...rel.split('/')), 'utf8')); } catch { return undefined; } };
  const art = readJson('artifact.json');
  if (!isObj(art) || !Array.isArray(art.pages) || !art.pages.length || typeof art.id !== 'string') return stop('artifact.json is not valid or lists no pages');
  // Mehdi 2026-11-30: the canvas title names the project, never a feature; topics go on the cover and in commits.
  const norm = (x) => String(x ?? '').toLowerCase().replace(/[\s_-]+/g, '');
  if (norm(art.title) !== norm(art.id)) fail('c0', 'artifact.json', `title ${JSON.stringify(art.title ?? '')} must be the project name only (the id "${art.id}"), never a feature or topic. Put the topic on the cover and in commit messages.`);
  const pageDefs = [];
  const pageIds = new Set();
  const boards = [];
  const frameIds = new Map();
  let canvasText = JSON.stringify(art);
  for (const pid of art.pages) {
    if (typeof pid !== 'string' || pageIds.has(pid)) { fail('c0', 'artifact.json', `page id ${JSON.stringify(pid)} is not a string or is listed twice.`); continue; }
    pageIds.add(pid);
    const pd = { id: pid, name: pid, ver: 1, boards: [], status: 'current' };
    pageDefs.push(pd);
    const page = readJson(`pages/${pid}/page.json`);
    if (!isObj(page) || !Array.isArray(page.frames)) { fail('c0', `pages/${pid}/page.json`, 'missing or not valid; the validator says why.'); continue; }
    canvasText += JSON.stringify(page);
    frameIds.set(pid, new Set(page.frames.map((fr) => fr && fr.id)));
    for (const fr of page.frames) {
      if (!isObj(fr) || typeof fr.src !== 'string' || typeof fr.id !== 'string') continue;
      const path = `pages/${pid}/${fr.src}`;
      if (!fr.src.endsWith('.html')) { fail('c0', path, 'the gate reads .html frames only; make this frame .html.'); continue; }
      let raw;
      try { raw = readFileSync(join(rootDir, ...path.split('/')), 'utf8'); } catch { continue; } // the validator reports a missing file
      const b = parseFrame(raw);
      if (!b.ok) { fail('c0', path, 'the frame has no element in its body.'); continue; }
      if (/<script\b/i.test(raw)) fail('c0', path, 'a frame runs no scripts: remove the <script>.');
      for (const t of b.tags) if (['iframe', 'object', 'embed'].includes(t.tag)) fail('c0', path, `<${t.tag}> is not allowed.`);
      const play = 'data-scenario' in b.attrs || 'data-screen' in b.attrs;
      Object.assign(b, { path, stem: fr.id, frameId: fr.id, pageId: pid, page: art.id, entry: { ...fr, is_interactive: play }, status: b.attrs['data-status'], pageSections: art.pages.length > 1 ? PAGE_SECTIONS[pid] : undefined });
      boards.push(b);
      pd.boards.push(b);
    }
  }
  if (!pageDefs.length) return { stop: true };
  const cur = { id: art.id, name: art.title, ver: 1, boards, status: 'current' };
  return { canvasText, pageDefs, pageIds, boards, listed: new Set(boards.map((b) => b.path)), order: boards.map((b) => b.path), boardKeys: boards.map((b) => b.path), boardByPath: new Map(boards.map((b) => [b.path, b])), pageById: (id) => pageDefs.find((p) => p.id === id), cur, artifactId: art.id, frameIds, skipped };
}

const studioUrlOk = (url, id) => { const m = STUDIO_URL.exec(url); return !!m && m[1] !== 'claude.ai' && m[2] === id; };

// Inside a git repo the linked commit must exist there; outside one it cannot be checked.
function studioShaOk(rootDir, url, gitRunner) {
  const git = gitRunner || ((args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
  try { git(['-C', String(rootDir), 'rev-parse', '--show-prefix']); } catch { return true; }
  try { git(['-C', String(rootDir), 'cat-file', '-e', `${STUDIO_URL.exec(url)[3]}^{commit}`]); return true; } catch { return false; }
}

// ---------- the gate ----------
export function check(rootDir, opts = {}) {
  const failures = [];
  const skipped = [];
  const fail = (check, where, message) => failures.push({ check, where, message });
  const today = opts.today || localToday();
  const early = (why) => { fail('c0', 'canvas', `${NOT_STUDIO} (${why}).`); return { ok: false, failures, skipped }; };
  let isDir = false;
  try { isDir = statSync(String(rootDir)).isDirectory(); } catch { /* handled below */ }
  if (!isDir) return early('the argument is not a folder');
  const studio = existsSync(join(String(rootDir), 'artifact.json'));
  if (!studio) return early('no artifact.json');
  const M = loadStudio(String(rootDir), fail, opts);
  if (M.stop) return { ok: false, failures, skipped };
  const { canvasText, pageDefs, pageIds, boards, listed, order, boardKeys, boardByPath, pageById, cur, frameIds } = M;
  skipped.push(...(M.skipped || []));

  // page status: a version page is superseded when all its boards are
  for (const p of pageDefs) {
    if (!p.boards.length) { fail('c1', p.id, `${studio ? 'page' : 'version page'} "${p.id}" has no ${studio ? 'frame' : 'artboard'}. Add one or remove the page.`); continue; }
    if (!studio && /superseded|archive/i.test(p.name) || p.boards.every((b) => b.status === 'superseded')) p.status = 'superseded';
  }
  const els = (b, attr) => b.tags.filter((t) => attr in t.attrs);
  const whereOf = (b) => b.path;
  const hint = (b) => b.attrs['data-section'];
  // cover of the newest version: the board with data-profile, else data-section="cover", else the first board in order
  const onePage = studio && pageDefs.length === 1;
  const cb = studio ? (cur.boards.find((b) => b.attrs['data-profile']) || (onePage ? cur.boards[0] : cur.boards.find((b) => b.pageId === 'cover'))) : cur.boards.find((b) => b.attrs['data-profile']) || cur.boards.find((b) => hint(b) === 'cover') || [...cur.boards].sort((x, y) => (order || boardKeys).indexOf(x.path) - (order || boardKeys).indexOf(y.path))[0];
  const coverBoards = cur.boards.filter((b) => (studio && !onePage ? b.pageId === 'cover' : b === cb) || hint(b) === 'cover');
  const heading = (b) => { const m = /<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i.exec(b.body || ''); return m ? m[1].replace(/<[^>]*>/g, ' ').trim() : ''; };
  // sections of a frame: its data-section hint when present, else what its content shows
  const sectionsOf = (b) => {
    const s = new Set();
    if (coverBoards.includes(b)) s.add('cover');
    const h = hint(b);
    for (const x of b.pageSections || []) s.add(x);
    if (h) { s.add(h); return s; }
    const d = b.attrs['data-diagram'];
    if ('data-scenario' in b.attrs || 'data-screen' in b.attrs || b.entry.is_interactive === true) s.add('play');
    if ('data-screen' in b.attrs) s.add('screens');
    if (['flow', 'state'].includes(d)) s.add('flows');
    if (['er', 'sequence', 'c4', 'usecase', 'class', 'component', 'deployment'].includes(d) || b.tags.some((t) => 'data-endpoint' in t.attrs && !('data-flow' in t.attrs))) s.add('architecture');
    if (b.tags.some((t) => 'data-token' in t.attrs)) s.add('design');
    if (b.tags.some((t) => 'data-decision' in t.attrs)) { s.add('decisions'); s.add('decision'); }
    if (b.tags.some((t) => 'data-change' in t.attrs)) s.add('history');
    if (b.tags.some((t) => 'data-source' in t.attrs)) s.add('sources');
    const hd = heading(b);
    if (/\bplan\b/i.test(hd)) s.add('plan');
    if (/question|risk/i.test(hd)) s.add('questions');
    if (/deploy|hosting|cost/i.test(hd)) s.add('deploy');
    if (/decision|choices/i.test(hd)) { s.add('decisions'); s.add('decision'); }
    if (/\bflows?\b|pipeline|how it works/i.test(hd)) s.add('flows');
    if (/^findings?\b/i.test(hd)) s.add('findings');
    if (/^options?\b/i.test(hd)) s.add('options');
    return s;
  };
  const onPage = (b, base) => sectionsOf(b).has(base);

  if (studio) {
    // the cover page exists, comes first, and its cover frame says where the work stands
    if (onePage) { /* one page: the cover is its first frame (or the one with data-profile) */ } else if (!pageById('cover')) fail('c1', 'cover', 'the canvas has no "cover" page. Add pages/cover/page.json with the cover frame and list "cover" first in artifact.json.');
    else if (pageDefs[0].id !== 'cover') fail('c1', 'cover', `the cover page must be first in artifact.json "pages" (it is ${pageDefs.findIndex((p) => p.id === 'cover') + 1}. now).`);
    if (cb) {
      const st = cb.attrs['data-status'];
      if (!['in-progress', 'checked'].includes(st)) fail('c2', whereOf(cb), `the cover frame needs data-status="in-progress" or "checked" (is "${st ?? ''}").`);
      if (st === 'checked') {
        const d = cb.attrs['data-checked'];
        if (!isDate(d)) fail('c2', whereOf(cb), `a checked cover needs data-checked="YYYY-MM-DD" (is "${d ?? ''}").`);
        else if (d > today) fail('c2', whereOf(cb), `data-checked ${d} is in the future (today ${today}).`);
      }
    }
  }
  // profile (read from the cover section of the current version)
  const curBoards = cur.boards;
  const metaProfile = coverBoards.map((b) => b.attrs['data-profile']).find(Boolean);
  const profile = opts.profile || metaProfile;
  if (!profile || !PROFILES[profile]) {
    fail('profile', 'cover', `profile is ${profile ? `"${profile}"` : 'missing'}. Put data-profile="product|change|research" on the cover board root or pass --profile.`);
    return { ok: false, failures, skipped };
  }
  const required = studio ? PROFILES[profile].filter((id) => id !== 'history') : PROFILES[profile];
  const hasProduct = profile !== 'research';
  if (studio) {
    const need = onePage ? [] : STUDIO_PAGES[profile];
    if (!onePage && boards.length <= ONE_PAGE_MAX_FRAMES) fail('c1', 'artifact.json', `${boards.length} frames are split over ${pageDefs.length} pages. A canvas of ${ONE_PAGE_MAX_FRAMES} frames or fewer is one page: list one page in artifact.json and put every frame on it, cover first.`);
    for (const id of need) if (id !== 'cover' && !pageById(id)) fail('c1', id, `a ${profile} canvas needs the page "${id}". Add pages/${id}/page.json and list it in artifact.json.`);
    for (const p of pageDefs) {
      // pages are sections: the kind's pages are required, any other named section page may be added (a version is a tag, never a page)
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(p.id) || /^v\d+$/.test(p.id)) fail('c0', p.id, `page "${p.id}" is not a section page id. Use a lowercase section name such as ${STUDIO_ALL.join(', ')}, never a version like v2.`);
    }
  }

  // section checks run on the current version page only
  const active = curBoards.filter((b) => b.status !== 'superseded');
  const sectionBoards = (id) => curBoards.filter((b) => onPage(b, id));
  const allEls = (attr, list = curBoards) => list.flatMap((b) => els(b, attr).map((t) => ({ b, a: t.attrs, t })));

  // c1 sections, content, N/A
  for (const b of boards) {
    const s = hint(b);
    if (s !== undefined && !required.includes(s)) fail('c1', whereOf(b), `data-section "${s}" is unknown for profile ${profile}. It is an optional hint; use one of ${required.join('|')} or remove it.`);
  }
  const naSections = new Set();
  for (const id of required) {
    const sb = sectionBoards(id);
    if (!sb.length) { fail('c1', id, `section "${id}" has no frame or content on ${studio ? 'the canvas' : `the current version page "${cur.id}"`}. Add it (a frame, or a block inside one).`); continue; }
    const na = sb.filter((b) => b.status === 'na');
    if (na.length && na.length !== sb.length) fail('c1', id, 'some frames of this section are N/A and some are not. A section is N/A only when all its frames are.');
    if (na.length && na.length === sb.length) {
      naSections.add(id);
      if (!NA_ALLOWED.includes(id)) fail('c1', id, `section "${id}" is N/A but only ${NA_ALLOWED.join(', ')} may be. Fill it in.`);
      for (const b of sb) if (!(b.attrs['data-na'] || '').trim()) fail('c1', whereOf(b), 'N/A board has no data-na reason. Add data-na="one-line reason" and show it on the board.');
    } else {
      const n = sb.reduce((t, b) => t + b.text.length, 0);
      if (n < 80) fail('c1', id, `section has under 80 characters of visible text (${n}). Fill it in or remove an empty frame.`);
    }
  }
  for (const b of boards) if ('data-na' in b.attrs && b.status !== 'na') fail('c1', whereOf(b), 'data-na is only for boards with data-status="na".');

  // c2 dates and status
  for (const b of boards) {
    const a = b.attrs;
    const w = whereOf(b);
    const sts = studio ? STUDIO_STATUSES : STATUSES;
    if (!sts.includes(a['data-status'])) fail('c2', w, `data-status "${a['data-status'] ?? ''}" is invalid. Use ${sts.join(', ')}.`);
    const c = a['data-created'];
    const u = a['data-updated'];
    if (!isDate(c)) fail('c2', w, `data-created "${c ?? ''}" is not a real YYYY-MM-DD date.`);
    if (!isDate(u)) fail('c2', w, `data-updated "${u ?? ''}" is not a real YYYY-MM-DD date.`);
    if (isDate(c) && isDate(u)) {
      if (c > u) fail('c2', w, `data-created ${c} is after data-updated ${u}. Fix the dates.`);
      if (u > today) fail('c2', w, `data-updated ${u} is in the future (today ${today}).`);
    }
    if (isDate(u) && !b.text.includes(u) && !('data-screen' in a)) fail('c2', w, `the board does not show its data-updated date ${u} in its visible text. (App screens are exempt: they hold no commentary.)`);
  }

  // c3 duplicate ids
  for (const b of boards) {
    const seen = new Set();
    for (const t of b.tags) {
      const id = t.attrs.id;
      if (!id) continue;
      if (seen.has(id)) fail('c3', whereOf(b), `duplicate id "${id}" in one file (arrow marker ids must be unique per file).`);
      seen.add(id);
    }
    const nodeSeen = new Set();
    for (const t of els(b, 'data-node')) {
      const id = t.attrs['data-node'];
      if (!id) fail('c3', whereOf(b), 'data-node is empty.');
      else if (nodeSeen.has(id)) fail('c3', `${b.stem}:${id}`, `duplicate node id "${id}" on one board.`);
      nodeSeen.add(id);
    }
  }
  {
    const seen = new Set();
    for (const { b, a } of allEls('data-scenario')) {
      const id = a['data-scenario'];
      if (!id) fail('c7', whereOf(b), 'data-scenario is empty.');
      else if (seen.has(id)) fail('c3', id, `duplicate scenario id "${id}".`);
      seen.add(id);
    }
  }

  // c4 links and reachability
  const linkTargets = new Map(); // board path -> [{href, board|null, page|null}]
  for (const b of boards) {
    const list = [];
    for (const t of b.tags) {
      if (t.tag !== 'a' || !('href' in t.attrs)) continue;
      const href = t.attrs.href;
      const r = resolveHref(b.path, href);
      const item = { href, board: null, page: null };
      if (r.external) { list.push(item); continue; }
      if (studio) { // Studio links point at frame files; Design links are leftovers
        if (r.path !== undefined && /\.dc\.html$/.test(r.path)) fail('c4', whereOf(b), `link "${href}" is a Design canvas link (.dc.html). Point it at the frame file, e.g. ../../screens/frames/login.html in data-href.`);
        else if (r.path !== undefined) {
          if (!boardByPath.has(r.path)) fail('c4', whereOf(b), `dangling link "${href}": it resolves to ${r.path}, which is no frame of this canvas.`);
          else { item.board = boardByPath.get(r.path); item.page = item.board.page; }
        } else if (/^#(page|artboard)-/.test(r.hash)) fail('c4', whereOf(b), `link "${href}" is a Design canvas link (#page-/#artboard-). Link the frame file instead.`);
        list.push(item);
        continue;
      }
      if (r.path !== undefined) {
        if (!r.path.endsWith('.dc.html')) fail('c4', whereOf(b), `link "${href}" is not an artboard link. Use Other.dc.html, #page-<id> or #artboard-<name>.`);
        else if (!boardByPath.has(r.path)) fail('c4', whereOf(b), `dangling link "${href}": no listed artboard has that name. Fix the href or add the board to canvas.json.`);
        else { item.board = boardByPath.get(r.path); item.page = item.board.page; }
      } else if (/^#page-[A-Za-z0-9_-]+$/.test(r.hash)) {
        const id = r.hash.slice(6);
        if (!pageIds.has(id)) fail('c4', whereOf(b), `link "${href}" points to no page.`); else item.page = id;
      } else if (/^#artboard-[A-Za-z0-9_-]+$/.test(r.hash)) {
        const tb = boards.find((x) => slug(x.path) === r.hash.slice(10));
        if (!tb) fail('c4', whereOf(b), `link "${href}" points to no artboard.`); else { item.board = tb; item.page = tb.page; }
      } else fail('c4', whereOf(b), `link "${href}" is not allowed. Use Other.dc.html, #page-<id>, #artboard-<name> or an https link.`);
      list.push(item);
    }
    linkTargets.set(b.path, list);
  }
  const coverActive = coverBoards.filter((b) => b.status !== 'superseded');
  {
    // the cover links every other frame of the current version, and every older version
    const coverText = coverActive.map((b) => b.text).join(' ').toLowerCase();
    if (!coverActive.length) skipped.push('c13 skipped (no current cover board)');
    else {
      const coverLinks = coverActive.flatMap((b) => linkTargets.get(b.path) || []);
      const linked = new Set(coverLinks.filter((l) => l.board).map((l) => l.board.path));
      for (const b of curBoards) {
        if (coverBoards.includes(b)) continue;
        if (!linked.has(b.path)) fail('c13', whereOf(b), `the cover does not link this frame. Add <a href="${b.path}"> to the cover.`);
      }
      for (const id of required) {
        const sb = sectionBoards(id);
        if (id === 'cover' || !sb.length || !naSections.has(id)) continue;
        const reason = (sb[0].attrs['data-na'] || '').trim();
        if (reason && !coverText.includes(reason.toLowerCase())) fail('c13', id, `the cover does not show the N/A reason "${reason}".`);
      }
      for (const p of studio ? [] : pageDefs) {
        if (p === cur) continue;
        const ok = coverLinks.some((l) => l.page === p.id || (l.board && l.board.page === p.id));
        if (!ok) fail('c13', p.id, `the cover does not link the older version "${p.id}". Add <a href="#page-${p.id}"> or a link to one of its boards.`);
      }
    }
  }

  // c5 placeholders
  {
    const scan = (label, src, name) => {
      const hits = new Map();
      const note = (re, lab, s) => { const n = [...s.matchAll(re)].length; if (n) hits.set(lab, n); };
      note(/\[FILL\]/g, '[FILL]', src);
      note(/lorem ipsum/gi, 'lorem ipsum', src);
      note(/\b(?:TODO|TBD)\b/g, 'TODO/TBD', src.replace(/<(pre|code)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '));
      for (const [lab, n] of hits) fail('c5', name, `${n}x placeholder ${lab}. Replace it with real content.`);
    };
    for (const b of boards) scan('board', b.clean, whereOf(b));
    scan('canvas', canvasText, studio ? 'artifact.json/page.json' : 'canvas.json');
  }

  // c6 diagram and svg markup
  for (const b of boards) {
    const d = b.attrs['data-diagram'];
    if (d !== undefined && !DIAGRAMS.includes(d)) fail('c6', whereOf(b), `data-diagram "${d}" is invalid. Use ${DIAGRAMS.join(', ')}.`);
    for (const t of b.tags) {
      if (t.tag !== 'svg' || t.attrs['aria-hidden'] === 'true') continue;
      if (t.attrs.role !== 'img' || !(t.attrs['aria-label'] || '').trim()) fail('c6', whereOf(b), 'an <svg> needs role="img" and an aria-label (or aria-hidden="true" when decorative).');
    }
  }

  // flows and scenarios
  const flowsLive = !naSections.has('flows') && sectionBoards('flows').length > 0;
  const flowsBoards = active.filter((b) => onPage(b, 'flows'));
  const isFlowsBoard = (b) => b && b.page === cur.id && onPage(b, 'flows');
  const nodes = new Map(); // full id -> {edge, board}
  for (const b of flowsBoards) {
    if (!['flow', 'state'].includes(b.attrs['data-diagram'])) continue;
    for (const t of els(b, 'data-node')) if (t.attrs['data-node']) nodes.set(`${b.stem}:${t.attrs['data-node']}`, { edge: 'data-edge' in t.attrs, board: b });
  }
  const scenarioBoards = curBoards.filter((b) => 'data-scenario' in b.attrs);
  // a scenario step is a link <a href="Screen.dc.html" data-flow="Board:node"> to the screen that shows it
  const stepsOf = (b) => b.tags.filter((t) => t.tag === 'a' && 'data-flow' in t.attrs).map((t) => {
    const r = 'href' in t.attrs ? resolveHref(b.path, t.attrs.href) : {};
    return { ...t.attrs, board: r.path ? boardByPath.get(r.path) || null : null };
  });
  const isScreen = (b) => !!b && 'data-screen' in b.attrs;
  const screens = curBoards.filter(isScreen);

  // c20 screen frames: only the app UI, no commentary
  const NOTE_ATTRS = ['data-note', 'data-annotation', 'data-caption', 'data-scenario', 'data-diagram'];
  const NOTE_CLASS = /(^|[-_])(note|caption|callout|annotation|explain)/i;
  const sizedW = (t) => {
    const m = /^\s*([\d.]+)\s*(?:px)?\s*$/.exec(t.attrs.width ?? '') || /(?:^|;)\s*width\s*:\s*([\d.]+)px/i.exec(t.attrs.style || '');
    return m ? parseFloat(m[1]) : Infinity; // unknown or percent width counts as screen-sized
  };
  const bigImgs = (b) => b.tags.filter((t) => t.tag === 'img' && sizedW(t) > 320);
  for (const b of screens) {
    const w = whereOf(b);
    if (!(b.attrs['data-screen'] || '').trim()) fail('c20', w, 'data-screen is empty. Name the screen, e.g. data-screen="Login".');
    if (b.entry.is_interactive !== true) fail('c22', w, 'screen board needs "is_interactive": true in canvas.json so Play can click through it.');
    for (const t of b.tags) {
      const bad = ['figcaption', 'aside'].includes(t.tag) ? `<${t.tag}>` : NOTE_ATTRS.find((k) => k in t.attrs)
        || ((t.attrs.class || '').split(/\s+/).some((c) => NOTE_CLASS.test(c)) ? `class "${t.attrs.class}"` : '');
      if (bad) fail('c20', w, `commentary in an app screen (${bad}). A screen holds only the app UI; move the explanation to a scenario or flow diagram frame.`);
      if (t.tag === 'sc-if') fail('c21', w, 'a screen board uses <sc-if> to swap screens. Make each screen its own frame and link them with <a href>.');
    }
    if (/\bsetState\b/.test(b.raw)) fail('c21', w, 'a screen board calls setState to swap screens. Make each screen its own frame and link them with <a href>.');
    // icon-font glyphs show as squares wherever the font does not load (the canvas); icons must be inline SVG
    const pua = (b.raw.match(/[\uE000-\uF8FF]/g) || []).length + (b.raw.match(/content\s*:\s*(["'])[^"']*\\(?:e[0-9a-f]{3}|f[0-8][0-9a-f]{2})/gi) || []).length;
    if (pua) fail('c20', w, `${pua} icon-font glyph(s) (Private Use Area character or content:"\\eXXX") would show as squares on the canvas. Draw each icon as inline <svg> traced from the product's icon font or SVG files.`);
    if (bigImgs(b).length) fail('c20', w, 'a screenshot <img> (wider than 320px) stands in for the screen. Rebuild the screen as markup (real text, colours, spacing and icons from the live app) and keep the screenshot off the canvas as a test reference.');
  }
  // c21 one state per frame, on every board of the current version
  for (const b of curBoards) {
    const w = whereOf(b);
    const n = (a) => els(b, a).length;
    if (n('data-step') > 1) fail('c21', w, `${n('data-step')} data-step elements in one frame. One step per frame; give each step its own screen frame.`);
    if (n('data-state') > 1) fail('c21', w, `${n('data-state')} data-state elements in one frame. One state per frame; give each state its own screen frame.`);
    for (const t of b.tags) {
      if (t.attrs.role === 'tablist') fail('c21', w, 'role="tablist" hides states behind tabs. Give each tab its own frame linked by <a href>.');
      if (t.tag === 'details') fail('c21', w, '<details> hides content. Show it, or give it its own frame.');
      if ('hidden' in t.attrs) fail('c21', w, 'the hidden attribute hides a state inside a frame. Give that state its own frame.');
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(t.attrs.style || '')) fail('c21', w, 'inline display:none or visibility:hidden hides a state inside a frame. Give that state its own frame.');
      if (!isScreen(b) && (t.tag === 'button' || t.attrs.role === 'button')) {
        const label = textOf(closeOf(b.body, t).inner);
        if (/^(back|next|prev|previous|step\s*\d+)$/i.test(label)) fail('c21', w, `stepper button "${label}". No Back/Next steppers: link each step to its own frame with <a href>.`);
      }
    }
    if ((b.attrs['data-scenario'] !== undefined || b.attrs['data-diagram'] !== undefined) && bigImgs(b).length) fail('c20', w, 'a diagram frame holds a screen capture (<img> wider than 320px). Diagrams link to screens; use a thumbnail of 320px or less.');
    else if (!isScreen(b) && bigImgs(b).length && !b.tags.some((t) => 'data-case' in t.attrs || 'data-evidence' in t.attrs)) fail('c20', w, 'a screenshot (<img> wider than 320px) on a frame that is not an edge-case or evidence frame. Screenshots are only evidence: put it in a data-evidence cell of the edge-case table, or rebuild what it shows as markup.');
    if (b.attrs['data-scenario'] !== undefined && (b.tags.some((t) => t.tag === 'sc-if') || /\bsetState\b/.test(b.raw))) fail('c21', w, 'a scenario frame swaps steps with <sc-if>/setState. List the steps as <a href> links to screen frames.');
  }
  // c25 screen sizes, names, pairs, diagram widths, components (#2032). Screen frame title: `Journey / Screen / State / Device`.
  if (studio) {
    // With --base, c25 judges only frames added or changed since that ref (file or page.json entry), so a small fix on an old canvas does not fail for the whole backlog.
    const git = opts.gitRunner || ((args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
    let prefix = null;
    if (opts.base) { try { prefix = git(['-C', String(rootDir), 'rev-parse', '--show-prefix']).trim(); git(['-C', String(rootDir), 'rev-parse', '--verify', '--quiet', `${opts.base}^{commit}`]); } catch { prefix = null; } }
    const pageJson = new Map();
    const changed = (b) => {
      if (prefix === null) return true;
      try {
        if (!pageJson.has(b.pageId)) pageJson.set(b.pageId, JSON.parse(git(['-C', String(rootDir), 'show', `${opts.base}:${prefix}pages/${b.pageId}/page.json`])).frames || []);
        const oe = pageJson.get(b.pageId).find((f) => f.id === b.entry.id);
        const { is_interactive, ...cur } = b.entry; // is_interactive is added by the loader, not in page.json
        if (!oe || JSON.stringify(oe) !== JSON.stringify(cur)) return true;
        return git(['-C', String(rootDir), 'show', `${opts.base}:${prefix}${b.path}`]).trim() !== readFileSync(join(rootDir, ...b.path.split('/')), 'utf8').trim();
      } catch { return true; }
    };
    const chg = new Map(curBoards.map((b) => [b, changed(b)]));
    const declared = {}; // other devices: a design-page element data-device="Name" data-viewport="WxH" data-source="https://..."
    for (const b of curBoards) for (const t of b.tags) {
      const m = /^(\d+)x(\d+)$/i.exec((t.attrs['data-viewport'] || '').trim());
      if ('data-device' in t.attrs && m && /^https:\/\//.test(t.attrs['data-source'] || '')) declared[t.attrs['data-device'].trim()] = { w: +m[1], h: +m[2] };
    }
    const groups = new Map();
    for (const b of screens) {
      const w = whereOf(b);
      const mine = chg.get(b);
      const title = String(b.entry.title ?? '');
      const parts = title.split(' / ').map((x) => x.trim());
      if (parts.length !== 4 || parts.some((x) => !x)) mine && fail('c25', w, `screen frame title ${JSON.stringify(title)} is not in the form "Journey / Screen / State / Device", e.g. "Sign in / Login / Error / Phone".`);
      else if (/\d{3,4}\s*[x×]\s*\d{3,4}|\d\s*px\b/i.test(title)) mine && fail('c25', w, 'a screen frame title names pixels. The device name (Phone, Desktop) is enough; sizes live on the design page.');
      // a title that is not in slash form still gets its size and pair checked: device from the title word, else from the exact size
      const named = parts.length === 4 ? parts[3] : /\bphone\b/i.test(title) ? 'Phone' : /\bdesktop\b/i.test(title) ? 'Desktop' : Object.keys(PRESETS).find((k) => PRESETS[k].w === b.entry.w && PRESETS[k].h === b.entry.h);
      const dev = named || '';
      const want = dev in PRESETS ? PRESETS[dev] : declared[dev];
      if (!dev) mine && fail('c25', w, `a screen frame of ${b.entry.w}x${b.entry.h} is on no preset size and names no device. Use Phone ${PRESETS.Phone.w}x${PRESETS.Phone.h} or Desktop ${PRESETS.Desktop.w}x${PRESETS.Desktop.h}, or declare the device on the design page.`);
      else if (!want) mine && fail('c25', w, `device "${dev}" is not Phone or Desktop and the design page declares no such device. Declare it with data-device="${dev}" data-viewport="WxH" data-source="https://..." (its exact published viewport), or use Phone or Desktop.`);
      else if (b.entry.w !== want.w || b.entry.h !== want.h) mine && fail('c25', w, `a ${dev} screen frame is ${b.entry.w}x${b.entry.h}; it must be ${want.w}x${want.h} CSS px. Keep the frame at the viewport and let a long screen scroll inside it.`);
      const key = (parts.length === 4 ? parts.slice(0, 3).join(' / ') : `${b.attrs['data-screen']} / ${b.attrs['data-state'] || 'default'}`).toLowerCase();
      if (!groups.has(key)) groups.set(key, new Set());
      if (dev) groups.get(key).add(dev);
      if (mine) groups.get(key).dirty = true;
    }
    for (const [key, devs] of groups) if (devs.dirty) for (const need of ['Phone', 'Desktop']) if (!devs.has(need)) fail('c25', key, `this screen has no ${need} frame. Every screen exists as Desktop and as Phone: add "${key.replace(/ \/ [^/]*$/, '')} / ${need}".`);
    const widths = new Map();
    for (const b of curBoards.filter((x) => 'data-diagram' in x.attrs || 'data-scenario' in x.attrs)) {
      if (!widths.has(b.pageId)) widths.set(b.pageId, new Set());
      widths.get(b.pageId).add(b.entry.w);
      if (chg.get(b)) widths.get(b.pageId).dirty = true;
    }
    for (const [pid, ws] of widths) if (ws.dirty && ws.size > 1) fail('c25', `pages/${pid}`, `diagram frames of ${ws.size} different widths (${[...ws].join(', ')}). Use one width per page, free heights, on a grid with fixed gaps.`);
    if (screens.some((b) => chg.get(b)) && !pageById('components') && !curBoards.some((b) => 'data-components' in b.attrs)) fail('c25', 'canvas', 'the canvas has screens but no components page. Add a "components" page (or, on a one-page canvas, a frame with data-components on its root) with every shared piece once and each variant state labelled.');
  }

  // c22 play flow: every screen links on (or is a marked dead end), and is reachable
  for (const b of screens) {
    const w = whereOf(b);
    const links = (linkTargets.get(b.path) || []).filter((l) => l.board && l.board !== b && l.board.page === b.page);
    const end = b.attrs['data-end'];
    if (end !== undefined && !end.trim()) fail('c22', w, 'data-end needs a reason, e.g. data-end="error with no exit".');
    else if (!links.length && end === undefined) fail('c22', w, 'screen has no <a href="Other.dc.html"> to another board on this page. Put the link on a real button, or mark a dead end with data-end="reason".');
  }
  if (screens.length) {
    const first = coverActive.flatMap((b) => linkTargets.get(b.path) || []).find((l) => l.board && isScreen(l.board) && l.board.page === cur.id);
    const seen = new Set();
    const queue = [];
    const visit = (bd) => { if (bd && isScreen(bd) && bd.page === cur.id && !seen.has(bd.path)) { seen.add(bd.path); queue.push(bd); } };
    if (first) visit(first.board);
    else fail('c22', 'cover', 'the cover has no link to a screen frame. Link the first screen from the cover.');
    for (const b of curBoards) if ('data-scenario' in b.attrs) for (const l of linkTargets.get(b.path) || []) visit(l.board);
    while (queue.length) for (const l of linkTargets.get(queue.pop().path) || []) visit(l.board);
    for (const b of screens) if (!seen.has(b.path)) fail('c22', whereOf(b), 'screen is not reachable by clicking from the cover\'s first screen link or a scenario diagram. Link it from the screen before it.');
  }

  // c23 A2E diagram style
  for (const b of curBoards.filter((x) => x.attrs['data-diagram'] === 'flow' && x.status !== 'superseded')) {
    const w = whereOf(b);
    const n = (attr) => els(b, attr).length;
    if (n('data-lane') < 2) fail('c23', w, 'flow frame needs at least 2 swimlanes (data-lane="Actor or system"), one per actor or system.');
    if (els(b, 'data-node').filter((t) => /^\d+$/.test(t.attrs['data-n'] || '')).length < 2) fail('c23', w, 'flow frame needs numbered steps: data-n="1", data-n="2", ... on its data-node cards.');
    if (!els(b, 'data-node').some((t) => 'data-edge' in t.attrs)) fail('c23', w, 'flow frame has no failure branch. Mark the red diamond or box of what goes wrong with data-edge.');
    if (!n('data-legend')) fail('c23', w, 'flow frame has no colour legend (an element with data-legend).');
    if (!n('data-card')) fail('c23', w, 'flow frame has no note cards under the diagram (data-card="why|never-assumed|to-verify|...").');
  }
  if (hasProduct && screens.length) {
    const linked = new Set(coverActive.flatMap((b) => linkTargets.get(b.path) || []).map((l) => l.board && l.board.path));
    const missing = screens.filter((b) => !linked.has(b.path));
    if (missing.length) fail('c23', 'cover', `the "Start here" sitemap does not link every screen; missing: ${missing.map((b) => b.stem).join(', ')}. Give each screen a box that opens it.`);
    const cases = curBoards.flatMap((b) => els(b, 'data-case'));
    const ev = curBoards.reduce((k, b) => k + els(b, 'data-evidence').filter((t) => (t.attrs['data-evidence'] || 'x').trim()).length, 0);
    if (!cases.length) fail('c23', 'play', 'no edge-case table. Add a frame with one row per edge case (data-case="1"), its evidence cell (data-evidence) and the fix.');
    else if (ev < cases.length) fail('c23', 'play', `${cases.length} edge cases but ${ev} evidence cells. Each data-case row needs a data-evidence cell (real log lines, counts, file:line, or "not captured yet").`);
  }

  if (hasProduct) {
    // c7 scenarios
    const sb = scenarioBoards.filter((b) => b.status !== 'superseded');
    if (!sb.some((b) => b.attrs['data-kind'] === 'happy')) fail('c7', 'play', 'no happy scenario board. Add a frame in the play section with data-scenario and data-kind="happy" on its root.');
    if (!sb.some((b) => ['edge', 'error'].includes(b.attrs['data-kind']))) fail('c7', 'play', 'no edge or error scenario board. Add one with data-kind="edge" or "error".');
    for (const b of scenarioBoards) {
      const w = whereOf(b);
      const a = b.attrs;
      if (hint(b) !== undefined && hint(b) !== 'play') fail('c7', w, `scenario board's data-section hint is "${hint(b)}"; it must be data-section="play" or no hint.`);
      if (b.entry.is_interactive !== true) fail('c7', w, 'scenario board needs "is_interactive": true in canvas.json.');
      if (!['happy', 'edge', 'error'].includes(a['data-kind'])) fail('c7', w, `data-kind "${a['data-kind'] ?? ''}" is invalid. Use happy, edge or error.`);
      if (!/^As an? \S/.test((a['data-story'] || '').trim())) fail('c7', w, 'scenario has no data-story starting "As a ...".');
      const steps = stepsOf(b);
      if (steps.length < 2) fail('c7', w, `scenario has ${steps.length} step(s), needs at least 2. A step is <a href="Screen.dc.html" data-flow="Board:node">.`);
      steps.forEach((st, i) => {
        const where = `${w} step ${i + 1}`;
        const ref = st['data-flow'];
        if (!ref) return fail('c7', where, 'step has no data-flow="boardName:nodeId".');
        if (!nodes.has(ref)) fail('c7', where, `data-flow "${ref}" names no node on a flow or state board of the flows section (boardName:nodeId).`);
        if (!isScreen(st.board) || st.board.page !== cur.id) fail('c7', where, 'step does not link to a screen frame (data-screen) on this page. Add href="Screen.dc.html" to the screen that shows it.');
      });
      if (['edge', 'error'].includes(a['data-kind']) && !steps.some((st) => isScreen(st.board) && !['', 'default'].includes(st.board.attrs['data-state'] || '')))
        fail('c7', w, 'edge/error scenario links no screen that shows the edge or error. Link a screen frame with data-state="error" (or the edge name).');
    }

    // c8 coverage and edge markers
    const stepRefs = new Set();
    const edgeRefs = new Set();
    for (const b of scenarioBoards) for (const st of stepsOf(b)) {
      const ref = st['data-flow'];
      if (!ref) continue;
      stepRefs.add(ref);
      if (['edge', 'error'].includes(b.attrs['data-kind'])) edgeRefs.add(ref);
    }
    if (!nodes.size) fail('c8', 'flows', 'no data-node elements on a flow or state board of the flows section.');
    for (const [id, n] of nodes) {
      if (!stepRefs.has(id)) fail('c8', id, `node is not covered by any scenario step. Add a step with data-flow="${id}".`);
      if (n.edge && !edgeRefs.has(id)) fail('c8', id, 'edge node is not used by any edge or error scenario step.');
    }

    // c10 state board
    if (flowsLive) {
      const fb = flowsBoards;
      if (!fb.some((b) => b.attrs['data-diagram'] === 'flow')) fail('c10', 'flows', 'no flow board (data-diagram="flow") in the flows section.');
      if (!fb.some((b) => b.attrs['data-diagram'] === 'state') && !fb.some((b) => (b.attrs['data-no-states'] || '').trim())) fail('c10', 'flows', 'no state board (data-diagram="state") in the flows section. Add one, or data-no-states="reason" on a flows board root.');
    }

    // c19 edge/error scenarios link to their diagram
    for (const b of scenarioBoards) {
      if (!['edge', 'error'].includes(b.attrs['data-kind'])) continue;
      const named = new Set(stepsOf(b).map((s) => (s['data-flow'] || '').split(':')[0]).filter(Boolean));
      const ok = (linkTargets.get(b.path) || []).some((l) => l.board && isFlowsBoard(l.board) && named.has(l.board.stem));
      if (!ok) fail('c19', whereOf(b), 'edge/error scenario has no <a href> to the flows board that one of its steps names.');
    }

    // c9 architecture
    const archLive = !naSections.has('architecture') && sectionBoards('architecture').length > 0;
    if (archLive) {
      if (!active.some((b) => b.attrs['data-diagram'] === 'er')) fail('c9', 'architecture', 'no er board (data-diagram="er"). Add the schema.');
      if (!active.some((b) => b.attrs['data-diagram'] === 'sequence')) fail('c9', 'architecture', 'no sequence board (data-diagram="sequence"). Add the request flow.');
      const used = new Set();
      for (const b of scenarioBoards) for (const st of stepsOf(b)) if (st['data-endpoint']) used.add(st['data-endpoint'].trim());
      const rows = allEls('data-endpoint', active).filter((r) => !('data-flow' in r.a));
      for (const r of rows) {
        const ep = (r.a['data-endpoint'] || '').trim();
        if (!(r.a['data-called-when'] || '').trim()) fail('c9', ep || '(empty)', 'endpoint has no data-called-when (the user action or timer that calls it).');
        if (!used.has(ep)) fail('c9', ep || '(empty)', 'endpoint is not used by any scenario step. Add data-endpoint on a step, or remove the endpoint.');
      }
      if (!rows.length) fail('c9', 'architecture', 'no endpoint rows. Add an element with data-endpoint="METHOD /path" and data-called-when="...".');
    } else skipped.push('c9 skipped (architecture section is N/A or missing)');
  } else {
    for (const c of ['c7 play', 'c8 flows', 'c9 architecture', 'c10 flows', 'c19 edge scenarios']) skipped.push(`${c} skipped (profile research)`);
  }

  // c11 tokens and contrast
  {
    const designLive = !naSections.has('design') && sectionBoards('design').length > 0;
    if (profile === 'research') skipped.push('c11 design skipped (profile research)');
    else if (!designLive) skipped.push('c11 skipped (no current design section)');
    else {
      const rows = allEls('data-token', active);
      if (!rows.length) fail('c11', 'design', 'no token rows. Add elements with data-token="--name" data-value="#hex" data-on="--bg" data-use="text|ui" data-reason="...".');
      const map = new Map();
      for (const r of rows) {
        const n = r.a['data-token'];
        if (map.has(n)) fail('c3', n, `duplicate token "${n}".`);
        map.set(n, r.a);
      }
      const parse = (name, label, v) => {
        if (v && v.includes('[FILL]')) return null; // c5 already reports the placeholder
        const c = v === undefined ? null : parseColor(v);
        if (!c) fail('c11', name, `${label} "${v ?? ''}" is not a colour the gate can read. Use hex, rgb(a) or hsl(a).`);
        return c;
      };
      for (const r of rows) {
        const a = r.a;
        const name = a['data-token'];
        if (!(a['data-reason'] || '').trim()) fail('c11', name, 'token has no data-reason.');
        if (!['text', 'ui'].includes(a['data-use'])) { fail('c11', name, 'data-use must be text or ui.'); continue; }
        const onA = map.get(a['data-on']);
        if (!onA) { fail('c11', name, `data-on "${a['data-on'] ?? ''}" is not another token row.`); continue; }
        const need = a['data-use'] === 'text' ? 4.5 : 3;
        const modes = [['light', a['data-value'], onA['data-value'], { r: 255, g: 255, b: 255, a: 1 }]];
        const hasD = a['data-dark-value'] !== undefined;
        const onD = onA['data-dark-value'] !== undefined;
        if (hasD && onD) modes.push(['dark', a['data-dark-value'], onA['data-dark-value'], { r: 0, g: 0, b: 0, a: 1 }]);
        else if (hasD || onD) skipped.push(`c11 dark contrast of ${name} on ${a['data-on']} (only one of the two rows gives a dark value)`);
        for (const [mode, fv, bv, page] of modes) {
          const f = parse(name, `${mode} value`, fv);
          const g = parse(a['data-on'], `${mode} value`, bv);
          if (!f || !g) continue;
          const bg = over(g, page);
          const cr = ratio(over(f, bg), bg);
          if (cr < need) fail('c11', name, `${mode} contrast ${cr.toFixed(2)}:1 on ${a['data-on']} is below ${need}:1 for ${a['data-use']}. Change the colour or the pairing.`);
        }
      }
      // c24 palette source: a canvas about a product uses the product's own colours and type, read from its code
      const srcEl = allEls('data-palette-source', active).find((r) => (r.a['data-palette-source'] || '').trim());
      const src = srcEl ? srcEl.a['data-palette-source'].trim() : '';
      const own = /^own\s*:/i.test(src);
      if (!src) fail('c24', 'design', 'the design page does not say where its palette and type come from. Add data-palette-source="<file in the product code, e.g. its theme or tokens file>" and show it as text; only a canvas about no product writes "own: <reason>".');
      else if (own && !src.replace(/^own\s*:/i, '').trim()) fail('c24', whereOf(srcEl.b), 'data-palette-source "own:" needs the reason this canvas is about no product.');
      else if (!srcEl.b.text.includes(src)) fail('c24', whereOf(srcEl.b), `the palette source "${src}" is not shown as text on its frame.`);
      if (src && !own) {
        const key = (c) => [c.r, c.g, c.b].map(Math.round).join(',');
        const pal = new Set([...map.values()].flatMap((a) => [a['data-value'], a['data-dark-value']]).filter(Boolean).map(parseColor).filter(Boolean).map(key));
        for (const b of active.filter((x) => !isScreen(x))) {
          const off = new Set();
          for (const m of b.raw.matchAll(/#[0-9a-f]{3,8}(?![\w-])|\b(?:rgba?|hsla?)\([^)]*\)/gi)) {
            const c = parseColor(m[0]);
            if (c && c.a > 0 && !pal.has(key(c))) off.add(m[0].toLowerCase());
          }
          if (off.size) fail('c24', whereOf(b), `${off.size} colour(s) are not in the product palette from ${src}: ${[...off].slice(0, 8).join(', ')}. Use the product's token values (alpha variants are fine), or add the token row with where the code defines it.`);
        }
      }
    }
  }

  // c12 versions: the newest is current, every older one is superseded
  for (const b of studio ? [] : boards.filter((x) => x.status === 'superseded')) {
    const w = whereOf(b);
    const to = b.attrs['data-superseded-by'];
    const target = to ? pageById(to) : null;
    if (!to) fail('c12', w, 'superseded board has no data-superseded-by="<page id>".');
    else if (!target) fail('c12', w, `data-superseded-by "${to}" is not a page id.`);
    else if (target.ver <= pageById(b.page).ver) fail('c12', w, `data-superseded-by "${to}" must be a higher version than "${b.page}".`);
    if (!/\bSuperseded\b/.test(b.text)) fail('c12', w, 'the board does not show the word "Superseded".');
    if (target && !(linkTargets.get(b.path) || []).some((l) => l.board && l.board.page === to)) fail('c12', w, `no <a href> to a board on page "${to}".`);
  }
  for (const p of studio ? [] : pageDefs) {
    if (p === cur) { if (p.status === 'superseded') fail('c12', p.id, `the newest version "${p.id}" must not be superseded. Add a newer version page or un-supersede it.`); continue; }
    if (p.status !== 'superseded') fail('c12', p.id, `version "${p.id}" is older than "${cur.id}" and must be superseded (every board data-status="superseded").`);
  }

  // c14 decisions
  {
    const decPage = required.some((id) => ['decisions', 'decision'].includes(id));
    if (!decPage) skipped.push('c14 skipped (no decisions section)');
    else {
      const recs = allEls('data-decision').map((r) => ({
        ...r,
        id: r.a['data-decision'],
        options: scanTags(closeOf(r.b.body, r.t).inner).filter((x) => 'data-option' in x.attrs).map((x) => x.attrs),
      }));
      if (!recs.length) fail('c14', 'decisions', 'no decision records. Add an element with data-decision="id" and one data-option element per option.');
      const ids = new Set(recs.map((d) => d.id));
      const seen = new Set();
      for (const d of recs) {
        if (!d.id) { fail('c14', whereOf(d.b), 'data-decision is empty.'); continue; }
        if (seen.has(d.id)) fail('c3', d.id, `duplicate decision id "${d.id}".`);
        seen.add(d.id);
        const st = d.a['data-status'];
        if (st !== undefined && !['accepted', 'superseded', 'proposed'].includes(st)) fail('c14', d.id, `data-status "${st}" is invalid. Use accepted, superseded or proposed.`);
        if (d.options.length < 2) fail('c14', d.id, `has ${d.options.length} option(s), needs at least 2 (elements with data-option).`);
        const chosen = d.options.filter((o) => 'data-chosen' in o);
        const open = st === 'proposed' && chosen.length === 0; // an open decision: options laid out, none chosen yet
        if (!open && chosen.length !== 1) fail('c14', d.id, `${chosen.length} options are marked data-chosen, exactly 1 is required (or 0 with data-status="proposed" while it is still open).`);
        if (!open) d.options.forEach((o, i) => { if (!('data-chosen' in o) && !(o['data-why-not'] || '').trim()) fail('c14', d.id, `rejected option ${i + 1} has no data-why-not.`); });
        if (st === 'superseded' && !(ids.has(d.a['data-superseded-by']) && d.a['data-superseded-by'] !== d.id)) fail('c14', d.id, 'superseded decision needs data-superseded-by naming another existing decision id.');
      }
    }
  }

  // c17 history (Studio: git is the history)
  if (!studio) {
    const rows = allEls('data-change', boards);
    if (!rows.length) fail('c17', 'history', 'no change rows. Add an element with data-change data-date="YYYY-MM-DD" data-page="<page id>".');
    let newest = '';
    for (const r of rows) {
      const d = r.a['data-date'];
      if (!isDate(d)) fail('c17', whereOf(r.b), `change row date "${d ?? ''}" is not a real YYYY-MM-DD date.`);
      else if (d > newest) newest = d;
      if (r.b.page === cur.id && !pageIds.has(r.a['data-page'])) fail('c17', whereOf(r.b), `change row page "${r.a['data-page'] ?? ''}" is not a page id.`);
    }
    const upd = boards.map((b) => b.attrs['data-updated']).filter(isDate).sort().pop();
    if (rows.length && upd && newest && newest < upd) fail('c17', 'history', `newest change ${newest} is older than the newest board update ${upd}. Log the change.`);
  }

  // c18 research sources
  if (profile === 'research') {
    const src = allEls('data-source').filter((r) => r.t.tag === 'a');
    if (!src.length) fail('c18', 'sources', 'no source links. Add <a data-source href="https://..." data-fetched="YYYY-MM-DD">.');
    for (const r of src) {
      if (!/^https:\/\/\S+$/.test(r.a.href || '')) fail('c18', r.a.href || '(no href)', 'source href must be an https link.');
      if (!isDate(r.a['data-fetched'])) fail('c18', r.a.href || '(no href)', 'source has no real data-fetched="YYYY-MM-DD".');
    }
  }

  // c15 previous ref (Studio: --base, nothing may vanish)
  const baseRef = studio ? opts.base : opts.previousRef;
  if (studio && opts.previousRef) fail('c15', '--previous-ref', 'this is a Studio canvas (artifact.json): use --base <previous tag>, --previous-ref is for Design canvases and would be ignored.');
  if (!studio && opts.base) fail('c15', '--base', 'this is a Design canvas (project/canvas.json): use --previous-ref <git ref>, --base is for Studio canvases and would be ignored.');
  if (!baseRef) skipped.push(studio ? 'c15 skipped (no --base <git ref>: removed pages and frames are not checked)' : 'c15 skipped (no --previous-ref)');
  else {
    const git = opts.gitRunner || ((args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
    const ref = String(baseRef);
    let prefix = null;
    try {
      if (ref.startsWith('-')) throw new Error('ref may not start with -');
      prefix = git(['-C', String(rootDir), 'rev-parse', '--show-prefix']).trim();
      git(['-C', String(rootDir), 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    } catch (e) {
      fail('c15', ref, `cannot compare: ${prefix === null ? 'the folder is not inside a git repository' : `"${ref}" is not a known commit`}.`);
    }
    if (prefix !== null && !failures.some((f) => f.check === 'c15')) {
      let old = null;
      const manifest = studio ? 'artifact.json' : 'project/canvas.json';
      try { old = git(['-C', String(rootDir), 'show', `${ref}:${prefix}${manifest}`]); } catch { /* absent at that ref */ }
      if (old === null) skipped.push(`c15 skipped (no ${manifest} at ${ref})`);
      else if (studio) {
        try {
          for (const pid of JSON.parse(old).pages || []) {
            if (!pageIds.has(pid) && pageIds.size === 1) { // collapsed onto one page: the old page's frames must be on it
              let op = null;
              try { op = JSON.parse(git(['-C', String(rootDir), 'show', `${ref}:${prefix}pages/${pid}/page.json`])); } catch { /* absent */ }
              const only = frameIds.get([...pageIds][0]);
              for (const fr of (op && op.frames) || []) if (!only?.has(fr.id)) fail('c15', `${pid}/${fr.id}`, `frame "${fr.id}" existed at ${ref} and is gone. Frames stay; move them onto the one page.`);
              continue;
            }
            if (!pageIds.has(pid)) { fail('c15', pid, `page "${pid}" existed at ${ref} and is gone. Pages stay; edit their frames instead.`); continue; }
            let op = null;
            try { op = JSON.parse(git(['-C', String(rootDir), 'show', `${ref}:${prefix}pages/${pid}/page.json`])); } catch { /* page.json absent at that ref */ }
            for (const fr of (op && op.frames) || []) if (!frameIds.get(pid)?.has(fr.id)) fail('c15', `${pid}/${fr.id}`, `frame "${fr.id}" existed at ${ref} and is gone. Frames stay; edit them in place.`);
          }
        } catch { fail('c15', ref, 'the artifact.json at that ref is not valid JSON.'); }
      }
      else {
        try {
          const oc = JSON.parse(old);
          for (const p of oc.pages || []) if (!pageIds.has(p.id)) fail('c15', p.id, `page "${p.id}" existed at ${ref} and is gone. History is append-only: mark it superseded instead.`);
          for (const k of Object.keys(oc.boards || {})) if (!listed.has(k)) fail('c15', k, `board "${k}" existed at ${ref} and is gone. History is append-only: archive it instead.`);
        } catch { fail('c15', ref, 'the canvas.json at that ref is not valid JSON.'); }
      }
    }
  }

  // c16 issue link
  if (!opts.issue && !opts.url) skipped.push('c16 skipped (no --issue/--url)');
  else if (!opts.issue || !opts.url) fail('c16', 'args', `give both --issue owner/repo#N and --url ${studio ? 'https://<host>/local/a/<id>/c/<sha>' : 'https://claude.ai/artifact/<id>'}.`);
  else if (studio && !studioUrlOk(opts.url, M.artifactId)) fail('c16', opts.url, `a Studio canvas links https://<host>/local/a/${M.artifactId}/c/<sha> (the tagged commit), never a claude.ai link or another artifact.`);
  else if (studio && !studioShaOk(rootDir, opts.url, opts.gitRunner)) fail('c16', opts.url, 'the commit in this Studio link is not in the canvas repo. Commit first, then take the link with get_link for that commit.');
  else if (!studio && !/^https:\/\/claude\.ai\/artifact\/[A-Za-z0-9]+/.test(opts.url)) fail('c16', opts.url, 'url must match https://claude.ai/artifact/<id>.');
  else {
    const m = /^([^/\s]+\/[^#\s]+)#(\d+)$/.exec(opts.issue);
    if (!m) fail('c16', opts.issue, 'issue must look like owner/repo#N.');
    else {
      const runner = opts.ghRunner || ((args) => execFileSync('gh', args, { encoding: 'utf8', windowsHide: true }));
      try {
        const data = JSON.parse(runner(['issue', 'view', m[2], '-R', m[1], '--json', 'body,comments']));
        const texts = [data.body || '', ...(data.comments || []).map((c) => c.body || '')];
        if (!texts.some((t) => t.includes(opts.url))) fail('c16', opts.issue, `the artifact url is not in the issue body or any comment. Add ${opts.url} to the issue.`);
      } catch (e) {
        fail('c16', opts.issue, `could not read issue: ${String(e.message).split('\n')[0]}`);
      }
    }
  }

  return { ok: failures.length === 0, failures, skipped };
}

// ---------- CLI ----------
function main(argv) {
  const opts = {};
  let dir;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => argv[++i];
    if (a === '--json') json = true;
    else if (a === '--profile') opts.profile = val();
    else if (a === '--previous-ref') opts.previousRef = val();
    else if (a === '--base') opts.base = val();
    else if (a === '--issue') opts.issue = val();
    else if (a === '--url') opts.url = val();
    else if (a === '--today') opts.today = val();
    else if (!dir) dir = a;
    else { console.error(`unexpected argument ${a}`); return 2; }
  }
  if (!dir) { console.error('usage: studio-check.mjs <canvas root dir> [--profile p] [--previous-ref <git ref> | --base <git ref>] [--issue owner/repo#N --url <claude.ai artifact | Studio /local/a/<id>/c/<sha> link>] [--today YYYY-MM-DD] [--json]'); return 2; }
  const res = check(dir, opts);
  if (json) console.log(JSON.stringify(res, null, 2));
  else {
    if (res.ok) console.log('blueprint gate: all checks that ran passed');
    else {
      console.log(`blueprint gate: ${res.failures.length} failure(s)`);
      res.failures.forEach((f, i) => console.log(`${i + 1}. [${f.check}] ${f.where}: ${f.message}`));
    }
    if (res.skipped.length) console.log(`not checked (never counted as passes):\n${res.skipped.map((s) => `  - ${s}`).join('\n')}`);
  }
  return res.ok ? 0 : 1;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)));
