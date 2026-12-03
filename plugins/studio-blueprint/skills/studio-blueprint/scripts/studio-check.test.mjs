// Run: npm run test:plugin
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const script = join(here, 'studio-check.mjs');
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function setup(findings = []) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-check-'));
  made.push(dir);
  cpSync(join(here, 'fixtures', 'good-studio'), dir, { recursive: true });
  const stub = join(dir, '..', `stub-${Date.now()}-${Math.random()}.mjs`);
  writeFileSync(stub, `console.log(${JSON.stringify(JSON.stringify({ findings }))});`);
  made.push(stub);
  return { dir, stub };
}
const run = (dir, stub, ...args) => spawnSync(process.execPath, [script, dir, '--today', '2026-11-23', ...args], { encoding: 'utf8', env: { ...process.env, STUDIO_CLI: stub } });

test('good canvas passes with exit 0', () => {
  const { dir, stub } = setup();
  const r = run(dir, stub);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /blueprint gate: all checks that ran passed/);
});

test('broken canvas (cover frame removed) fails with exit 1', () => {
  const { dir, stub } = setup();
  const p = join(dir, 'pages', 'cover', 'page.json');
  writeFileSync(p, readFileSync(p, 'utf8').replace(/"frames":\s*\[[\s\S]*\]/, '"frames": []'));
  const r = run(dir, stub);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /failure\(s\)/);
});

test('validator errors fail, --previous-ref is refused, a non-Studio dir fails', () => {
  const bad = setup([{ code: 'V016', severity: 'error', file: 'pages/flow/page.json', message: 'bad link' }]);
  assert.match(run(bad.dir, bad.stub).stdout, /V016 bad link/);
  const ok = setup();
  assert.match(run(ok.dir, ok.stub, '--previous-ref', 'HEAD').stdout, /use --base/);
  const empty = mkdtempSync(join(tmpdir(), 'studio-check-empty-'));
  made.push(empty);
  const r = run(empty, ok.stub);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /not an Artifact Studio canvas/);
});

test('a title that names a feature instead of the project fails', () => {
  const { dir, stub } = setup();
  const p = join(dir, 'artifact.json');
  writeFileSync(p, readFileSync(p, 'utf8').replace('"Password reset"', '"Password reset: talk me through"'));
  const r = run(dir, stub);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /must be the project name only/);
});

test('a small canvas split over several pages fails: 12 frames or fewer is one page', () => {
  const { dir, stub } = setup();
  for (const pid of JSON.parse(readFileSync(join(dir, 'artifact.json'), 'utf8')).pages) {
    const p = join(dir, 'pages', pid, 'page.json');
    const pg = JSON.parse(readFileSync(p, 'utf8'));
    pg.frames = pg.frames.slice(0, 1);
    writeFileSync(p, JSON.stringify(pg));
  }
  const r = run(dir, stub);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /frames are split over 7 pages/);
});

// #2032 gates: screen sizes, pairs, titles, diagram widths, components
const editPage = (dir, pid, fn) => {
  const p = join(dir, 'pages', pid, 'page.json');
  const pg = JSON.parse(readFileSync(p, 'utf8'));
  fn(pg);
  writeFileSync(p, JSON.stringify(pg));
};
const frame = (pg, id) => pg.frames.find((f) => f.id === id);
const c25 = (r) => r.stdout.split('\n').filter((l) => l.includes('[c25]')).join('\n');

test('c25: a phone screen off 414x896 fails; Desktop off 1920x920 fails; exact sizes pass', () => {
  const { dir, stub } = setup();
  editPage(dir, 'flow', (pg) => { frame(pg, 'screen-home-phone').w = 390; });
  assert.match(c25(run(dir, stub)), /a Phone screen frame is 390x896; it must be 414x896/);
  const b = setup();
  editPage(b.dir, 'flow', (pg) => { frame(pg, 'screen-home-desktop').h = 1080; });
  assert.match(c25(run(b.dir, b.stub)), /a Desktop screen frame is 1920x1080; it must be 1920x920/);
});

