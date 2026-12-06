/**
 * Orchestration of the delta audit over a REAL git repo with the audit call injected: eligibility is decided from git
 * facts, a refused delta spends nothing (the audit is never called), and only a PASS writes a record. Every audit-r1
 * finding on the first cut (unverified evidence, scope guessed from a caller base, chain reset by a second path, audit
 * of a different checkout, ignored subprocess failure, ambiguous path parsing) has a case here.
 */
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runDelta, parseNumstatZ } from '../scripts/lib/audit/delta-run.mjs';

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }).trim();
let root; let audited; let calls;

function commit(rel, body, msg) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), body);
  git(root, 'add', rel); git(root, 'commit', '-qm', msg);
  return git(root, 'rev-parse', 'HEAD');
}
const treeOf = (sha) => git(root, 'rev-parse', `${sha}^{tree}`);
const evidence = (sha, o = {}) => {
  fs.mkdirSync(path.join(root, '.audit'), { recursive: true });
  fs.writeFileSync(path.join(root, '.audit/last-audit-run.json'), JSON.stringify({ runId: 'run-12345678', auditedSha: sha, auditedTree: treeOf(sha), auditedBranch: 'feat', ts: '2026-12-06T09:00:00Z', ...o }));
};
const deltaRecords = () => fs.readdirSync(path.join(root, '.audit')).filter((f) => f.startsWith('delta-'));
const resultFor = (o = {}) => {
  const sha = git(root, 'rev-parse', 'HEAD');
  return { verdict: 'PASS', findings: [], runStatus: 'complete', _coverage: { status: 'complete', gate: 'pass' }, _auditedSha: sha, _auditedTree: treeOf(sha), ...o };
};
const run = (o = {}) => runDelta({
  root, from: audited, head: 'HEAD', planFile: 'plan.md', base: git(root, 'merge-base', 'main', audited),
  io: { runAudit: (a) => { calls.push(a); return o.audit ? o.audit(a) : { result: o.result ?? resultFor(), status: 0 }; }, nowIso: '2026-12-06T10:00:00Z' },
  ...o.args,
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-delta-'));
  git(root, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, '.gitignore'), '.audit/\n'); git(root, 'add', '.gitignore');
  commit('README.md', 'x', 'base');
  git(root, 'switch', '-qc', 'feat');
  commit('src/a.js', 'one\n', 'feature');
  audited = commit('src/b.js', 'two\n', 'feature 2');
  evidence(audited);
  calls = [];
});

