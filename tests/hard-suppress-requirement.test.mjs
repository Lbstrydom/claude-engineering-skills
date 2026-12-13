/** REQ-behavioural-0e87124f: three qualifying dismissals hard-suppress a concern. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { suppressReRaises } from '../scripts/lib/ledger.mjs';

const ruling = (topicId) => ({
  topicId, source: 'session', adjudicationOutcome: 'dismissed', pass: 'backend', affectedFiles: ['a.mjs'],
  category: 'missing input validation', section: 'a.mjs', detailSnapshot: 'no input validation in handler',
});
const finding = { _primaryFile: 'a.mjs', _pass: 'backend', category: 'missing input validation', section: 'a.mjs', detail: 'no input validation in handler' };

describe('hard suppress (REQ-behavioural-0e87124f)', () => {
  const ledger = { entries: [ruling('one'), ruling('two'), ruling('three')] };

  it('hard-suppresses on three qualifying rulings', () => {
    const r = suppressReRaises([{ ...finding }], ledger);
    assert.equal(r.suppressed[0].matchedTopic, 'hard-suppress');
  });

  it('is never vetoed by the re-check, only labelled with the latest ruling', () => {
    const r = suppressReRaises([{ ...finding }], ledger, {
      recheck: (e) => ({ survives: 'no', evidence: `gone per ${e.topicId}` }),
    });
    assert.equal(r.suppressed.length, 1);
    assert.equal(r.suppressed[0].rulingSurvives, 'no');
    assert.equal(r.suppressed[0].rulingEvidence, 'gone per three');
  });
});
