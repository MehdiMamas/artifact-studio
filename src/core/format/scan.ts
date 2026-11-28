// Source-only checks on one frame file: V012, V013, V014, V016, V017.
// shortcut: linear hand tokenizer, not an HTML parser; upgrade to parse5 if a real frame fools it.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, relative, resolve, sep } from "node:path";

const DATA_MAX = 32 * 1024;
const ASSET_MAX = 10 * 1024 * 1024;
const ASSETS_PER_FRAME = 200;

export interface Hit {
  code: string;
  line?: number;
  message: string;
}

interface Ref {
  url: string;
  idx: number;
  link: boolean;
}

const NAME = /[a-zA-Z][\w:-]*/y;

// Linear tag tokenizer following the HTML spec's attribute states: a quote opens a value only in
// "before attribute value" (right after a name's "="); elsewhere quotes and "=" are plain text. An unterminated
// tag or quoted value ends the scan, as a browser would swallow the rest of the file into it.
const St = { TagName: 0, BeforeName: 1, Name: 2, AfterName: 3, BeforeValue: 4, Unquoted: 5 } as const;
const WS = /[\t\n\f\r ]/;
function* tags(text: string): Generator<{ name: string; attrs: string; index: number }> {
  let i = 0;
  while ((i = text.indexOf("<", i)) !== -1) {
    NAME.lastIndex = i + 1;
    const m = NAME.exec(text);
    if (!m) {
      i++;
      continue;
    }
    const start = i + 1 + m[0].length;
    let j = start;
    let st: number = St.TagName;
    while (j < text.length && text[j] !== ">") {
      const c = text[j]!;
      const ws = WS.test(c);
      switch (st) {
        case St.TagName: // rest of the tag name, e.g. the ="x of <p="x>
          if (ws || c === "/") st = St.BeforeName;
          break;
        case St.BeforeName: // "=" here starts a name, it is not an assignment
          if (!ws && c !== "/") st = St.Name;
          break;
        case St.Name:
          if (ws) st = St.AfterName;
          else if (c === "/") st = St.BeforeName;
          else if (c === "=") st = St.BeforeValue;
          break;
        case St.AfterName:
          if (c === "/") st = St.BeforeName;
          else if (c === "=") st = St.BeforeValue;
          else if (!ws) st = St.Name;
          break;
        case St.BeforeValue:
          if (c === '"' || c === "'") {
            j = text.indexOf(c, j + 1);
            if (j === -1) return;
            st = St.BeforeName; // after a quoted value anything but ws, "/" or ">" starts a new name
          } else if (!ws) st = St.Unquoted;
          break;
        case St.Unquoted: // quotes and "=" are plain text here
          if (ws) st = St.BeforeName;
          break;
      }
      j++;
    }
    if (j >= text.length) return;
    yield { name: m[0], attrs: text.slice(start, j), index: i };
    i = j + 1;
  }
}

