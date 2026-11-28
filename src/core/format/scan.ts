// Source-only checks on one frame file: V012, V013, V014, V016, V017.
// shortcut: regex tag scanning, not an HTML parser; upgrade to parse5 if a real frame fools it.
import { existsSync, readFileSync, statSync } from "node:fs";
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

const lineOf = (text: string, idx: number) => text.slice(0, idx).split("\n").length;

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
  for (const t of text.matchAll(/<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g)) {
    const tag = t[1]!.toLowerCase();
    if (tag === "script" || tag === "iframe" || tag === "object" || tag === "embed") bad(t.index, `<${tag}>`);
    const attrs = [...t[2]!.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g)].map((a) => ({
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

const mdRefs = (text: string): Ref[] =>
  [...text.matchAll(/(!?)\[[^\]]*\]\(\s*<?([^)\s>]*)/g)].map((m) => ({ url: m[2]!, idx: m.index, link: m[1] === "" }));

export function scanFrame(opts: {
  root: string; // artifact root
  file: string; // absolute frame file
  frameFiles: Set<string>; // absolute paths of all frames on the page
}): Hit[] {
  const { root, file, frameFiles } = opts;
  const hits: Hit[] = [];
  const text = readFileSync(file, "utf8");
  const ext = extname(file).toLowerCase();
  let refs: Ref[] = [];
  if (ext === ".html" || ext === ".svg") refs = [...htmlScan(text, hits), ...cssRefs(text)];
  else if (ext === ".md") refs = mdRefs(text);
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
    if (r.link) {
      if (!frameFiles.has(target)) hit("V016", `Link "${u}" is not a frame of this page; add a frame for it or fix the link.`);
      return;
    }
    if (assets.has(target)) return;
    assets.add(target);
    if (statSync(target).size > ASSET_MAX) hit("V017", `Asset "${u}" is over 10 MB; shrink it.`);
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
