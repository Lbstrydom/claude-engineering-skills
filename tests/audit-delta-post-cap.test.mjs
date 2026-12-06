/**
 * Gate contract: skills/audit-code/gate-contract.json id `post-cap-delta-off-by-default`.
 *
 * `audit-delta.mjs --post-cap` end to end over a real git repo, no spend (`--check-only` never calls the audit).
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'audit-delta.mjs');
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }).trim();
let root; let audited; const SID = 'audit-code-1-2';

const commit = (rel, body, msg) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), body); git(root, 'add', rel); git(root, 'commit', '-qm', msg);
  return git(root, 'rev-parse', 'HEAD');
};
const write = (rel, obj) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), typeof obj === 'string' ? obj : JSON.stringify(obj)); };
const run = (args, cwd = root) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
  let json = null; try { json = JSON.parse(r.stdout); } catch { /* not json */ }
  return { status: r.status, json, stderr: r.stderr };
};
const markCapped = () => write(`.audit/${SID}-r7-structural-card.json`, { version: 1 });
const markEvidence = (o = {}) => write('.audit/last-audit-run.json', { runId: 'run-12345678', auditedSha: audited, auditedTree: git(root, 'rev-parse', `${audited}^{tree}`), auditedBranch: 'feat', ts: '2026-12-06T09:00:00Z', ...o });
const sidResult = (o = {}) => write(`.audit/${SID}-r3-result.json`, { _cloudRunId: 'run-12345678', _auditedSha: audited, _diffBase: git(root, 'merge-base', 'main', audited), ...o });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-pcdelta-'));
  git(root, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, '.gitignore'), '.audit/\n'); git(root, 'add', '.gitignore');
  commit('README.md', 'x', 'base');
  git(root, 'switch', '-qc', 'feat');
  audited = commit('src/a.js', 'one\n', 'feature');
  markEvidence(); sidResult(); markCapped();
});