describe('runDelta', () => {
  test('a small in-scope fix after the audited sha passes, writes an immutable record keyed parent+head, prints the note', async () => {
    const head = commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run();
    assert.equal(r.code, 'PASS', JSON.stringify(r));
    assert.equal(r.exitCode, 0);
    assert.match(r.note, /^Audit-Delta: PASS /);
    const rec = JSON.parse(fs.readFileSync(path.join(root, `.audit/delta-${audited.slice(0, 12)}-${head.slice(0, 12)}.json`), 'utf8'));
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
    assert.deepEqual(deltaRecords(), []);
  });

  test('out-of-scope passes only with a reason, and the reason is recorded', async () => {
    commit('src/new.js', 'x\n', 'adds a file');
    const r = await run({ args: { allowNewFiles: 'extracted helper the fix needs' } });
    assert.equal(r.code, 'PASS');
    assert.equal(r.record.allowReason, 'extracted helper the fix needs');
  });

  test('no parent evidence -> refused, nothing spent', async () => {
    fs.rmSync(path.join(root, '.audit'), { recursive: true, maxRetries: 3, retryDelay: 50 });
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run();
    assert.equal(r.code, 'REFUSED');
    assert.ok(r.refusals.some((x) => x.code === 'DELTA_PARENT_UNAUDITED'));
    assert.equal(calls.length, 0);
  });

  test('parent evidence that is not its writer\'s contract is not evidence (bad tree, run id, time)', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    for (const bad of [{ auditedTree: null }, { auditedTree: 'e'.repeat(40) }, { runId: 'x' }, { ts: 'not a time' }]) {
      evidence(audited, bad);
      const r = await run();
      assert.equal(r.code, 'REFUSED', JSON.stringify(bad));
      assert.ok(r.refusals.some((x) => x.code === 'DELTA_PARENT_UNAUDITED'));
    }
    assert.equal(calls.length, 0);
  });

  test('scope comes from the parent audit\'s own recorded base, not the caller\'s; a disagreeing --base is an error', async () => {
    const mid = git(root, 'rev-parse', 'HEAD~1'); // src/a.js's commit: a base that would shrink the scope to src/b.js only
    fs.writeFileSync(path.join(root, '.audit/p-r1-result.json'), JSON.stringify({ _cloudRunId: 'run-12345678', _diffBase: 'main' }));
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run({ args: { base: mid } });
    assert.equal(r.code, 'ERROR');
    assert.match(r.error, /disagrees/);
    assert.equal((await run({ args: { base: null } })).code, 'PASS');
  });

  test('a base that MOVED after the parent audit does not widen the scope (merge-base, not the ref tip)', async () => {
    git(root, 'switch', '-q', 'main'); commit('src/new.js', 'on main\n', 'main adds a file after the audit');
    git(root, 'switch', '-q', 'feat');
    commit('src/new.js', 'on feat\n', 'the delta adds the same name');
    const r = await run();
    assert.equal(r.code, 'REFUSED');
    assert.ok(r.refusals.some((x) => x.code === 'DELTA_OUT_OF_SCOPE'));
  });

  test('the recorded scope names its base commit and where it came from', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run();
    assert.equal(r.record.scope.source, 'caller-base');
    assert.match(r.record.scope.base, /^[0-9a-f]{40}$/);
  });

  test('evidence with no branch disposition is not the writer\'s contract', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const ev = JSON.parse(fs.readFileSync(path.join(root, '.audit/last-audit-run.json'), 'utf8')); delete ev.auditedBranch;
    fs.writeFileSync(path.join(root, '.audit/last-audit-run.json'), JSON.stringify(ev));
    assert.equal((await run()).code, 'REFUSED');
  });

  test('a skip-worktree file means a clean status cannot be trusted: error, nothing spent', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    git(root, 'update-index', '--skip-worktree', 'src/a.js');
    const r = await run();
    assert.equal(r.code, 'ERROR');
    assert.match(r.error, /skip-worktree/);
    assert.equal(calls.length, 0);
  });

  test('an existing identical record is reported as it is; a conflicting or corrupt one is refused, never overwritten', async () => {
    const head = commit('src/a.js', 'one\nfixed\n', 'fix');
    assert.equal((await run()).code, 'PASS');
    const again = await run();
    assert.equal(again.code, 'PASS');
    const f = path.join(root, `.audit/delta-${audited.slice(0, 12)}-${head.slice(0, 12)}.json`);
    fs.writeFileSync(f, '{ torn');
    const bad = await run();
    assert.equal(bad.code, 'ERROR');
    assert.equal(fs.readFileSync(f, 'utf8'), '{ torn');
  });

  test('with no recorded parent result and no --base the scope is not guessed', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run({ args: { base: null } });
    assert.equal(r.code, 'ERROR');
    assert.match(r.error, /--base/);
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
    const r = await run({ result: resultFor({ findings: [{ severity: 'HIGH' }] }) });
    assert.equal(r.code, 'FAIL');
    assert.equal(r.exitCode, 5);
    assert.deepEqual(deltaRecords(), []);
  });

  test('an INCOMPLETE audit, an empty {} result and a missing result are exit 3, never a pass', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    for (const result of [resultFor({ verdict: 'INCOMPLETE', runStatus: 'incomplete' }), {}, null]) {
      const r = await run({ audit: () => ({ result, status: 0 }) });
      assert.equal(r.code, 'UNMEASURED');
      assert.equal(r.exitCode, 3);
    }
    assert.deepEqual(deltaRecords(), []);
  });

  test('a nonzero or missing audit exit is never a pass, even with a clean-looking result file', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    for (const status of [1, 3, 4, null, undefined]) {
      const r = await run({ audit: () => ({ result: resultFor(), status }) });
      assert.equal(r.code, 'UNMEASURED', `status ${status}`);
    }
    assert.deepEqual(deltaRecords(), []);
  });

  test('the audit session id is always generated: a caller-supplied sid cannot name another audit patch or result', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const victim = path.join(root, '.audit/fixed-sid-r1-result.json');
    fs.writeFileSync(victim, '{"someone elses":true}');
    const r = await run({ args: { sid: 'fixed-sid' } });
    assert.equal(r.code, 'PASS');
    assert.notEqual(calls[0].sid, 'fixed-sid');
    assert.match(calls[0].sid, /^audit-delta-[0-9a-f]{8}-[0-9a-f-]{36}$/);
    assert.equal(fs.readFileSync(victim, 'utf8'), '{"someone elses":true}');
  });

  test('an audit that read a different sha or tree than the head is not a pass', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    assert.equal((await run({ result: resultFor({ _auditedSha: audited }) })).code, 'UNMEASURED');
    assert.equal((await run({ result: resultFor({ _auditedTree: 'e'.repeat(40) }) })).code, 'UNMEASURED');
  });

  test('--head that is not the checked-out HEAD, or a dirty tree, is an error (the audit reads the working tree)', async () => {
    const h = commit('src/a.js', 'one\nfixed\n', 'fix');
    commit('src/a.js', 'one\nfixed\nmore\n', 'fix 2');
    assert.equal((await run({ args: { head: h } })).code, 'ERROR');
    fs.writeFileSync(path.join(root, 'src/a.js'), 'dirty\n');
    const r = await run();
    assert.equal(r.code, 'ERROR');
    assert.match(r.error, /not clean/);
    assert.equal(calls.length, 0);
  });

  test('the checkout moving while the audit runs is not a pass', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run({ audit: () => { fs.writeFileSync(path.join(root, 'src/a.js'), 'changed under the audit\n'); return { result: resultFor(), status: 0 }; } });
    assert.equal(r.code, 'UNMEASURED');
  });

  test('a delta can chain on a delta record; depth carries and a third is refused', async () => {
    const h1 = commit('src/a.js', 'one\nfixed\n', 'fix 1');
    assert.equal((await run()).code, 'PASS');
    const h2 = commit('src/a.js', 'one\nfixed\nmore\n', 'fix 2');
    const r = await run({ args: { from: h1 } });
    assert.equal(r.code, 'PASS', JSON.stringify(r));
    assert.equal(r.record.depth, 2);
    commit('src/a.js', 'one\nfixed\nmore\nmore2\n', 'fix 3');
    assert.ok((await run({ args: { from: h2 } })).refusals.some((x) => x.code === 'DELTA_CHAIN_TOO_LONG'));
  });

  test('a second, shorter path to the same head cannot reset the chain depth', async () => {
    const h1 = commit('src/a.js', 'one\nfixed\n', 'fix 1');
    await run();
    const h2 = commit('src/a.js', 'one\nfixed\nmore\n', 'fix 2');
    assert.equal((await run({ args: { from: h1 } })).code, 'PASS');           // A->B->C: depth 2 record keyed B..C
    assert.equal((await run({ args: { from: audited } })).code, 'PASS');       // A->C directly: depth 1 record keyed A..C, must not overwrite
    assert.equal(deltaRecords().length, 3);
    commit('src/a.js', 'one\nfixed\nmore\nx\n', 'fix 3');
    const r = await run({ args: { from: h2 } });
    assert.ok(r.refusals.some((x) => x.code === 'DELTA_CHAIN_TOO_LONG'), JSON.stringify(r));
  });

  test('a patch over the byte cap is refused before the audit, however few lines', async () => {
    commit('src/a.js', `${'x'.repeat(250_000)}\n`, 'one huge line');
    const r = await run();
    assert.equal(r.code, 'REFUSED');
    assert.ok(r.refusals.some((x) => x.code === 'DELTA_OVER_SIZE'));
    assert.equal(calls.length, 0);
  });

  test('a file whose name contains " => " is its own path, not a rename (literal arrow, in scope check)', { skip: process.platform === 'win32' ? 'NTFS cannot hold > in a name; parseNumstatZ covers the record shape' : false }, async () => {
    commit('src/a => b.js', 'x\n', 'weird name');
    const r = await run();
    assert.equal(r.code, 'REFUSED');
    assert.deepEqual(r.refusals.find((x) => x.code === 'DELTA_OUT_OF_SCOPE').paths, ['src/a => b.js']);
  });

  test('--check-only decides eligibility without calling the audit (a dirty tree is allowed to be asked)', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run({ args: { checkOnly: true } });
    assert.equal(r.code, 'ELIGIBLE');
    assert.equal(calls.length, 0);
  });

  test('an unknown from sha is an error, not a pass', async () => {
    const r = await run({ args: { from: 'f'.repeat(40) } });
    assert.equal(r.code, 'ERROR');
    assert.equal(r.exitCode, 1);
  });
});

