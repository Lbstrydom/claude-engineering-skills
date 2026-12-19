/**
 * The plan replay runner (docs/research/slim-instructions-trial/plan-replay-design.md): its matrix, its budget
 * stop, its resume accounting, its false-claim finder and the frozen rule for "worse". No model calls.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MANIFEST, buildMatrix, cellName, estimate, mayRun, spentSoFar, missingClaimPaths, falseMissingClaims, judge, RESERVE_USD,
} from '../docs/research/slim-instructions-trial/plan-replay.mjs';

const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));

describe('the matrix and the budget', () => {
  it('has 9 plans and 26 runs, paired runs first', () => {
    assert.equal(manifest.plans.length, 9);
    const cells = buildMatrix(manifest);
    assert.equal(cells.length, 26);
    assert.deepEqual(cells.slice(0, 4).map(cellName), [`${manifest.plans[0].id}__today__1`, `${manifest.plans[0].id}__compact__1`, `${manifest.plans[1].id}__today__1`, `${manifest.plans[1].id}__compact__1`]);
    assert.ok(cells.slice(0, 18).every((c) => c.rep === 1));
    assert.equal(new Set(cells.map(cellName)).size, 26);
  });
  it('the estimate is under the cap, and a larger matrix is flagged over it', () => {
    assert.equal(estimate(buildMatrix(manifest)).overCap, false);
    assert.equal(estimate(Array.from({ length: 40 }, () => ({ arm: 'today' }))).overCap, true);
  });
  it('stops before a run that could pass the cap', () => {
    assert.equal(mayRun(10 - RESERVE_USD), true);
    assert.equal(mayRun(10 - RESERVE_USD + 0.01), false);
    assert.equal(mayRun(2, { cap: 2.2 }), false);
  });
  it('counts finished runs as spent, an unpriced one as the dearest call, and a failed one as nothing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-'));
    after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
    const [a, b, c] = buildMatrix(manifest);
    fs.writeFileSync(path.join(dir, `${cellName(a)}.json`), JSON.stringify({ usage: { costUsd: 0.25 } }));
    fs.writeFileSync(path.join(dir, `${cellName(b)}.json`), JSON.stringify({ usage: { costUsd: null } }));
    fs.writeFileSync(path.join(dir, `${cellName(c)}.json`), JSON.stringify({ attempts: 1, error: 'x' }));
    assert.equal(spentSoFar(dir, [a, b, c]), 0.25 + RESERVE_USD);
  });
});

describe('false "missing" claims', () => {
  const claim = (detail) => ({ id: 'N1', detail });
  it('finds a path named in a sentence that says it is missing', () => {
    assert.deepEqual(missingClaimPaths(claim('The plan relies on `scripts/lib/a.mjs`, which does not exist. Other text with `x/y.mjs`.')), ['scripts/lib/a.mjs']);
    assert.deepEqual(missingClaimPaths(claim('`docs/a.md` is missing from the repository.')), ['docs/a.md']);
    assert.deepEqual(missingClaimPaths(claim('Nothing about files here: `scripts/a.mjs` is fine.')), []);
  });
  it('keeps only the paths that exist at the plan\'s commit', () => {
    const exists = (p) => p === 'scripts/lib/a.mjs';
    const got = falseMissingClaims([claim('`scripts/lib/a.mjs` does not exist.'), claim('`scripts/lib/b.mjs` does not exist.')], exists);
    assert.deepEqual(got, [{ id: 'N1', path: 'scripts/lib/a.mjs' }]);
  });
});

describe('the rule for "worse" (fixed before the runs)', () => {
  const plans = manifest.plans.map((p) => p.id);
  const row = (plan, arm, rep, over = {}) => ({ plan, arm, rep, verdict: 'APPROVE', newFindings: 2, falseMissing: 0, costUsd: arm === 'today' ? 0.27 : 0.15, ...over });
  const base = () => [
    ...plans.flatMap((p) => [row(p, 'today', 1), row(p, 'compact', 1)]),
    ...manifest.variance_plans.flatMap((p) => [row(p, 'today', 2), row(p, 'today', 3), row(p, 'compact', 2), row(p, 'compact', 3)]),
  ];
  const edit = (rows, f) => rows.map((r) => f(r) ?? r);

  it('equal arms with a real saving are not worse', () => {
    const j = judge(base(), manifest.variance_plans);
    assert.equal(j.complete, true);
    assert.equal(j.outcome, 'not worse');
    assert.ok(j.cost.saving > 0.4);
  });
  it('verdicts that differ on 3 plans while repeats agree: worse', () => {
    const rows = edit(base(), (r) => (r.arm === 'compact' && r.rep === 1 && plans.slice(0, 3).includes(r.plan) ? { ...r, verdict: 'CONCERNS' } : null));
    const j = judge(rows, manifest.variance_plans);
    assert.equal(j.verdict.worse, true);
    assert.equal(j.outcome, 'WORSE');
  });
  it('verdicts that differ as often between repeats are noise, not worse', () => {
    let rows = edit(base(), (r) => (r.arm === 'compact' && r.rep === 1 && plans.slice(0, 3).includes(r.plan) ? { ...r, verdict: 'CONCERNS' } : null));
    rows = edit(rows, (r) => (r.arm === 'today' && r.rep > 1 ? { ...r, verdict: 'CONCERNS' } : null));
    assert.equal(judge(rows, manifest.variance_plans).verdict.worse, false);
  });
  it('2 verdict differences are under the line', () => {
    const rows = edit(base(), (r) => (r.arm === 'compact' && r.rep === 1 && plans.slice(0, 2).includes(r.plan) ? { ...r, verdict: 'CONCERNS' } : null));
    assert.equal(judge(rows, manifest.variance_plans).verdict.worse, false);
  });
  it('far fewer new findings than the repeats\' noise: worse', () => {
    const rows = edit(base(), (r) => (r.arm === 'compact' ? { ...r, newFindings: 0 } : null));
    assert.equal(judge(rows, manifest.variance_plans).newFindings.worse, true);
  });
  it('2 more false missing claims: worse; 1 more is not', () => {
    const more = (n) => edit(base(), (r) => (r.arm === 'compact' && r.rep === 1 && r.plan === plans[0] ? { ...r, falseMissing: n } : null));
    assert.equal(judge(more(2), manifest.variance_plans).falseMissing.worse, true);
    assert.equal(judge(more(1), manifest.variance_plans).falseMissing.worse, false);
  });
  it('a saving under 10% is not worth it', () => {
    const rows = edit(base(), (r) => (r.arm === 'compact' ? { ...r, costUsd: 0.26 } : null));
    assert.equal(judge(rows, manifest.variance_plans).outcome, 'not worse, not worth it');
  });
  it('missing runs are incomplete, never a pass', () => {
    const rows = base().filter((r) => r.plan !== plans[0]);
    assert.equal(judge(rows, manifest.variance_plans).outcome, 'incomplete');
    assert.equal(judge([], manifest.variance_plans).outcome, 'incomplete');
  });
});
