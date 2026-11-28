// Grows each board to its measured content height (shots/report.json) and re-stacks canvas rows. Idempotent.
const fs = require('fs');
const SRC = 'C:/Users/Mehdi/Projects/artifact-studio/docs/blueprint/project/';
const canvas = JSON.parse(fs.readFileSync(SRC + 'canvas.json', 'utf8'));
const rep = Object.fromEntries(require('./report.json').map((r) => [r.stem, r]));
for (const [k, b] of Object.entries(canvas.boards)) {
  const f = SRC + k.split('/').pop(), stem = k.split('/').pop().replace('.dc.html', '');
  let s = fs.readFileSync(f, 'utf8');
  const P = +s.match(/"\$preview":\{"width":\d+,"height":(\d+)\}/)[1];
  const R = rep[stem] ? rep[stem].rootH : 0;
  const T = R > P + 1 ? Math.ceil(R / 10) * 10 : P;
  if (T !== P) { s = s.replace(`"height":${P}}`, `"height":${T}}`).replace(`min-height:${P}px`, `min-height:${T}px`); fs.writeFileSync(f, s); console.log(stem, P, '->', T); }
  b.h = T;
}
const rows = {};
for (const b of Object.values(canvas.boards)) (rows[b.y] = rows[b.y] || []).push(b);
let y = 0;
for (const oy of Object.keys(rows).map(Number).sort((a, b) => a - b)) { for (const b of rows[oy]) b.y = y; y += Math.max(...rows[oy].map((b) => b.h)) + 120; }
fs.writeFileSync(SRC + 'canvas.json', JSON.stringify(canvas, null, 1));
