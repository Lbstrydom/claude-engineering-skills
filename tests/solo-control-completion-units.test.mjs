/**
 * Findings of the combined code audit: an unattempted unit, a partial provenance, a partial map, a count-only partial unit.
 * Plan: docs/plans/debt-section-d-audit-engine.md.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commitArmCompletion } from '../scripts/lib/solo-control/completion.mjs';
import { assertResumableProvenance, sheetHumanWork } from '../scripts/lib/solo-control/hardening-guards.mjs';
import { scopeExternalToUnits } from '../scripts/lib/solo-control/unit-scope.mjs';

describe('completion counts the units a commit was planned as', () => {
  const rows = [{ callId: '1', arm: 'S', commit: 'h', unit: 'a:t1', state: 'ok' }];
  const target = { arm: 'S', commit: 'h', expectedCellCount: 1 };
  it('reads partial when a unit has no row at all', () => {
    assert.equal(commitArmCompletion(rows, { ...target, units: ['a:t1', 'a:t2'] }), 'partial');
    assert.equal(commitArmCompletion(rows, { ...target, units: ['a:t1'] }), 'complete');
  });
  it('does not hold an arm of unit-less rows to a roster', () => {
    const legacy = [{ callId: '1', arm: 'S', commit: 'h', state: 'ok' }];
    assert.equal(commitArmCompletion(legacy, { ...target, units: ['a:t1'] }), 'complete');
  });
});

describe('a partly recorded file cannot vouch for itself', () => {
  const ran = { perCommit: [{ sha: 'a', state: 'ran' }], provenance: {} };
  it('refuses a resume whose provenance lacks a planned setting, when one is required', () => {
    assert.throws(() => assertResumableProvenance(ran, { geminiModel: 'g' }, false, { required: true }), /different measurement configuration/);
    assert.doesNotThrow(() => assertResumableProvenance(ran, { geminiModel: 'g' }, false));
  });
  it('reads a map row with no recorded match as unverifiable', () => {
    const sheet = [['blind_id', 'label', 'proof', 'cluster', 'matches', 'pattern'], ['F1', '', '', 'c', '', '']];
    assert.equal(sheetHumanWork(sheet, { F1: { cluster: 'c' } }).unverifiable, true);
  });
});

describe('a partial unit that recorded only a finding count still covers its unit', () => {
  it('counts both units of the commit', () => {
    const run = {
      findings: [{ commit: 'h', unitKey: 'a2:t2' }],
      perCommit: [{ sha: 'h', unitKey: 'a1:t1', state: 'ran' }, { sha: 'h', unitKey: 'a2:t2', state: 'budget-exceeded', findings: 1 }],
    };
    assert.deepEqual(scopeExternalToUnits([], [run]).conflated, [{ commit: 'h', units: ['a1:t1', 'a2:t2'] }]);
  });
});