describe('audit-delta --post-cap', () => {
  test('off by default: exit 2 NOT_OPTED_IN, nothing audited', () => {
    commit('src/a.js', 'one\ntwo\n', 'after the cap');
    const r = run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']);
    assert.equal(r.status, 2); assert.equal(r.json.code, 'NOT_OPTED_IN');
  });
  test('invalid policy: exit 2 POLICY_INVALID naming the file', () => {
    write('.audit-loop/post-cap-delta.json', '{}');
    const r = run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']);
    assert.equal(r.status, 2); assert.equal(r.json.code, 'POLICY_INVALID');
  });
  test('--post-cap needs --sid and refuses --from', () => {
    write('.audit-loop/post-cap-delta.json', { enabled: true });
    assert.equal(run(['--post-cap', '--plan', 'p.md']).status, 1);
    assert.equal(run(['--post-cap', '--sid', SID, '--from', audited, '--plan', 'p.md']).status, 1);
  });
  test('opted in, HEAD is the audited commit: exit 0 NOTHING_AFTER_AUDIT, no Audit-Delta line', () => {
    write('.audit-loop/post-cap-delta.json', { enabled: true });
    const r = run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']);
    assert.deepEqual([r.status, r.json.code], [0, 'NOTHING_AFTER_AUDIT']);
    assert.doesNotMatch(r.stderr, /Audit-Delta:/);
  });
  test('opted in, one small commit after the audit: reaches runDelta from the marker sha (ELIGIBLE, no spend)', () => {
    write('.audit-loop/post-cap-delta.json', { enabled: true });
    commit('src/a.js', 'one\ntwo\n', 'after the cap');
    const r = run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']);
    assert.deepEqual([r.status, r.json.code], [0, 'ELIGIBLE'], r.stderr);
  });
  test('an audit that never stopped at a cap is not routed: exit 2 NOT_AT_CAP (R1 H4); a plan-sized card (round 4) is not a code cap', () => {
    write('.audit-loop/post-cap-delta.json', { enabled: true });
    commit('src/a.js', 'one\ntwo\n', 'after');
    fs.rmSync(path.join(root, `.audit/${SID}-r7-structural-card.json`), { force: true, recursive: true, maxRetries: 3, retryDelay: 50 });
    assert.deepEqual([run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']).json?.code], ['NOT_AT_CAP']);
    write(`.audit/${SID}-r4-structural-card.json`, {});
    assert.equal(run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']).json.code, 'NOT_AT_CAP');
    write(`.audit/${SID}-transcript-v2.json`, { rounds: [{ round: 1 }, { round: 2 }, { round: 3 }] });
    write(`.audit/${SID}-gemini-result-v2.json`, { gateDisposition: 'approve' });
    assert.equal(run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']).json.code, 'NOT_AT_CAP');
    write(`.audit/${SID}-gemini-result-v2.json`, { gateDisposition: 'blocked' });
    assert.equal(run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']).json.code, 'ELIGIBLE');
    // a round the gate never read (a CONTINUE ran after it) makes the blocked gate stale: by round number, not clock (R3/R5 H1)
    write(`.audit/${SID}-r8-result.json`, { _cloudRunId: 'run-12345678', _auditedSha: audited });
    assert.equal(run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']).json.code, 'NOT_AT_CAP');
    fs.rmSync(path.join(root, `.audit/${SID}-r8-result.json`), { force: true, recursive: true, maxRetries: 3, retryDelay: 50 });
    // a stale card: CONTINUE ran round 7 afterwards, so the card no longer describes the state
    fs.rmSync(path.join(root, `.audit/${SID}-gemini-result-v2.json`), { force: true, recursive: true, maxRetries: 3, retryDelay: 50 }); markCapped();
    write(`.audit/${SID}-r7-result.json`, { _cloudRunId: 'run-12345678', _auditedSha: audited });
    assert.equal(run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']).json.code, 'NOT_AT_CAP');
  });
  test('--head is refused with --post-cap: the route audits the checked-out HEAD (R1 H5)', () => {
    write('.audit-loop/post-cap-delta.json', { enabled: true });
    assert.equal(run(['--post-cap', '--sid', SID, '--head', 'HEAD~1', '--plan', 'p.md']).status, 1);
  });
  test('works from a subdirectory (repo root resolved once)', () => {
    write('.audit-loop/post-cap-delta.json', { enabled: true });
    commit('src/a.js', 'one\ntwo\n', 'after the cap');
    const r = run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only'], path.join(root, 'src'));
    assert.equal(r.json.code, 'ELIGIBLE');
  });
  test('a later audit overwrote the marker: exit 2 EVIDENCE_RUN_MISMATCH', () => {
    write('.audit-loop/post-cap-delta.json', { enabled: true });
    commit('src/a.js', 'one\ntwo\n', 'after the cap');
    markEvidence({ runId: 'run-other-999' });
    const r = run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']);
    assert.deepEqual([r.status, r.json.code], [2, 'EVIDENCE_RUN_MISMATCH']);
  });
  test('marker from another branch: exit 2 EVIDENCE_BRANCH_MISMATCH; detached HEAD: exit 1 UNRESOLVED_GIT_STATE', () => {
    write('.audit-loop/post-cap-delta.json', { enabled: true });
    commit('src/a.js', 'one\ntwo\n', 'after the cap');
    markEvidence({ auditedBranch: 'main' });
    assert.equal(run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']).json.code, 'EVIDENCE_BRANCH_MISMATCH');
    markEvidence(); git(root, 'checkout', '-q', '--detach');
    const r = run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']);
    assert.deepEqual([r.status, r.json.code], [1, 'UNRESOLVED_GIT_STATE']);
  });
  test('unknown SID: exit 1 NO_SID_RESULT; a path-shaped SID reads nothing', () => {
    write('.audit-loop/post-cap-delta.json', { enabled: true });
    commit('src/a.js', 'one\ntwo\n', 'after the cap');
    assert.equal(run(['--post-cap', '--sid', 'nope-1', '--plan', 'p.md', '--check-only']).json.code, 'NO_SID_RESULT');
    assert.equal(run(['--post-cap', '--sid', '../x', '--plan', 'p.md', '--check-only']).json.code, 'NO_SID_RESULT');
  });
  test('over audit-delta limits stays a refusal (exit 2 REFUSED), never a pass', () => {
    write('.audit-loop/post-cap-delta.json', { enabled: true });
    for (const n of ['b', 'c', 'd', 'e']) commit(`src/${n}.js`, 'x\n', n);
    const r = run(['--post-cap', '--sid', SID, '--plan', 'p.md', '--check-only']);
    assert.deepEqual([r.status, r.json.code], [2, 'REFUSED']);
  });
});