describe('parseNumstatZ', () => {
  test('plain, binary, rename and arrow-in-name records', () => {
    const out = ['1\t2\tsrc/a.js', '-\t-\timg.png', '3\t0\t', 'old/x.js', 'new/x.js', '1\t1\ta => b.js', ''].join('\0');
    assert.deepEqual(parseNumstatZ(out), [
      { path: 'src/a.js', added: 1, deleted: 2 },
      { path: 'img.png', added: null, deleted: null },
      { path: 'new/x.js', oldPath: 'old/x.js', added: 3, deleted: 0 },
      { path: 'a => b.js', added: 1, deleted: 1 },
    ]);
  });
  test('a malformed record throws rather than being skipped', () => {
    assert.throws(() => parseNumstatZ('garbage\0'), /unparseable/);
  });
});

describe('audit-r3 findings', () => {
  test('an explicit --base that is not an ancestor of the audited sha is an error, not a silently older merge-base', async () => {
    git(root, 'switch', '-q', 'main'); const other = commit('side.txt', 's', 'main side');
    git(root, 'switch', '-q', 'feat');
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run({ args: { base: other } });
    assert.equal(r.code, 'ERROR');
    assert.match(r.error, /not an ancestor/);
  });

  test('a partial or fabricated chain record is ignored, never defaulted into parent evidence', async () => {
    const h1 = commit('src/a.js', 'one\nfixed\n', 'fix 1');
    commit('src/a.js', 'one\nfixed\nmore\n', 'fix 2');
    fs.writeFileSync(path.join(root, `.audit/delta-${audited.slice(0, 12)}-${h1.slice(0, 12)}.json`), JSON.stringify({ kind: 'audit-delta/v1', headSha: h1, parent: { runId: 'run-12345678' } }));
    const r = await run({ args: { from: h1 } });
    assert.equal(r.code, 'REFUSED');
    assert.ok(r.refusals.some((x) => x.code === 'DELTA_PARENT_UNAUDITED'));
  });

  test('re-running an identical, already-recorded delta reuses the record and buys no second audit', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    assert.equal((await run()).code, 'PASS');
    const n = calls.length;
    const again = await run();
    assert.equal(again.code, 'PASS');
    assert.equal(again.reused, true);
    assert.equal(calls.length, n);
  });

  test('a non-ASCII file name is compared exactly (NUL-delimited on both sides of the scope check)', async () => {
    const first = commit('src/caf\u00e9.js', 'a\n', 'accented');
    evidence(first);
    audited = first;
    commit('src/caf\u00e9.js', 'a\nb\n', 'fix accented');
    const r = await run();
    assert.equal(r.code, 'PASS', JSON.stringify(r));
  });
});

