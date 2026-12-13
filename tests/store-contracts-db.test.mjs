/**
 * Store write contracts that only a real Postgres can prove: guarded
 * remediation writes, the drained run completion, the final-review savepoint
 * and the invalid-index marker. Runs only with `AUDIT_DB_TEST_URL` set.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const TEST_URL = process.env.AUDIT_DB_TEST_URL;
const skip = TEST_URL ? false : 'AUDIT_DB_TEST_URL not set';

describe('store write contracts (integration)', { skip }, () => {
  let q, mod, savedUrl;
  const repoId = crypto.randomUUID();
  const newRun = async () => {
    const id = crypto.randomUUID();
    await q.query(`INSERT INTO audit_runs (id, repo_id, plan_file, mode) VALUES ($1, $2, 'docs/plans/x.md', 'code')`, [id, repoId]);
    return id;
  };
  const newFinding = async (runId, fp, extra = {}) => (await q.one(
    `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, adjudication_outcome,
                                 remediation_state, remediation_last_checked_commit, remediation_last_checked_at)
     VALUES ($1, $2, 'test', 'HIGH', 'test', 'accepted', $3, $4, $5) RETURNING id`,
    [runId, fp, extra.state ?? 'pending', extra.commit ?? null, extra.at ?? null])).id;
  const stateOf = async (id) => (await q.one('SELECT remediation_state AS s FROM audit_findings WHERE id = $1', [id])).s;

  before(async () => {
    const { assertDisposableDbUrl, _resetForTest } = await import('../scripts/lib/db/client.mjs');
    savedUrl = process.env.AUDIT_DB_URL;
    assertDisposableDbUrl(TEST_URL, { productionUrl: savedUrl });
    process.env.AUDIT_DB_URL = TEST_URL;
    _resetForTest?.();
    q = await import('../scripts/lib/db/query.mjs');
    mod = await import('../scripts/lib/store/runs-findings.mjs');
    await q.query('INSERT INTO audit_repos (id, name) VALUES ($1, $2)', [repoId, `contracts-${repoId.slice(0, 8)}`]);
  });

  after(async () => {
    if (savedUrl === undefined) delete process.env.AUDIT_DB_URL;
    else process.env.AUDIT_DB_URL = savedUrl;
    if (!q) return;
    try {
      await q.query('DELETE FROM audit_runs WHERE repo_id = $1', [repoId]);
      await q.query('DELETE FROM audit_repos WHERE id = $1', [repoId]);
    } finally {
      const { closePool } = await import('../scripts/lib/db/client.mjs');
      await closePool();
    }
  });

  it('a sweep does not overwrite a state recorded after it read the row', async () => {
    const run = await newRun();
    const id = await newFinding(run, 'sweep', { state: 'regressed' });
    const stale = await mod.markFindingsRemediation(repoId, [{ fingerprint: 'sweep', state: 'fixed', id, observedState: 'pending' }]);
    assert.equal(stale.updated, 0);
    assert.equal(await stateOf(id), 'regressed');
    const current = await mod.markFindingsRemediation(repoId, [{ fingerprint: 'sweep', state: 'fixed', id, observedState: 'regressed' }]);
    assert.equal(current.updated, 1);
  });

  it('resolves fingerprint-only updates in one lookup, newest row first', async () => {
    const run = await newRun();
    const a = await newFinding(run, 'batch-a');
    const b = await newFinding(run, 'batch-b');
    const r = await mod.markFindingsRemediation(repoId, [
      { findingFingerprint: 'batch-a', state: 'fixed' },
      { findingFingerprint: 'batch-b', state: 'fixed' },
      { findingFingerprint: 'batch-missing', state: 'fixed' },
    ]);
    assert.deepEqual({ updated: r.updated, attempted: r.attempted }, { updated: 2, attempted: 3 });
    assert.equal(await stateOf(a), 'fixed');
    assert.equal(await stateOf(b), 'fixed');
  });

  it('a verdict is held when the same commit was checked again since the read', async () => {
    const run = await newRun();
    const id = await newFinding(run, 'verdict', { commit: 'sha1', at: '2026-12-13T10:00:00.500Z' });
    const action = { findingId: id, outcome: 'resolved', checkedAtCommit: 'sha2', readCheckedCommit: 'sha1' };
    const stale = await mod.applyRemediationVerificationResults(repoId, [{ ...action, readCheckedAt: new Date('2026-12-13T09:00:00Z') }]);
    assert.deepEqual(stale, { updated: 0, attempted: 1, conflicts: 1 });
    assert.equal(await stateOf(id), 'pending');
    const fresh = await mod.applyRemediationVerificationResults(repoId, [{ ...action, readCheckedAt: new Date('2026-12-13T10:00:00.500Z') }]);
    assert.equal(fresh.updated, 1);
    assert.equal(await stateOf(id), 'verified');
  });

  it('a drained earlier completion does not overwrite a later one', async () => {
    const run = await newRun();
    const stats = (rounds, totalFindings, more = {}) => ({ rounds, totalFindings, accepted: 0, dismissed: 0, fixed: 0, durationMs: 1, ...more });
    await mod.recordRunComplete(run, stats(2, 9));
    const drained = await mod.recordRunComplete(run, stats(1, 3), { fromSpill: true });
    assert.equal(drained.reason, 'superseded');
    assert.equal(drained.applied, true);
    assert.equal((await q.one('SELECT total_findings AS n FROM audit_runs WHERE id = $1', [run])).n, 9);
    const zero = await mod.recordRunComplete(run, stats(0, 1), { fromSpill: true });
    assert.equal(zero.reason, 'superseded');
    const newer = await mod.recordRunComplete(run, stats(3, 11), { fromSpill: true });
    assert.equal(newer.rows, 1);
  });

  it('a drained completion of the same round keeps the landed totals, taking only an `incomplete` tally', async () => {
    const run = await newRun();
    const stats = (totalFindings, runStatus) => ({ rounds: 2, totalFindings, accepted: 0, dismissed: 0, fixed: 0, durationMs: 1, runStatus });
    const row = () => q.one('SELECT total_findings AS n, run_status AS s FROM audit_runs WHERE id = $1', [run]);
    await mod.recordRunComplete(run, stats(9, 'complete'));
    assert.equal((await mod.recordRunComplete(run, stats(3, 'complete'), { fromSpill: true })).reason, 'superseded');
    assert.equal((await mod.recordRunComplete(run, stats(3, 'incomplete'), { fromSpill: true })).rows, 1);
    assert.deepEqual(await row(), { n: 9, s: 'incomplete' });
  });

  it('a failed fingerprint lookup is reported apart from a missing fingerprint', async () => {
    const updates = [{ findingFingerprint: 'nowhere', state: 'fixed' }];
    assert.equal('lookupFailed' in await mod.markFindingsRemediation(repoId, updates), false);
    const broken = await mod.markFindingsRemediation('not-a-uuid', updates);
    assert.match(broken.lookupFailed, /uuid/);
    assert.equal(broken.updated, 0);
  });

  it('a drained completion still lands on a run that never completed, and never clears `incomplete`', async () => {
    const run = await newRun();
    const stats = (runStatus) => ({ rounds: 1, totalFindings: 4, accepted: 0, dismissed: 0, fixed: 0, durationMs: 1, runStatus });
    // `rounds` defaults to 1 on a started run: that alone is not a completion.
    assert.equal((await mod.recordRunComplete(run, stats('incomplete'), { fromSpill: true })).rows, 1);
    assert.equal((await mod.recordRunComplete(run, stats('complete'), { fromSpill: true })).reason, 'superseded');
    assert.equal((await q.one('SELECT run_status AS s FROM audit_runs WHERE id = $1', [run])).s, 'incomplete');
  });

  it('a failing shadow half rolls back alone; the primary commits', async () => {
    const run = await newRun();
    const primary = [{ severity: 'HIGH', category: 'c', section: 's', detail: 'primary finding', _bucket: null }];
    // A NUL byte is rejected by Postgres, so the shadow INSERT fails inside its savepoint.
    const shadow = [{ severity: 'HIGH', category: 'bad\u0000', section: 's', detail: 'shadow finding', _bucket: 'shadow-only' }];
    const r = await mod.recordFinalReviewFindings(run, { primary, shadow, primaryRan: true, shadowRan: true, verdict: 'APPROVE' });
    assert.equal(r.findingsRecorded, true);
    assert.equal(r.shadowWriteFailed, true);
    const rows = await q.many('SELECT pass_name FROM audit_findings WHERE run_id = $1', [run]);
    assert.deepEqual(rows.map((x) => x.pass_name), ['final-review']);
  });

  it('the live index query marks an INVALID index', async () => {
    const { captureLiveSchema } = await import('../scripts/lib/db/live-catalog.mjs');
    const { getPool } = await import('../scripts/lib/db/client.mjs');
    await q.query('CREATE TABLE IF NOT EXISTS zz_invalid_probe (a int)');
    try {
      await q.query('INSERT INTO zz_invalid_probe VALUES (1), (1)');
      // Fails on the duplicate and leaves the index behind, invalid.
      await assert.rejects(() => q.query('CREATE UNIQUE INDEX CONCURRENTLY zz_invalid_probe_uk ON zz_invalid_probe (a)'));
      const live = await captureLiveSchema(await getPool(), { only: ['indexes'] });
      const row = live.indexes.find((r) => r.indexname === 'zz_invalid_probe_uk');
      assert.match(row.indexdef, /\/\* INVALID \*\/$/);
    } finally {
      await q.query('DROP TABLE IF EXISTS zz_invalid_probe');
    }
  });
});
