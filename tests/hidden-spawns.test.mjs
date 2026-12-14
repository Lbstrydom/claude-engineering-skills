import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import * as hidden from '../scripts/lib/child-process.mjs';
import { findOffences, scanTree } from '../scripts/check-hidden-spawns.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE = path.join(REPO, 'scripts', 'check-hidden-spawns.mjs');
const { withHiddenWindow } = hidden;

describe('child-process wrapper', () => {
  const H = { windowsHide: true };
  const cb = () => {};

  it('adds windowsHide to every optional-argument shape', () => {
    assert.deepEqual(withHiddenWindow(['git']), ['git', H]);
    assert.deepEqual(withHiddenWindow(['git', ['status']]), ['git', ['status'], H]);
    assert.deepEqual(withHiddenWindow(['git', undefined, undefined]), ['git', H]);
    assert.deepEqual(withHiddenWindow(['git', null, { cwd: 'x' }]), ['git', null, { cwd: 'x', ...H }]);
    assert.deepEqual(withHiddenWindow(['git', { cwd: 'x' }]), ['git', { cwd: 'x', ...H }]);
    assert.deepEqual(withHiddenWindow(['git status', cb]), ['git status', H, cb]);
    assert.deepEqual(withHiddenWindow(['git', ['status'], { cwd: 'x' }, cb]), ['git', ['status'], { cwd: 'x', ...H }, cb]);
  });

  it('keeps an explicit opt-in to a visible window, and does not mutate the caller options', () => {
    assert.deepEqual(withHiddenWindow(['a', { windowsHide: false }]), ['a', { windowsHide: false }]);
    const options = { cwd: 'x' };
    withHiddenWindow(['a', options]);
    assert.deepEqual(options, { cwd: 'x' });
  });

  it('passes the default to child_process at call time', (t) => {
    const calls = [];
    t.mock.method(cp, 'spawnSync', (...args) => { calls.push(args); return {}; });
    t.mock.method(cp, 'execFileSync', (...args) => { calls.push(args); return ''; });
    hidden.spawnSync('git', ['status']);
    hidden.execFileSync('git');
    assert.deepEqual(calls, [['git', ['status'], H], ['git', H]]);
  });

  it('keeps the {stdout, stderr} promisify shape of execFile and exec', async () => {
    const a = await promisify(hidden.execFile)(process.execPath, ['-e', 'process.stdout.write("ok")']);
    assert.equal(a.stdout, 'ok');
    const b = await promisify(hidden.exec)('node -e "process.stdout.write(1+1+\'\')"');
    assert.equal(b.stdout, '2');
  });
});

// Gate contract: spawn-hidden-gate-detects-a-new-direct-child-process-use
describe('spawn:hidden:gate', () => {
  const offences = (src, rel = 'scripts/x.mjs') => findOffences(src, rel);

  const load = "import { spawn } from 'node:child_process';\n";

  it('flags every way of loading child_process', () => {
    assert.deepEqual(offences(load), ['import']);
    assert.deepEqual(offences("import cp from 'child_process';"), ['import']);
    assert.deepEqual(offences("export { exec } from 'node:child_process';"), ['import']);
    assert.deepEqual(offences("const a = await import('node:child_process');"), ['import']);
    assert.deepEqual(offences("const a = require('node:child_process');"), ['import']);
    assert.deepEqual(offences('const src = `const c = require(\'child_process\'); c.spawn("x", { windowsHide: true })`;'), ['string']);
  });

  it('passes the wrapper, wrapper users and prose', () => {
    assert.deepEqual(offences("import cp from 'node:child_process';", 'scripts/lib/child-process.mjs'), []);
    assert.deepEqual(offences("import { spawn } from './lib/child-process.mjs';"), []);
    assert.deepEqual(offences("// import { spawn } from 'node:child_process';\nconst a = 1;"), []);
  });

  it('counts each unhidden use, so an already-baselined file cannot gain one', () => {
    assert.deepEqual(offences(`${load}spawn('a');`), ['import', 'unhidden-use']);
    assert.deepEqual(offences(`${load}spawn('a');\nspawn('b');`), ['import', 'unhidden-use', 'unhidden-use']);
  });

  it('judges a hook by its uses, including aliases and overrides', () => {
    const hook = '.claude/hooks/h.mjs';
    const judge = (body) => offences(load + body, hook);
    assert.deepEqual(judge("spawn('a', [], { windowsHide: true });"), []);
    assert.deepEqual(judge("spawn('a', [], { ...o, windowsHide: true });"), []);
    for (const bad of [
      "spawn('a', [], { cwd: 'x' });",
      "spawn('a', [], { windowsHide: true, ...o });",
      "spawn('a', [], { windowsHide: true, windowsHide: false });",
      'const run = spawn;',
    ]) assert.deepEqual(judge(bad), ['unhidden-use'], bad);
    assert.deepEqual(offences("import cp from 'node:child_process';\ncp.spawn('a');", hook), ['unhidden-use']);
    assert.deepEqual(offences("import { default as cp } from 'node:child_process';\ncp.spawn('a', [], { windowsHide: true });", hook), []);
    assert.deepEqual(offences("const c = require('child_process');", hook), ['import']);
  });

  it('this repo is at its baseline', () => {
    const baseline = JSON.parse(fs.readFileSync(path.join(REPO, '.hidden-spawn-baseline.json'), 'utf8'));
    assert.deepEqual(scanTree(REPO), { ids: baseline.ids, errors: [] });
  });

  it('FAILS on a new unhidden spawn, and on an unrecorded shrink', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hidden-spawns-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
    fs.mkdirSync(path.join(root, 'scripts'));
    const run = () => cp.spawnSync(process.execPath, [GATE], { cwd: root, encoding: 'utf8', windowsHide: true });
    const offender = path.join(root, 'scripts', 'new.mjs');

    assert.equal(run().status, 1, 'a missing baseline is not a pass');
    fs.writeFileSync(path.join(root, '.hidden-spawn-baseline.json'), JSON.stringify({ ids: [] }));
    assert.equal(run().status, 0);

    fs.writeFileSync(offender, "import { spawn } from 'node:child_process';\n");
    const grown = run();
    assert.equal(grown.status, 1);
    assert.match(grown.stderr, /DRIFT[\s\S]*scripts\/new\.mjs::import#1/);
    const json = cp.spawnSync(process.execPath, [GATE, '--json'], { cwd: root, encoding: 'utf8', windowsHide: true });
    assert.equal(json.status, 1);

    fs.writeFileSync(path.join(root, '.hidden-spawn-baseline.json'), JSON.stringify({ ids: ['scripts/gone.mjs::import#1'] }));
    fs.rmSync(offender, { recursive: true, maxRetries: 3, retryDelay: 50 });
    const shrunk = run();
    assert.equal(shrunk.status, 1);
    assert.match(shrunk.stderr, /ratchet DOWN/);
  });
});