describe('audit-r4 findings', () => {
  test('a branch NAME that is not an ancestor of the audited sha is an error too (no silent merge-base), with the fork-point remedy', async () => {
    git(root, 'switch', '-q', 'main'); commit('side.txt', 's', 'main side');
    git(root, 'switch', '-q', 'feat');
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run({ args: { base: 'main' } });
    assert.equal(r.code, 'ERROR');
    assert.match(r.error, /git merge-base main/);
  });

  test('a chain record whose headTree is not the real tree of its head is ignored', async () => {
    const h1 = commit('src/a.js', 'one\nfixed\n', 'fix 1');
    assert.equal((await run()).code, 'PASS');
    const f = path.join(root, `.audit/delta-${audited.slice(0, 12)}-${h1.slice(0, 12)}.json`);
    const rec = JSON.parse(fs.readFileSync(f, 'utf8')); rec.headTree = 'e'.repeat(40);
    fs.writeFileSync(f, JSON.stringify(rec));
    commit('src/a.js', 'one\nfixed\nmore\n', 'fix 2');
    const r = await run({ args: { from: h1 } });
    assert.ok(r.refusals.some((x) => x.code === 'DELTA_PARENT_UNAUDITED'));
  });

  test('a record made under a different parent run is NOT reused: it conflicts and is refused, not reported as current', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    assert.equal((await run()).code, 'PASS');
    evidence(audited, { runId: 'run-87654321' });
    const r = await run();
    assert.equal(r.code, 'ERROR');
    assert.equal(r.reused, undefined);
  });

  test('a range already being audited refuses a second invocation, and the lock is released after a run', async () => {
    const head = commit('src/a.js', 'one\nfixed\n', 'fix');
    const lock = path.join(root, `.audit/delta-${audited.slice(0, 12)}-${head.slice(0, 12)}.json.lock`);
    fs.writeFileSync(lock, '');
    const busy = await run();
    assert.equal(busy.code, 'ERROR');
    assert.match(busy.error, /another delta audit/);
    assert.equal(calls.length, 0);
    fs.rmSync(lock, { recursive: true, maxRetries: 3, retryDelay: 50 });
    assert.equal((await run()).code, 'PASS');
    assert.equal(fs.existsSync(lock), false);
  });

  test('the lock is released when the audit throws', async () => {
    const head = commit('src/a.js', 'one\nfixed\n', 'fix');
    await assert.rejects(run({ audit: () => { throw new Error('boom'); } }));
    assert.equal(fs.existsSync(path.join(root, `.audit/delta-${audited.slice(0, 12)}-${head.slice(0, 12)}.json.lock`)), false);
  });
});

