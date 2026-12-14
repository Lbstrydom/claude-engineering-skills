/**
 * @fileoverview Writers whose RESULT is the store's own count of what it wrote: the per-finding fingerprint and the suppression_events
 * insert. Split out of runs-findings.mjs (size ratchet: that file may not grow). `recordSuppressionEvents` reports the rowCount the
 * DATABASE returned (INSERT ... RETURNING id), never the number of rows it sent.
 * @module scripts/lib/store/runs-findings-results
 */
import crypto from 'node:crypto';
import { getPool } from '../db/client.mjs';
import { isCloudEnabled } from './repo.mjs';
import { many } from '../db/query.mjs';

/**
 * The row identity for a finding — `_hash` when the producer supplied one, a
 * DERIVED digest when it did not.
 *
 * The fallback used to be the literal `'unknown'` for every hashless finding,
 * which the final gate caught (G5/G3): `(run_id, finding_fingerprint)` is
 * unique, so N hashless findings in one batch collapse onto ONE row — silent
 * loss of N-1 real findings. Writing NULL instead is not available: the column
 * is `NOT NULL` (verified against the live schema), so the gate's suggested
 * "skip the dedup for unknowns" would have raised 23505 on the second row, or
 * 21000 under the upsert.
 *
 * A content digest keeps every distinct finding distinct and keeps two IDENTICAL
 * ones collapsing, which is what the fingerprint means everywhere else. The
 * `missing-hash-` prefix keeps it visibly derived, so nobody reads it as a
 * producer-supplied semantic hash.
 */
export function fingerprintOf(f) {
  if (f?._hash) return f._hash;
  const digest = crypto.createHash('sha256')
    .update(JSON.stringify([f?.severity ?? '', f?.category ?? '', f?.section ?? '', f?._primaryFile ?? '', f?.detail ?? '']))
    .digest('hex').slice(0, 24);
  return `missing-hash-${digest}`;
}

/**
 * The durable `reason` for a reopened finding. Keeps the historical
 * `Scope changed` prefix (so any existing query still matches) and appends the
 * distinction the column previously threw away: did the MODEL claim this
 * reopen, or did only the mechanical file-touch rule fire?
 *
 * `declared=no` on a `dismissed` entry is the churn shape — a false positive
 * the operator disproved, re-raised because an unrelated edit touched the same
 * file, with the model itself making no claim that anything invalidated the
 * ruling. Counting those over real rounds is what the deferred reopen-policy
 * decision needs (docs/plans/dismissed-fp-reopen-policy.md).
 *
 * @param {object} f - a reopened finding, post-`suppressReRaises`
 * @returns {string}
 */
export function reopenReason(f) {
  const declared = f?._reopenDeclared === true;
  // `_matchedOutcome` is absent on findings produced by an older bundle; report
  // it as `unknown` rather than implying `dismissed`, so a version skew cannot
  // silently inflate the churn count this string exists to measure.
  const outcome = f?._matchedOutcome ?? 'unknown';
  return `Scope changed; declared=${declared ? 'yes' : 'no'}; matched=${outcome}`;
}

/** One round's `suppression_events` rows — pure, so the shape is testable without a DB. */
export function buildSuppressionEventRows(runId, suppressionResult) {
  return [
    ...suppressionResult.suppressed.map((s) => ({
      run_id: runId,
      finding_fingerprint: fingerprintOf(s.finding),
      matched_topic_id: s.matchedTopic,
      match_score: s.matchScore,
      action: 'suppressed',
      reason: s.reason,
    })),
    ...suppressionResult.reopened.map((f) => ({
      run_id: runId,
      finding_fingerprint: fingerprintOf(f),
      matched_topic_id: f._matchedTopic,
      match_score: f._matchScore,
      action: 'reopened',
      // `reason` was the hardcoded literal 'Scope changed' — identical for every
      // reopen, so the ONLY durable record of a reopen could not distinguish a
      // model-declared, line-citing reopen from a purely mechanical file-touch
      // reopen of a dismissal (the 2026-08-14 cluster-A shape). A constant in a
      // telemetry column reads as a measurement while carrying no information;
      // the per-run stderr/result-JSON counters do not survive the run, so
      // without this the signal the reopen-policy decision needs never
      // accumulated anywhere. Free-text column, so no migration — the prefix is
      // preserved for any existing query.
      reason: reopenReason(f),
    })),
    // A missed re-raise (concern-identity.mjs); `kept` was in the CHECK, never written.
    ...(suppressionResult.nearMisses ?? []).map((m) => ({
      run_id: runId, finding_fingerprint: fingerprintOf(m.finding),
      matched_topic_id: m.matchedTopic, match_score: m.matchScore, action: 'kept', reason: m.reason,
    })),
  ];
}

