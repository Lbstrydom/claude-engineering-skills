/**
 * @fileoverview Live-Postgres assertions for
 * docs/plans/runs-findings-write-boundary-hardening.md — transaction-abort
 * behaviour for Phase 8 and savepoint-isolation behaviour for Phase 7 (the
 * class a fake client cannot produce; `tests/store-finding-write.test.mjs`
 * proves `applyFindingWrite`'s own contract with a fake client, this proves
 * the REAL Postgres transaction actually rolls back a sibling statement when
 * `applyFindingWrite` itself throws under `isCallerTx:true` (Phase 8), and
 * that `persistKeptEmbeddings`' own SAVEPOINT nesting isolates an optional
 * embedding failure from a sibling statement rather than poisoning it
 * (round-5 audit M1) — plus round-1 audit regressions for `recordFindings`'
 * validate-then-dedup ordering (H5) and severity-domain guard (H18).
 *
 * Gated on `assertDisposableDbUrl`, never on "is AUDIT_DB_TEST_URL set"
 * (INC-002, docs/security-strategy.md — the 2026-07-14 production wipe).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { findingKeyString } from '../scripts/lib/store/finding-identity.mjs';
import { waitUntilBlockedBy } from './helpers/pg-lock-wait.mjs';

const TEST_URL = process.env.AUDIT_DB_TEST_URL;
// Captured at load: the first suite's `before` overwrites AUDIT_DB_URL with the test DSN, which would make a second suite's guard compare the test DB to itself.
const ORIG_DB_URL = process.env.AUDIT_DB_URL;
const skip = TEST_URL ? false : 'AUDIT_DB_TEST_URL not set (integration block)';

describe('write-boundary transaction abort (DB integration)', { skip }, () => {
  let q, withTx, applyFindingWrite, persistKeptEmbeddings, applyRemediationVerificationResults, recordFindings, markFindingsRemediation, updateRunMeta, recordAdjudicationEvent;
  let recordRunStart, reconcileRemediationProjection, _resetRunReadColumnCache, columnExists;
  let repoId, runId, otherRepoId;

  before(async () => {
    const { assertDisposableDbUrl, _resetForTest } = await import('../scripts/lib/db/client.mjs');
    assertDisposableDbUrl(TEST_URL, { productionUrl: process.env.AUDIT_DB_URL });
    process.env.AUDIT_DB_URL = TEST_URL;
    _resetForTest?.();
    q = await import('../scripts/lib/db/query.mjs');
    withTx = q.withTx;
    ({ applyFindingWrite } = await import('../scripts/lib/store/finding-write.mjs'));
    ({ persistKeptEmbeddings, applyRemediationVerificationResults, recordFindings, markFindingsRemediation, updateRunMeta, recordAdjudicationEvent, recordRunStart, reconcileRemediationProjection, _resetRunReadColumnCache } = await import('../scripts/lib/store/runs-findings.mjs'));
    ({ columnExists } = await import('../scripts/lib/store/column-probes.mjs'));

    repoId = crypto.randomUUID();
    runId = crypto.randomUUID();
    otherRepoId = crypto.randomUUID();
    await q.query(`INSERT INTO audit_repos (id, name) VALUES ($1, $2), ($3, $4)`,
      [repoId, `test-${repoId.slice(0, 8)}`, otherRepoId, `test-other-${otherRepoId.slice(0, 8)}`]);
    await q.query(
      `INSERT INTO audit_runs (id, repo_id, plan_file, mode) VALUES ($1, $2, 'docs/plans/test-fixture.md', 'code')`,
      [runId, repoId]);
  });

  after(async () => {
    if (!q) return;
    await q.query('DELETE FROM finding_embeddings WHERE finding_id IN (SELECT id FROM audit_findings WHERE run_id = $1)', [runId]);
    await q.query('DELETE FROM finding_adjudication_events WHERE finding_id IN (SELECT id FROM audit_findings WHERE run_id = $1)', [runId]);
    await q.query('DELETE FROM audit_findings WHERE run_id = $1', [runId]);
    await q.query('DELETE FROM audit_runs WHERE id = $1', [runId]);
    await q.query('DELETE FROM audit_repos WHERE id = ANY($1)', [[repoId, otherRepoId]]);
    const { closePool } = await import('../scripts/lib/db/client.mjs');
    await closePool();
  });

  // ── debt cluster: read faults, final-review atomicity, run ownership ──────
  // docs/plans/debt-cluster-runs-findings-snapshots.md

  const finding = (hash) => ({ _hash: hash, severity: 'HIGH', category: 'test', section: 'a.mjs', detail: 'x', _bucket: null });
  const countByHash = async (hash) => Number((await q.one(
    'SELECT COUNT(*)::int AS n FROM audit_findings WHERE run_id = $1 AND finding_fingerprint = $2', [runId, hash])).n);

  test('getActiveSnapshot rejects on a query fault instead of reading as "no snapshot"', async () => {
    const { getActiveSnapshot } = await import('../scripts/lib/store/arch/snapshots.mjs');
    await assert.rejects(getActiveSnapshot('not-a-uuid'), /uuid/i);
  });

  test('final review: a failed metadata write keeps the findings and reports verdictPersisted:false', async () => {
    const { recordFinalReviewFindings } = await import('../scripts/lib/store/runs-findings.mjs');
    const fp = `fr-meta-${crypto.randomUUID().slice(0, 8)}`;
    const res = await recordFinalReviewFindings(runId, { primary: [finding(fp)], primaryRan: true, verdict: 'NOT_A_VERDICT', repoId });
    assert.equal(res.findingsRecorded, true);
    assert.equal(res.verdictPersisted, false);
    assert.equal(await countByHash(fp), 1);
  });

  test('final review: a transaction left unusable reports findingsRecorded:false, never a silent rollback', async () => {
    const { recordFinalReviewFindings } = await import('../scripts/lib/store/runs-findings.mjs');
    const fp = `fr-abort-${crypto.randomUUID().slice(0, 8)}`;
    await q.query(`CREATE OR REPLACE FUNCTION dc_kill() RETURNS trigger LANGUAGE plpgsql AS
      'BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NEW; END'`);
    await q.query(`CREATE TRIGGER dc_kill BEFORE UPDATE ON audit_runs FOR EACH ROW WHEN (NEW.id = '${runId}') EXECUTE FUNCTION dc_kill()`);
    // The killed backend also emits 'error' on the checked-out client; unheard, node reports it as an uncaughtException.
    const { getPool } = await import('../scripts/lib/db/client.mjs');
    const pool = await getPool();
    const swallow = (client) => client.once('error', () => {});
    pool.on('acquire', swallow);
    try {
      const res = await recordFinalReviewFindings(runId, { primary: [finding(fp)], primaryRan: true, verdict: 'APPROVE', repoId });
      assert.equal(res.findingsRecorded, false);
      assert.equal(res.verdictPersisted, false);
    } finally {
      pool.off('acquire', swallow);
      await q.query('DROP TRIGGER dc_kill ON audit_runs');
      await q.query('DROP FUNCTION dc_kill()');
    }
    assert.equal(await countByHash(fp), 0);
  });

  test('a foreign repoId writes nothing on each guarded run-id writer', async () => {
    const m = await import('../scripts/lib/store/runs-findings.mjs');
    const fp = `own-${crypto.randomUUID().slice(0, 8)}`;
    const own = { repoId: otherRepoId };
    assert.equal((await m.recordFindings(runId, [finding(fp)], 'merged', 1, own)).reason, 'foreign-run');
    assert.equal((await m.recordRunComplete(runId, { rounds: 7 }, own)).reason, 'foreign-run');
    assert.equal((await m.updateRunMeta(runId, { geminiVerdict: 'REJECT' }, own)).reason, 'foreign-run');
    assert.equal((await m.recordPassStats(runId, 'foreign-pass', { raised: 1 }, 1, own)).reason, 'foreign-run');
    assert.equal((await m.updatePassStatsPostDeliberation(runId, { p: { accepted: 1, dismissed: 0 } }, own)).reason, 'foreign-run');
    const fr = await m.recordFinalReviewFindings(runId, { primary: [finding(fp)], primaryRan: true, verdict: 'APPROVE', ...own });
    assert.deepEqual([fr.findingsRecorded, fr.verdictPersisted, fr.reason], [false, false, 'foreign-run']);
    assert.equal((await m.adjudicateFinalReviewFinding(runId, fp, 'accepted', own)).reason, 'foreign-run');
    assert.equal((await m.recordFinalReviewFix(runId, fp, own)).reason, 'foreign-run');
    assert.equal(await countByHash(fp), 0);
    const run = await q.one('SELECT rounds, gemini_verdict FROM audit_runs WHERE id = $1', [runId]);
    assert.notEqual(run.rounds, 7);
    assert.notEqual(run.gemini_verdict, 'REJECT');
  });

  test('the owning repoId writes the whole final review', async () => {
    const { recordFinalReviewFindings } = await import('../scripts/lib/store/runs-findings.mjs');
    const fp = `fr-own-${crypto.randomUUID().slice(0, 8)}`;
    const res = await recordFinalReviewFindings(runId, { primary: [finding(fp)], primaryRan: true, verdict: 'APPROVE', repoId });
    assert.deepEqual([res.findingsRecorded, res.verdictPersisted], [true, true]);
    assert.equal((await q.one('SELECT gemini_verdict FROM audit_runs WHERE id = $1', [runId])).gemini_verdict, 'APPROVE');
  });

  test("an omitted remediationState keeps the finding's value on the event row; supplied wins; invalid rolls back", async () => {
    const fp = `rs-${crypto.randomUUID().slice(0, 8)}`;
    const ins = await q.one(
      `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, remediation_state)
       VALUES ($1, $2, 'merged', 'HIGH', 'test', 'planned') RETURNING id`, [runId, fp]);
    const event = { adjudicationOutcome: 'accepted', adjudicatorKind: 'pipeline', ruling: 'sustain', round: 1 };
    const latest = async () => (await q.one(
      'SELECT remediation_state FROM finding_adjudication_events WHERE finding_id = $1', [ins.id])).remediation_state;
    assert.deepEqual(await recordAdjudicationEvent(runId, fp, event), { ok: true });
    assert.equal(await latest(), 'planned');
    assert.deepEqual(await recordAdjudicationEvent(runId, fp, { ...event, remediationState: 'fixed' }), { ok: true });
    assert.equal(await latest(), 'fixed');
    const bad = await recordAdjudicationEvent(runId, fp, { ...event, remediationState: 'nonsense' });
    assert.equal(bad.reason, 'db-error');
    assert.equal(await latest(), 'fixed');
  });

  // ── Phase 7: persistKeptEmbeddings' isCallerTx contract ──────────────────

  test('isCallerTx:true — a thrown DB error is isolated via SAVEPOINT and does NOT roll back a sibling statement (round-5 audit M1)', async () => {
    const fp = `pke-tx-${crypto.randomUUID().slice(0, 8)}`;
    let embedResult;
    await withTx(async (client) => {
      // Statement 1: a real, otherwise-valid INSERT that would succeed on its own.
      const ins = await client.query(
        `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category)
         VALUES ($1, $2, 'merged', 'HIGH', 'test') RETURNING id`,
        [runId, fp]
      );
      const findingId = ins.rows[0].id;
      // Statement 2: persistKeptEmbeddings, forced to fail — finding_embeddings.embedding
      // is VECTOR(768); a 3-element vector is a genuine pgvector dimension-mismatch error,
      // not a JS-level throw.
      const f = { _hash: fp, detail: 'x' };
      embedResult = await persistKeptEmbeddings(
        client, [f], new Map([[f, [0.1, 0.2, 0.3]]]), new Map([[findingKeyString({ fingerprint: fp }), findingId]]),
        runId, { provenanceId: 'test-model', dim: 3 }, true
      );
    });
    // round-5 audit M1: embeddings are explicitly BEST-EFFORT — a genuine write
    // failure must cost ONLY the embedding, isolated via a nested SAVEPOINT
    // (persistKeptEmbeddings wraps its own write in withTx, which auto-detects
    // the active transaction and nests rather than propagating), never the
    // primary finding already inserted earlier in the SAME transaction. This
    // replaces the Phase-7-era contract (rethrow → poison the whole tx): that
    // fix correctly stopped the error being SILENT, but over-corrected into
    // letting an optional index write discard real primary findings — the
    // exact "one bad field costs the whole batch" failure this file's other
    // guards all exist to prevent, just one level removed. Loud reporting
    // (result.failed, the stderr log) is preserved either way.
    assert.deepEqual(embedResult, { persisted: 0, failed: 1 });
    const row = await q.one(`SELECT id FROM audit_findings WHERE run_id = $1 AND finding_fingerprint = $2`, [runId, fp]);
    assert.ok(row, 'the sibling INSERT must survive — the embedding failure is isolated via savepoint, not the outer transaction');
  });

  test('isCallerTx:false (standalone pool connection) — the same failure is caught and does not abort anything', async () => {
    const fp = `pke-pool-${crypto.randomUUID().slice(0, 8)}`;
    const ins = await q.one(
      `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category)
       VALUES ($1, $2, 'merged', 'HIGH', 'test') RETURNING id`,
      [runId, fp]
    );
    const f = { _hash: fp, detail: 'x' };
    const pool = await (await import('../scripts/lib/db/client.mjs')).getPool();
    const result = await persistKeptEmbeddings(
      pool, [f], new Map([[f, [0.1, 0.2, 0.3]]]), new Map([[findingKeyString({ fingerprint: fp }), ins.id]]),
      runId, { provenanceId: 'test-model', dim: 3 }, false
    );
    assert.equal(result.failed, 1);
    assert.equal(result.persisted, 0);
    // No enclosing transaction, so the sibling row (inserted independently,
    // above, outside any withTx) is completely unaffected.
    const row = await q.one(`SELECT id FROM audit_findings WHERE run_id = $1 AND finding_fingerprint = $2`, [runId, fp]);
    assert.ok(row, 'the independently-committed sibling row must be untouched');
  });

  // ── Phase 8: projectRemediationState's (terminal write + throttle stamp)
  //    transaction grouping — the mechanism the Phase 8 fix depends on ────────

  test('a failure elsewhere in projectRemediationState\'s transaction rolls back the terminal remediation_state write (via the real markFindingsRemediation — round-1 audit M4)', async () => {
    const fp = `prs-tx-${crypto.randomUUID().slice(0, 8)}`;
    const ins = await q.one(
      `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, adjudication_outcome)
       VALUES ($1, $2, 'merged', 'HIGH', 'test', 'accepted') RETURNING id`,
      [runId, fp]
    );
    await q.query(
      `INSERT INTO finding_adjudication_events (finding_id, adjudication_outcome, remediation_state, round) VALUES ($1, 'accepted', 'pending', 1)`,
      [ins.id]
    );
    // Through the REAL public entry point, not hand-rolled SQL (round-1 audit
    // M4 — the original version of this test reenacted the UPDATE statements
    // instead of exercising production code). markFindingsRemediation resolves
    // the row by (repoId, fingerprint) — the seeded audit_runs row for `runId`
    // belongs to `repoId` — then calls projectRemediationState(id, 'verified',
    // {resolvedRound}), whose two statements (terminal state, adjudication
    // event) run inside ONE withTx. An out-of-int4-range resolvedRound forces
    // a REAL Postgres error on the SECOND statement — proving the FIRST (the
    // terminal write) rolls back too, the exact grouping property Phase 8's
    // throttle-stamp addition (a third statement in that same group, exercised
    // by the "lands atomically on success" test above) depends on.
    // markFindingsRemediation is fail-open per row (never throws to its
    // caller), so the proof is in its return value and the DB state, not a
    // rejection.
    const res = await markFindingsRemediation(repoId, [
      { findingFingerprint: fp, state: 'verified', resolvedRound: 99999999999 },
    ]);
    assert.equal(res.updated, 0, 'the per-row failure must not be counted as updated');
    assert.equal(res.attempted, 1);
    const row = await q.one(`SELECT remediation_state FROM audit_findings WHERE id = $1`, [ins.id]);
    assert.equal(row.remediation_state, null, 'the terminal write must have rolled back alongside the later statement\'s failure');
  });

  test('applyRemediationVerificationResults "resolved" — the terminal write AND the throttle stamp land atomically on success', async () => {
    const fp = `arvr-ok-${crypto.randomUUID().slice(0, 8)}`;
    const ins = await q.one(
      `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, adjudication_outcome)
       VALUES ($1, $2, 'merged', 'HIGH', 'test', 'accepted') RETURNING id`,
      [runId, fp]
    );
    await q.query(
      `INSERT INTO finding_adjudication_events (finding_id, adjudication_outcome, remediation_state, round) VALUES ($1, 'accepted', 'pending', 1)`,
      [ins.id]
    );
    const res = await applyRemediationVerificationResults(repoId, [
      { findingId: ins.id, outcome: 'resolved', checkedAtCommit: 'deadbeef' },
    ]);
    assert.equal(res.updated, 1);
    const row = await q.one(
      `SELECT remediation_state, remediation_last_checked_at, remediation_last_checked_commit FROM audit_findings WHERE id = $1`,
      [ins.id]
    );
    assert.equal(row.remediation_state, 'verified');
    assert.ok(row.remediation_last_checked_at, 'the throttle stamp must have landed in the SAME call');
    assert.equal(row.remediation_last_checked_commit, 'deadbeef');
  });

  // ── round-1 audit regressions: recordFindings' validate-then-dedup order ──

  test('H5: an invalid FIRST entry sharing a key with a later VALID entry does not suppress the valid one', async () => {
    const hash = `h5-${crypto.randomUUID().slice(0, 8)}`;
    const findings = [
      // Invalid: no severity — must be dropped, and must NOT claim the dedup
      // slot ahead of the valid entry below sharing the same (fingerprint,
      // bucket) key (both use the same explicit _hash and _bucket).
      { _hash: hash, _bucket: null, category: 'test', section: 'x', detail: 'invalid — no severity' },
      { _hash: hash, _bucket: null, severity: 'HIGH', category: 'test', section: 'x', detail: 'valid' },
    ];
    const res = await recordFindings(runId, findings, 'merged', 1);
    assert.equal(res.rows, 1, 'exactly the valid entry must persist');
    assert.equal(res.droppedCount, 1, 'exactly the invalid entry must be dropped');
    const row = await q.one(
      `SELECT severity FROM audit_findings WHERE run_id = $1 AND finding_fingerprint = $2`,
      [runId, hash]
    );
    assert.ok(row, 'the valid entry must actually be queryable — not silently lost alongside the invalid one');
    assert.equal(row.severity, 'HIGH');
  });

  test('H18: an out-of-domain severity is dropped, not persisted or sent to the CHECK constraint', async () => {
    const hash = `h18-${crypto.randomUUID().slice(0, 8)}`;
    const res = await recordFindings(
      runId,
      [{ _hash: hash, severity: 'CRITICAL', category: 'test', section: 'x', detail: 'out-of-domain severity' }],
      'merged', 1
    );
    assert.equal(res.rows, 0, 'a truthy but out-of-domain severity must be dropped, same as a falsy one');
    assert.equal(res.droppedCount, 1);
    const row = await q.one(
      `SELECT id FROM audit_findings WHERE run_id = $1 AND finding_fingerprint = $2`,
      [runId, hash]
    );
    assert.equal(row, null, 'no row — the CHECK constraint was never even reached');
  });

  // ── round-3 audit regressions ─────────────────────────────────────────────

  test('H1: an out-of-domain bucket is DROPPED, not silently coerced to null (which is itself a real, different identity)', async () => {
    const hash = `r3h1-${crypto.randomUUID().slice(0, 8)}`;
    const res = await recordFindings(
      runId,
      [{ _hash: hash, _bucket: 'not-a-real-bucket', severity: 'HIGH', category: 'test', section: 'x', detail: 'bad bucket' }],
      'final-review', 0
    );
    assert.equal(res.rows, 0, 'an out-of-domain bucket must be dropped, same treatment as an out-of-domain severity');
    assert.equal(res.droppedCount, 1);
    const row = await q.one(
      `SELECT id FROM audit_findings WHERE run_id = $1 AND finding_fingerprint = $2`,
      [runId, hash]
    );
    assert.equal(row, null, 'no row — must NOT have been silently written with bucket coerced to null');
  });

  test('H1 (positive control): a VALID bucket persists normally, and a null bucket is still accepted (not flagged as invalid)', async () => {
    const hashValid = `r3h1-valid-${crypto.randomUUID().slice(0, 8)}`;
    const hashNull = `r3h1-null-${crypto.randomUUID().slice(0, 8)}`;
    const res = await recordFindings(
      runId,
      [
        { _hash: hashValid, _bucket: 'primary-only', severity: 'HIGH', category: 'test', section: 'x', detail: 'valid bucket' },
        { _hash: hashNull, _bucket: null, severity: 'HIGH', category: 'test', section: 'x', detail: 'null bucket' },
      ],
      'final-review', 0
    );
    assert.equal(res.rows, 2);
    assert.equal(res.droppedCount, 0);
    const rows = await q.many(
      `SELECT finding_fingerprint, bucket FROM audit_findings WHERE run_id = $1 AND finding_fingerprint = ANY($2) ORDER BY finding_fingerprint`,
      [runId, [hashValid, hashNull]]
    );
    assert.equal(rows.find((r) => r.finding_fingerprint === hashValid).bucket, 'primary-only');
    assert.equal(rows.find((r) => r.finding_fingerprint === hashNull).bucket, null);
  });

  test('H1 (mixed batch): a bucket-invalid entry does not suppress a valid entry sharing its (post-coercion) identity slot', async () => {
    // Before this fix, an invalid bucket coerced to null — colliding with a
    // genuinely null-bucket finding sharing the same fingerprint. Prove the
    // invalid one is dropped and the real null-bucket one survives untouched.
    const hash = `r3h1-mixed-${crypto.randomUUID().slice(0, 8)}`;
    const res = await recordFindings(
      runId,
      [
        { _hash: hash, _bucket: 'garbage', severity: 'HIGH', category: 'test', section: 'x', detail: 'invalid — would collide if coerced' },
        { _hash: hash, _bucket: null, severity: 'MEDIUM', category: 'test', section: 'x', detail: 'the real null-bucket finding' },
      ],
      'final-review', 0
    );
    assert.equal(res.rows, 1, 'exactly the valid (null-bucket) entry must persist');
    assert.equal(res.droppedCount, 1, 'exactly the bucket-invalid entry must be dropped');
    const row = await q.one(
      `SELECT severity, bucket FROM audit_findings WHERE run_id = $1 AND finding_fingerprint = $2`,
      [runId, hash]
    );
    assert.ok(row, 'the valid null-bucket entry must be queryable');
    assert.equal(row.severity, 'MEDIUM', 'must be the REAL null-bucket finding, not a coerced-then-collided one');
    assert.equal(row.bucket, null);
  });

  // ── round-2 audit regressions ─────────────────────────────────────────────

  test('H1: updateRunMeta reports {ok:false} for a runId that matches no row, instead of {ok:true} on a query that simply threw nothing', async () => {
    const res = await updateRunMeta(crypto.randomUUID(), { geminiVerdict: 'APPROVE' });
    assert.deepEqual(res, { ok: false }, 'a 0-row UPDATE must not read as success just because nothing threw');
  });

  test('H2/H3: markFindingsRemediation\'s row-id path rejects an id owned by a DIFFERENT repo (write-predicate ownership, not a prior SELECT)', async () => {
    const fp = `h2-cross-repo-${crypto.randomUUID().slice(0, 8)}`;
    const otherRunId = crypto.randomUUID();
    await q.query(
      `INSERT INTO audit_runs (id, repo_id, plan_file, mode) VALUES ($1, $2, 'docs/plans/test-fixture.md', 'code')`,
      [otherRunId, otherRepoId]);
    const ins = await q.one(
      `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category)
       VALUES ($1, $2, 'merged', 'HIGH', 'test') RETURNING id`,
      [otherRunId, fp]
    );
    // Addressed by id, but under `repoId` — the finding actually belongs to `otherRepoId`.
    const res = await markFindingsRemediation(repoId, [
      { id: ins.id, findingFingerprint: fp, state: 'fixed' },
    ]);
    assert.equal(res.updated, 0, 'a cross-repo id must not be updated, even though the id itself is real');
    const row = await q.one(`SELECT remediation_state FROM audit_findings WHERE id = $1`, [ins.id]);
    assert.equal(row.remediation_state, null, 'the cross-repo row must be untouched');
    await q.query('DELETE FROM audit_findings WHERE run_id = $1', [otherRunId]);
    await q.query('DELETE FROM audit_runs WHERE id = $1', [otherRunId]);
  });

  test('H3: markFindingsRemediation\'s row-id path rejects an id whose ACTUAL fingerprint does not match the supplied one, even though the id is owned by the right repo', async () => {
    const realFp = `h3-real-${crypto.randomUUID().slice(0, 8)}`;
    const wrongFp = `h3-wrong-${crypto.randomUUID().slice(0, 8)}`;
    const ins = await q.one(
      `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category)
       VALUES ($1, $2, 'merged', 'HIGH', 'test') RETURNING id`,
      [runId, realFp]
    );
    // Same repo, real id — but the caller's fingerprint doesn't match the row's.
    const res = await markFindingsRemediation(repoId, [
      { id: ins.id, findingFingerprint: wrongFp, state: 'fixed' },
    ]);
    assert.equal(res.updated, 0, 'a fingerprint mismatch must block the write even with a valid, repo-owned id');
    const row = await q.one(`SELECT remediation_state FROM audit_findings WHERE id = $1`, [ins.id]);
    assert.equal(row.remediation_state, null, 'the mismatched-fingerprint row must be untouched');
  });

  // ── queue burn-down 2026-10-02 (store cluster) ────────────────────────────

  /** A merged-pass finding with a pending adjudication event, owned by `runId`. */
  async function seedFindingWithEvent(prefix) {
    const fp = `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
    const ins = await q.one(
      `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, adjudication_outcome)
       VALUES ($1, $2, 'merged', 'HIGH', 'test', 'accepted') RETURNING id`, [runId, fp]);
    await q.query(
      `INSERT INTO finding_adjudication_events (finding_id, adjudication_outcome, remediation_state, round) VALUES ($1, 'accepted', 'pending', 1)`,
      [ins.id]);
    return { fp, id: ins.id };
  }

  const vec768 = (x) => Array.from({ length: 768 }, (_, i) => (i === 0 ? x : 0.001));

  /** Run `fn` with a test-only trigger installed on audit_findings, always dropping it. */
  async function withTrigger(name, timing, whenSql, fn) {
    await q.query(`CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN IF ${whenSql} THEN ${timing === 'skip' ? 'RETURN NULL' : `RAISE EXCEPTION '${name} fired'`}; END IF; RETURN NEW; END $f$`);
    await q.query(`CREATE TRIGGER ${name} BEFORE ${timing === 'skip' ? 'INSERT' : 'UPDATE'} ON audit_findings
      FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    try { return await fn(); } finally {
      await q.query(`DROP TRIGGER IF EXISTS ${name} ON audit_findings`);
      await q.query(`DROP FUNCTION IF EXISTS ${name}()`);
    }
  }

  test('round-6 H3: a malformed vector (toVectorLiteral throws) inside a caller tx costs one embedding, not the transaction', async () => {
    const fp = `pke-nan-${crypto.randomUUID().slice(0, 8)}`;
    let embedResult;
    await withTx(async (client) => {
      const ins = await client.query(
        `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category)
         VALUES ($1, $2, 'merged', 'HIGH', 'test') RETURNING id`, [runId, fp]);
      const f = { _hash: fp, detail: 'x' };
      embedResult = await persistKeptEmbeddings(
        client, [f], new Map([[f, [0.1, Number.NaN]]]), new Map([[findingKeyString({ fingerprint: fp }), ins.rows[0].id]]),
        runId, { provenanceId: 'test-model', dim: 768 }, true);
    });
    assert.deepEqual(embedResult, { persisted: 0, failed: 1 });
    assert.ok(await q.one(`SELECT id FROM audit_findings WHERE run_id = $1 AND finding_fingerprint = $2`, [runId, fp]),
      'the sibling INSERT must commit — a synchronous throw must not escape the per-embedding guard');
  });

  test('round-6 H1: the savepoint write goes through the client withTx hands back, not the outer exec', async () => {
    const fp = `pke-sp-${crypto.randomUUID().slice(0, 8)}`;
    const poisoned = { query: async () => { throw new Error('the outer exec must not be used for the savepoint write'); } };
    let embedResult, id;
    await withTx(async (client) => {
      id = (await client.query(
        `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category)
         VALUES ($1, $2, 'merged', 'HIGH', 'test') RETURNING id`, [runId, fp])).rows[0].id;
      const f = { _hash: fp, detail: 'x' };
      embedResult = await persistKeptEmbeddings(
        poisoned, [f], new Map([[f, vec768(0.5)]]), new Map([[findingKeyString({ fingerprint: fp }), id]]),
        runId, { provenanceId: 'test-model', dim: 768 }, true);
    });
    assert.deepEqual(embedResult, { persisted: 1, failed: 0 });
    assert.ok(await q.one(`SELECT finding_id FROM finding_embeddings WHERE finding_id = $1`, [id]));
  });

  test('round-2 H4: two same-fingerprint findings in different buckets each get THEIR OWN embedding', async () => {
    const fp = `pke-bucket-${crypto.randomUUID().slice(0, 8)}`;
    const both = await q.one(`INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, bucket)
      VALUES ($1, $2, 'final-review-shadow', 'HIGH', 'test', 'both') RETURNING id`, [runId, fp]);
    const only = await q.one(`INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, bucket)
      VALUES ($1, $2, 'final-review-shadow', 'HIGH', 'test', 'shadow-only') RETURNING id`, [runId, fp]);
    const fBoth = { _hash: fp, _bucket: 'both', detail: 'b' };
    const fOnly = { _hash: fp, _bucket: 'shadow-only', detail: 'o' };
    const idByKey = new Map([
      [findingKeyString({ fingerprint: fp, bucket: 'both' }), both.id],
      [findingKeyString({ fingerprint: fp, bucket: 'shadow-only' }), only.id],
    ]);
    const pool = await (await import('../scripts/lib/db/client.mjs')).getPool();
    const res = await persistKeptEmbeddings(pool, [fBoth, fOnly], new Map([[fBoth, vec768(0.25)], [fOnly, vec768(0.75)]]),
      idByKey, runId, { provenanceId: 'test-model', dim: 768 }, false, true);
    assert.deepEqual(res, { persisted: 2, failed: 0 });
    const lead = async (id) => Number((await q.one(
      `SELECT (embedding::real[])[1] AS v FROM finding_embeddings WHERE finding_id = $1`, [id])).v);
    assert.equal(await lead(both.id), 0.25);
    assert.equal(await lead(only.id), 0.75, 'a fingerprint-only id map would have attached both vectors to ONE finding');
  });

  test('recordFindings: a row the database silently did not write (trigger) is a failed write, not applied:true', async () => {
    const ok = `trigger-keep-${crypto.randomUUID().slice(0, 8)}`;
    const skipped = `trigger-skip-${crypto.randomUUID().slice(0, 8)}`;
    const res = await withTrigger('test_skip_finding', 'skip', `NEW.finding_fingerprint LIKE 'trigger-skip-%'`, () =>
      recordFindings(runId, [
        { _hash: ok, severity: 'HIGH', category: 'test', section: 'x', detail: 'lands' },
        { _hash: skipped, severity: 'HIGH', category: 'test', section: 'x', detail: 'skipped by trigger' },
      ], 'merged', 1));
    assert.equal(res.applied, false, 'RETURNING named 1 of 2 rows — the receipt must not claim both landed');
    assert.equal(res.reason, 'write-failed');
  });

  test('Phase 8: a failing throttle stamp rolls back the terminal "verified" write it accompanies', async () => {
    const { id } = await seedFindingWithEvent('throttle-atomic');
    const res = await withTrigger('test_fail_throttle', 'raise', `NEW.remediation_last_checked_commit = 'boom-throttle'`, () =>
      applyRemediationVerificationResults(repoId, [{ findingId: id, outcome: 'resolved', checkedAtCommit: 'boom-throttle' }]));
    assert.equal(res.updated, 0);
    const row = await q.one(`SELECT remediation_state FROM audit_findings WHERE id = $1`, [id]);
    assert.equal(row.remediation_state, null, 'verified must not land without its throttle stamp — one transaction');
  });

  test('round-4 H1: an UNRESOLVED throttle-column probe is reported as such, not read as an un-migrated store', async () => {
    const { id } = await seedFindingWithEvent('throttle-probe');
    _resetRunReadColumnCache();
    const transient = async (sql) => {
      if (/remediation_last_checked_at/.test(sql)) { const e = new Error('connection terminated'); e.code = '57P01'; throw e; }
      return q.many(sql);
    };
    const logged = [];
    const write = process.stderr.write;
    process.stderr.write = (m, ...rest) => { logged.push(String(m)); return write.call(process.stderr, m, ...rest); };
    let res;
    try {
      res = await applyRemediationVerificationResults(repoId, [{ findingId: id, outcome: 'resolved', checkedAtCommit: 'c0ffee' }], { many: transient });
    } finally { process.stderr.write = write; _resetRunReadColumnCache(); }
    assert.equal(res.updated, 1, 'the terminal write still lands');
    assert.ok(logged.some((m) => /probe failed transiently — treating throttle columns as unavailable for THIS batch only/.test(m)),
      'an unresolved probe must say so — silently degrading reads exactly like a store that lacks the columns');
  });

  test('a capability probe of an ABSENT column inside a caller transaction does not abort that transaction', async () => {
    // db/query.mjs binds `many` to the active tx client, so a probe that fails
    // (an un-migrated store's probe) used to abort the caller's transaction.
    _resetRunReadColumnCache();
    const fp = `probe-tx-${crypto.randomUUID().slice(0, 8)}`;
    await withTx(async (client) => {
      assert.equal(await columnExists('audit_findings', 'no_such_column_probe', q.many, async () => true), false);
      await client.query(`INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category)
        VALUES ($1, $2, 'merged', 'HIGH', 'test')`, [runId, fp]);
    });
    _resetRunReadColumnCache();
    assert.ok(await q.one(`SELECT id FROM audit_findings WHERE run_id = $1 AND finding_fingerprint = $2`, [runId, fp]));
  });

  test('Phase 5: reconciliation writes the SPECIFIC divergent row, not the newest row sharing its fingerprint', async () => {
    const fp = `reconcile-${crypto.randomUUID().slice(0, 8)}`;
    const olderRun = crypto.randomUUID();
    const newerRun = crypto.randomUUID();
    await q.query(`INSERT INTO audit_runs (id, repo_id, plan_file, mode) VALUES ($1, $3, 'p.md', 'code'), ($2, $3, 'p.md', 'code')`,
      [olderRun, newerRun, repoId]);
    try {
      const older = await q.one(`INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, adjudication_outcome, remediation_state, created_at)
        VALUES ($1, $2, 'merged', 'HIGH', 'test', 'accepted', 'pending', now() - interval '1 hour') RETURNING id`, [olderRun, fp]);
      await q.query(`INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, adjudication_outcome, remediation_state)
        VALUES ($1, $2, 'merged', 'HIGH', 'test', 'accepted', 'fixed')`, [newerRun, fp]);
      const res = await reconcileRemediationProjection(repoId, { entries: [{ semanticHash: fp, remediationState: 'fixed' }] });
      assert.equal(res.reconciled, 1);
      const row = await q.one(`SELECT remediation_state FROM audit_findings WHERE id = $1`, [older.id]);
      assert.equal(row.remediation_state, 'fixed', 'the divergent (older) row is the one that must be healed');
    } finally {
      await q.query('DELETE FROM audit_findings WHERE run_id = ANY($1)', [[olderRun, newerRun]]);
      await q.query('DELETE FROM audit_runs WHERE id = ANY($1)', [[olderRun, newerRun]]);
    }
  });

  test('a reconciliation whose per-row write FAILS reports the shortfall (attempted > reconciled), not a bare ok', async () => {
    const fp = `reconcile-fail-${crypto.randomUUID().slice(0, 8)}`;
    await q.query(`INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, adjudication_outcome, remediation_state)
      VALUES ($1, $2, 'merged', 'HIGH', 'test', 'accepted', 'pending')`, [runId, fp]);
    const res = await withTrigger('test_fail_reconcile', 'raise', `NEW.finding_fingerprint LIKE 'reconcile-fail-%' AND NEW.remediation_state = 'fixed'`, () =>
      reconcileRemediationProjection(repoId, { entries: [{ semanticHash: fp, remediationState: 'fixed' }] }));
    assert.equal(res.reconciled, 0);
    assert.equal(res.attempted, 1, 'the caller must be able to see that 1 was attempted and 0 landed');
  });

  test('Phase 6: run-id reuse is refused when exactly ONE side carries a repo id', async () => {
    assert.equal(await recordRunStart(null, 'p.md', 'code', { runId }), null,
      'a caller that omits repoId must not attach to a run owned by a repo');
    assert.equal(await recordRunStart(repoId, 'p.md', 'code', { runId }), runId, 'positive control: the owning repo reuses it');
  });

  test('Phase 4: recordAdjudicationEvent names a missing finding instead of resolving to undefined', async () => {
    const res = await recordAdjudicationEvent(runId, `nosuch-${crypto.randomUUID().slice(0, 8)}`, {
      adjudicationOutcome: 'accepted', remediationState: 'fixed', ruling: 'sustain', round: 1, adjudicatorKind: 'pipeline',
    });
    assert.deepEqual(res, { ok: false, reason: 'no-match' });
  });

  test('a "resolved" verdict does not overwrite a remediation state that moved on after the row was selected', async () => {
    // The reconciler selects pending/planned rows, asks an LLM, then writes
    // 'verified'. A finding recorded as REGRESSED in that window must not be
    // silently flipped back to verified by a verdict about an older commit.
    const { id } = await seedFindingWithEvent('stale-verify');
    await q.query(`UPDATE audit_findings SET remediation_state = 'regressed' WHERE id = $1`, [id]);
    const res = await applyRemediationVerificationResults(repoId, [
      { findingId: id, outcome: 'resolved', checkedAtCommit: 'cafef00d' },
    ]);
    assert.equal(res.updated, 0, 'a write against a row that is no longer open must not be counted');
    const row = await q.one(`SELECT remediation_state FROM audit_findings WHERE id = $1`, [id]);
    assert.equal(row.remediation_state, 'regressed');
  });

  test('lock order: an adjudication racing a remediation projection of the SAME finding does not deadlock', async () => {
    // projectRemediationState locks audit_findings, then finding_adjudication_events.
    // recordAdjudicationEvent used to take them in the OPPOSITE order (delete the
    // event, then update the finding) — two transactions each holding the lock the
    // other needs, which Postgres breaks by aborting one of them (40P01).
    const { fp, id } = await seedFindingWithEvent('lockorder');
    const { getPool } = await import('../scripts/lib/db/client.mjs');
    const pool = await getPool();
    const t1 = await pool.connect();
    let adjudication;
    let committed = false;
    try {
      await t1.query('BEGIN');
      const { rows: [{ pid }] } = await t1.query('SELECT pg_backend_pid() AS pid');
      await t1.query(`UPDATE audit_findings SET remediation_state = 'fixed' WHERE id = $1`, [id]); // projection, statement 1
      adjudication = recordAdjudicationEvent(runId, fp, {
        adjudicationOutcome: 'accepted', remediationState: 'fixed', ruling: 'sustain', round: 1, adjudicatorKind: 'pipeline',
      });
      // Barrier, not a sleep: proceed only once the adjudication is OBSERVED waiting
      // on the lock T1 holds, so the interleaving under test is the one that ran.
      await waitUntilBlockedBy(pool, pid);
      await t1.query(`UPDATE finding_adjudication_events SET remediation_state = 'fixed' WHERE finding_id = $1`, [id]); // statement 2
      await t1.query('COMMIT');
      committed = true;
    } finally {
      // An open transaction must never go back to the pool, and the competing
      // call must be settled on every exit path (it unblocks on the rollback).
      if (!committed) await t1.query('ROLLBACK').catch(() => {});
      t1.release();
      await adjudication?.catch(() => {});
    }
    assert.deepEqual(await adjudication, { ok: true }, 'the adjudication must not be the deadlock victim');
    const ev = await q.many(`SELECT remediation_state FROM finding_adjudication_events WHERE finding_id = $1`, [id]);
    assert.deepEqual(ev, [{ remediation_state: 'fixed' }]);
  });

  test('the lock barrier fails when nothing blocks (so the lock-order/dismissal tests cannot pass by never interleaving)', async () => {
    const { getPool } = await import('../scripts/lib/db/client.mjs');
    const pool = await getPool();
    const holder = await pool.connect();
    try {
      const { rows: [{ pid }] } = await holder.query('SELECT pg_backend_pid() AS pid');
      await assert.rejects(waitUntilBlockedBy(pool, pid, { timeoutMs: 150, pollMs: 10 }), /never reached the lock/);
    } finally {
      holder.release();
    }
  });

  test('recordPassStats: an UNRESOLVED round probe writes no row, rather than a round-N row filed as round 1', async () => {
    const { recordPassStats, _resetPassStatsRoundColumnCache } = await import('../scripts/lib/store/runs-findings.mjs');
    const { detectPassStatsRoundColumn } = await import('../scripts/lib/store/column-probes.mjs');
    const flaky = async () => { throw Object.assign(new Error('connection reset'), { code: '57P01' }); };
    const passName = `unresolved-${crypto.randomUUID().slice(0, 8)}`;
    _resetPassStatsRoundColumnCache();
    const res = await recordPassStats(runId, passName, { raised: 1 }, 3, { detectRound: () => detectPassStatsRoundColumn(flaky, async () => true) });
    assert.deepEqual({ applied: res.applied, rows: res.rows, reason: res.reason }, { applied: false, rows: 0, reason: 'round-probe-unresolved' });
    const none = await q.many('SELECT 1 FROM audit_pass_stats WHERE run_id = $1 AND pass_name = $2', [runId, passName]);
    assert.equal(none.length, 0, 'no row may be written when the round column could not be probed');

    // Positive control: the real probe resolves, so the same call writes the row WITH its round.
    _resetPassStatsRoundColumnCache();
    const ok = await recordPassStats(runId, passName, { raised: 1 }, 3);
    assert.equal(ok.applied, true, JSON.stringify(ok));
    const row = await q.one('SELECT round FROM audit_pass_stats WHERE run_id = $1 AND pass_name = $2', [runId, passName]);
    assert.equal(row.round, 3, 'with a resolved probe the supplied round is stored, not defaulted to 1');
    await q.query('DELETE FROM audit_pass_stats WHERE run_id = $1 AND pass_name = $2', [runId, passName]);
  });

  test('H2/H3 (positive control): the SAME row-id path succeeds when repo AND fingerprint both match', async () => {
    const fp = `h2h3-ok-${crypto.randomUUID().slice(0, 8)}`;
    const ins = await q.one(
      `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category)
       VALUES ($1, $2, 'merged', 'HIGH', 'test') RETURNING id`,
      [runId, fp]
    );
    const res = await markFindingsRemediation(repoId, [
      { id: ins.id, findingFingerprint: fp, state: 'fixed' },
    ]);
    assert.equal(res.updated, 1);
    const row = await q.one(`SELECT remediation_state FROM audit_findings WHERE id = $1`, [ins.id]);
    assert.equal(row.remediation_state, 'fixed');
  });
});

