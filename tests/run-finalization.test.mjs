/**
 * @fileoverview Tier 1/2 unit test for scripts/lib/audit/run-finalization.mjs
 * (docs/plans/legacy-production-audit-decomposition.md — the coordinator).
 *
 * Genuinely different in kind from tests/finalization-characterization.test.mjs
 * (which drives the coordinator indirectly, through the full wave pipeline
 * via `runLegacyProductionAudit` and stubbed GPT calls): this file calls
 * `finalizeRun(data, writeOutcomes)` DIRECTLY with a hand-constructed,
 * minimal-but-complete `FinalizationData` object, bypassing wave
 * orchestration entirely — since `assembleFindings`/`runTelemetry`/
 * `runPersistence` are all pure functions of their `data`/`assembled`
 * params (no closures over the orchestrator), this is a real, valid call,
 * not a mock. It exercises the coordinator's OWN composition logic
 * (mergedResult shape, `_cloudPersistence`, `generatorOutcomes`,
 * `runStatus`) in isolation from the 6-wave pipeline.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.LEARNING_DISABLE = '1';
process.env.AUDIT_DB_URL = '';

const { finalizeRun } = await import('../scripts/lib/audit/run-finalization.mjs');

const { AuditRunResultSchema } = await import('../scripts/lib/schemas.mjs');
const { initResultCache, cachePassResult, cleanupCache } = await import('../scripts/lib/audit/pass-result-cache.mjs');
const { minimalFinalizationData } = await import('./helpers/multi-pass-audit-fixtures.mjs');

function emptyWriteOutcomes() {
  return { written: 0, spilled: 0, lost: 0, skipped: 0, byWriter: {} };
}

describe('finalizeRun — coordinator composition, called directly (no wave orchestration)', () => {
  it('composes a clean mergedResult from an all-empty pass set', async () => {
    const writeOutcomes = emptyWriteOutcomes();
    const { mergedResult } = await finalizeRun(minimalFinalizationData(), writeOutcomes);
    assert.equal(mergedResult.verdict, 'PASS');
    assert.equal(mergedResult.findings.length, 0);
    assert.equal(mergedResult.files_planned, 1);
    assert.equal(mergedResult.files_found, 1);
    assert.deepEqual(mergedResult.generatorOutcomes, [], 'no discovery-portfolio generators ran on this branch');
    assert.equal(mergedResult.runStatus, 'complete', 'nothing was lost or spilled with cloud off');
    assert.equal(mergedResult._cloudPersistence, 'local-only', 'cloudRunId was null throughout');
    assert.equal(mergedResult._toolCapability.enabled, false);
    assert.equal(mergedResult._cloudRunId, undefined, 'must not be set when cloudRunId is null');
  });

  it('writeOutcomes is the SAME object passed in, mutated in place — never replaced', async () => {
    const writeOutcomes = emptyWriteOutcomes();
    const { mergedResult } = await finalizeRun(minimalFinalizationData(), writeOutcomes);
    assert.equal(mergedResult.writeOutcomes, writeOutcomes, 'the coordinator must thread the SAME tally object through, not construct a fresh one');
  });

  it('a finding from a pass reaches the composed verdict and findings array', async () => {
    const finding = {
      id: 'H1', severity: 'HIGH', category: 'Test', section: 'a.mjs:1',
      detail: 'coordinator test finding', risk: 'r', recommendation: 'rec',
      is_quick_fix: false, is_mechanical: false, principle: 'Test',
      classification: { sonarType: 'BUG', effort: 'MEDIUM', sourceKind: 'MODEL', sourceName: 'test' },
    };
    const data = minimalFinalizationData({
      backendPassNames: ['backend'],
      backendResults: [{ result: { pass_name: 'backend', findings: [finding], quick_fix_warnings: [] }, usage: {}, latencyMs: 0 }],
    });
    const { mergedResult } = await finalizeRun(data, emptyWriteOutcomes());
    assert.equal(mergedResult.verdict, 'SIGNIFICANT_ISSUES');
    assert.equal(mergedResult.findings.length, 1);
    assert.equal(mergedResult.findings[0].detail, 'coordinator test finding');
  });

  it('rejects a FinalizationData object missing a required field (contract enforcement)', async () => {
    const data = minimalFinalizationData();
    delete data.round;
    await assert.rejects(() => finalizeRun(data, emptyWriteOutcomes()), /FinalizationData failed validation/);
  });

  it('path rules the reviewer did not receive reach the round; a delivered or absent set does not', async () => {
    for (const [status, expected] of [['partial', true], ['unmeasured', true], ['measured', false], ['absent', false]]) {
      const pathRules = { status, omitted: [{ file: '.claude/rules/a.md', reason: 'over-budget' }], problems: [] };
      const { mergedResult } = await finalizeRun(minimalFinalizationData({ ctx: { pathRules } }), emptyWriteOutcomes());
      assert.deepEqual(mergedResult._pathRules, expected ? pathRules : undefined, status);
    }
  });
});

describe('finalizeRun — the duplication wave\'s dropped and cut lists reach the round JSON', () => {
  const DROPPED = [{ id: 'dup-1', class: 'production', a: 'a.mjs:foo', b: 'b.mjs:bar', overlap: 0.7, identical: false, rationale: 'different job' }];
  const CUT = [{ id: 'dup-2', class: 'test-helper', a: 't/a.test.mjs:x', b: 't/b.test.mjs:y', overlap: 0.9, identical: false, rationale: null }];
  const ranWith = (extra) => minimalFinalizationData({
    runDuplication: true,
    duplicationResult: { result: { pass_name: 'duplication', findings: [], summary: 's' }, usage: {}, latencyMs: 0, ...extra },
  });

  it('carries both lists as _duplicationReview, through the real merge, and the result contract keeps them', async () => {
    const { mergedResult } = await finalizeRun(ranWith({ _dropped: DROPPED, _cut: CUT }), emptyWriteOutcomes());
    assert.deepEqual(mergedResult._duplicationReview, { dropped: DROPPED, cut: CUT });
    // The contract is not strict, so a missing declaration would silently STRIP the key from a parsed result.
    const parsed = AuditRunResultSchema.safeParse(mergedResult);
    assert.equal(parsed.success, true, parsed.success ? '' : parsed.error.message);
    assert.deepEqual(parsed.data._duplicationReview, { dropped: DROPPED, cut: CUT });
  });

  it('an empty list is still a measurement: a wave that ran and dropped nothing says so', async () => {
    const { mergedResult } = await finalizeRun(ranWith({ _dropped: [], _cut: [] }), emptyWriteOutcomes());
    assert.deepEqual(mergedResult._duplicationReview, { dropped: [], cut: [] });
  });

  it('absent when the wave did not run, even if a stale result object is lying around (control)', async () => {
    const data = ranWith({ _dropped: DROPPED, _cut: CUT });
    data.runDuplication = false;
    const { mergedResult } = await finalizeRun(data, emptyWriteOutcomes());
    assert.equal('_duplicationReview' in mergedResult, false);
    const skipped = await finalizeRun(minimalFinalizationData(), emptyWriteOutcomes());
    assert.equal('_duplicationReview' in skipped.mergedResult, false);
  });

  it('the session cache keeps both fields in the pass result it writes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-cache-'));
    try {
      initResultCache(path.join(dir, 'out.json'));
      assert.equal(cachePassResult('duplication', { result: {}, _dropped: DROPPED, _cut: CUT }), true);
      const file = fs.readdirSync(dir).map((d) => path.join(dir, d, 'duplication.json')).find((f) => fs.existsSync(f));
      assert.ok(file, 'the cache file was written (vacuous-pass guard)');
      const back = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.deepEqual([back._dropped, back._cut], [DROPPED, CUT]);
    } finally {
      cleanupCache();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
});