/** Record suppressed, reopened and near-miss events from an R2+ post-processing pass. */
export async function recordSuppressionEvents(runId, suppressionResult, { repoId } = {}) {
  if (!runId) return { applied: false, rows: 0, reason: 'no-run-id' };
  if (!await isCloudEnabled()) return { applied: false, rows: 0, reason: 'cloud-off' };
  const rows = buildSuppressionEventRows(runId, suppressionResult);
  // Terminal for a replayed artifact: a suppression result with no suppressed
  // and no reopened findings maps to zero rows on every attempt.
  if (rows.length === 0) return { applied: true, rows: 0, reason: 'no-rows' };
  try {
    const pool = await getPool();
    if (!pool) return { applied: false, rows: 0, reason: 'no-pool' };
    // Optional ownership guard (debt 6706b21a3335): an FK proves the run exists, not whose it is. NOT a decline in `audit-store-writers.mjs`: a mis-threaded run id is a bug the audit run must show as incomplete.
    if (repoId != null && (await many(`SELECT 1 FROM audit_runs WHERE id = $1 AND repo_id = $2`, [runId, repoId])).length === 0) {
      process.stderr.write(`  [learning] recordSuppressionEvents: run ${runId} is not owned by repo ${repoId} — refusing the write\n`);
      return { applied: false, rows: 0, reason: 'foreign-run' };
    }
    const cols = Object.keys(rows[0]);
    const params = [];
    const valueGroups = rows.map((row) => {
      const placeholders = cols.map((c) => {
        params.push(row[c]);
        return `$${params.length}`;
      });
      return `(${placeholders.join(', ')})`;
    });
    const sql = `INSERT INTO suppression_events (${cols.map((c) => `"${c}"`).join(', ')})
                 VALUES ${valueGroups.join(', ')} RETURNING id`;
    // `many` runs on the ACTIVE transaction's client when there is one, so a caller inside withTx() sees its own uncommitted parent rows and rolls back with it.
    const returned = await many(sql, params);
    // The count the DATABASE reports, not the count we sent: they differ if a row was rejected or filtered.
    const written = returned.length;
    return { applied: written === rows.length, rows: written, attempted: rows.length };
  } catch (err) {
    process.stderr.write(`  [learning] recordSuppressionEvents failed: ${err.message}\n`);
    return { applied: false, rows: 0, reason: 'write-failed', error: err };
  }
}

/** True only when the finding is repo-owned AND its stored check (commit, or time when read) differs from the one a verdict was read at. */
export async function commitMoved(findingId, repoId, readCheckedCommit, readCheckedAt) {
  const cur = await many(`SELECT remediation_last_checked_commit AS c, ${readCheckedAt === undefined ? 'NULL' : 'remediation_last_checked_at'} AS t FROM audit_findings f WHERE f.id = $1 AND EXISTS (SELECT 1 FROM audit_runs r WHERE r.id = f.run_id AND r.repo_id = $2)`, [findingId, repoId]);
  if (cur.length === 0) return false;
  const ms = (v) => (v == null ? null : new Date(v).getTime());
  return (cur[0].c ?? null) !== (readCheckedCommit ?? null) || (readCheckedAt !== undefined && ms(cur[0].t) !== ms(readCheckedAt));
}
