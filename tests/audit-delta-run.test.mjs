/**
 * Orchestration of the delta audit over a REAL git repo with the audit call injected: eligibility is decided from git
 * facts, a refused delta spends nothing (the audit is never called), and only a PASS writes a record.
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runDelta } from '../scripts/lib/audit/delta-run.mjs';

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }).trim();
let root; let audited; let calls;

function commit(rel, body, msg) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), body);
  git(root, 'add', rel); git(root, 'commit', '-qm', msg);
  return git(root, 'rev-parse', 'HEAD');
}
const evidence = (sha, runId = 'run-12345678') => {
  fs.mkdirSync(path.join(root, '.audit'), { recursive: true });
  fs.writeFileSync(path.join(root, '.audit/last-audit-run.json'), JSON.stringify({ runId, auditedSha: sha, auditedTree: null, auditedBranch: 'x', ts: 'x' }));
};
const clean = { verdict: 'APPROVED', findings: [] };
const run = (o = {}) => runDelta({ root, from: audited, head: 'HEAD', planFile: 'plan.md', base: 'main', io: { runAudit: (a) => { calls.push(a); return { result: o.result ?? clean }; }, nowIso: '2026-12-06T10:00:00Z' }, ...o.args });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-delta-'));
  git(root, 'init', '-q', '-b', 'main');
  commit('README.md', 'x', 'base');
  git(root, 'switch', '-qc', 'feat');
  commit('src/a.js', 'one\n', 'feature');
  audited = commit('src/b.js', 'two\n', 'feature 2');
  evidence(audited);
  calls = [];
});

describe('runDelta', () => {
  test('a small in-scope fix after the audited sha passes, writes a record and prints the note', async () => {
    const head = commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run();
    assert.equal(r.code, 'PASS', JSON.stringify(r));
    assert.equal(r.exitCode, 0);
    assert.equal(calls.length, 1);
    assert.match(r.note, /^Audit-Delta: PASS /);
    const rec = JSON.parse(fs.readFileSync(path.join(root, `.audit/delta-${head.slice(0, 12)}.json`), 'utf8'));
    assert.equal(rec.headSha, head);
    assert.equal(rec.parent.runId, 'run-12345678');
    assert.deepEqual(calls[0].changed, ['src/a.js']);
    assert.match(fs.readFileSync(calls[0].patchFile, 'utf8'), /\+fixed/);
  });

  test('a refused delta never calls the audit and writes no record', async () => {
    commit('src/new.js', 'x\n', 'adds a file outside the audit scope');
    const r = await run();
    assert.equal(r.code, 'REFUSED');
    assert.equal(r.exitCode, 2);
    assert.equal(calls.length, 0);
    assert.deepEqual(fs.readdirSync(path.join(root, '.audit')).filter((f) => f.startsWith('delta-')), []);
  });

  test('out-of-scope passes only with a reason', async () => {
    commit('src/new.js', 'x\n', 'adds a file');
    const r = await run({ args: { allowNewFiles: 'extracted helper the fix needs' } });
    assert.equal(r.code, 'PASS');
  });

  test('no parent evidence -> refused, nothing spent', async () => {
    fs.rmSync(path.join(root, '.audit'), { recursive: true });
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run();
    assert.equal(r.code, 'REFUSED');
    assert.ok(r.refusals.some((x) => x.code === 'DELTA_PARENT_UNAUDITED'));
    assert.equal(calls.length, 0);
  });

  test('a merge from main inside the range -> refused', async () => {
    git(root, 'switch', '-q', 'main'); commit('other.txt', 'o', 'main moved');
    git(root, 'switch', '-q', 'feat'); git(root, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main');
    const r = await run();
    assert.ok(r.refusals.some((x) => x.code === 'DELTA_HAS_MERGE'));
    assert.equal(calls.length, 0);
  });

  test('a FAIL delta exits 5, writes no record', async () => {
    commit('src/a.js', 'one\nbad\n', 'fix');
    const r = await run({ result: { findings: [{ severity: 'HIGH' }] } });
    assert.equal(r.code, 'FAIL');
    assert.equal(r.exitCode, 5);
    assert.deepEqual(fs.readdirSync(path.join(root, '.audit')).filter((f) => f.startsWith('delta-')), []);
  });

  test('an INCOMPLETE delta audit exits 3, never a pass, no record', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run({ result: { verdict: 'INCOMPLETE', findings: [] } });
    assert.equal(r.code, 'UNMEASURED');
    assert.equal(r.exitCode, 3);
    assert.deepEqual(fs.readdirSync(path.join(root, '.audit')).filter((f) => f.startsWith('delta-')), []);
  });

  test('a delta can chain on a delta record, and depth/cumulative carry', async () => {
    const h1 = commit('src/a.js', 'one\nfixed\n', 'fix 1');
    assert.equal((await run()).code, 'PASS');
    commit('src/a.js', 'one\nfixed\nmore\n', 'fix 2');
    const r = await run({ args: { from: h1 } });
    assert.equal(r.code, 'PASS', JSON.stringify(r));
    assert.equal(r.record.depth, 2);
    assert.equal(r.record.parent.runId, 'run-12345678');
    commit('src/a.js', 'one\nfixed\nmore\nmore2\n', 'fix 3');
    const h2 = r.record.headSha;
    const third = await run({ args: { from: h2 } });
    assert.ok(third.refusals.some((x) => x.code === 'DELTA_CHAIN_TOO_LONG'));
  });

  test('--check-only decides eligibility without calling the audit', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run({ args: { checkOnly: true } });
    assert.equal(r.code, 'ELIGIBLE');
    assert.equal(r.exitCode, 0);
    assert.equal(calls.length, 0);
  });

  test('an unknown from sha is an error, not a pass', async () => {
    const r = await run({ args: { from: 'f'.repeat(40) } });
    assert.equal(r.code, 'ERROR');
    assert.equal(r.exitCode, 1);
  });
});
