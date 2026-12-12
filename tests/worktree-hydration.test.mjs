/**
 * Red-repro for upstream report 26d0993a: an unhydrated linked worktree must be refused UP FRONT with the exact
 * remedy, never discovered minutes into a gate run. Every case builds a real temp tree and asks the real assessor.
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rmrfBestEffort } from './helpers/fixtures.mjs';
import { assessHydration, formatNotRun, REQUIRED_INPUTS_FILE } from '../scripts/lib/worktree-hydration.mjs';

const ROOTS = [];
after(() => ROOTS.forEach(rmrfBestEffort));

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-hydr-'));
  ROOTS.push(root);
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
const healthy = (extra = {}) => tree({ 'package.json': PKG, 'node_modules/zod/package.json': '{}', 'scripts/.claude-skills/a.mjs': '1', ...BOOT, ...extra });

describe('assessHydration', () => {
  test('a fully hydrated consumer worktree is ok', () => {
    const r = assessHydration(healthy());
    assert.equal(r.ok, true);
    assert.deepEqual(r.problems, []);
  });

  test('missing scripts/.claude-skills in a consumer (bootstrap tracked) is refused with skills:hydrate', () => {
    const root = tree({ 'package.json': PKG, 'node_modules/zod/package.json': '{}', ...BOOT });
    const r = assessHydration(root);
    assert.equal(r.ok, false);
    assert.equal(r.problems[0].kind, 'tooling');
    assert.match(r.problems[0].remedy, /npm run skills:hydrate/);
  });

  test('an EMPTY scripts/.claude-skills is as missing as an absent one', () => {
    const root = healthy();
    fs.rmSync(path.join(root, 'scripts/.claude-skills/a.mjs'), { recursive: true, maxRetries: 3, retryDelay: 50 });
    assert.equal(assessHydration(root).problems[0].kind, 'tooling');
  });

  test('the source repo itself (no bootstrap file) does not need synced tooling', () => {
    const root = tree({ 'package.json': PKG, 'node_modules/zod/package.json': '{}' });
    assert.equal(assessHydration(root).ok, true);
  });

  test('empty node_modules is refused with npm ci (the wine 2026-12-05 shape)', () => {
    const root = healthy();
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true, maxRetries: 3, retryDelay: 50 });
    fs.mkdirSync(path.join(root, 'node_modules'));
    const r = assessHydration(root);
    assert.equal(r.problems.find((p) => p.kind === 'node_modules').remedy, 'npm ci');
  });

  test('absent node_modules is refused too', () => {
    const root = healthy();
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true, maxRetries: 3, retryDelay: 50 });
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

  test('a repo with NO package.json (non-JS consumer) has nothing to resolve: ok, but its other checks still run', () => {
    assert.deepEqual(assessHydration(tree({ 'README.md': 'x' })), { ok: true, problems: [] });
    const r = assessHydration(tree({ ...BOOT }));   // consumer signal, empty tooling: still refused without a package.json
    assert.equal(r.ok, false);
    assert.equal(r.problems[0].kind, 'tooling');
    const d = assessHydration(tree({ [REQUIRED_INPUTS_FILE]: JSON.stringify({ inputs: [{ path: 'gen/out.txt', remedy: 'make gen' }] }) }));
    assert.equal(d.problems[0].remedy, 'make gen');
  });

  test('a dangling package.json symlink is a broken declaration, not "no package.json"', (t) => {
    const root = tree({ ...BOOT, 'scripts/.claude-skills/a.mjs': '1' });
    try { fs.symlinkSync(path.join(root, 'missing-target.json'), path.join(root, 'package.json')); } catch { return t.skip('symlinks are not available here'); }
    const r = assessHydration(root);
    assert.equal(r.ok, false);
    assert.match(r.problems[0].what, /package.json unreadable/);
  });

  describe('a STALE hydrated tree (bundle stamp differs from the main checkout)', () => {
    const stamped = (sha, extra = {}) => ({ 'scripts/.sync-manifest.json': JSON.stringify(sha === null ? {} : { commitSha: sha }), ...extra });
    const SHA_A = 'a'.repeat(40);
    const SHA_B = 'b'.repeat(40);
    const wtree = (sha) => healthy(stamped(sha));

    test('STALE: a different stamp is refused with skills:hydrate, naming both stamps', () => {
      const r = assessHydration(wtree(SHA_A), { mainRoot: tree({ ...stamped(SHA_B) }) });
      assert.equal(r.ok, false);
      assert.equal(r.problems[0].kind, 'tooling');
      assert.equal(r.problems[0].remedy, 'npm run skills:hydrate');
      assert.match(r.problems[0].what, /STALE.*aaaaaaaa.*bbbbbbbb/);
    });

    test('a worktree with NO stamp while the main has one is stale too', () => {
      const r = assessHydration(wtree(null), { mainRoot: tree({ ...stamped(SHA_B) }) });
      assert.equal(r.ok, false);
      assert.match(r.problems[0].what, /stamp is missing/);
    });

    test('FRESH: an equal stamp (case-insensitive) passes', () => {
      assert.equal(assessHydration(wtree(SHA_A), { mainRoot: tree({ ...stamped(SHA_A.toUpperCase()) }) }).ok, true);
    });

    test('no usable stamp in the main checkout: nothing to compare against, not a verdict', () => {
      assert.equal(assessHydration(wtree(SHA_A), { mainRoot: tree({ 'README.md': 'x' }) }).ok, true);
      assert.equal(assessHydration(wtree(SHA_A), { mainRoot: tree({ ...stamped(null) }) }).ok, true);
    });

    test('negative control: the same differing stamps are NOT judged without a mainRoot, nor when the root IS the main checkout', () => {
      const w = wtree(SHA_A);
      assert.equal(assessHydration(w).ok, true);
      assert.equal(assessHydration(w, { mainRoot: w }).ok, true);
    });

    test('a non-consumer (no bootstrap) is never judged on a stamp', () => {
      const w = tree({ 'package.json': PKG, 'node_modules/zod/package.json': '{}', ...stamped(SHA_A) });
      assert.equal(assessHydration(w, { mainRoot: tree({ ...stamped(SHA_B) }) }).ok, true);
    });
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
    const outer = tree({ 'node_modules/zod/package.json': '{}' });
    const root = path.join(outer, 'wt'); fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), PKG);
    assert.equal(assessHydration(root).ok, true);
  });
  test('npm workspaces: a workspace package whose dependency is missing is refused though the root declares none', () => {
    const root = tree({ 'package.json': JSON.stringify({ name: 'r', workspaces: ['packages/*'] }), 'packages/a/package.json': JSON.stringify({ name: 'a', dependencies: { zod: '1' } }) });
    const r = assessHydration(root);
    assert.equal(r.problems[0].kind, 'node_modules');
    fs.mkdirSync(path.join(root, 'packages/a/node_modules/zod'), { recursive: true });
    assert.equal(assessHydration(root).ok, false, 'an empty package directory is not a package');
    fs.writeFileSync(path.join(root, 'packages/a/node_modules/zod/package.json'), '{}');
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

describe('audit findings (r2)', () => {
  const ws = (patterns, files) => tree({ 'package.json': JSON.stringify({ name: 'r', workspaces: patterns }), ...files });
  const dep = (n) => JSON.stringify({ name: n, dependencies: { zod: '1' } });
  test('workspace patterns beyond a trailing /*: **, nested, {a,b}, and ! exclusions', () => {
    assert.equal(assessHydration(ws(['packages/**'], { 'packages/x/y/package.json': dep('y') })).ok, false);
    assert.equal(assessHydration(ws(['packages/*/*'], { 'packages/x/y/package.json': dep('y') })).ok, false);
    assert.equal(assessHydration(ws(['packages/{a,b}'], { 'packages/b/package.json': dep('b') })).ok, false);
    assert.equal(assessHydration(ws(['packages/*', '!packages/skip'], { 'packages/skip/package.json': dep('skip') })).ok, true);
    assert.equal(assessHydration(ws(['packages/*', '!packages/skip'], { 'packages/keep/package.json': dep('keep') })).ok, false);
  });
  test('a workspace manifest that is malformed or not an object is a declaration problem, never skipped', () => {
    for (const body of ['{broken', 'null', '[]']) {
      const r = assessHydration(ws(['packages/*'], { 'packages/a/package.json': body }));
      assert.equal(r.problems.some((p) => p.kind === 'declaration'), true, body);
    }
  });
  test('malformed dependency or workspaces sections are declaration problems, not empty', () => {
    assert.equal(assessHydration(tree({ 'package.json': JSON.stringify({ dependencies: 'invalid' }) })).problems[0].kind, 'declaration');
    assert.equal(assessHydration(tree({ 'package.json': JSON.stringify({ workspaces: 5 }) })).problems[0].kind, 'declaration');
  });
  test('an optionalDependency overriding a dependency of the same name may be absent', () => {
    const root = tree({ 'package.json': JSON.stringify({ dependencies: { fsevents: '1' }, optionalDependencies: { fsevents: '1' } }) });
    assert.equal(assessHydration(root).ok, true);
  });
  test('a legal in-checkout name starting with two dots is not treated as escaping', () => {
    const root = healthy({ [REQUIRED_INPUTS_FILE]: JSON.stringify({ inputs: [{ path: '..generated/out', remedy: 'npm run gen' }] }), '..generated/out': 'x' });
    assert.equal(assessHydration(root).ok, true);
  });
  test('a file where a package directory should be does not resolve', () => {
    const root = tree({ 'package.json': PKG, 'node_modules/zod': 'not a directory' });
    assert.equal(assessHydration(root).problems[0].kind, 'node_modules');
  });
});