describe('audit-r5 findings', () => {
  test('a conflicting or torn existing record is refused BEFORE any audit is bought', async () => {
    const head = commit('src/a.js', 'one\nfixed\n', 'fix');
    fs.writeFileSync(path.join(root, `.audit/delta-${audited.slice(0, 12)}-${head.slice(0, 12)}.json`), '{ torn');
    const r = await run();
    assert.equal(r.code, 'ERROR');
    assert.equal(calls.length, 0);
  });

  test('a record published while this invocation waited for the lock is reused, not re-audited', async () => {
    const head = commit('src/a.js', 'one\nfixed\n', 'fix');
    assert.equal((await run()).code, 'PASS');
    const n = calls.length;
    const rec = path.join(root, `.audit/delta-${audited.slice(0, 12)}-${head.slice(0, 12)}.json`);
    const saved = fs.readFileSync(rec, 'utf8');
    fs.rmSync(rec, { recursive: true, maxRetries: 3, retryDelay: 50 });
    // Simulate A seeing no record, then B publishing before A takes the lock: the first read is empty, the late one is not.
    const realRead = fs.readFileSync; let reads = 0;
    fs.readFileSync = (p, ...a) => { if (String(p) === rec && reads++ === 0) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } return realRead(p, ...a); };
    fs.writeFileSync(rec, saved);
    try { const r = await run(); assert.equal(r.reused, true); } finally { fs.readFileSync = realRead; }
    assert.equal(calls.length, n);
  });
});

describe('final-review (Gemini) findings', () => {
  const marker = () => path.join(root, '.audit/last-audit-run.json');
  test('the parent gate-evidence marker survives an audit that overwrites it, on PASS, FAIL and a throw', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const before = fs.readFileSync(marker(), 'utf8');
    const clobber = (result) => () => { fs.writeFileSync(marker(), '{"runId":"delta-run-clobber"}'); return { result, status: 0 }; };
    assert.equal((await run({ audit: clobber(resultFor()) })).code, 'PASS');
    assert.equal(fs.readFileSync(marker(), 'utf8'), before);
    fs.rmSync(path.join(root, '.audit'), { force: true, recursive: true, maxRetries: 3, retryDelay: 50 }); evidence(audited);
    assert.equal((await run({ audit: clobber(resultFor({ findings: [{ severity: 'HIGH' }] })) })).code, 'FAIL');
    assert.equal(fs.readFileSync(marker(), 'utf8'), before);
    await assert.rejects(run({ audit: () => { fs.writeFileSync(marker(), 'x'); throw new Error('boom'); } }));
    assert.equal(fs.readFileSync(marker(), 'utf8'), before);
  });

  test('a recorded 40-char base and the same commit spelled as a ref or short sha agree', async () => {
    const full = git(root, 'merge-base', 'main', audited);
    fs.writeFileSync(path.join(root, '.audit/p-r1-result.json'), JSON.stringify({ _cloudRunId: 'run-12345678', _diffBase: full }));
    commit('src/a.js', 'one\nfixed\n', 'fix');
    assert.equal((await run({ args: { base: full.slice(0, 8) } })).code, 'PASS');
  });
});

