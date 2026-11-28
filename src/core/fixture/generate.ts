// `studio fixture --frames N`: a valid artifact of N frames from 12 templates, byte-identical on every machine.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const WORDS =
  "canvas frame version page review commit branch render compare history section token layout grid image table diagram label colour shadow border margin".split(" ");
const words = (seed: number, n: number) => Array.from({ length: n }, (_, k) => WORDS[(seed * 7 + k * 13) % WORDS.length]).join(" ");
const sentence = (seed: number) => {
  const s = words(seed, 12);
  return `${s[0]!.toUpperCase()}${s.slice(1)}.`;
};
const para = (seed: number, n: number) => Array.from({ length: n }, (_, k) => sentence(seed + k)).join(" ");
const IMG = (k: number) => `../../../shared/img/photo-${(k % 3) + 1}.svg`;

const html = (title: string, body: string) =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${title}</title>\n<link rel="stylesheet" href="../../../shared/tokens.css">\n</head>\n<body>\n${body}\n</body>\n</html>\n`;

const rows = (seed: number, n: number, cols: number) =>
  Array.from({ length: n }, (_, r) => `<tr>${Array.from({ length: cols }, (_, c) => `<td>${words(seed + r * cols + c, 2)}</td>`).join("")}</tr>`).join("\n");

const boxes = (seed: number, n: number) =>
  Array.from({ length: n }, (_, k) => `<rect x="${20 + k * 180}" y="${60 + (k % 2) * 120}" width="150" height="60" fill="#fff" stroke="#17181A"/>\n<text x="${30 + k * 180}" y="${95 + (k % 2) * 120}">${WORDS[(seed + k) % WORDS.length]}</text>`).join("\n");
const svg = (seed: number, n: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${n * 180 + 40}" height="260" viewBox="0 0 ${n * 180 + 40} 260">\n${boxes(seed, n)}\n</svg>\n`;

interface Template {
  kind: "text-heavy" | "image-heavy" | "table" | "diagram";
  ext: ".html" | ".md" | ".svg" | ".puml";
  w: number;
  h: number;
  body: (i: number, title: string) => string;
}