describe('audit findings (r3)', () => {
  const dep = JSON.stringify({ name: 'a', dependencies: { zod: '1' } });
  const ws = (patterns, files) => tree({ 'package.json': JSON.stringify({ name: 'r', workspaces: patterns }), ...files });
  test('a corrupt dependency manifest is not a package', () => {
    const root = tree({ 'package.json': PKG, 'node_modules/zod/package.json': '{broken' });
    assert.equal(assessHydration(root).problems[0].kind, 'node_modules');
  });
  test('workspace syntax this check does not implement is a declaration problem, never a silent skip', () => {
    for (const p of ['packages/[ab]', 'packages/?', 'packages/{a']) {
      const r = assessHydration(ws([p], { 'packages/a/package.json': dep }));
      assert.equal(r.problems.some((x) => x.kind === 'declaration'), true, p);
    }
  });
  test('a deeply nested ** workspace is found', () => {
    assert.equal(assessHydration(ws(['packages/**'], { 'packages/a/b/c/d/package.json': dep })).ok, false);
  });
  test('a narrow pattern does not walk past its own depth', () => {
    // packages/* reaches depth 2; a manifest at depth 4 is not a workspace of this root.
    assert.equal(assessHydration(ws(['packages/*'], { 'packages/a/b/c/package.json': dep })).ok, true);
  });
});
