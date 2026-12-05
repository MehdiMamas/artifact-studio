// A canvas's HTML frames -> scenario files, so the wall shows them as they are.
//   node scripts/frames-to-scenarios.mjs <canvas dir> --out <scenarios dir> [--stage <dir>] [--pages screens,...]
// Frames are `<screen>-<state>-<size>.html` (size desktop|phone|tablet, optional). The screen is the first two words of the name, so one file
// per screen and one scenario per state+size; a name that does not split goes under screen "other". --stage copies the frames and `shared/` (what
// they load) to <dir>, ready for BLUEPRINT_CANVAS. The scenario's `frame` is the file's path under the canvas.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SIZES = ["desktop", "phone", "tablet"];
const DIGITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/** "director-devices-assign-desktop" -> { screen: "director-devices", state: ["assign"], size: "desktop" }; a name that does not split -> screen "other". */
export function split(name) {
  const parts = name.split("-");
  const size = parts.length > 1 && SIZES.includes(parts.at(-1)) ? parts.pop() : "";
  if (parts.length < 2) return { screen: "other", state: [name], size: "" };
  return { screen: parts.slice(0, 2).join("-"), state: parts.slice(2), size };
}

/** A scenario id is words of two or more letters (schema): digits become words, a one-letter word joins its neighbour. */
export function scenarioId(words) {
  const t = words.join("-").replace(/\d/g, (d) => `-${DIGITS[d]}-`).split("-").filter(Boolean);
  const out = [];
  for (let i = 0; i < t.length; i++) {
    let w = t[i];
    while (w.length < 2 && i + 1 < t.length) w += t[++i];
    if (w.length < 2 && out.length) out[out.length - 1] += w; else out.push(w);
  }
  const id = out.join("-");
  return /^[a-z]{2,}(-[a-z]{2,})*$/.test(id) && !["page", "meta", "story"].includes(id) ? id : "";
}

const titleOf = (html, fallback) => (html.match(/<title>([^<]*)<\/title>/)?.[1] ?? "").trim() || fallback;

/** Returns { files: { "<page>.scenarios.json": object }, other: [frame names that did not split], frames: [paths to stage] }. */
export function convert(canvas, pages) {
  const sections = new Map(); // frame id -> section title, from each page.json
  const names = [];
  for (const pg of pages ?? readdirSync(join(canvas, "pages")).sort()) {
    const dir = join(canvas, "pages", pg, "frames");
    if (!existsSync(dir)) continue;
    let meta = {};
    try { meta = JSON.parse(readFileSync(join(canvas, "pages", pg, "page.json"), "utf8")); } catch { /* no page.json: no journeys */ }
    const titles = new Map((meta.sections ?? []).map((s) => [s.id, s.title]));
    for (const f of meta.frames ?? []) if (f.section) sections.set(`${pg}/${f.src?.replace(/^frames\//, "").replace(/\.html$/, "")}`, titles.get(f.section) ?? f.section);
    for (const n of readdirSync(dir).filter((n) => n.endsWith(".html")).sort()) names.push({ pg, file: n });
  }
  const files = {};
  const other = [];
  for (const { pg, file } of names) {
    const name = basename(file, ".html");
    let { screen, state, size } = split(name);
    let id = scenarioId([...(state.length ? state : ["default"]), ...(size ? [size] : [])]);
    if (!id) { screen = "other"; id = scenarioId([pg, name]); state = [name]; size = ""; }
    if (screen === "other") other.push(name);
    const html = readFileSync(join(canvas, "pages", pg, "frames", file), "utf8");
    const words = state.length ? state.join(" ") : "default";
    const label = cap(words) + (size ? ` · ${size}` : "");
    const page = (files[`${screen}.scenarios.json`] ??= { page: screen, title: screen.split("-").map(cap).join(" · "), scenarios: [] });
    const journey = sections.get(`${pg}/${name}`);
    if (journey && !page.journey) page.journey = journey.slice(0, 120);
    page.scenarios.push({
      id, label: label.slice(0, 80), trigger: `A frame of the canvas: ${name}`, given: `the ${screen} screen in the state "${words}"`,
      when: size ? `it is shown at ${size} size` : "it is shown", then: "the frame appears exactly as the canvas draws it", expect: titleOf(html, label).slice(0, 300),
      mock: [], frame: `pages/${pg}/frames/${file}`,
    });
  }
  return { files, other, frames: names.map((n) => n.pg) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const canvas = resolve(process.argv[2] ?? "");
  const out = arg("--out") && resolve(arg("--out"));
  if (!process.argv[2] || !out || !existsSync(join(canvas, "pages"))) { console.error("usage: frames-to-scenarios.mjs <canvas dir with pages/> --out <scenarios dir> [--stage <dir>] [--pages a,b]"); process.exit(2); }
  const pages = arg("--pages")?.split(",");
  const { files, other, frames } = convert(canvas, pages);
  mkdirSync(out, { recursive: true });
  let n = 0;
  for (const [name, data] of Object.entries(files)) { writeFileSync(join(out, name), JSON.stringify(data, null, 2) + "\n"); n += data.scenarios.length; }
  if (arg("--stage")) {
    const stage = resolve(arg("--stage"));
    for (const pg of new Set(frames)) cpSync(join(canvas, "pages", pg, "frames"), join(stage, "pages", pg, "frames"), { recursive: true });
    if (existsSync(join(canvas, "shared"))) cpSync(join(canvas, "shared"), join(stage, "shared"), { recursive: true });
  }
  console.log(`${Object.keys(files).length} screens, ${n} scenarios${other.length ? `; under "other": ${other.join(", ")}` : ""}`);
}
