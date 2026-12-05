import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CheckOutputSchema } from '../scripts/lib/fleet/checks.mjs';
import { lines, CONFIG, repoTemplate } from './helpers/budget-crossing-repo.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'budget-crossing-gate.mjs');
const repos = [];
after(() => { for (const r of repos) r.cleanup(); });

const template = repoTemplate((r) => {
  r.write(CONFIG, { budgets: [{ id: 'file-size', file: 'baseline.json', ceilings: '/files', unit: 'lines', members: { kind: 'path' } }] });
  r.write('baseline.json', { files: { 'big.mjs': 1100 } });
  r.write('big.mjs', lines(1099));
  r.commit('seed', '2026-10-01T12:00:00Z');
  r.write('baseline.json', { files: { 'big.mjs': 1200 } });
  r.commit('first raise', '2026-11-10T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'pr']);
  r.write('baseline.json', { files: { 'big.mjs': 1300 } });
  r.commit('second raise', '2026-11-20T12:00:00Z');
});
function repo() { const r = template(); repos.push(r); return r; }
const cli = (cwd, args, input) => spawnSync(process.execPath, [CLI, ...args], { cwd, input, encoding: 'utf8' });

test('a second crossing exits 1 and names the census command and the override line', () => {
  const r = repo();
  const res = cli(r.dir, ['--base', 'main']);
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stdout, /REFUSED +file-size\/big\.mjs/);
  assert.match(res.stdout, /--census file-size\/big\.mjs/);
  assert.match(res.stdout, /Budgets-override: file-size\/big\.mjs second crossing: <reason>/);
});

test('--text-file evidence (a drafted PR body) turns the refusal into a declared override', () => {
  const r = repo();
  const body = path.join(r.dir, '..', `${path.basename(r.dir)}-body.md`);
  fs.writeFileSync(body, 'Budgets-override: big.mjs second crossing: Louis approved\n');
  const res = cli(r.dir, ['--base', 'main', '--text-file', body]);
  fs.rmSync(body, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /DECLARED OVERRIDE \(works on trust/);
});

test('an unreadable --text-file is exit 2, not a refusal and not a pass', () => {
  const r = repo();
  assert.equal(cli(r.dir, ['--base', 'main', '--text-file', 'no-such-file.md']).status, 2);
});

test('a flag missing its value, an unknown flag, or no --base is exit 2', () => {
  const r = repo();
  assert.equal(cli(r.dir, ['--base', '--json']).status, 2);
  assert.equal(cli(r.dir, ['--base', 'main', '--bogus']).status, 2);
  assert.equal(cli(r.dir, []).status, 2);
  assert.equal(cli(r.dir, ['--base', 'main', '--as-of', 'yesterday']).status, 2);
});

test('--json carries the verdicts and the exit code', () => {
  const r = repo();
  const res = cli(r.dir, ['--base', 'main', '--json']);
  const out = JSON.parse(res.stdout);
  assert.equal(out.exitCode, 1);
  assert.equal(out.results[0].verdict, 'refused');
});

test('--report lists the candidate without judging evidence, exit 0', () => {
  const r = repo();
  const res = cli(r.dir, ['--report', '--base', 'main']);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /RAISED file-size\/big\.mjs 1200 -> 1300; last raise 2026-11-10.*SECOND CROSSING/);
});

test('--census prints the measured block', () => {
  const r = repo();
  const res = cli(r.dir, ['--census', 'big.mjs']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^Budget-census: file-size\/big\.mjs\n- big\.mjs \| 1100 \| importers: 0 \| unresolved: 0 \| purpose: \?$/m);
});

test('fleet-check mode reads the fleet document and blocks a refused session', () => {
  const r = repo();
  const baseOid = r.git(['rev-parse', 'main']);
  const oid = r.git(['rev-parse', 'pr']);
  const doc = { schemaVersion: 1, phase: 'ready', baseOid, sessions: [{ id: 's1', branch: null, oid }] };
  const res = cli(r.dir, ['--format', 'fleet-check', '--require-config'], JSON.stringify(doc));
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(CheckOutputSchema.safeParse(out).success, true);
  assert.equal(out.findings.find((f) => f.level === 'block')?.message.startsWith('s1: file-size/big.mjs: refused'), true);
});

test('fleet-check mode with no baseOid blocks (unmeasured), never passes', () => {
  const r = repo();
  const res = cli(r.dir, ['--format', 'fleet-check'], JSON.stringify({ schemaVersion: 1, phase: 'ready', sessions: [] }));
  assert.equal(JSON.parse(res.stdout).findings[0].level, 'block');
});

test('--selfcheck-relocation answers OK', () => {
  const res = cli(process.cwd(), ['--selfcheck-relocation']);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /OK/);
});

test('fleet-check mode blocks an unknown phase or an empty target list', () => {
  const r = repo();
  const baseOid = r.git(['rev-parse', 'main']);
  for (const doc of [{ schemaVersion: 1, phase: 'status', baseOid, sessions: [{ id: 's', oid: baseOid }] }, { schemaVersion: 1, phase: 'land', baseOid },
    null, { schemaVersion: 1, phase: 'ready', baseOid, sessions: [null] }]) {
    const out = JSON.parse(cli(r.dir, ['--format', 'fleet-check'], JSON.stringify(doc)).stdout);
    assert.equal(out.findings[0].level, 'block', JSON.stringify(out));
  }
});

test('a repo with no policy says NOT ADOPTED in both modes and exits 0 (never a measured-sounding pass)', () => {
  const r = repo();
  r.git(['checkout', '-q', 'main']);
  r.remove(CONFIG);
  r.commit('drop policy', '2026-11-12T12:00:00Z');
  r.git(['checkout', '-q', '-b', 'np']);
  for (const args of [['--base', 'main'], ['--report', '--base', 'main', '--near-ceiling', '--paths', 'big.mjs']]) {
    const res = cli(r.dir, args);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /NOT ADOPTED/);
    assert.doesNotMatch(res.stdout, /nothing near its ceiling|clean/);
  }
  assert.equal(cli(r.dir, ['--base', 'main', '--require-config']).status, 2);
});

test('--report on an unreadable base is exit 2, not an advisory 0', () => {
  const r = repo();
  assert.equal(cli(r.dir, ['--report', '--base', 'no-such-ref']).status, 2);
});
