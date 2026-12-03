// Converts the product's own blueprint (docs/blueprint/project/*.dc.html, laid out by canvas.json) into an Artifact Studio artifact (docs/blueprint/artifact/).
// Re-run after any blueprint edit: `node scripts/blueprint-to-artifact.ts`. The output folder is rebuilt from scratch, so never edit it by hand.
// What a frame loses on the way (the format forbids it, frame "Artifact format"): the support.js and component scripts, on* handlers (the divider prototype is frozen at 50%),
// the Google Fonts link (IBM Plex ships as WOFF2 under shared/fonts), and every non-frame link (kept as data-href so the target still reads; LINK_LOOK keeps its link look).
// The four v2 .puml sources (ClassModel, Components, Deployment, UseCases) ARE converted: the format takes .puml frames (V015), so each becomes a frame beside the
// board that shows its picture, at the same size. The Studio renders them with the pinned PlantUML (needs Java 17+); validation does not.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { parseFragment } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";

type PNode = DefaultTreeAdapterMap["node"];
interface Board { x: number; y: number; w: number; h: number; title: string; page: string }
interface Canvas { title: string; pages: { id: string; name: string }[]; boards: Record<string, Board>; order?: string[] }

/** "v2-ScreenSignIn.dc.html" -> "screen-sign-in" (page prefix and extension dropped, camel case split). */
export const frameId = (file: string) =>
  file.replace(/^v\d+-/, "").replace(/\.dc\.html$/, "").replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2").toLowerCase().replace(/[^a-z0-9-]+/g, "-");

// Template values ({{ name }}, <sc-for list as>, <sc-if value>) are filled from the board's own renderVals() at its start state: the frame is that state, frozen.
// shortcut: node:vm is not a security boundary; fine for the owner's own fetched canvases, use a worker or isolate before converting boards from strangers.
const DC_SCRIPT = /<script type="text\/x-dc" data-dc-script(?: data-props='([^']*)')?>([\s\S]*?)<\/script>/;
const DC_STUB = `class DCLogic { constructor(p) { this.props = p || {}; this.state = {}; } setState(s) { Object.assign(this.state, typeof s === "function" ? s(this.state) : s); } }
const setTimeout = () => 0, setInterval = () => 0, clearTimeout = () => {}, clearInterval = () => {};`;
export function startValues(src: string, title: string): Record<string, unknown> {
  const m = DC_SCRIPT.exec(src);
  if (!m) throw new Error(`${title}: template values but no data-dc-script to fill them from`);
  const { $preview: _, ...props } = JSON.parse(m[1] ?? "{}") as Record<string, unknown>;
  return runInNewContext(`${DC_STUB}\n${m[2]}\n;new Component(props).renderVals()`, { props }, { timeout: 2000, filename: title }) as Record<string, unknown>;
}

const TEMPLATE = /<(\/?)sc-(for|if)\b([^>]*)>/g;
const lookup = (expr: string | undefined, scope: Record<string, unknown>): unknown => {
  const k = /^\{\{\s*([\w.$]+)\s*\}\}$/.exec(expr?.trim() ?? "")?.[1];
  if (k === undefined) return undefined;
  if (k === "true" || k === "false") return k === "true";
  if (/^\d+(\.\d+)?$/.test(k)) return Number(k);
  return k.split(".").reduce<unknown>((o, p) => (o == null ? undefined : (o as Record<string, unknown>)[p]), scope);
};
const fill = (text: string, scope: Record<string, unknown>, title: string) =>
  text.replace(/\{\{\s*[\w.$]+\s*\}\}/g, (m) => {
    const v = lookup(m, scope);
    if (v === undefined) return m; // a name renderVals does not give is prose that shows a template (v1-SpecTauri2's update URL)
    if (typeof v === "function" || v === null) return ""; // handlers; their on* attribute is removed after
    if (typeof v === "object") throw new Error(`${title}: ${m} is a list or object, not a value`);
    return String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  });