/** True when the real path of p (links resolved) is inside the real artifact root. */
export function realInside(root: string, p: string): boolean {
  try {
    const r = relative(realpathSync(root), realpathSync(p));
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

const cssRefs = (text: string): Ref[] => {
  const out: Ref[] = [];
  for (const m of text.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gis)) out.push({ url: m[2]!, idx: m.index, link: false });
  for (const m of text.matchAll(/@import\s+(["'])(.*?)\1/gi)) out.push({ url: m[2]!, idx: m.index, link: false });
  return out;
};

function htmlScan(text: string, hits: Hit[]): Ref[] {
  const refs: Ref[] = [];
  const bad = (idx: number, what: string) =>
    hits.push({ code: "V012", line: lineOf(text, idx), message: `${what} is not allowed in a frame; remove it.` });
  for (const t of tags(text)) {
    const tag = t.name.toLowerCase();
    if (tag === "script" || tag === "iframe" || tag === "object" || tag === "embed") bad(t.index, `<${tag}>`);
    const attrs = [...t.attrs.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g)].map((a) => ({
      name: a[1]!.toLowerCase(),
      value: (a[2] ?? "").replace(/^["']|["']$/g, ""),
    }));
    for (const a of attrs) {
      if (a.name.startsWith("on")) bad(t.index, `Event handler attribute ${a.name}`);
      if (["href", "src", "poster", "action", "data", "xlink:href"].includes(a.name))
        refs.push({ url: a.value, idx: t.index, link: tag === "a" && a.name === "href" });
      if (a.name === "srcset")
        for (const c of a.value.split(",")) refs.push({ url: c.trim().split(/\s+/)[0] ?? "", idx: t.index, link: false });
    }
    if (tag === "meta" && attrs.some((a) => a.name === "http-equiv" && a.value.toLowerCase() === "refresh"))
      bad(t.index, "<meta http-equiv=refresh>");
  }
  return refs;
}

// Markdown: inline links/images, reference definitions, autolinks; raw HTML goes through htmlScan.
function mdScan(text: string, hits: Hit[]): Ref[] {
  const inline = [...text.matchAll(/(!?)\[[^\]]*\]\(\s*<?([^)\s>]*)/g)].map((m) => ({ url: m[2]!, idx: m.index, link: m[1] === "" }));
  const defs = [...text.matchAll(/^ {0,3}\[[^\]\n]+\]:[ \t]*<?([^\s>]*)/gm)].map((m) => ({ url: m[1]!, idx: m.index, link: false }));
  const autos = [...text.matchAll(/<([a-z][a-z0-9+.-]*:[^\s<>]*)>/gi)].map((m) => ({ url: m[1]!, idx: m.index, link: false }));
  return [...inline, ...defs, ...autos, ...htmlScan(text, hits)];
}

export function scanFrame(opts: {
  root: string; // artifact root
  file: string; // absolute frame file
  frameFiles: Set<string>; // absolute paths of all frames on the page
}): Hit[] {
  const { root, file, frameFiles } = opts;
  const hits: Hit[] = [];
  if (!realInside(root, file)) return [{ code: "V014", message: "Frame file resolves outside the artifact root through a link; keep it inside." }];
  const text = readFileSync(file, "utf8");
  const ext = extname(file).toLowerCase();
  let refs: Ref[] = [];
  if (ext === ".html" || ext === ".svg") refs = [...htmlScan(text, hits), ...cssRefs(text)];
  else if (ext === ".md") refs = mdScan(text, hits);
  else if (ext === ".puml") {
    for (const m of text.matchAll(/^\s*!include\w*/gim))
      hits.push({ code: "V013", line: lineOf(text, m.index), message: "!include is not allowed in PlantUML; put the diagram in one file." });
  }

  const assets = new Set<string>();
  const seenCss = new Set<string>();
  const inside = (p: string) => {
    const r = relative(root, p);
    return r !== ".." && !r.startsWith(`..${sep}`) && !/^[a-z]:/i.test(r);
  };

  const handle = (r: Ref, from: string, src: string, nested: boolean) => {
    const u = r.url.trim();
    const line = nested ? undefined : lineOf(src, r.idx);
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
    if (!existsSync(target) || statSync(target).isDirectory())
      return hit("V016", `"${u}" points to a file that does not exist; add the file or fix the path.`);
    if (!realInside(root, target)) return hit("V014", `Path "${u}" resolves outside the artifact root through a link; keep files inside it.`);
    if (r.link) {
      if (!frameFiles.has(target)) hit("V016", `Link "${u}" is not a frame of this page; add a frame for it or fix the link.`);
      return;
    }
    if (assets.has(target)) return;
    assets.add(target);
    if (statSync(target).size > ASSET_MAX) return hit("V017", `Asset "${u}" is over 10 MB; shrink it.`);
    if (extname(target).toLowerCase() === ".css" && !seenCss.has(target)) {
      seenCss.add(target);
      const css = readFileSync(target, "utf8");
      for (const c of cssRefs(css)) handle(c, target, css, true);
    }
  };

  for (const r of refs) handle(r, file, text, false);
  if (assets.size > ASSETS_PER_FRAME) hits.push({ code: "V017", message: `Frame uses ${assets.size} assets; the limit is ${ASSETS_PER_FRAME}.` });
  return hits;
}
