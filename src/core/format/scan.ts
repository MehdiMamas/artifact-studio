// Source-only checks on one frame file: V012, V013, V014, V016, V017, V022.
// HTML and SVG are parsed with parse5 (WHATWG parser), so the scan sees the same tree and decoded attributes a browser does.
import { readFileSync, realpathSync, type Stats, statSync } from "node:fs";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { parse } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";

const DATA_MAX = 32 * 1024;
const ASSET_MAX = 10 * 1024 * 1024;
const ASSETS_PER_FRAME = 200;

export interface Hit {
  code: string;
  /** Absolute path when the hit is in a shared file (linked CSS), not the frame itself. */
  file?: string;
  line?: number;
  message: string;
  /** A <script> or event handler: allowed in a frame that opted in to scripts. */
  script?: true;
}

interface Ref {
  url: string;
  idx: number;
  link: boolean;
}

/** Real paths of artifact roots; validate() clears it at the start of each run. */
export const realRoots = new Map<string, string>();

/** True when the real path of p (links resolved) is inside the real artifact root. */
export function realInside(root: string, p: string): boolean {
  // validate() and scanFrame() both ask about every frame file; during one validate() run (synchronous) the answer is kept, never across runs.
  const known = realMemo.map;
  if (!known) return realInsideUncached(root, p);
  const key = `${root}\0${p}`;
  let ok = known.get(key);
  if (ok === undefined) known.set(key, (ok = realInsideUncached(root, p)));
  return ok;
}
export const realMemo: { map?: Map<string, boolean>; stats?: Map<string, Stats | undefined> } = {};

/** stat of a path, or undefined when it is missing; kept for the length of one validate() run, like realInside. */
export function statOf(p: string): Stats | undefined {
  const known = realMemo.stats;
  if (known?.has(p)) return known.get(p);
  let st: Stats | undefined;
  try {
    st = statSync(p);
  } catch {
    st = undefined; // ENOENT, ENOTDIR (src "file.html/x"), ENAMETOOLONG, EACCES: all mean the file cannot be used
  }
  known?.set(p, st);
  return st;
}

function realInsideUncached(root: string, p: string): boolean {
  try {
    // .native is one system call; the JS version lstats every path part, which made 1,000 frames take 3 s on Windows.
    let rr = realRoots.get(root);
    if (rr === undefined) realRoots.set(root, (rr = realpathSync.native(root)));
    const r = relative(rr, realpathSync.native(p));
    return r !== ".." && !r.startsWith(`..${sep}`) && !/^[a-z]:/i.test(r);
  } catch {
    return false;
  }
}

// Line starts are indexed once per text, so many hits in a big frame stay linear.
let lineText: string | undefined;
let lineStarts: number[] = [];
const lineOf = (text: string, idx: number) => {
  if (text !== lineText) {
    lineText = text;
    lineStarts = [0];
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  }
  let lo = 0, hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid]! <= idx) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
};

/**
 * V022: a font-family (or `font` shorthand) value with a typographic quote; Chromium keeps it in the family name, so the font never matches and a fallback shows.
 * `css` is CSS only (a <style> body, a style="" value, a .css file); `base` is the line its first character is on. The value ends at ";" or "}" and may span lines.
 */
export const curlyFonts = (css: string, base = 1): Hit[] => {
  const out: Hit[] = [];
  for (const m of css.matchAll(/(?<![\w-])(font-family|font)\s*:([^;{}]*)/gi)) {
    if (!/[‘’“”″′«»]/.test(m[2]!)) continue;
    const was = m[2]!.replace(/\s+/g, " ").trim();
    const fixed = was.replace(/[‘’′]/g, "'").replace(/[“”″«»]/g, '"');
    const before = css.slice(0, m.index);
    out.push({ code: "V022", line: base + (before.match(/\n/g)?.length ?? 0), message: `${m[1]!.toLowerCase()} "${was}" uses a typographic quote, so the font name never matches; write "${fixed}" with straight quotes.` });
  }
  return out;
};

