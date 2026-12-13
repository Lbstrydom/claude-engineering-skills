/**
 * @fileoverview Fake-client proofs for docs/plans/debt-cluster-runs-findings-snapshots.md:
 * an unresolved column probe is not an absent column, the event row's omitted
 * remediation state follows the finding, and the active embedding model is validated.
 * The real-Postgres half lives in tests/store-finding-write-db.test.mjs.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { getRunFindings, getRunMeta, _resetRunReadColumnCache } from '../scripts/lib/store/runs-findings.mjs';
import { setActiveEmbeddingModel } from '../scripts/lib/store/arch/snapshots.mjs';
import { eventRemediationState } from '../scripts/lib/store/adjudication-events.mjs';

const blip = async () => { throw new Error('connection reset'); };
const deps = { many: blip, isCloudEnabled: async () => true };

describe('an unresolved column probe does not read as an absent column', () => {
  before(() => _resetRunReadColumnCache());
  it('getRunFindings rejects', async () => {
    await assert.rejects(getRunFindings('run-1', deps), /unresolved/);
  });
  it('getRunMeta rejects', async () => {
    _resetRunReadColumnCache();
    await assert.rejects(getRunMeta('run-1', deps), /unresolved/);
  });
});

describe('eventRemediationState', () => {
  it('uses a supplied value, even an invalid one (the column CHECK rejects it)', () => {
    assert.equal(eventRemediationState('fixed', 'planned'), 'fixed');
    assert.equal(eventRemediationState('nonsense', 'planned'), 'nonsense');
  });
  it("an omitted value keeps the finding's valid state, else pending", () => {
    assert.equal(eventRemediationState(undefined, 'planned'), 'planned');
    assert.equal(eventRemediationState(null, null), 'pending');
    assert.equal(eventRemediationState(undefined, 'nonsense'), 'pending');
  });
});

describe('setActiveEmbeddingModel refuses an unusable model or dimension', () => {
  for (const [name, args] of [
    ['a blank model', { model: '  ', dim: 768 }],
    ['a padded id', { model: ' gemini-embedding-001 ', dim: 768 }],
    ['a sentinel', { model: 'latest-pro', dim: 768 }],
    ['a fractional dim', { model: 'gemini-embedding-001', dim: 7.5 }],
    ['a negative dim', { model: 'gemini-embedding-001', dim: -1 }],
    ['a string dim', { model: 'gemini-embedding-001', dim: '768' }],
  ]) {
    it(name, async () => {
      await assert.rejects(setActiveEmbeddingModel({ repoId: 'r', ...args }), /model|dim/);
    });
  }
});