describe('audit-r6 findings', () => {
  test('a marker that cannot be restored is an error and writes no record', async () => {
    const head = commit('src/a.js', 'one\nfixed\n', 'fix');
    const marker = path.join(root, '.audit/last-audit-run.json');
    const r = await run({ audit: () => { fs.rmSync(marker, { force: true, recursive: true, maxRetries: 3, retryDelay: 50 }); fs.mkdirSync(marker); return { result: resultFor(), status: 0 }; } }); // a directory where the file was: the restore cannot succeed
    assert.equal(r.code, 'ERROR');
    assert.match(r.error, /could not be restored/);
    assert.equal(fs.existsSync(path.join(root, `.audit/delta-${audited.slice(0, 12)}-${head.slice(0, 12)}.json`)), false);
  });

  test('a marker that exists but cannot be read is not treated as absent: error before any audit', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const marker = path.join(root, '.audit/last-audit-run.json');
    fs.rmSync(marker, { force: true, recursive: true, maxRetries: 3, retryDelay: 50 }); fs.mkdirSync(marker);
    const r = await run();
    assert.equal(calls.length, 0);
    assert.ok(['ERROR', 'REFUSED'].includes(r.code));
  });
});

describe('audit-r7 findings', () => {
  test('an audit that throws AND a marker that cannot be restored reports both, not just the throw', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const marker = path.join(root, '.audit/last-audit-run.json');
    const r = await run({ audit: () => { fs.rmSync(marker, { force: true, recursive: true, maxRetries: 3, retryDelay: 50 }); fs.mkdirSync(marker); throw new Error('boom'); } });
    assert.equal(r.code, 'ERROR');
    assert.match(r.error, /boom/);
    assert.match(r.error, /could not be restored/);
  });
});

describe('expectRunId pins the parent to the run the caller checked (post-cap routing, R1 H2)', () => {
  test('a marker replaced by another run for the same audited commit is refused, never extended', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    evidence(audited, { runId: 'run-replaced-99' });
    const r = await run({ args: { expectRunId: 'run-12345678', checkOnly: true } });
    assert.equal(r.code, 'REFUSED');
    assert.ok(r.refusals.some((x) => x.code === 'DELTA_PARENT_UNAUDITED'));
    assert.equal(calls.length, 0);
  });
  test('a delta chain of an older audit is not extended under a different run id (R2 H1/H4)', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const ok = await run();
    assert.equal(ok.code, 'PASS');
    const head = git(root, 'rev-parse', 'HEAD');
    commit('src/a.js', 'one\nfixed\nmore\n', 'fix 2');
    // another run's chain is not this parent, and with no marker for the new run the head reads unaudited ...
    const pinned = await runDelta({ root, from: head, head: 'HEAD', planFile: 'plan.md', expectRunId: 'run-other-999', checkOnly: true, io: { runAudit: () => { throw new Error('no spend'); } } });
    assert.equal(pinned.code, 'REFUSED');
    // ... but a valid marker for the NEW run on that same head is still honoured (R3 H2/M1)
    evidence(head, { runId: 'run-other-999' });
    const viaMarker = await runDelta({ root, from: head, head: 'HEAD', planFile: 'plan.md', base: git(root, 'merge-base', 'main', head), expectRunId: 'run-other-999', checkOnly: true, io: { runAudit: () => { throw new Error('no spend'); } } });
    assert.equal(viaMarker.code, 'ELIGIBLE');
    evidence(head, { runId: 'run-12345678' });
    const same = await runDelta({ root, from: head, head: 'HEAD', planFile: 'plan.md', expectRunId: 'run-12345678', checkOnly: true, io: { runAudit: () => { throw new Error('no spend'); } } });
    assert.equal(same.code, 'ELIGIBLE');
  });
  test('the matching run id is accepted (the pin is not a blanket refusal)', async () => {
    commit('src/a.js', 'one\nfixed\n', 'fix');
    const r = await run({ args: { expectRunId: 'run-12345678', checkOnly: true } });
    assert.equal(r.code, 'ELIGIBLE');
  });
});