// ── Drift burndown Phase 4: store writers report what they wrote (docs/plans/drift-backlog-burndown.md) ──
// A trigger that suppresses ONE row makes the database's count differ from the number requested, which is what these assert.
describe('store writers report what the database wrote (DB integration)', { skip }, () => {
  let q, mod, adj, snaps, repoId, runId;
  const exec = (sql, p = []) => q.query(sql, p);
  const fpOf = () => `p4-${crypto.randomUUID().slice(0, 8)}`;

  async function mkFinding(fp, over = {}) {
    const { rows } = await exec(
      `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category, adjudication_outcome, remediation_state)
       VALUES ($1, $2, 'merged', 'HIGH', 'test', $3, $4) RETURNING id`,
      [runId, fp, over.outcome ?? 'accepted', over.state ?? 'pending']);
    return rows[0].id;
  }
  /** A BEFORE trigger that swallows rows matching `cond` (returns NULL): the statement reports fewer rows than were requested. */
  async function suppress(table, base, cond) {
    const name = `${base}_${crypto.randomUUID().slice(0, 8)}`;   // unique per call: two runs of this suite against one database never share objects
    await exec(`CREATE OR REPLACE FUNCTION ${name}_fn() RETURNS trigger AS $$ BEGIN IF ${cond} THEN RETURN NULL; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await exec(`DROP TRIGGER IF EXISTS ${name} ON ${table}`);
    await exec(`CREATE TRIGGER ${name} BEFORE ${name.startsWith('ins') ? 'INSERT' : 'UPDATE'} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}_fn()`);
    return async () => { await exec(`DROP TRIGGER IF EXISTS ${name} ON ${table}`); await exec(`DROP FUNCTION IF EXISTS ${name}_fn()`); };
  }

  before(async () => {
    const { assertDisposableDbUrl, _resetForTest } = await import('../scripts/lib/db/client.mjs');
    assertDisposableDbUrl(TEST_URL, { productionUrl: ORIG_DB_URL });
    process.env.AUDIT_DB_URL = TEST_URL;
    _resetForTest?.();
    q = await import('../scripts/lib/db/query.mjs');
    mod = await import('../scripts/lib/store/runs-findings.mjs');
    adj = await import('../scripts/lib/store/adjudication-events.mjs');
    snaps = await import('../scripts/lib/store/arch/snapshots.mjs');
    repoId = crypto.randomUUID(); runId = crypto.randomUUID();
    await exec(`INSERT INTO audit_repos (id, name) VALUES ($1, $2)`, [repoId, `p4-${repoId.slice(0, 8)}`]);
    await exec(`INSERT INTO audit_runs (id, repo_id, plan_file, mode) VALUES ($1, $2, 'docs/plans/p4.md', 'code')`, [runId, repoId]);
  });
  after(async () => {
    if (!q) return;
    await exec('DELETE FROM suppression_events WHERE run_id = $1', [runId]);
    await exec('DELETE FROM finding_adjudication_events WHERE finding_id IN (SELECT id FROM audit_findings WHERE run_id = $1)', [runId]);
    await exec('DELETE FROM audit_findings WHERE run_id = $1', [runId]);
    await exec('DELETE FROM audit_runs WHERE id = $1', [runId]);
    await exec('DELETE FROM audit_repos WHERE id = $1', [repoId]);
    const { closePool } = await import('../scripts/lib/db/client.mjs');
    await closePool();
  });

  test('debt cluster: a failing ownership check returns each writer\'s receipt, never a rejection', async () => {
    const bad = { repoId: 'not-a-uuid' };   // the ownership SELECT itself raises 22P02
    const stats = await mod.recordPassStats(runId, 'p4-own', { raised: 1 }, 1, bad);
    assert.deepEqual([stats.applied, stats.reason, stats.error?.code], [false, 'write-failed', '22P02']);
    const written = await mod.recordFindings(runId, [{ severity: 'LOW', category: 'c', section: 's', detail: 'd', _hash: fpOf() }], 'merged', 1, bad);
    assert.deepEqual([written.applied, written.reason, written.error?.code], [false, 'write-failed', '22P02']);
    const post = await mod.updatePassStatsPostDeliberation(runId, { 'p4-own': { accepted: 1, dismissed: 0 } }, bad);
    assert.deepEqual([post.updated, post.attempted, post.reason], [0, 1, 'write-failed']);
  });

  test('a7784f0daee4: a suppressed projection makes the reconcile report `partial`, with the true count', async () => {
    const a = fpOf(); const b = fpOf();
    await mkFinding(a); await mkFinding(b);
    const off = await suppress('audit_findings', 'upd_p4_reconcile', `NEW.finding_fingerprint = '${b}'`);
    try {
      const ledger = { entries: [{ semanticHash: a, remediationState: 'fixed' }, { semanticHash: b, remediationState: 'fixed' }] };
      const r = await mod.reconcileRemediationProjection(repoId, ledger);
      assert.deepEqual([r.ok, r.reason, r.reconciled, r.attempted], [false, 'partial', 1, 2]);
    } finally { await off(); }
  });

  test('a35fce278d46: recordSuppressionEvents joins the active transaction (rolls back with it)', async () => {
    const h = fpOf();
    const res = { suppressed: [{ finding: { _hash: h }, matchedTopic: 't', matchScore: 0.9, reason: 'r' }], reopened: [], nearMisses: [] };
    await assert.rejects(q.withTx(async () => {
      const r = await mod.recordSuppressionEvents(runId, res);
      assert.equal(r.applied, true);
      throw new Error('roll back');
    }), /roll back/);
    const { rows } = await exec('SELECT 1 FROM suppression_events WHERE run_id = $1 AND finding_fingerprint = $2', [runId, h]);
    assert.equal(rows.length, 0, 'the write was committed outside the caller transaction');
  });

  test('a35fce278d46: recordSuppressionEvents reports the database count when a row is suppressed', async () => {
    const mk = (n) => ({ suppressed: [{ finding: { _hash: n }, matchedTopic: 't', matchScore: 0.9, reason: 'r' }], reopened: [], nearMisses: [] });
    const keep = fpOf(); const drop = fpOf();
    const off = await suppress('suppression_events', 'ins_p4_supp', `NEW.finding_fingerprint = '${drop}'`);
    try {
      const both = { suppressed: [...mk(keep).suppressed, ...mk(drop).suppressed], reopened: [], nearMisses: [] };
      const r = await mod.recordSuppressionEvents(runId, both);
      assert.deepEqual([r.applied, r.rows, r.attempted], [false, 1, 2]);
    } finally { await off(); }
  });

  test('a028b669a7c5: a verdict reached against a stale checked-commit is a conflict and leaves the finding open', async () => {
    const fp = fpOf();
    const id = await mkFinding(fp);
    await exec(`UPDATE audit_findings SET remediation_last_checked_commit = 'newer' WHERE id = $1`, [id]);
    const r = await mod.applyRemediationVerificationResults(repoId, [{ findingId: id, outcome: 'resolved', checkedAtCommit: 'c2', readCheckedCommit: 'older' }]);
    assert.equal(r.updated, 0); assert.equal(r.conflicts, 1);
    const { rows } = await exec('SELECT remediation_state FROM audit_findings WHERE id = $1', [id]);
    assert.equal(rows[0].remediation_state, 'pending', 'never reported resolved');
    const ok = await mod.applyRemediationVerificationResults(repoId, [{ findingId: id, outcome: 'resolved', checkedAtCommit: 'c3', readCheckedCommit: 'newer' }]);
    assert.equal(ok.updated, 1, 'the same verdict against the commit it actually read lands');
  });

  test('16fbb27c7358: an older calibration replayed after a newer one is `superseded`; a repo-less write is an error, not a decline', async () => {
    const t1 = '2026-01-01T00:00:00.000Z'; const t2 = '2026-02-01T00:00:00.000Z';
    const newer = await snaps.recordBandCalibration(repoId, { floor: 0.9, calibratedAt: t2 }, { computedAt: t2 });
    assert.deepEqual([newer.applied, newer.superseded], [true, undefined]);
    const older = await snaps.recordBandCalibration(repoId, { floor: 0.1, calibratedAt: t1 }, { computedAt: t1 });
    assert.deepEqual([older.applied, older.superseded], [true, true]);
    assert.equal((await snaps.getBandCalibration(repoId)).floor, 0.9, 'the newer row is untouched');
    const same = await snaps.recordBandCalibration(repoId, { floor: 0.5, calibratedAt: t2 }, { computedAt: t2 });
    assert.equal(same.applied, true); assert.equal(same.superseded, undefined, 'an equal stamp is admitted (last writer wins), never dropped as a replay');
    const missing = await snaps.recordBandCalibration(crypto.randomUUID(), { floor: 1, calibratedAt: t2 }, { computedAt: t2 });
    assert.equal(missing.applied, false); assert.ok(missing.error instanceof Error); assert.equal(missing.reason, 'repo-not-found');
  });

  test('16fbb27c7358: a CLEAR carries its ordering stamp, so an older calibration replayed after it is refused', async () => {
    const t1 = '2028-01-01T00:00:00.000Z'; const t2 = '2028-02-01T00:00:00.000Z';
    await snaps.recordBandCalibration(repoId, { floor: 0.7, calibratedAt: t1 }, { computedAt: t1 });
    const clear = await snaps.recordBandCalibration(repoId, null, { computedAt: t2 });
    assert.equal(clear.applied, true);
    assert.equal(await snaps.getBandCalibration(repoId), null, 'a tombstone reads as no calibration');
    const replay = await snaps.recordBandCalibration(repoId, { floor: 0.7, calibratedAt: t1 }, { computedAt: t1 });
    assert.equal(replay.superseded, true);
    assert.equal(await snaps.getBandCalibration(repoId), null, 'the cleared calibration is not resurrected');
    const newer = await snaps.recordBandCalibration(repoId, { floor: 0.6, calibratedAt: '2028-03-01T00:00:00.000Z' }, { computedAt: '2028-03-01T00:00:00.000Z' });
    assert.equal((await snaps.getBandCalibration(repoId)).floor, 0.6); assert.equal(newer.applied, true);
  });

  test('a35fce278d46: a batch with a REOPENED finding is recorded, not a ReferenceError', async () => {
    const r = await mod.recordSuppressionEvents(runId, { suppressed: [], reopened: [{ _hash: fpOf(), _matchedOutcome: 'dismissed', _reopenDeclared: false, _matchedTopic: 't', _matchScore: 0.9 }], nearMisses: [] });
    assert.deepEqual([r.applied, r.rows, r.attempted], [true, 1, 1]);
    const { rows } = await exec("SELECT action, reason FROM suppression_events WHERE run_id = $1 AND action = 'reopened'", [runId]);
    assert.equal(rows.length, 1); assert.match(rows[0].reason, /^Scope changed; declared=no; matched=dismissed/);
  });

  test('16fbb27c7358: a clear WITHOUT computedAt is still ordered, and the stored stamp is computedAt, not the caller\'s calibratedAt', async () => {
    const own = crypto.randomUUID();   // a fresh repo: earlier tests left future-dated stamps on the shared one
    await exec('INSERT INTO audit_repos (id, name) VALUES ($1, $2)', [own, `p4c-${own.slice(0, 8)}`]);
    try {
      const t1 = '2001-01-01T00:00:00.000Z';
      await snaps.recordBandCalibration(own, { floor: 0.4, calibratedAt: '1990-01-01T00:00:00.000Z' }, { computedAt: t1 });
      const { rows } = await exec(`SELECT band_calibration->>'calibratedAt' AS at FROM audit_repos WHERE id = $1`, [own]);
      assert.equal(new Date(rows[0].at).toISOString(), t1, 'the admitted stamp is stored, whatever the object said');
      const clear = await snaps.recordBandCalibration(own, null);   // legacy clear: stamped now
      assert.equal(clear.applied, true); assert.equal(await snaps.getBandCalibration(own), null);
      const replay = await snaps.recordBandCalibration(own, { floor: 0.4, calibratedAt: t1 }, { computedAt: t1 });
      assert.equal(replay.superseded, true, 'an older replay cannot resurrect what an unstamped clear removed');
      assert.equal(await snaps.getBandCalibration(own), null);
    } finally { await exec('DELETE FROM audit_repos WHERE id = $1', [own]); }
  });

  test('16fbb27c7358: a zero-row write suppressed by a trigger is an error (spills), never a decline', async () => {
    const t = '2099-01-01T00:00:00.000Z';   // newer than anything an earlier test wrote
    const off = await suppress('audit_repos', 'upd_p4_band', `NEW.id = '${repoId}'`);
    try {
      const r = await snaps.recordBandCalibration(repoId, { floor: 0.2, calibratedAt: t }, { computedAt: t });
      assert.equal(r.applied, false); assert.equal(r.reason, 'zero-row-unexplained'); assert.ok(r.error instanceof Error);
    } finally { await off(); }
  });
});
