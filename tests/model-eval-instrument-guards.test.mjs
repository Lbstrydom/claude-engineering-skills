import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertDistinctRoutes, detectUndistinguishable, persistRawOutputs,
} from '../scripts/lib/model-eval/instrument-guards.mjs';
import { resolveCandidateRoute } from '../scripts/lib/model-eval/route-catalog.mjs';
import { RunPreflightError } from '../scripts/lib/model-eval/cli-shared.mjs';
import { _internals as auditorInternals } from '../scripts/model-eval-auditor.mjs';
import { _internals as driverInternals } from '../scripts/lib/model-eval/manifest-driver.mjs';

const route = (over = {}) => ({ provider: 'openai', resolvedModel: 'gpt-6.1-sol', deploymentId: null, ...over });

test('assertDistinctRoutes refuses a candidate that resolves to the baseline route', () => {
  assert.throws(() => assertDistinctRoutes(route(), route()), (e) => e instanceof RunPreflightError && e.reason === 'candidate_is_baseline' && /gpt-6\.1-sol/.test(e.message));
});

test('assertDistinctRoutes (negative control): a different model, or a different deployment, passes', () => {
  assert.doesNotThrow(() => assertDistinctRoutes(route({ resolvedModel: 'gpt-5.6-sol' }), route()));
  assert.doesNotThrow(() => assertDistinctRoutes(route({ deploymentId: 'a' }), route({ deploymentId: 'b' })));
  assert.doesNotThrow(() => assertDistinctRoutes(route({ provider: 'azure' }), route()));
});

const arm = (armId, recall, falsePositiveRate, cases = 4) => ({ armId, metrics: { recall, falsePositiveRate }, cases });

test('detectUndistinguishable flags every arm scoring identically, with the supporting count', () => {
  const r = detectUndistinguishable([arm('a', 0, 1), arm('b', 0, 1), arm('c', 0, 1)]);
  assert.equal(r.status, 'UNDISTINGUISHABLE');
  assert.equal(r.arms, 3);
  assert.equal(r.cases, 4);
  assert.deepEqual(r.identical, { recall: 0, falsePositiveRate: 1 });
});

test('detectUndistinguishable (negative controls): a differing arm, one arm, or unmeasured arms are not flagged', () => {
  assert.equal(detectUndistinguishable([arm('a', 0, 1), arm('b', 0, 1), arm('c', 0.25, 1)]), null);
  assert.equal(detectUndistinguishable([arm('a', 0, 1), arm('b', 0, 0.5)]), null);
  assert.equal(detectUndistinguishable([arm('a', 0, 1)]), null);
  assert.equal(detectUndistinguishable([arm('a', null, null), arm('b', null, null)]), null);
  assert.equal(detectUndistinguishable([{ armId: 'a', metrics: null }, arm('b', 0, 1)]), null);
});

test('persistRawOutputs writes Tier C and Tier A/B shapes atomically and returns the path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raw-out-'));
  const c = persistRawOutputs({ runId: 'run-c', tier: 'tier-c', perCaseOutputs: { candidate: [{ kdId: 'KD-1', file: 'a.mjs' }] }, dir });
  assert.equal(JSON.parse(fs.readFileSync(c, 'utf8')).perCaseOutputs.candidate[0].kdId, 'KD-1');
  const ab = persistRawOutputs({ runId: 'run-ab', tier: 'tier-a-b', perCaseOutputs: { cases: [{ kdId: 'KD-2', candidateFindings: [], gradings: [] }] }, dir });
  assert.equal(JSON.parse(fs.readFileSync(ab, 'utf8')).tier, 'tier-a-b');
  assert.deepEqual(fs.readdirSync(dir).sort(), [path.basename(ab), path.basename(c)]);
});

test('persistRawOutputs: absent outputs leave an explicit stub; a hostile runId cannot escape dir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raw-out-'));
  const p = persistRawOutputs({ runId: 'run-x', tier: 'tier-c', perCaseOutputs: null, dir });
  assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).perCaseOutputs, null);
  const evil = persistRawOutputs({ runId: '../../escape', tier: 'tier-c', perCaseOutputs: {}, dir });
  assert.equal(path.dirname(path.resolve(evil)), path.resolve(dir));
});

test('scoreArmTierC keeps raw per-case output from a fake producer (regression: Tier C used to discard it)', async () => {
  const cases = [{ visibleInput: { diff: 'd', files: ['a.mjs'] }, hiddenGroundTruth: { kdId: 'KD-9', files: ['b.mjs'], expectedFindingRubric: 'r' } }];
  const fake = async () => ({ data: { defectLocation: { file: 'a.mjs', description: 'wrong file' } }, usage: null, requiredRetry: false, honoredDials: {} });
  const out = await auditorInternals.scoreArmTierC({
    route: { resolvedModel: 'm', pricingModel: 'm', provider: 'openai' }, cases, runId: 'r', armLabel: 'CAND', _extractStructured: fake,
  });
  assert.equal(out.perCase[0].kdId, 'KD-9');
  assert.equal(out.perCase[0].description, 'wrong file');
});

