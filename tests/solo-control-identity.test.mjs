/**
 * What a ledger row, an external row and a pre-gate artifact belong to: audited unit, repository, and paying calls.
 * Plan: docs/plans/debt-section-d-audit-engine.md.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeCallId, sharedPassCreditRows } from '../scripts/lib/solo-control/ledger.mjs';
import { commitArmCompletion, resumeArmFile } from '../scripts/lib/solo-control/completion.mjs';
import { scopeExternalToUnits } from '../scripts/lib/solo-control/unit-scope.mjs';
import { EXTERNAL_FINDINGS_SQL } from '../scripts/lib/solo-control/store-queries.mjs';

const cell = { commit: 'c1', purpose: 'pass', pass: 'backend', chunkIndex: 0, repeatIndex: 0, resolvedModel: 'm' };
const row = (unit, chunk, state = 'ok') => ({ callId: computeCallId({ ...cell, chunkIndex: chunk, unit }), arm: 'S', commit: 'c1', unit, state });
const completion = (rows, expectedCellCount = 2) => commitArmCompletion(rows, { arm: 'S', commit: 'c1', expectedCellCount });

describe('audited unit identity', () => {
  it('leaves a manual commit\'s call id as it was, and separates two units of one commit', () => {
    assert.equal(computeCallId(cell), computeCallId({ ...cell, unit: null }));
    assert.notEqual(computeCallId({ ...cell, unit: 'a:t1' }), computeCallId({ ...cell, unit: 'a:t2' }));
  });
  it('does not add two half-run units into one complete commit', () => {
    assert.equal(completion([row('a:t1', 0), row('a:t2', 1)]), 'partial');
    assert.equal(completion([row('a:t1', 0), row('a:t1', 1)]), 'complete');
    assert.equal(completion([row('a:t1', 0), row('a:t1', 1), row('a:t2', 0, 'provider-error')]), 'partial');
  });
  it('ignores unit-less rows once any row of the commit names a unit', () => {
    assert.equal(completion([row(null, 0), row(null, 1), row('a:t1', 0)]), 'partial');
  });
  it('takes each unit\'s own expected count', () => {
    const rows = [row('a:t1', 0), row('a:t2', 0), row('a:t2', 1)];
    assert.equal(completion(rows, (u) => (u === 'a:t1' ? 1 : 2)), 'complete');
    assert.equal(completion(rows, () => null), 'partial');
  });
  it('resume drops the re-run unit\'s findings and its commit\'s unit-less ones, keeping the other unit and the history', () => {
    const prior = {
      findings: [{ commit: 'c1', unitKey: 'a:t1' }, { commit: 'c1', unitKey: 'a:t2' }, { commit: 'c1' }, { commit: 'c2' }],
      perCommit: [{ sha: 'c1', unitKey: 'a:t1' }, { sha: 'c1', unitKey: 'a:t2' }, { sha: 'c1' }, { sha: 'c2' }],
    };
    const out = resumeArmFile(prior, { force: false, rerun: [{ sha: 'c1', unitKey: 'a:t1' }], fresh: null });
    assert.deepEqual(out.findings, [{ commit: 'c1', unitKey: 'a:t2' }, { commit: 'c2' }]);
    assert.deepEqual(out.perCommit, prior.perCommit);
  });
});

describe('repository identity of external rows', () => {
  const ext = (commit, repo, id) => ({ commit_sha: commit, repo_name: repo, arm: 'A', canonical_id: id, run_id: id });
  const scope = (rows, targetFor) => scopeExternalToUnits(rows, [], { targetFor, allowConflation: true });
  const target = () => 'Owner/App';

  it('keeps the target repository\'s rows, case-insensitively', () => {
    const r = scope([ext('c1', 'owner/app', '1')], target);
    assert.equal(r.refuse, false);
    assert.equal(r.rows.length, 1);
  });
  it('drops and counts another repository\'s rows beside matching ones', () => {
    const r = scope([ext('c1', 'owner/app', '1'), ext('c1', 'other/app', '2')], target);
    assert.equal(r.refuse, false);
    assert.deepEqual(r.rows.map((x) => x.repo_name), ['owner/app']);
    assert.match(r.logs.join('\n'), /1 external row\(s\) dropped: from another repository/);
  });
  it('refuses a commit with only foreign rows, or with no resolvable repository, whatever the conflation override says', () => {
    assert.equal(scope([ext('c1', 'other/app', '1')], target).refuse, true);
    assert.equal(scope([ext('c1', 'owner/app', '1')], () => null).refuse, true);
    assert.equal(scope([ext('c1', null, '1')], target).refuse, true);
  });
  it('the query keeps repositories apart, so one cannot displace another', () => {
    assert.match(EXTERNAL_FINDINGS_SQL, /DISTINCT ON \(ar\.repo_id,/);
    assert.match(EXTERNAL_FINDINGS_SQL, /JOIN audit_repos rp ON rp\.id = ar\.repo_id/);
  });
});

describe('a gate credits exactly the calls its artifact names', () => {
  const paid = (spendId) => ({ callId: 'x', spendId, arm: 'A', commit: 'c1', purpose: 'pass' });
  const credit = (spendIds) => sharedPassCreditRows([paid('first'), paid('regenerated')], { commit: 'c1', baseArm: 'A', label: 'A+', spendIds }).map((r) => r.spendId);
  it('uses the named spend, and the latest rows for an artifact written before it named any', () => {
    assert.deepEqual(credit(['first']), ['first']);
    assert.deepEqual(credit(null), ['regenerated']);
  });
});
