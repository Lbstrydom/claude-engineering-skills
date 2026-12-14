/** Debt rows 45586f3a, b53fd10f, b9a5104a (backlog C4; Louis: fix, do not accept). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REGISTRY, runProbe } from '../scripts/lib/doctor/registry.mjs';
import { CHECKS } from '../scripts/maintenance-checks.mjs';
import { ignoredEnvLines } from '../scripts/lib/load-shared-env.mjs';

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4-three-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
};

/** Load the env layers in a child whose cwd and HOME are temp dirs. */
function loadIn(t, { local, shared }) {
  const cwd = tmp(t);
  const home = tmp(t);
  if (local !== undefined) fs.writeFileSync(path.join(cwd, '.env'), local);
  if (shared !== undefined) fs.writeFileSync(path.join(home, '.audit-loop.env'), shared);
  const loader = pathToFileURL(path.resolve('scripts/lib/load-shared-env.mjs')).href;
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home };
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(loader)}); m.loadSharedEnv();`], { cwd, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stderr;
}

test('an ignored env line is named by number, never by content, in either layer', (t) => {
  const bad = 'GOOD=1\n# note\nSECRETTOKEN sk-do-not-print\n';
  for (const layer of ['local', 'shared']) {
    const err = loadIn(t, { [layer]: bad });
    assert.match(err, /line 3 .*ignored/, layer);
    assert.doesNotMatch(err, /sk-do-not-print|SECRETTOKEN/, layer);
  }
});

test('comments, export, colon syntax and quoted multiline values are not reported', (t) => {
  const fine = 'export A=1\nB: 2\n\n# c\nC="first\nsecond line without equals\nlast" # tail\nD=\'x\'\nE=\nF: \nG="a\\\\"\n';
  assert.deepEqual(ignoredEnvLines('A="x\\\\"\nbroken\n'), [2]);
  assert.doesNotMatch(loadIn(t, { local: fine, shared: fine }), /ignored/);
});

test('doctor re-sync hints follow the repository package manager', async (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"c","packageManager":"pnpm@9.0.0"}');
  const probe = REGISTRY.find((p) => p.id === 'sync/manifest-hydration');
  const fork = tmp(t);
  fs.writeFileSync(path.join(fork, 'package.json'), '{"name":"b","repository":"https://github.com/someone/some-fork.git"}');
  const r = await runProbe(probe, { bundleRoot: fork, subjectRoot: dir, fs, cloud: false });
  assert.match(r.fix, /pnpm dlx github:someone\/some-fork \./);
  assert.doesNotMatch(r.fix, /[<>]/);
  assert.doesNotMatch(r.fix, /\bnpx\b/);
});

test('no registered doctor fix hard-codes npx', () => {
  assert.deepEqual(REGISTRY.filter((p) => /\bnpx\b/.test(p.fix)).map((p) => p.id), []);
});

test('the runbook table and CHECKS list the same checks', () => {
  const rows = fs.readFileSync('docs/runbooks/local-maintenance-checks.md', 'utf8')
    .split('\n').map((l) => /^\| `([a-z-]+)`/.exec(l)?.[1]).filter(Boolean);
  assert.deepEqual([...rows].sort(), CHECKS.map((c) => c.key).sort());
});
