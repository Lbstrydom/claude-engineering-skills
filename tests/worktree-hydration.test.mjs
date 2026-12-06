/**
 * Red-repro for upstream report 26d0993a: an unhydrated linked worktree must be refused UP FRONT with the exact
 * remedy, never discovered minutes into a gate run. Every case builds a real temp tree and asks the real assessor.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assessHydration, formatNotRun, REQUIRED_INPUTS_FILE } from '../scripts/lib/worktree-hydration.mjs';

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-hydr-'));
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return root;
}
const PKG = JSON.stringify({ name: 'x', devDependencies: { zod: '1.0.0' } });
const BOOT = { '.audit-loop/hydrate-bootstrap.mjs': '// bootstrap' };
// A scratch dir under os.tmpdir() has no ancestor node_modules, so the walk-up cannot leak the host's.
const healthy = (extra = {}) => tree({ 'package.json': PKG, 'node_modules/zod/index.js': '1', 'scripts/.claude-skills/a.mjs': '1', ...BOOT, ...extra });

describe('assessHydration', () => {
  test('a fully hydrated consumer worktree is ok', () => {
    const r = assessHydration(healthy());
    assert.equal(r.ok, true);
    assert.deepEqual(r.problems, []);
  });

  test('missing scripts/.claude-skills in a consumer (bootstrap tracked) is refused with skills:hydrate', () => {
    const root = tree({ 'package.json': PKG, 'node_modules/zod/index.js': '1', ...BOOT });
    const r = assessHydration(root);
    assert.equal(r.ok, false);
    assert.equal(r.problems[0].kind, 'tooling');
    assert.match(r.problems[0].remedy, /npm run skills:hydrate/);
  });

  test('an EMPTY scripts/.claude-skills is as missing as an absent one', () => {
    const root = healthy();
    fs.rmSync(path.join(root, 'scripts/.claude-skills/a.mjs'));
    assert.equal(assessHydration(root).problems[0].kind, 'tooling');
  });

  test('the source repo itself (no bootstrap file) does not need synced tooling', () => {
    const root = tree({ 'package.json': PKG, 'node_modules/zod/index.js': '1' });
    assert.equal(assessHydration(root).ok, true);
  });

  test('empty node_modules is refused with npm ci (the wine 2026-12-05 shape)', () => {
    const root = healthy();
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(root, 'node_modules'));
    const r = assessHydration(root);
    assert.equal(r.problems.find((p) => p.kind === 'node_modules').remedy, 'npm ci');
  });

  test('absent node_modules is refused too', () => {
    const root = healthy();
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true });
    assert.equal(assessHydration(root).problems.some((p) => p.kind === 'node_modules'), true);
  });

  test('a package with no dependencies needs no node_modules', () => {
    const root = tree({ 'package.json': JSON.stringify({ name: 'x' }) });
    assert.equal(assessHydration(root).ok, true);
  });

  test('a declared generated input that is missing is refused with ITS remedy', () => {
    const root = healthy({ [REQUIRED_INPUTS_FILE]: JSON.stringify({ inputs: [{ path: 'public/index.html', remedy: 'npm run prebuild' }] }) });
    const r = assessHydration(root);
    assert.deepEqual(r.problems.map((p) => [p.kind, p.what, p.remedy]), [['input', 'public/index.html', 'npm run prebuild']]);
  });

  test('a declared input that exists passes', () => {
    const root = healthy({
      [REQUIRED_INPUTS_FILE]: JSON.stringify({ inputs: [{ path: 'public/index.html', remedy: 'npm run prebuild' }] }),
      'public/index.html': '<html>',
    });
    assert.equal(assessHydration(root).ok, true);
  });

  test('a malformed declaration file is a problem, never a silent pass', () => {
    const r = assessHydration(healthy({ [REQUIRED_INPUTS_FILE]: '{not json' }));
    assert.equal(r.ok, false);
    assert.equal(r.problems[0].kind, 'declaration');
  });

  test('an unreadable package.json is not a pass', () => {
    const root = tree({ 'package.json': '{broken', ...BOOT });
    assert.equal(assessHydration(root).ok, false);
  });

  test('all problems are reported together, in remedy order', () => {
    const root = tree({ 'package.json': PKG, ...BOOT, [REQUIRED_INPUTS_FILE]: JSON.stringify({ inputs: [{ path: 'a/b', remedy: 'npm run prebuild' }] }) });
    const r = assessHydration(root);
    assert.deepEqual(r.problems.map((p) => p.kind), ['node_modules', 'input', 'tooling']);
  });
});

describe('formatNotRun', () => {
  test('says NOT RUN, blames the environment, lists each remedy once and in order', () => {
    const root = tree({ 'package.json': PKG, ...BOOT });
    const text = formatNotRun(assessHydration(root), root);
    assert.match(text, /NOT RUN/);
    assert.match(text, /not your diff|environment/i);
    assert.ok(text.indexOf('npm ci') < text.indexOf('npm run skills:hydrate'));
  });
});

describe('audit findings (r1)', () => {
  test('an unrelated package in node_modules is not an install of what is declared', () => {
    const root = tree({ 'package.json': PKG, 'node_modules/left-pad/index.js': '1', ...BOOT, 'scripts/.claude-skills/a.mjs': '1' });
    const r = assessHydration(root);
    assert.equal(r.problems[0].kind, 'node_modules');
    assert.match(r.problems[0].what, /zod/);
  });
  test('an empty local node_modules beside a real ancestor install is hydrated (Node walks up)', () => {
    const outer = tree({ 'node_modules/zod/index.js': '1' });
    const root = path.join(outer, 'wt'); fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), PKG);
    assert.equal(assessHydration(root).ok, true);
  });
  test('npm workspaces: a workspace package whose dependency is missing is refused though the root declares none', () => {
    const root = tree({ 'package.json': JSON.stringify({ name: 'r', workspaces: ['packages/*'] }), 'packages/a/package.json': JSON.stringify({ name: 'a', dependencies: { zod: '1' } }) });
    const r = assessHydration(root);
    assert.equal(r.problems[0].kind, 'node_modules');
    fs.mkdirSync(path.join(root, 'packages/a/node_modules/zod'), { recursive: true });
    assert.equal(assessHydration(root).ok, true);
  });
  test('a package.json that is valid JSON but not an object is a declaration problem, never a skip', () => {
    for (const body of ['null', '[]', '"x"', '3']) {
      const r = assessHydration(tree({ 'package.json': body }));
      assert.equal(r.ok, false, body);
      assert.equal(r.problems[0].kind, 'declaration');
    }
  });
  test('a required input with an empty path, an empty remedy, the root, or an escaping path is a declaration problem', () => {
    for (const input of [{ path: '', remedy: 'x' }, { path: 'a', remedy: '' }, { path: '.', remedy: 'x' }, { path: '../x', remedy: 'x' }, { path: 5, remedy: 'x' }, null]) {
      const r = assessHydration(healthy({ [REQUIRED_INPUTS_FILE]: JSON.stringify({ inputs: [input] }) }));
      assert.equal(r.ok, false, JSON.stringify(input));
      assert.equal(r.problems.some((p) => p.kind === 'declaration'), true);
    }
  });
  test('a declaration file that is not an object is a declaration problem', () => {
    assert.equal(assessHydration(healthy({ [REQUIRED_INPUTS_FILE]: 'null' })).problems[0].kind, 'declaration');
  });
});

describe('pre-push wiring', () => {
  test('prepush-check refuses an unhydrated checkout in seconds, NOT RUN, before any sandbox or lease', async () => {
    const { spawnSync } = await import('node:child_process');
    const root = tree({ 'package.json': PKG, 'README.md': 'x' });
    const run = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    run(['init', '-q']); run(['add', '-A']); run(['-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'x']);
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [path.resolve('scripts/prepush-check.mjs'), '--head', 'HEAD'], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /NOT RUN/);
    assert.match(r.stderr, /npm ci/);
    assert.doesNotMatch(r.stderr, /Pre-push checks in a clean checkout/);
    assert.ok(Date.now() - t0 < 15000);
  });
});