/** Expands <sc-for>/<sc-if> blocks (wrappers dropped, as the runtime renders only their content) and fills {{ }} from scope. Tag-matched as text, so a block inside a <table> stays where it is. */
export function renderTemplate(html: string, scope: Record<string, unknown>, title: string): string {
  let out = "", at = 0, depth = 0, open: RegExpExecArray | undefined;
  for (const m of html.matchAll(TEMPLATE)) {
    if (!m[1]) {
      if (depth++ === 0) open = m as RegExpExecArray;
      continue;
    }
    if (--depth < 0) throw new Error(`${title}: </sc-${m[2]}> without its open tag`);
    if (depth || !open) continue;
    if (open[2] !== m[2]) throw new Error(`${title}: <sc-${open[2]}> closed by </sc-${m[2]}>`);
    const attr = (n: string) => new RegExp(`\\b${n}="([^"]*)"`).exec(open![3]!)?.[1];
    const inner = html.slice(open.index + open[0].length, m.index);
    out += fill(html.slice(at, open.index), scope, title);
    if (m[2] === "if") {
      if (lookup(attr("value"), scope)) out += renderTemplate(inner, scope, title);
    } else {
      const list = lookup(attr("list"), scope), as = attr("as");
      if (!Array.isArray(list) || !as) throw new Error(`${title}: <sc-for list="${attr("list")}"> needs a list and an "as" name`);
      out += list.map((item) => renderTemplate(inner, { ...scope, [as]: item }, title)).join("");
    }
    at = m.index + m[0].length;
  }
  if (depth) throw new Error(`${title}: <sc-${open?.[2]}> is never closed`);
  return out + fill(html.slice(at), scope, title);
}
// A link parked in data-href is no longer a:link, so the browser stops underlining it; :where() has no specificity, so any rule of the frame itself still wins.
const LINK_LOOK = "<style>:where(a[data-href]){color:LinkText;text-decoration:underline;cursor:pointer}</style>";
// The divider prototype is inert here, so the two Cover sentences that invite you to try it say what is true.
const REWORD: [RegExp, string][] = [
  [/The one interaction to try/g, "The one interaction in the original canvas"],
  [/working before \/ after divider<\/a>: two stationary images, one vertical line, dragging only moves the clip\. It is a prototype inside this canvas, not the product\./g,
    "before / after divider</a> frame: two stationary images and one vertical line, shown at its 50% start state because converted frames run no script. Dragging it works only in the original canvas."],
];
const DATA_URI = /data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+/g;
const DATA_MIN = 20_000; // validator V013 limit is 32 kB; smaller ones stay inline

export interface Ctx {
  page: string;
  ids: Map<string, string>; // "v1-Cover.dc.html" -> "cover" for the frames of this page
  saveAsset: (buf: Buffer, ext: string) => string; // returns the path as seen from a frame file
  stats: { kept: number; dropped: number; handlers: number; images: number };
  families?: Set<string>; // Google Fonts families the frames ask for; convert() self-hosts them from @fontsource
}

