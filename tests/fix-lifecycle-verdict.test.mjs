import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { computeFixLifecycleUpdates, coverageFromRecorder, formatVerdictBanner } from '../scripts/lib/fix-lifecycle.mjs';

const entry = (over = {}) => ({ topicId: 't1', source: 'session', adjudicationOutcome: 'accepted', remediationState: 'pending', pass: 'Backend', affectedFiles: ['a.mjs'], category: 'x', section: 'a.mjs', detailSnapshot: 'the problem text', ...over });
const run = (e, opts, findings = []) => computeFixLifecycleUpdates({ entries: [e] }, findings, ['a.mjs'], 2, opts);
const coverage = (state) => ({ fileCovered: () => state });

describe('three-way fix verdict', () => {
  it('without coverage evidence behaves as before', () => {
    const r = run(entry());
    assert.equal(r.updates[0].action, 'mark-fixed');
  });

  it('fixed only when the pass re-read the file whole', () => {
    assert.equal(run(entry(), { coverage: coverage('covered') }).verdicts[0].verdict, 'fixed');
    for (const state of ['not-covered', 'unknown']) {
      const r = run(entry(), { coverage: coverage(state) });
      assert.equal(r.verdicts[0].verdict, 'inconclusive');
      assert.deepEqual(r.updates, []);
    }
  });

  it('still_broken when re-raised, whatever the coverage', () => {
    const f = { _primaryFile: 'a.mjs', _pass: 'Backend', category: 'x', section: 'a.mjs', detail: 'the problem text' };
    assert.equal(run(entry(), { coverage: coverage('covered') }, [f]).verdicts[0].verdict, 'still_broken');
  });

  it('follows moved code even when the old file was re-read whole', () => {
    const r = run(entry(), { coverage: coverage('covered'), recheck: () => ({ evidence: 'moved: foo -> b.mjs' }) });
    assert.equal(r.verdicts[0].verdict, 'inconclusive');
    assert.match(r.verdicts[0].reason, /moved: foo -> b\.mjs/);
    assert.deepEqual(r.updates, []);
  });

  it('an unfinished search never lets a re-read original count as fixed', () => {
    const r = run(entry(), { coverage: coverage('covered'), recheck: () => ({ evidence: 'recheck budget spent' }) });
    assert.equal(r.verdicts[0].verdict, 'inconclusive');
  });

  it('a recorder counts only a whole render by a completed pass', () => {
    const passes = new Map([
      ['backend', { completed: true, stats: [{ full: ['a.mjs'], headTruncated: [{ path: 'b.mjs' }] }] }],
      ['frontend', { completed: false, stats: [{ full: ['a.mjs'] }] }],
    ]);
    const c = coverageFromRecorder({ passes });
    assert.equal(c.fileCovered('Backend', 'a.mjs'), 'covered');
    assert.equal(c.fileCovered('Backend', 'b.mjs'), 'not-covered');
    assert.equal(c.fileCovered('Frontend', 'a.mjs'), 'not-covered');
    assert.equal(c.fileCovered('Duplication', 'a.mjs'), 'unknown');
    assert.equal(formatVerdictBanner([{ verdict: 'fixed' }]), '1 fixed · 0 still broken · 0 inconclusive');
  });
});
