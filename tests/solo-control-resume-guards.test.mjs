/**
 * A re-run must not discard adjudication work, renumber into an existing cluster, or splice two configurations.
 * Plan: docs/plans/debt-section-d-audit-engine.md.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sheetHumanWork, assertResumableProvenance } from '../scripts/lib/solo-control/hardening-guards.mjs';
import { nextBatchIndex } from '../scripts/lib/solo-control/run-guards.mjs';

describe('sheetHumanWork', () => {
  const header = ['blind_id', 'label', 'proof', 'cluster', 'matches', 'pattern'];
  const map = { F001: { cluster: 'abc:c1', matches: 'KD-1' } };
  const work = (cells, m = map) => sheetHumanWork([header, cells], m);
  const prefilled = ['F001', '', '', 'abc:c1', 'KD-1', ''];

  it('reads a freshly merged sheet as untouched', () => {
    assert.deepEqual(work(prefilled), { worked: 0, unverifiable: false });
  });
  it('counts a label, and a cluster or match edited with every label still empty', () => {
    for (const [i, v] of [[1, 'proven'], [3, 'abc:c2'], [4, '']]) {
      const cells = [...prefilled];
      cells[i] = v;
      assert.equal(work(cells).worked, 1, `column ${header[i]}`);
    }
  });
  it('cannot vouch for a sheet whose map is missing or predates the prefilled cells', () => {
    assert.equal(work(prefilled, null).unverifiable, true);
    assert.equal(work(prefilled, { F001: { arm: 'A' } }).unverifiable, true);
  });
});

describe('nextBatchIndex', () => {
  it('starts past every tag the commit already holds, whatever batch size made them', () => {
    assert.equal(nextBatchIndex([], 'abc'), 0);
    assert.equal(nextBatchIndex(['abc:b0:c1', undefined, '', 'abc:b2:c1'], 'abc'), 3);
    assert.equal(nextBatchIndex(['other:b7:c1'], 'abc'), 0);
  });
});

describe('assertResumableProvenance', () => {
  const ran = { perCommit: [{ sha: 'a', state: 'ran' }] };
  const planned = { geminiModel: 'g2' };
  it('refuses a covered file with no recorded configuration when one is required, unless forced', () => {
    assert.throws(() => assertResumableProvenance(ran, planned, false, { required: true }), /records no model/);
    assert.doesNotThrow(() => assertResumableProvenance(ran, planned, true, { required: true }));
    assert.doesNotThrow(() => assertResumableProvenance(ran, planned, false));
  });
  it('refuses a changed model', () => {
    assert.throws(() => assertResumableProvenance({ ...ran, provenance: { geminiModel: 'g1' } }, planned, false, { required: true }), /different measurement configuration/);
  });
  it('lets a file that covered nothing through', () => {
    assert.doesNotThrow(() => assertResumableProvenance({ perCommit: [] }, planned, false, { required: true }));
  });
});
