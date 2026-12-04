/**
 * @fileoverview The sharded full suite's contract (docs/plans/ci-full-suite-sharding.md): the plan places every test file in
 * exactly one shard, the checks that say so FAIL on a seeded gap and a seeded duplicate (negative controls), a shard run
 * refuses a selection that differs from its slice, and full-suite.yml wires the pieces so the one required check
 * (`full-suite`) is green only when every shard is.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import {
  DEFAULT_WEIGHT_MS, listTestFiles, parseShardSpec, planFingerprint, planForCheckout, planShards, verifyPartition, weightsFromHeavyList,
} from '../scripts/lib/test-shards.mjs';
import { finishRun } from '../scripts/run-tests.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const wf = parse(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'full-suite.yml'), 'utf8'));

describe('planShards: exactly-once placement', () => {
  const files = Array.from({ length: 50 }, (_, i) => `tests/f${String(i).padStart(2, '0')}.test.mjs`);
  const weights = new Map([[files[3], 90_000], [files[7], 60_000], [files[9], 1_000]]);

  it('every file lands in exactly one shard, for several shard counts', () => {
    for (const count of [1, 2, 3, 4, 7, 50, 60]) {
      const shards = planShards({ files, count, weights });
      assert.equal(shards.length, count);
      assert.deepEqual(verifyPartition({ files, shards }), { ok: true, missing: [], duplicated: [], unknown: [] }, `count ${count}`);
    }
  });

  it('is deterministic: the input order and a repeat never change the plan', () => {
    const a = planShards({ files, count: 4, weights });
    assert.deepEqual(planShards({ files: [...files].reverse(), count: 4, weights }), a);
    assert.deepEqual(planShards({ files, count: 4, weights }), a);
  });

  it('balances recorded weights: the heaviest shard is within one largest file of the lightest', () => {
    const shards = planShards({ files, count: 4, weights });
    const load = shards.map((s) => s.reduce((n, f) => n + (weights.get(f) ?? DEFAULT_WEIGHT_MS), 0));
    assert.ok(Math.max(...load) - Math.min(...load) <= 90_000, `loads ${load}`);
    assert.notEqual(shards.findIndex((s) => s.includes(files[3])), shards.findIndex((s) => s.includes(files[7])), 'the two heaviest files are split');
  });

  it('a file added later is placed with no edit to any list', () => {
    const more = [...files, 'tests/zz-new.test.mjs'];
    assert.equal(verifyPartition({ files: more, shards: planShards({ files: more, count: 4, weights }) }).ok, true);
  });

  it('rejects a bad count and a duplicated input', () => {
    assert.throws(() => planShards({ files, count: 0 }), /positive integer/);
    assert.throws(() => planShards({ files: [files[0], files[0]], count: 2 }), /duplicates/);
  });
});

describe('verifyPartition: the guard fires on a gap and on a duplicate (negative controls)', () => {
  const files = ['a', 'b', 'c'];
  it('a file in no shard', () => assert.deepEqual(verifyPartition({ files, shards: [['a'], ['b']] }).missing, ['c']));
  it('a file in two shards', () => assert.deepEqual(verifyPartition({ files, shards: [['a', 'b'], ['b', 'c']] }).duplicated, ['b']));
  it('a name that is not a test file', () => assert.deepEqual(verifyPartition({ files, shards: [['a', 'b', 'c', 'ghost']] }).unknown, ['ghost']));
  it('no files at all is not a pass (vacuous-pass guard)', () => assert.equal(verifyPartition({ files: [], shards: [[]] }).ok, false));
});

describe('the real tree', () => {
  const count = Number(wf.env.SHARD_COUNT);
  const cwd = process.cwd();
  it('listTestFiles sees the suite, and planForCheckout covers it exactly once at the workflow\'s own shard count', () => {
    process.chdir(ROOT);
    try {
      const p = planForCheckout({ count });
      assert.ok(p.files.length > 500, `only ${p.files.length} files found`);
      assert.equal(verifyPartition({ files: p.files, shards: p.shards }).ok, true);
      assert.deepEqual(listTestFiles(), p.files);
      assert.ok(p.shards.every((s) => s.length > 0));
    } finally { process.chdir(cwd); }
  });
  it('the heavy list contributes weights (the positive control for the balance above)', () => {
    const w = weightsFromHeavyList(JSON.parse(fs.readFileSync(path.join(ROOT, '.test-tiers.json'), 'utf8')));
    assert.ok(w.size > 10 && [...w.values()].every((v) => v > 0));
  });
});

describe('planForCheckout fails closed, so runners cannot plan different partitions', () => {
  const readdir = () => ['a.test.mjs', 'b.test.mjs', 'c.test.mjs'];
  const list = JSON.stringify({ heavy: [{ file: 'tests/b.test.mjs', measuredMs: 5000 }] });
  it('an unreadable weight list throws instead of falling back to flat weights', () => {
    assert.throws(() => planForCheckout({ count: 2, readdir, readFile: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } }), /cannot read the shard weights/);
  });
  it('a malformed weight list throws', () => {
    assert.throws(() => planForCheckout({ count: 2, readdir, readFile: () => '{not json' }), /cannot read the shard weights/);
    assert.throws(() => planForCheckout({ count: 2, readdir, readFile: () => '{}' }), /no "heavy" array/);
  });
  it('positive control: one readable list gives one plan and fingerprint, and different weights give a different plan', () => {
    const a = planForCheckout({ count: 2, readdir, readFile: () => list });
    assert.equal(planForCheckout({ count: 2, readdir, readFile: () => list }).fingerprint, a.fingerprint);
    assert.equal(a.fingerprint, planFingerprint(a.shards));
    const flat = planForCheckout({ count: 2, readdir, readFile: () => JSON.stringify({ heavy: [] }) });
    assert.notEqual(flat.fingerprint, a.fingerprint, 'weights must move the plan, or the divergence this guards against would be invisible');
  });
});

describe('verify-shards reads the matrix the workflow runs (a test inside the matrix cannot guard the matrix)', () => {
  const run = (wfText, count = 4) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-'));
    const f = path.join(dir, 'wf.yml');
    fs.writeFileSync(f, wfText);
    try { return spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'test-tier.mjs'), 'verify-shards', '--count', String(count), '--workflow', f], { cwd: ROOT, encoding: 'utf8' }); } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  };
  const wfWith = (m) => `jobs:\n  shard:\n    strategy:\n      matrix:\n        shard: ${m}\n`;
  it('positive control: the exact matrix passes', () => assert.equal(run(wfWith('[1, 2, 3, 4]')).status, 0));
  it('a short matrix fails', () => { const r = run(wfWith('[1, 2, 3]')); assert.equal(r.status, 1); assert.match(r.stderr, /runs shards \[1,2,3\]/); });
  it('a repeated index fails', () => assert.equal(run(wfWith('[1, 1, 3, 4]')).status, 1));
  it('an exclude or include entry fails closed: the list no longer says which jobs run', () => {
    const NL = String.fromCharCode(10);
    const extra = (key, entry) => wfWith(['[1, 2, 3, 4]', `        ${key}:`, `          - shard: ${entry}`].join(NL));
    assert.equal(run(extra('exclude', 4)).status, 1);
    assert.equal(run(extra('include', 5)).status, 1);
  });
  it('an expression matrix fails closed', () => assert.equal(run(wfWith('${{ fromJSON(x) }}')).status, 1));
});

describe('weightsFromHeavyList rejects what it would otherwise drop', () => {
  it('a non-numeric timing, a missing file name and a duplicate each throw; a recorded 0 weighs like an unmeasured file', () => {
    assert.throws(() => weightsFromHeavyList({ heavy: [{ file: 'a', measuredMs: '5' }] }), /no usable/);
    assert.throws(() => weightsFromHeavyList({ heavy: [{ measuredMs: 5 }] }), /no usable/);
    assert.throws(() => weightsFromHeavyList({ heavy: [{ file: 'a', measuredMs: 5 }, { file: 'a', measuredMs: 6 }] }), /twice/);
    assert.equal(weightsFromHeavyList({ heavy: [{ file: 'a', measuredMs: 0 }] }).get('a'), DEFAULT_WEIGHT_MS);
  });
});

describe('parseShardSpec', () => {
  it('accepts i/n', () => assert.deepEqual(parseShardSpec('2/4'), { index: 2, count: 4 }));
  for (const bad of ['0/4', '5/4', '2', '2/', 'a/b', '', undefined, '1/0', '-1/4']) {
    it(`rejects ${JSON.stringify(bad)}`, () => assert.throws(() => parseShardSpec(bad)));
  }
});

describe('finishRun on a shard: the files that ran must be the slice', () => {
  const report = JSON.stringify({ version: 'test-guard/v1', failures: [] });
  const timing = (names) => JSON.stringify({ version: 'test-timing/v1', complete: true, files: names.map((file) => ({ file, ms: 1, tests: 1 })), totalMs: names.length, ignored: 0 });
  const expected = new Set(['tests/a.test.mjs', 'tests/b.test.mjs']);
  const run = (names) => finishRun({ status: 0, reportText: report, timingText: timing(names), shard: { index: 1, count: 2, expected } });

  it('the whole slice, nothing else: pass', () => {
    const r = run([...expected]);
    assert.equal(r.exitCode, 0, r.lines.join('\n'));
    assert.match(r.lines.join('\n'), /SHARD 1\/2 .*NOT the full suite/);
  });
  it('a file of the slice that did not run: fail', () => {
    const r = run(['tests/a.test.mjs']);
    assert.equal(r.exitCode, 1);
    assert.match(r.lines.join('\n'), /expected but did not run: tests\/b\.test\.mjs/);
  });
  it('a file outside the slice that ran: fail', () => {
    const r = run([...expected, 'tests/other.test.mjs']);
    assert.equal(r.exitCode, 1);
    assert.match(r.lines.join('\n'), /ran but were not selected: tests\/other\.test\.mjs/);
  });
  it('an unreadable timing report cannot confirm the slice: fail closed', () => {
    const r = finishRun({ status: 0, reportText: report, timingText: null, shard: { index: 1, count: 2, expected } });
    assert.equal(r.exitCode, 1);
    assert.match(r.lines.join('\n'), /selection UNVERIFIED/);
  });
});

describe('full-suite.yml wires the shards to ONE required check', () => {
  const shard = wf.jobs.shard;
  const agg = wf.jobs['full-suite'];
  const stepText = (job) => (job.steps ?? []).map((s) => `${s.run ?? ''} ${s.uses ?? ''}`).join('\n');

  it('the matrix is exactly 1..SHARD_COUNT', () => {
    const n = Number(wf.env.SHARD_COUNT);
    assert.ok(Number.isInteger(n) && n >= 2);
    assert.deepEqual(shard.strategy.matrix.shard, Array.from({ length: n }, (_, i) => i + 1));
  });
  it('each shard runs run-tests --shard <matrix>/<SHARD_COUNT> and never fails fast', () => {
    assert.match(stepText(shard), /scripts\/run-tests\.mjs --shard \$\{\{ matrix\.shard \}\}\/\$\{\{ env\.SHARD_COUNT \}\}/);
    assert.equal(shard.strategy['fail-fast'], false);
  });
  it('the aggregate is named full-suite, needs the shards, and runs even when a shard failed or was cancelled', () => {
    assert.equal(agg.name, 'full-suite');
    assert.equal(agg.needs, 'shard');
    assert.equal(agg.if, 'always()');
  });
  it('the aggregate fails unless the shard result is success, and verifies coverage at the same count', () => {
    const t = stepText(agg);
    assert.match(t, /\[ "\$SHARDS_RESULT" = "success" \]/);
    assert.equal(agg.steps[0].env.SHARDS_RESULT, '${{ needs.shard.result }}');
    assert.match(t, /test-tier\.mjs verify-shards --count "\$SHARD_COUNT" --workflow \.github\/workflows\/full-suite\.yml/);
  });
  it('no other job carries the name full-suite (the ruleset pins that name)', () => {
    assert.deepEqual(Object.entries(wf.jobs).filter(([, j]) => j.name === 'full-suite').map(([id]) => id), ['full-suite']);
  });
  it('the CI verdict reader keys on the workflow run, not on a job name', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'ci-verdict.mjs'), 'utf8');
    assert.doesNotMatch(src, /check_runs|check-runs|jobs\//, 'ci-verdict reads a job-level source: re-derive how the aggregate is graded');
  });
});
