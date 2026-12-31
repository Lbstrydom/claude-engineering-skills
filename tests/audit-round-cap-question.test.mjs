import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateAuditRound } from '../scripts/lib/audit/round-cap.mjs';

describe('a round refused at the soft cap', () => {
  it('says it is a question for the user, not a failure, and that no result is written', () => {
    const v = validateAuditRound({ mode: 'plan', round: 4 });
    assert.equal(v.code, 'PAST_CAP_REQUIRED');
    assert.match(v.error, /not a failure.*no result file.*ask the user/);
  });
});