// A Google Fonts css2 @import in a style is dropped (V013 forbids the network); its families are noted so convert() ships them locally.
const GOOGLE_IMPORT = /@import\s+url\(\s*['"]?(https:\/\/fonts\.googleapis\.com\/[^'")]+)['"]?\s*\)\s*;?/g;
const noteFamilies = (url: string, into?: Set<string>) => {
  for (const m of url.matchAll(/family=([^:&]+)/g)) into?.add(decodeURIComponent(m[1]!).replace(/\+/g, " "));
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** One .dc.html board -> a complete HTML frame document. Throws on a shape it does not know, never guesses. */
export function convertFrame(src: string, title: string, ctx: Ctx): string {
  const helmet = /<helmet>([\s\S]*?)<\/helmet>/.exec(src);
  const end = src.lastIndexOf("</x-dc>");
  if (!helmet || end < 0) throw new Error(`${title}: not an <x-dc><helmet> board`);
  for (const l of helmet[1]!.matchAll(/<link[^>]*>/g)) if (!l[0].includes("fonts.googleapis.com")) throw new Error(`${title}: unexpected ${l[0]}`);
    else noteFamilies(l[0], ctx.families);
  const dropImports = (s: string) => s.replace(GOOGLE_IMPORT, (_m, url: string) => (noteFamilies(url, ctx.families), ""));
  const styles = dropImports([...helmet[1]!.matchAll(/<style>[\s\S]*?<\/style>/g)].map((m) => m[0]).join("\n"));
  const inline = (s: string) =>
    s.replace(DATA_URI, (m, ext: string) => {
      if (m.length < DATA_MIN) return m;
      ctx.stats.images++;
      return ctx.saveAsset(Buffer.from(m.slice(m.indexOf(",") + 1), "base64"), ext === "jpeg" ? "jpg" : ext);
    });
  let body = dropImports(inline(src.slice(helmet.index + helmet[0].length, end))).trim();
  if (/\{\{|<sc-(for|if)\b/.test(body)) body = renderTemplate(body, startValues(src, title), title);
  for (const [re, to] of REWORD) body = body.replace(re, to);

  // Attribute edits by source offset, so everything else stays byte for byte.
  const edits: { from: number; to: number; text: string }[] = [];
  const stack: PNode[] = [parseFragment(body, { sourceCodeLocationInfo: true })];
  while (stack.length) {
    const n = stack.pop()!;
    if ("content" in n) stack.push(n.content);
    if ("childNodes" in n) stack.push(...n.childNodes);
    // Prose that shows code ("authoriseUrl(state)") would be read by the validator's CSS scan as a url() reference; a character reference prints the same and is not matched.
    if (n.nodeName === "#text" && n.parentNode && "tagName" in n.parentNode && n.parentNode.tagName !== "style" && n.sourceCodeLocation) {
      const { startOffset: from, endOffset: to } = n.sourceCodeLocation;
      const raw = body.slice(from, to);
      if (/url\(/i.test(raw)) edits.push({ from, to, text: raw.replace(/(url)\(/gi, "$1&#40;") });
    }
    if (!("tagName" in n)) continue;
    for (const a of n.attrs) {
      const name = a.prefix ? `${a.prefix}:${a.name}` : a.name;
      const loc = n.sourceCodeLocation?.attrs?.[name.toLowerCase()] ?? n.sourceCodeLocation?.attrs?.[a.name];
      if (!loc) throw new Error(`${title}: no source position for attribute ${name}`);
      if (/^on/i.test(a.name)) {
        let from = loc.startOffset;
        while (/\s/.test(body[from - 1] ?? "")) from--;
        edits.push({ from, to: loc.endOffset, text: "" });
        ctx.stats.handlers++;
      } else if (/(^|:)href$/i.test(name) && a.value.trim() !== "" && !a.value.trim().startsWith("#")) {
        const raw = body.slice(loc.startOffset, loc.endOffset);
        const m = /^(v\d+)-(\w+\.dc\.html)(#.*)?$/.exec(a.value.trim());
        const target = m && m[1] === ctx.page ? ctx.ids.get(`${m[1]}-${m[2]}`) : undefined;
        if (target) {
          ctx.stats.kept++;
          edits.push({ from: loc.startOffset, to: loc.endOffset, text: `${name}="${target}.html${esc(m![3] ?? "")}"` });
        } else {
          ctx.stats.dropped++;
          edits.push({ from: loc.startOffset, to: loc.endOffset, text: raw.replace(/^[^=]*?href/i, "data-href") });
        }
      }
    }
  }
  for (const e of edits.sort((p, q) => q.from - p.from)) body = body.slice(0, e.from) + e.text + body.slice(e.to);

  const safeTitle = title.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${safeTitle}</title>\n<link rel="stylesheet" href="../../../shared/fonts.css">\n${LINK_LOOK}\n${inline(styles)}\n</head>\n<body>\n${body}\n</body>\n</html>\n`;
}

const FONTS = [
  ["ibm-plex-sans", "IBM Plex Sans", [400, 500, 600]],
  ["ibm-plex-mono", "IBM Plex Mono", [400, 500]],
] as const;

export function convert(srcDir: string, outDir: string, artifactId = "artifact-studio-blueprint"): { frames: number; pages: Record<string, number>; pumls: number; stats: Ctx["stats"] } {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(artifactId)) throw new Error(`artifact id "${artifactId}": use lowercase letters, digits and dashes`);
  // The out folder is wiped below: only an earlier output (it holds artifact.json) or an empty folder may be replaced.
  if (existsSync(outDir) && readdirSync(outDir).length && !existsSync(join(outDir, "artifact.json"))) throw new Error(`${outDir} is not empty and holds no artifact.json; give a new folder`);
  const canvas = JSON.parse(readFileSync(join(srcDir, "canvas.json"), "utf8")) as Canvas;
  for (const [k, b] of Object.entries(canvas.boards)) {
    b.title ??= k.replace(/\.dc\.html$/, ""); // a board may have no title; its file name stands in
    if (![b.x, b.y, b.w, b.h].every(Number.isFinite) || typeof b.title !== "string" || typeof b.page !== "string") throw new Error(`canvas.json board ${k}: needs numeric x, y, w, h and a string page`);
  }
  const fontFile = (pkg: string, w: number) => join(import.meta.dirname, "../node_modules/@fontsource", pkg, "files", `${pkg}-latin-${w}-normal.woff2`);
  for (const [pkg, , weights] of FONTS) for (const w of weights) if (!existsSync(fontFile(pkg, w))) throw new Error(`missing ${fontFile(pkg, w)}; run npm ci first (nothing was deleted)`);
  rmSync(outDir, { recursive: true, force: true });
  const write = (rel: string, data: string | Buffer) => {
    mkdirSync(join(outDir, rel, ".."), { recursive: true });
    writeFileSync(join(outDir, rel), data);
  };

  // Fonts: the same files the viewer ships, copied from the installed packages.
  let css = "";
  for (const [pkg, family, weights] of FONTS)
    for (const w of weights) {
      const f = `${pkg}-latin-${w}-normal.woff2`;
      mkdirSync(join(outDir, "shared/fonts"), { recursive: true });
      cpSync(fontFile(pkg, w), join(outDir, "shared/fonts", f));
      css += `@font-face{font-family:'${family}';font-style:normal;font-weight:${w};font-display:block;src:url(fonts/${f}) format('woff2')}\n`;
    }

  const saveAsset = (buf: Buffer, ext: string) => {
    const name = `${createHash("sha256").update(buf).digest("hex").slice(0, 12)}.${ext}`;
    write(`shared/img/${name}`, buf);
    return `../../../shared/img/${name}`;
  };

  const files = [...(canvas.order ?? []), ...Object.keys(canvas.boards)].filter((f, i, a) => a.indexOf(f) === i && canvas.boards[f]);
  const stats = { kept: 0, dropped: 0, handlers: 0, images: 0 };
  const families = new Set<string>();
  const pages: Record<string, number> = {};
  let pumls = 0;
  for (const page of canvas.pages) {
    const mine = files.filter((f) => canvas.boards[f]!.page === page.id);
    const ids = new Map(mine.map((f) => [f, frameId(f)]));
    if (ids.size !== new Set(ids.values()).size) throw new Error(`page ${page.id}: two boards give the same frame id`);
    const sections = new Map<string, string>();
    const sources: { id: string; title: string; src: string; x: number; y: number; w: number; h: number; section?: string }[] = [];
    const frames = mine.flatMap((f) => {
      const b = canvas.boards[f]!;
      const text = readFileSync(join(srcDir, f), "utf8").replaceAll("\r\n", "\n"); // a Windows checkout may hold CRLF; the output is LF either way
      const section = /data-section="([a-z0-9-]+)"/.exec(text)?.[1];
      if (section) sections.set(section, section[0]!.toUpperCase() + section.slice(1));
      const id = ids.get(f)!;
      write(`pages/${page.id}/frames/${id}.html`, convertFrame(text, b.title, { page: page.id, ids, saveAsset, stats, families }));
      const frame = { id, title: b.title, src: `frames/${id}.html`, x: b.x, y: b.y, w: b.w, h: b.h, ...(section ? { section } : {}) };
      // A board with a .puml of the same name also gets that source as a frame; they stand in one row under the page (placed below).
      const puml = f.replace(/\.dc\.html$/, ".puml");
      if (!existsSync(join(srcDir, puml))) return [frame];
      write(`pages/${page.id}/frames/${id}-source.puml`, readFileSync(join(srcDir, puml)));
      sources.push({ ...frame, id: `${id}-source`, title: `${b.title} (PlantUML source)`, src: `frames/${id}-source.puml` });
      return [frame];
    });
    let left = 0;
    const bottom = Math.max(...frames.map((q) => q.y + q.h)) + 80;
    for (const s of sources) {
      frames.push({ ...s, x: left, y: bottom });
      left += s.w + 40;
    }
    pumls += sources.length;
    write(`pages/${page.id}/page.json`, JSON.stringify({ id: page.id, title: page.name, sections: [...sections].map(([id, title]) => ({ id, title })), frames }, null, 2) + "\n");
    pages[page.id] = frames.length;
  }
  // Every other family a frame asked Google Fonts for, from its @fontsource package (latin, every weight and style it ships).
  for (const family of families) {
    if (FONTS.some(([, name]) => name === family)) continue;
    const pkg = family.toLowerCase().replace(/ /g, "-");
    const dir = join(import.meta.dirname, "../node_modules/@fontsource", pkg, "files");
    if (!existsSync(dir)) throw new Error(`frames use the Google font "${family}": run npm i -D @fontsource/${pkg}, then convert again`);
    const name = new RegExp(`^${pkg}-latin-(\\d+)-(normal|italic)\\.woff2$`);
    for (const f of readdirSync(dir).sort()) {
      const m = name.exec(f);
      if (!m) continue;
      cpSync(join(dir, f), join(outDir, "shared/fonts", f));
      css += `@font-face{font-family:'${family}';font-style:${m[2]};font-weight:${m[1]};font-display:block;src:url(fonts/${f}) format('woff2')}\n`;
    }
  }
  write("shared/fonts.css", css);
  write("artifact.json", JSON.stringify({ schemaVersion: 1, id: artifactId, title: canvas.title, pages: canvas.pages.map((p) => p.id) }, null, 2) + "\n");
  return { frames: Object.values(pages).reduce((a, b) => a + b, 0), pages, pumls, stats };
}

// Any canvas: `node scripts/blueprint-to-artifact.ts <canvas-folder> <out-folder> <artifact-id>`; no arguments converts this repo's own blueprint.
if (import.meta.main) {
  const root = resolve(import.meta.dirname, "..");
  const [a, b, id] = process.argv.slice(2);
  const src = a ? resolve(a) : join(root, "docs/blueprint/project");
  const out = b ? resolve(b) : join(root, "docs/blueprint/artifact");
  if (!existsSync(join(src, "canvas.json"))) throw new Error(`${join(src, "canvas.json")} not found`);
  console.log(JSON.stringify(convert(src, out, id)));
}
