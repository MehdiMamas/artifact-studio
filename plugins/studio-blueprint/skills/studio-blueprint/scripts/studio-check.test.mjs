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
  assert.match(r.stdout, /frames are split over 6 pages/);
});

test('c16 takes a localhost Studio link and refuses a look-alike host', () => {
  const { dir, stub } = setup();
  const id = JSON.parse(readFileSync(join(dir, 'artifact.json'), 'utf8')).id;
  const ok = run(dir, stub, '--issue', 'o/r#1', '--url', `http://127.0.0.1:7420/local/a/${id}/c/abc1234`);
  assert.doesNotMatch(ok.stdout, /c16 .*a Studio canvas links/);
  const bad = run(dir, stub, '--issue', 'o/r#1', '--url', `http://127.0.0.1.evil.com/local/a/${id}/c/abc1234`);
  assert.match(bad.stdout, /a Studio canvas links http:\/\/127\.0\.0\.1:7420/);
});