test('c25: another device passes only when the design page declares it with a source', () => {
  const { dir, stub } = setup();
  editPage(dir, 'flow', (pg) => { const f = frame(pg, 'screen-home-phone'); f.title = 'Reset / Welcome back / Default / Tablet'; f.w = 820; f.h = 1180; });
  assert.match(c25(run(dir, stub)), /device "Tablet" is not Phone or Desktop/);
  const p = join(dir, 'pages', 'design', 'frames', 'design-direction.html');
  writeFileSync(p, readFileSync(p, 'utf8').replace('<p data-palette-source', '<p data-device="Tablet" data-viewport="820x1180" data-source="https://example.com/tablet-viewport">Tablet 820 by 1180, published viewport.</p><p data-palette-source'));
  const r = run(dir, stub);
  assert.doesNotMatch(c25(r), /Tablet/);
});

test('c25: a screen missing its Phone or Desktop frame fails', () => {
  const { dir, stub } = setup();
  editPage(dir, 'flow', (pg) => { pg.frames = pg.frames.filter((f) => f.id !== 'screen-sent-desktop'); });
  assert.match(c25(run(dir, stub)), /has no Desktop frame/);
});

test('c25: screen titles must be Journey / Screen / State / Device with no pixels', () => {
  const { dir, stub } = setup();
  editPage(dir, 'flow', (pg) => { frame(pg, 'screen-home-phone').title = 'Screen: Welcome back'; });
  assert.match(c25(run(dir, stub)), /not in the form "Journey \/ Screen \/ State \/ Device"/);
  const b = setup();
  editPage(b.dir, 'flow', (pg) => { frame(pg, 'screen-home-phone').title = 'Reset / Welcome back / Default / Phone 414x896'; });
  assert.match(c25(run(b.dir, b.stub)), /names pixels/);
});

test('c25: diagram frames of mixed widths on one page fail', () => {
  const { dir, stub } = setup();
  editPage(dir, 'flow', (pg) => { frame(pg, 'flow-reset').w = 1000; });
  assert.match(c25(run(dir, stub)), /diagram frames of 2 different widths/);
});

test('c25: screens without a components page fail', () => {
  const { dir, stub } = setup();
  editPage(dir, 'components', (pg) => { pg.frames[0].id = 'components'; });
  const a = join(dir, 'artifact.json');
  const art = JSON.parse(readFileSync(a, 'utf8'));
  art.pages = art.pages.filter((x) => x !== 'components');
  writeFileSync(a, JSON.stringify(art));
  rmSync(join(dir, 'pages', 'components'), { recursive: true, force: true });
  assert.match(c25(run(dir, stub)), /no components page/);
});

// #2032 --base: c25 judges only frames added or changed since the base
const g = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
const legacy = () => {
  const s = setup();
  editPage(s.dir, 'flow', (pg) => { frame(pg, 'screen-home-phone').w = 390; }); // old canvas already off-preset
  g(s.dir, 'init', '-q'); g(s.dir, 'add', '-A'); g(s.dir, 'commit', '-qm', 'old'); g(s.dir, 'tag', 'base');
  return s;
};

test('c25 with --base: an old violation is not flagged; without --base it is', () => {
  const { dir, stub } = legacy();
  assert.match(c25(run(dir, stub)), /a Phone screen frame is 390x896/);
  assert.equal(c25(run(dir, stub, '--base', 'base')), '');
});

test('c25 with --base: a frame changed since the base is flagged, the untouched old one is not', () => {
  const { dir, stub } = legacy();
  editPage(dir, 'flow', (pg) => { frame(pg, 'screen-home-desktop').h = 1080; });
  const out = c25(run(dir, stub, '--base', 'base'));
  assert.match(out, /a Desktop screen frame is 1920x1080/);
  assert.doesNotMatch(out, /390x896/);
});