test('manifest driver comparison: identical ok arms report UNDISTINGUISHABLE, differing arms report null', () => {
  const ok = (id, recall, fpr) => ({ armId: id, ok: true, result: { result: { metrics: { recall, falsePositiveRate: fpr }, evidence: { selectedKdIds: ['a', 'b'] } } } });
  const same = driverInternals.comparisonOf([ok('A', 0, 1), ok('B', 0, 1), ok('C', 0, 1)]);
  assert.equal(same.status, 'UNDISTINGUISHABLE');
  assert.equal(same.arms, 3);
  assert.equal(same.cases, 2);
  assert.equal(driverInternals.comparisonOf([ok('A', 0, 1), ok('B', 0.5, 1)]), null);
  assert.equal(driverInternals.comparisonOf([ok('A', 0, 1), { armId: 'B', ok: false }]), null);
});

test('assertDistinctRoutes: two labels for one deployment are one route; two deployments are not', () => {
  assert.throws(() => assertDistinctRoutes(route({ deploymentId: 'd1', resolvedModel: 'x' }), route({ deploymentId: 'd1', resolvedModel: 'y' })), /candidate_is_baseline|same route/);
  assert.doesNotThrow(() => assertDistinctRoutes(route({ deploymentId: 'd1' }), route({ deploymentId: 'd2' })));
});

test('assertDistinctRoutes on REAL resolved routes: latest-gpt against itself is refused, against another model is not (no provider call)', () => {
  const spec = (value) => ({ role: 'auditor', candidateSpec: { kind: 'sentinel', value } });
  const a = resolveCandidateRoute(spec('latest-gpt'));
  assert.throws(() => assertDistinctRoutes(a, resolveCandidateRoute(spec('latest-gpt'))), (e) => e.reason === 'candidate_is_baseline');
  const other = resolveCandidateRoute({ role: 'auditor', candidateSpec: { kind: 'pinned-model', value: a.resolvedModel === 'gpt-5.6-sol' ? 'gpt-6-sol' : 'gpt-5.6-sol' } });
  assert.doesNotThrow(() => assertDistinctRoutes(other, a));
});

test('detectUndistinguishable: equal rates over different case counts are not comparable', () => {
  assert.equal(detectUndistinguishable([arm('a', 0, 1, 4), arm('b', 0, 1, 10)]), null);
});

test('persistRawOutputs: ids that sanitise alike do not overwrite each other', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raw-out-'));
  const one = persistRawOutputs({ runId: 'a/b', tier: 'tier-c', perCaseOutputs: { n: 1 }, dir });
  const two = persistRawOutputs({ runId: 'a_b', tier: 'tier-c', perCaseOutputs: { n: 2 }, dir });
  assert.notEqual(one, two);
  assert.equal(JSON.parse(fs.readFileSync(one, 'utf8')).perCaseOutputs.n, 1);
  assert.equal(JSON.parse(fs.readFileSync(two, 'utf8')).perCaseOutputs.n, 2);
  // An unaltered id that spells out another id's generated basename must not land on it.
  const spelled = persistRawOutputs({ runId: path.basename(one, '.raw.json'), tier: 'tier-c', perCaseOutputs: { n: 3 }, dir });
  assert.notEqual(spelled, one);
});

test('manifest driver comparison: a failed third arm (skipped or run) makes the comparison null', () => {
  const ok = (id) => ({ armId: id, ok: true, result: { result: { metrics: { recall: 0, falsePositiveRate: 1 }, evidence: { selectedKdIds: ['a'] } } } });
  assert.equal(driverInternals.comparisonOf([ok('A'), ok('B'), { armId: 'C', skipped: true, ok: false }]), null);
  assert.equal(driverInternals.comparisonOf([ok('A'), ok('B')]).status, 'UNDISTINGUISHABLE');
});

test('manifest driver comparison: different case selections of equal size, or none reported, are not comparable', () => {
  const ok = (id, ids) => ({ armId: id, ok: true, result: { result: { metrics: { recall: 0, falsePositiveRate: 1 }, evidence: { selectedKdIds: ids } } } });
  assert.equal(driverInternals.comparisonOf([ok('A', ['a', 'b']), ok('B', ['a', 'c'])]), null);
  assert.equal(driverInternals.comparisonOf([ok('A', undefined), ok('B', undefined)]), null);
  assert.equal(driverInternals.comparisonOf([ok('A', ['a', 'b']), ok('B', ['b', 'a'])]).status, 'UNDISTINGUISHABLE');
});
