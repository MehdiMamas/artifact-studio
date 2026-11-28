// Renders every board as plain static HTML in Chromium, saves a PNG, and measures overflow / text overlap.
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright-core');
const SRC = 'C:/Users/Mehdi/Projects/artifact-studio/docs/blueprint/project';
const OUT = __dirname;
const canvas = JSON.parse(fs.readFileSync(SRC + '/canvas.json', 'utf8'));
const only = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.LOCALAPPDATA + '/ms-playwright/chromium-1255/chrome-win64/chrome.exe' });
  const report = [];
  for (const [file, b] of Object.entries(canvas.boards)) {
    const stem = path.basename(file).replace('.dc.html', '');
    if (only.length && !only.includes(stem)) continue;
    const raw = fs.readFileSync(SRC + '/' + path.basename(file), 'utf8');
    const helmet = (raw.match(/<helmet>([\s\S]*?)<\/helmet>/) || [, ''])[1];
    let body = (raw.match(/<x-dc>([\s\S]*?)<\/x-dc>/) || [, ''])[1].replace(/<helmet>[\s\S]*?<\/helmet>/, '');
    body = body.replace(/\{\{\s*clip\s*\}\}/g, '50%').replace(/\{\{\s*posText\s*\}\}/g, '50% before').replace(/\{\{\s*pos\s*\}\}/g, '50').replace(/\son[A-Z]\w+="\{\{[^"]*\}\}"/g, '');
    const html = `<!doctype html><html><head><meta charset="utf-8">${helmet}</head><body style="margin:0">${body}</body></html>`;
    const page = await browser.newPage({ viewport: { width: b.w, height: b.h }, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const m = await page.evaluate(({ w, h }) => {
      const root = document.querySelector('[data-page]');
      const rr = root.getBoundingClientRect();
      const out = { rootH: Math.round(rr.height), docH: document.documentElement.scrollHeight, docW: document.documentElement.scrollWidth, right: [], clipped: [], overlap: [], small: 0 };
      const label = (e) => (e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const texts = [];
      for (const e of root.querySelectorAll('*')) {
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const cs = getComputedStyle(e);
        if (r.right > w + 1 || r.bottom > Math.max(h, rr.height) + 1) out.right.push(label(e));
        if (cs.overflow !== 'visible' && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)) out.clipped.push(label(e));
        else if (cs.position === 'absolute' && e.style.height && e.scrollHeight > e.clientHeight + 2) out.clipped.push('SPILL ' + label(e));
        for (const n of e.childNodes) if (n.nodeType === 3 && n.textContent.trim()) {
          const rg = document.createRange(); rg.selectNodeContents(n);
          for (const q of rg.getClientRects()) if (q.width > 1) texts.push({ e, q, t: n.textContent.trim().slice(0, 30) });
          if (parseFloat(cs.fontSize) < 11) out.small++;
        }
      }
      for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
        const a = texts[i], c = texts[j];
        if (a.e === c.e || a.e.contains(c.e) || c.e.contains(a.e)) continue;
        const ox = Math.min(a.q.right, c.q.right) - Math.max(a.q.left, c.q.left), oy = Math.min(a.q.bottom, c.q.bottom) - Math.max(a.q.top, c.q.top);
        if (ox > 3 && oy > 4) out.overlap.push(a.t + ' × ' + c.t);
      }
      const u = (a) => [...new Set(a)].slice(0, 6);
      out.nRight = out.right.length; out.nClip = out.clipped.length; out.nOver = out.overlap.length;
      out.right = u(out.right); out.clipped = u(out.clipped); out.overlap = u(out.overlap);
      return out;
    }, { w: b.w, h: b.h });
    await page.screenshot({ path: `${OUT}/${stem}.png`, fullPage: true });
    await page.close();
    const over = m.rootH > b.h + 1 ? `TALLER ${m.rootH}>${b.h}` : '';
    const wide = m.docW > b.w + 1 ? `WIDER ${m.docW}>${b.w}` : '';
    report.push({ stem, w: b.w, h: b.h, over, wide, ...m });
  }
  await browser.close();
  fs.writeFileSync(OUT + '/report.json', JSON.stringify(report, null, 1));
  for (const r of report) if (r.over || r.wide || r.nRight || r.nClip || r.nOver) console.log(r.stem, r.over, r.wide, 'right', r.nRight, 'clip', r.nClip, 'overlap', r.nOver, 'small', r.small);
  console.log('boards', report.length, 'clean', report.filter((r) => !(r.over || r.wide || r.nRight || r.nClip || r.nOver)).length);
})();
