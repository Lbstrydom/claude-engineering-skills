/** Project-environment tool lookup (docs/plans/python-readiness-fixes.md, Fix 3). */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { venvToolCandidates } from '../scripts/lib/venv-tools.mjs';
import { runTool, coverageToolsFrom, setExecFileSync, resetExecFileSync } from '../scripts/lib/linter.mjs';
import { getProfileForFile } from '../scripts/lib/language-profiles.mjs';

const ruff = getProfileForFile('a.py').tools[0];
const root = path.resolve('some-root');

describe('venvToolCandidates', () => {
  const all = () => true;
  const rel = (list) => list.map((p) => path.relative(root, p).replaceAll('\\', '/'));
  it('win32: .venv before venv, Scripts/*.exe before the MSYS bin/', () => {
    assert.deepEqual(rel(venvToolCandidates('ruff', { root, platform: 'win32', exists: all })),
      ['.venv/Scripts/ruff.exe', '.venv/bin/ruff.exe', 'venv/Scripts/ruff.exe', 'venv/bin/ruff.exe']);
  });
  it('posix: bin/<cmd> only', () => {
    assert.deepEqual(rel(venvToolCandidates('ruff', { root, platform: 'linux', exists: all })), ['.venv/bin/ruff', 'venv/bin/ruff']);
  });
  it('lists only what exists, as absolute paths', () => {
    const got = venvToolCandidates('ruff', { root, platform: 'linux', exists: (p) => !p.includes('.venv') });
    assert.equal(got.length, 1);
    assert.ok(path.isAbsolute(got[0]));
  });
  it('a directory of that name is not a tool', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venv-dir-'));
    try {
      fs.mkdirSync(path.join(dir, '.venv', 'bin', 'ruff'), { recursive: true });
      assert.deepEqual(venvToolCandidates('ruff', { root: dir, platform: 'linux' }), []);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('the python tools are marked projectEnv', () => {
  it('ruff and its flake8 fallback', () => {
    assert.equal(ruff.projectEnv, 'python');
    assert.equal(ruff.fallback.projectEnv, 'python');
  });
});

describe('no_tool says where it looked', () => {
  after(() => resetExecFileSync());
  const run = (cfg) => { setExecFileSync(() => { throw new Error('ENOENT'); }); return runTool(cfg, ['a.py'], 'py'); };
  it('names the fallback chain', () => {
    const r = run(ruff);
    assert.equal(r.status, 'no_tool');
    assert.equal(r.stderr, 'ruff, flake8: not found in .venv, venv or on PATH');
    assert.equal(coverageToolsFrom([r])[0].projects[0].reason, r.stderr);
  });
  it('a tool with no project environment reads "not installed"', () => {
    const r = run({ id: 'x', kind: 'linter', command: 'x', args: ['.'], availabilityProbe: ['x', ['-v']], parser: 'parseRuffOutput' });
    assert.equal(r.stderr, 'not installed');
  });
});

// Real spawn: a stand-in executable inside a temp .venv, with PATH emptied.
describe('runTool runs the project environment executable (real spawn)', () => {
  const win = process.platform === 'win32';
  const exeName = win ? path.join('Scripts', 'ruff.exe') : path.join('bin', 'ruff');
  const report = JSON.stringify([{ filename: 'a.py', code: 'X1', message: 'ran', location: { row: 1 } }]);
  // win32: the stand-in is node itself, so the script arrives through args; posix: a shell script that ignores them.
  const cfg = { ...ruff, fallback: undefined, scopeToFiles: false, args: win ? ['-e', `console.log(${JSON.stringify(report)})`] : [] };
  const good = (file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (win) fs.copyFileSync(process.execPath, file);
    else fs.writeFileSync(file, `#!/bin/sh\necho '${report}'\n`, { mode: 0o755 });
  };
  const broken = (file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not an executable', { mode: 0o644 });
  };

  let dir; let cwd; let pathEnv;
  before(() => {
    resetExecFileSync();
    cwd = process.cwd();
    pathEnv = process.env.PATH;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venv-run-'));
    fs.writeFileSync(path.join(dir, 'a.py'), 'x = 1\n');
    process.chdir(dir);
    process.env.PATH = '';
  });
  after(() => {
    process.chdir(cwd);
    process.env.PATH = pathEnv;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it('finds ruff in .venv with nothing on PATH', () => {
    good(path.join(dir, '.venv', exeName));
    const r = runTool(cfg, ['a.py'], 'py');
    assert.equal(r.status, 'ok', r.stderr);
    assert.equal(r.findings[0].rule, 'X1');
  });

  it('a broken .venv candidate falls through to venv', () => {
    fs.rmSync(path.join(dir, '.venv'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    broken(path.join(dir, '.venv', exeName));
    good(path.join(dir, 'venv', exeName));
    const r = runTool(cfg, ['a.py'], 'py');
    assert.equal(r.status, 'ok', r.stderr);
  });

  it('only broken candidates and nothing on PATH is no_tool', () => {
    fs.rmSync(path.join(dir, 'venv'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    assert.equal(runTool(cfg, ['a.py'], 'py').status, 'no_tool');
  });
});