const cssRefs = (text: string): Ref[] => {
  const out: Ref[] = [];
  // Each url( ends at the next ")"; that position is reused while still ahead, so many unclosed url( stay linear.
  let close = -1;
  for (const m of text.matchAll(/url\(/gi)) {
    const from = m.index + 4;
    if (close < from && (close = text.indexOf(")", from)) === -1) break;
    let v = text.slice(from, close).trim();
    if (/^(["']).*\1$/s.test(v)) v = v.slice(1, -1);
    out.push({ url: v, idx: m.index, link: false });
  }
  // Bounded value length keeps many unclosed quotes from going quadratic.
  for (const m of text.matchAll(/@import\s+(["'])([^"'\n]{0,2048})\1/gi)) out.push({ url: m[2]!, idx: m.index, link: false });
  return out;
};

type PNode = DefaultTreeAdapterMap["node"];
const URL_ATTRS = new Set(["href", "src", "poster", "action", "formaction", "data", "xlink:href"]);

function htmlScan(text: string, hits: Hit[]): Ref[] {
  const refs: Ref[] = [];
  const bad = (idx: number, what: string, script?: true) =>
    hits.push({ code: "V012", line: lineOf(text, idx), message: `${what} is not allowed in a frame; remove it${script ? ', or set "scripts": true on the frame' : ""}.`, ...(script ? { script } : {}) });
  // Iterative walk (no recursion limit on deep nesting) over the whole tree, <template> content included.
  const stack: PNode[] = [parse(text, { sourceCodeLocationInfo: true })];
  while (stack.length) {
    const n = stack.pop()!;
    if ("content" in n) stack.push(n.content);
    if ("childNodes" in n) for (let i = n.childNodes.length - 1; i >= 0; i--) stack.push(n.childNodes[i]!);
    if (!("tagName" in n)) continue;
    const idx = n.sourceCodeLocation?.startOffset ?? 0;
    // Local name: SVG/MathML elements may carry a prefix, e.g. <x:script>.
    const tag = n.tagName.slice(n.tagName.lastIndexOf(":") + 1).toLowerCase();
    if (tag === "script") bad(idx, `<${tag}>`, true);
    else if (tag === "iframe" || tag === "object" || tag === "embed") bad(idx, `<${tag}>`);
    const attrs = n.attrs.map((a) => ({ name: (a.prefix ? `${a.prefix}:${a.name}` : a.name).toLowerCase(), value: a.value }));
    for (const a of attrs) {
      if (a.name.startsWith("on")) bad(idx, `Event handler attribute ${a.name}`, true);
      if (URL_ATTRS.has(a.name)) refs.push({ url: a.value, idx, link: tag === "a" && a.name === "href" });
      if (a.name === "srcset")
        for (const c of a.value.split(",")) refs.push({ url: c.trim().split(/\s+/)[0] ?? "", idx, link: false });
    }
    // V022 looks at CSS only: <style> bodies, style="" values, and the SVG presentation attributes.
    if (tag === "style") for (const c of n.childNodes) if ("value" in c) hits.push(...curlyFonts(c.value, lineOf(text, c.sourceCodeLocation?.startOffset ?? idx)));
    for (const a of attrs) {
      const at = n.sourceCodeLocation?.attrs?.[a.name]?.startOffset ?? idx;
      if (a.name === "style") hits.push(...curlyFonts(a.value, lineOf(text, at)));
      else if (a.name === "font-family" || a.name === "font") hits.push(...curlyFonts(`${a.name}:${a.value}`, lineOf(text, at)));
    }
    if (tag === "meta" && attrs.some((a) => a.name === "http-equiv" && a.value.trim().toLowerCase() === "refresh"))
      bad(idx, "<meta http-equiv=refresh>");
  }
  return refs;
}

// Markdown: inline links/images, reference definitions, autolinks. Raw HTML is not scanned: the renderer uses markdown-it with html:false, so it never runs.
function mdScan(text: string): Ref[] {
  // Link labels are bounded (CommonMark caps them at 999 chars), so many unclosed "[" stay linear.
  const inline = [...text.matchAll(/(!?)\[[^\]]{0,999}\]\(\s*<?([^)\s>]*)/g)].map((m) => ({ url: m[2]!, idx: m.index, link: m[1] === "" }));
  const defs = [...text.matchAll(/^ {0,3}\[[^\]\n]{1,999}\]:[ \t]*<?([^\s>]*)/gm)].map((m) => ({ url: m[1]!, idx: m.index, link: false }));
  const autos = [...text.matchAll(/<([a-z][a-z0-9+.-]*:[^\s<>]*)>/gi)].map((m) => ({ url: m[1]!, idx: m.index, link: false }));
  return [...inline, ...defs, ...autos];
}

interface Parsed {
  mtimeMs: number;
  size: number;
  gen: number;
  early?: Hit[]; // a verdict that needs no reference check (V012)
  hits: Hit[];
  refs: (Ref & { line: number })[];
}
/** Parse results per frame file, keyed by path + mtimeMs + size, so an unchanged frame is never parsed again. validate() calls endScanRun() after each run to drop files it no longer saw. */
const parsedCache = new Map<string, Parsed>();
let scanGen = 0;
export const scanCacheStats = { parses: 0, size: () => parsedCache.size };
export function endScanRun(top: string): void {
  // only entries under the validated folder: a compare checkout's run must not evict the working tree's entries
  for (const [k, v] of parsedCache) if (v.gen !== scanGen && k.startsWith(top + sep)) parsedCache.delete(k);
  scanGen++;
}

// shortcut: never trimmed (one small entry per CSS file seen, compare checkouts included); add a gen sweep like parsedCache if checkouts pile up.
const cssCache = new Map<string, { mtimeMs: number; size: number; refs: Ref[]; fonts: Hit[] }>();

function parseFrame(file: string): Parsed {
  const st = statOf(file) ?? statSync(file);
  const hit = parsedCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return (hit.gen = scanGen), hit;
  scanCacheStats.parses++;
  const out: Parsed = { mtimeMs: st.mtimeMs, size: st.size, gen: scanGen, hits: [], refs: [] };
  parsedCache.set(file, out); // filled below; a read error leaves it empty, so drop it
  try {
    fill(file, out);
  } catch (e) {
    parsedCache.delete(file);
    throw e;
  }
  return out;
}

function fill(file: string, out: Parsed): void {
  const buf = readFileSync(file);
  const ext = extname(file).toLowerCase();
  if ([".html", ".svg", ".md"].includes(ext) && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff) || buf.includes(0))) {
    out.early = [{ code: "V012", message: "Frame must be UTF-8 text; UTF-16 or binary content hides code from the scan." }];
    return;
  }
  const text = buf.toString("utf8");
  if (ext === ".svg" && /<!(doctype|entity)/i.test(text)) {
    out.early = [{ code: "V012", line: lineOf(text, text.search(/<!(doctype|entity)/i)), message: "DOCTYPE/ENTITY is not allowed in an SVG frame; remove it." }];
    return;
  }
  let refs: Ref[] = [];
  if (ext === ".html" || ext === ".svg") {
    refs = [...htmlScan(text, out.hits), ...cssRefs(text)];
  }
  else if (ext === ".md") {
    refs = mdScan(text);
    out.hits.push(...curlyFonts(text)); // as before: the whole text, since Markdown has no CSS context
  }
  else if (ext === ".puml") {
    for (const m of text.matchAll(/^\s*!include\w*/gim))
      out.hits.push({ code: "V013", line: lineOf(text, m.index), message: "!include is not allowed in PlantUML; put the diagram in one file." });
  }
  out.refs = refs.map((r) => ({ ...r, line: lineOf(text, r.idx) }));
}

export function scanFrame(opts: {
  root: string; // artifact root
  file: string; // absolute frame file
  frameFiles: Set<string>; // absolute paths of every frame of the artifact (links may cross pages)
  scripts?: boolean; // the frame opted in: <script> and event handlers are fine
}): Hit[] {
  const { root, file, frameFiles } = opts;
  if (!realInside(root, file)) return [{ code: "V014", message: "Frame file resolves outside the artifact root through a link; keep it inside." }];
  const parsed = parseFrame(file);
  if (parsed.early) return parsed.early;
  const hits: Hit[] = parsed.hits.filter((h) => !(opts.scripts && h.script));

  const assets = new Set<string>();
  const seenCss = new Set<string>();
  const inside = (p: string) => {
    const r = relative(root, p);
    return r !== ".." && !r.startsWith(`..${sep}`) && !/^[a-z]:/i.test(r);
  };

  const handle = (r: Ref, from: string, src: string, nested: boolean, ln?: number) => {
    // As the WHATWG URL parser does: drop leading C0 controls/spaces and tab/newline/CR anywhere, so "java\tscript:" is seen.
    const u = r.url.replace(/^[\u0000- ]+/, "").replace(/[\t\n\r]/g, "").trim();
    const line = nested ? undefined : ln;
    const where = nested ? ` (in ${relative(root, from).split(sep).join("/")})` : "";
    const hit = (code: string, message: string) => hits.push({ code, line, message: message + where });
    if (u === "" || u.startsWith("#")) return;
    if (/^javascript:/i.test(u)) return hit("V012", "javascript: URL is not allowed; remove it.");
    if (/^data:/i.test(u)) {
      if (u.length > DATA_MAX) hit("V013", "data: URI is over 32 kB; move it to a file under shared/.");
      return;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(u) || /^[/\\]/.test(u))
      return hit("V013", `URL "${u.slice(0, 60)}" is external or absolute; use a relative path to a file in the artifact.`);
    let rel = u.replace(/[?#].*$/, "");
    try {
      rel = decodeURIComponent(rel);
    } catch {
      /* keep raw */
    }
    const target = resolve(dirname(from), rel);
    if (!inside(target)) return hit("V014", `Path "${u}" resolves outside the artifact root; keep files inside it.`);
    const st = statOf(target);
    if (!st || st.isDirectory())
      return hit("V016", `"${u}" points to a file that does not exist; add the file or fix the path.`);
    if (!realInside(root, target)) return hit("V014", `Path "${u}" resolves outside the artifact root through a link; keep files inside it.`);
    if (r.link) {
      if (!frameFiles.has(target)) hit("V016", `Link "${u}" is not a frame of this artifact; add a frame for it or fix the link.`);
      return;
    }
    if (assets.has(target)) return;
    assets.add(target);
    if (st.size > ASSET_MAX) return hit("V017", `Asset "${u}" is over 10 MB; shrink it.`);
    if (extname(target).toLowerCase() === ".css" && !seenCss.has(target)) {
      seenCss.add(target);
      // Shared CSS is used by most frames: read and scan it once per version, not once per frame.
      let c = cssCache.get(target);
      if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size) cssCache.set(target, (c = ((t) => ({ mtimeMs: st.mtimeMs, size: st.size, refs: cssRefs(t), fonts: curlyFonts(t) }))(readFileSync(target, "utf8"))));
      for (const ref of c.refs) handle(ref, target, "", true);
      for (const h of c.fonts) hits.push({ ...h, file: target });
    }
  };

  for (const r of parsed.refs) handle(r, file, "", false, r.line);
  if (assets.size > ASSETS_PER_FRAME) hits.push({ code: "V017", message: `Frame uses ${assets.size} assets; the limit is ${ASSETS_PER_FRAME}.` });
  return hits;
}