// Three of each kind, so every renderer and asset path is exercised.
export const TEMPLATES: Template[] = [
  { kind: "text-heavy", ext: ".html", w: 960, h: 1200, body: (i, t) => html(t, `<main>\n<h1>${t}</h1>\n${[0, 1, 2, 3].map((k) => `<p>${para(i + k, 5)}</p>`).join("\n")}\n</main>`) },
  { kind: "text-heavy", ext: ".md", w: 960, h: 1200, body: (i, t) => `# ${t}\n\n${[0, 1, 2].map((k) => `## ${words(i + k, 3)}\n\n${para(i + k, 4)}\n`).join("\n")}` },
  { kind: "text-heavy", ext: ".html", w: 1440, h: 900, body: (i, t) => html(t, `<main style="columns:2">\n<h1>${t}</h1>\n<ul>\n${[0, 1, 2, 3, 4, 5].map((k) => `<li>${sentence(i + k)}</li>`).join("\n")}\n</ul>\n<p>${para(i, 6)}</p>\n</main>`) },
  { kind: "image-heavy", ext: ".html", w: 1440, h: 900, body: (i, t) => html(t, `<main>\n<h1>${t}</h1>\n${[0, 1, 2, 3, 4, 5].map((k) => `<img src="${IMG(i + k)}" alt="${words(i + k, 2)}" width="400" height="260">`).join("\n")}\n</main>`) },
  { kind: "image-heavy", ext: ".html", w: 1440, h: 900, body: (i, t) => html(t, `<main>\n<img src="${IMG(i)}" alt="${t}" width="1400" height="600">\n<h1>${t}</h1>\n<p>${sentence(i)}</p>\n</main>`) },
  { kind: "image-heavy", ext: ".md", w: 960, h: 1200, body: (i, t) => `# ${t}\n\n${[0, 1, 2].map((k) => `![${words(i + k, 2)}](${IMG(i + k)})\n\n${sentence(i + k)}\n`).join("\n")}` },
  { kind: "table", ext: ".html", w: 1440, h: 900, body: (i, t) => html(t, `<main>\n<h1>${t}</h1>\n<table>\n${rows(i, 12, 5)}\n</table>\n</main>`) },
  { kind: "table", ext: ".md", w: 960, h: 1200, body: (i, t) => `# ${t}\n\n| a | b | c |\n|---|---|---|\n${Array.from({ length: 15 }, (_, r) => `| ${words(i + r, 1)} | ${words(i + r + 1, 2)} | ${r} |`).join("\n")}\n` },
  { kind: "table", ext: ".html", w: 1920, h: 1080, body: (i, t) => html(t, `<main>\n<h1>${t}</h1>\n<table>\n${rows(i, 20, 9)}\n</table>\n</main>`) },
  { kind: "diagram", ext: ".svg", w: 1200, h: 600, body: (i) => svg(i, 6) },
  { kind: "diagram", ext: ".puml", w: 1600, h: 1000, body: (i, t) => `@startuml\ntitle ${t}\n${[0, 1, 2, 3, 4].map((k) => `${WORDS[(i + k) % WORDS.length]} -> ${WORDS[(i + k + 1) % WORDS.length]}: ${words(i + k, 2)}`).join("\n")}\n@enduml\n` },
  { kind: "diagram", ext: ".html", w: 1440, h: 900, body: (i, t) => html(t, `<main>\n<h1>${t}</h1>\n${svg(i, 7)}</main>`) },
];

const photo = (k: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260" viewBox="0 0 400 260">\n<rect width="400" height="260" fill="${["#E9EDFC", "#E6F4EA", "#FFF4D6"][k]}"/>\n<circle cx="${100 + k * 100}" cy="130" r="60" fill="#2F4BD8"/>\n</svg>\n`;

const CELL_W = 2000; // widest template plus a gap, so frames never overlap (V011)
const CELL_H = 1300;
const COLS = 10;

/** Writes the artifact into dir (created if missing). Same n gives the same bytes. */
export function writeFixture(dir: string, n: number): void {
  if (!Number.isInteger(n) || n < 1 || n > 5000) throw new Error(`--frames must be a whole number from 1 to 5000, got ${n}.`);
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  const pad = String(n).length;
  const frames = Array.from({ length: n }, (_, i) => {
    const t = TEMPLATES[i % TEMPLATES.length]!;
    const id = `f${String(i + 1).padStart(pad, "0")}`;
    const title = `Frame ${i + 1} · ${t.kind}`;
    const src = `frames/${id}${t.ext}`;
    put(`pages/p1/${src}`, t.body(i, title));
    return { id, title, src, x: (i % COLS) * CELL_W, y: Math.floor(i / COLS) * CELL_H, w: t.w, h: t.h, section: t.kind };
  });
  const sections = [...new Set(TEMPLATES.map((t) => t.kind))].filter((k) => frames.some((f) => f.section === k)).map((k) => ({ id: k, title: k }));
  put("artifact.json", `${JSON.stringify({ schemaVersion: 1, id: `fixture-${n}`, title: `Fixture, ${n} frames`, pages: ["p1"] }, null, 2)}\n`);
  put("pages/p1/page.json", `${JSON.stringify({ id: "p1", title: `${n} generated frames`, sections, frames }, null, 2)}\n`);
  put("shared/tokens.css", ":root { --ink: #17181A; --accent: #2F4BD8; }\nbody { margin: 24px; color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }\ntable { border-collapse: collapse; }\ntd { border: 1px solid #DDDEDA; padding: 4px 8px; }\n");
  for (const k of [0, 1, 2]) put(`shared/img/photo-${k + 1}.svg`, photo(k));
}
