/**
 * @fileoverview Final-review snapshot persistence, adjudication, fix recording and the shadow-A/B read.
 * Re-exported by `../runs-findings.mjs`, the public surface.
 *
 * @module scripts/lib/store/runs-findings/final-review
 */
import { many, one, query, withTx } from '../../db/query.mjs';
import { isCloudEnabled } from '../repo.mjs';
import { runOwnedBy } from '../run-scope.mjs';
import { applyFindingWrite } from '../finding-write.mjs';
import { applyFinalReviewDisposition } from '../adjudication-events.mjs';
import { columnExists } from '../column-probes.mjs';
import { CREDIT_BRANCH_SHADOW_WHERE, CREDIT_BRANCH_PRIMARY_LABEL_GAP_WHERE, pendingQueueSql, UNRULED_WHERE } from '../final-review-credit-population.mjs';
import { recordFindings } from './record-findings.mjs';
import { updateRunMeta } from './run-lifecycle.mjs';
import { TERMINAL_REMEDIATION } from './remediation.mjs';

/**
 * Idempotent replace-persistence for the final review's findings (plan
 * docs/plans/final-review-shadow-reviewer.md; the replace mechanics rewritten
 * by docs/plans/final-review-credit-projection.md Seam 3 — see below). A
 * retry or manual rerun with the same runId must NOT double-count, so this
 * UPSERTs the snapshot and prunes only the rows the new snapshot dropped that
 * carry no ruling and no recorded remediation — never a blanket DELETE.
 *
 * REQUIRES a migrated store (the `bucket` column, migration 20260610120000).
 * `pruneUnrecordedUnruled` references `bucket` unconditionally, and so does
 * every other final-review-credit query in this codebase (the two
 * `CREDIT_BRANCH_*_WHERE` predicates, `pendingQueueSql`) — the credit queue
 * this function's callers exist to serve is DEFINED in terms of that column,
 * so an un-migrated store cannot meaningfully run any part of this feature.
 * `recordFindings`' own `hasBucket` capability degrade is for ITS OTHER
 * callers (the primary GPT-audit pass has no bucket concept), not this one
 * (audit-code cluster A R5 H1, dismissed by GPT deliberation — this is a
 * pre-existing precondition, not a regression).
 *
 * Primary/shadow decoupling (Gemini G2): the CALLER decides what to pass —
 * `primary` is populated whenever the primary review ran; `shadow` is `[]`
 * unless the shadow actually ran, gated by `shadowRan` (see below).
 *
 * @param {string} runId
 * @param {{
 *   primary?: object[],   // primary reviewer findings, each stamped _sourceModel/_bucket
 *   shadow?: object[],    // shadow reviewer findings (empty unless shadowRan)
 *   shadowRan?: boolean,  // did the shadow reviewer actually run this round?
 *                         // (final-review-credit-projection.md Seam 3 / R1 H3)
 *                         // Absent/false is treated as false — NEVER prune what
 *                         // was not measured. `shadow.length > 0` with
 *                         // `shadowRan` not exactly `true` is a caller
 *                         // contradiction: logged, shadow treated as not-run.
 *   models?: {
 *     primaryModel?: string, shadowModel?: string|null,
 *     shadowInputTokens?: number|null, shadowOutputTokens?: number|null,
 *     shadowLatencyMs?: number|null,
 *   },
 *   verdict?: string|null,  // the PRIMARY reviewer's Step-7 verdict. Must be
 *                           // one of the audit_runs.gemini_verdict CHECK
 *                           // values (migration 20260718160000). The shadow's
 *                           // verdict is deliberately NOT written here — it is
 *                           // observation-only and must never gate a build.
 * }} payload
 * @returns {Promise<{findingsRecorded: boolean, verdictPersisted: boolean,
 *   reason?: 'foreign-run', metaSkippedFields?: string[], primaryDroppedCount?: number, shadowDroppedCount?: number, shadowWriteFailed?: boolean}|undefined>}
 *   `undefined` only for the cloud-off/no-runId early return (nothing was
 *   attempted). Once findings recording is attempted, always a definite
 *   shape — see the write-boundary-hardening plan Phase 10 note below.
 *   `primaryDroppedCount`/`shadowDroppedCount` (round-3 audit H4) name a
 *   MIXED-batch drop explicitly: `findingsRecorded: true` only means "a
 *   verdict-backing snapshot was written", not "every supplied finding
 *   landed" — a producer defect on part of the batch (invalid severity or
 *   bucket) still drops just those rows (by design, see the tx1-block
 *   comment below) while the verdict and the surviving findings persist. A
 *   caller that needs to know whether the batch was COMPLETE must check
 *   these counts, not infer completeness from `findingsRecorded` alone.
 *   `shadowWriteFailed` (round-5 audit H1): `true` when the shadow's own
 *   transaction threw and was caught (still non-fatal to the primary) —
 *   distinguishes "the shadow write was LOST" from "the shadow ran cleanly
 *   with `shadowDroppedCount: 0`", which previously read identically.
 */
export async function recordFinalReviewFindings(runId, { primary = [], shadow = [], primaryRan = false, shadowRan = false, models = {}, verdict = null, repoId = null } = {}) {
  if (!runId || !await isCloudEnabled()) return;
  // `primaryRan` DEFAULTS TO SKIP: replacing and pruning for a primary that never ran would erase the last real review's unruled rows.
  if (primaryRan !== true) {
    // Nothing is written (no findings, verdict or shadow; a shadow-only record reads as "the primary found nothing"), and the receipt says so.
    process.stderr.write('  [learning] recordFinalReviewFindings: primaryRan is not true — nothing written (no replace, prune, verdict or shadow)\n');
    return { findingsRecorded: false, verdictPersisted: false, primary: 'skipped' };
  }
  // (a) Replace the findings — UPSERT + prune-unruled-absentees, never DELETE
  // (final-review-credit-projection.md Seam 3). Until 2026-09-14 this function
  // unconditionally DELETEd every 'final-review'/'final-review-shadow' row for
  // the run before re-inserting, so a re-run (round 2 of a Gemini gate, or a
  // consolidated union-diff pass over the same --run-id) erased every
  // `user_action`/`adjudication_outcome` a human or agent had written on that
  // run's rows. `recordFindings` already upserts on the finding's complete
  // identity and never writes the adjudication columns (`DO UPDATE` therefore
  // preserves them); the only thing that lost state was the DELETE.
  //
  // TWO transactions, deliberately — the shadow is observation-only and must
  // never be able to damage the primary's record (Gemini G1/G2, unchanged).
  // Each transaction OWNS exactly one pass_name (Gemini plan-gate R1 H3):
  // tx1 = 'final-review', tx2 = 'final-review-shadow', so a prune scoped by
  // pass_name can never touch the other's rows. Each starts with an advisory
  // transaction lock on `(runId, passName)` (Gemini plan-gate R1 M1): two
  // concurrent replacements of the SAME population would otherwise each upsert
  // and prune against a view of the table that does not yet see the other's
  // rows, leaving the union of both snapshots rather than the latest one — no
  // existing lock covers this (`withTx` is a bare BEGIN/COMMIT).
  //
  // tx1 keeps the atomic upsert+prune the idempotent-replace contract needs.
  let primaryResult = { rows: 0, droppedCount: 0 };
  let foreign = false;
  let verdictPersisted = false;
  let metaSkippedFields = [];
  // A batch that raised findings but had EVERY one dropped by recordFindings' own guard
  // records nothing, so no verdict is written for it (round-1 audit H16). An empty
  // `primary` is a legitimate clean result and keeps its verdict.
  const allDropped = () => primary.length > 0 && primaryResult.rows === 0 && primaryResult.droppedCount === primary.length;
  try {
    await withTx(async (client) => {
      // Before either transaction writes anything.
      if (!await runOwnedBy(runId, repoId)) { foreign = true; return; }
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${runId}:final-review`]);
      const res = await recordFindings(runId, primary, 'final-review', 0, { client });
      // A declined write has no keptKeys/droppedCount: reading it as an empty snapshot would prune every unruled row. Throwing rolls this tx back.
      if (res?.applied === false) throw new Error(`recordFindings declined (${res.reason ?? 'unspecified'})`);
      primaryResult = res;
      // Prune ONLY on a complete batch (audit-code cluster A R1 H17): a
      // producer defect (e.g. every finding missing `severity`) silently
      // drops rows via `recordFindings`' own defensive filter, and a dropped
      // finding is not the same fact as "this round genuinely did not raise
      // it" — pruning on a degraded batch would erase history for findings
      // the round never actually re-examined.
      if (res.droppedCount > 0) {
        process.stderr.write(`  [learning] recordFinalReviewFindings: skipping prune for final-review — ${res.droppedCount} finding(s) were dropped from this batch (producer defect), so it is not a complete replacement snapshot\n`);
      } else {
        await pruneUnrecordedUnruled(client, { runId, passName: 'final-review', keptKeys: res.keptKeys || [] });
      }
      if (allDropped()) return;
      ({ verdictPersisted, metaSkippedFields } = await writeReviewMeta(client, runId, {
        // The Step-7 verdict, written by the reviewer that produced it
        // (`updateRunMeta` skips null). The shadow's verdict is never written.
        geminiVerdict: verdict ?? null,
        finalReviewModel: models.primaryModel,
        finalReviewShadowModel: models.shadowModel,
        finalReviewShadowInputTokens: models.shadowInputTokens,
        finalReviewShadowOutputTokens: models.shadowOutputTokens,
        finalReviewShadowLatencyMs: models.shadowLatencyMs,
      }));
    });
  } catch (err) {
    process.stderr.write(`  [learning] recordFinalReviewFindings failed (primary): ${err.message} (if the COMMIT itself failed, its outcome is unknown)\n`);
    // The shadow rows belong to a review whose primary half is now unrecorded —
    // writing them alone would produce a run with shadow-only findings and no
    // baseline to diff against, which reads as "the primary found nothing".
    // Nothing landed: the metadata write is inside this transaction.
    return { findingsRecorded: false, verdictPersisted: false };
  }
  if (foreign) {
    process.stderr.write(`  [learning] recordFinalReviewFindings: run ${runId} belongs to another repo — nothing written\n`);
    return { findingsRecorded: false, verdictPersisted: false, reason: 'foreign-run' };
  }
  if (allDropped()) {
    process.stderr.write(`  [learning] recordFinalReviewFindings: all ${primary.length} primary finding(s) were dropped by a producer defect — skipping the verdict write to avoid persisting one with no backing findings\n`);
    return { findingsRecorded: false, verdictPersisted: false, primaryDroppedCount: primaryResult.droppedCount, shadowDroppedCount: 0, shadowWriteFailed: false };
  }
  // tx2 — shadow. Its own transaction so a provider-shaped defect here cannot
  // roll back tx1. A failure is loud but non-fatal: the A/B loses one
  // observation, the audit record stays intact.
  //
  // Runs ONLY when `shadowRan === true` — a shadow that did not run must leave
  // PRIOR shadow rows untouched (no upsert, no prune); a shadow that ran and
  // found nothing (`shadow: []`) prunes the unruled ones, same as any other
  // empty replacement snapshot. `shadow.length > 0` with `shadowRan` anything
  // but `true` is a caller contradiction — no permissive default here, the
  // shadow is treated as not-run and the contradiction is logged naming the
  // caller, so a producer bug reads as a message, not a silent stale set.
  if (shadow.length > 0 && shadowRan !== true) {
    process.stderr.write(
      `  [learning] recordFinalReviewFindings: ${shadow.length} shadow finding(s) supplied but shadowRan is not true — ` +
      'treating the shadow as not-run (no write, no prune). This is a producer contract violation in the caller.\n'
    );
  }
  let shadowDroppedCount = 0;
  // round-5 audit H1: a shadow write that THREW left `shadowDroppedCount` at
  // its initialised 0 — byte-identical to a shadow that ran cleanly and
  // dropped nothing, so a caller could not tell "the shadow observation was
  // lost" from "the shadow observation succeeded with zero drops". The log
  // line below was already loud, but the RETURN VALUE — what a caller
  // actually branches on — carried no such signal. `shadowWriteFailed` names
  // it explicitly; still non-fatal (the try/catch shape, and the "primary
  // rows are safe" guarantee, are unchanged).
  let shadowWriteFailed = false;
  if (shadowRan === true) {
    try {
      await withTx(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${runId}:final-review-shadow`]);
        const res = await recordFindings(runId, shadow, 'final-review-shadow', 0, { client });
        if (res?.applied === false) throw new Error(`recordFindings declined (${res.reason ?? 'unspecified'})`);
        shadowDroppedCount = res.droppedCount || 0;
        // Same "complete batch only" gate as the primary tx above (H17).
        if (res.droppedCount > 0) {
          process.stderr.write(`  [learning] recordFinalReviewFindings: skipping prune for final-review-shadow — ${res.droppedCount} finding(s) were dropped from this batch (producer defect), so it is not a complete replacement snapshot\n`);
        } else {
          await pruneUnrecordedUnruled(client, { runId, passName: 'final-review-shadow', keptKeys: res.keptKeys || [] });
        }
      });
    } catch (err) {
      shadowWriteFailed = true;
      process.stderr.write(
        `  [learning] recordFinalReviewFindings failed (shadow, non-fatal — primary rows are safe): ${err.message}\n`
      );
    }
  }
  return {
    findingsRecorded: true, verdictPersisted,
    ...(metaSkippedFields.length > 0 ? { metaSkippedFields } : {}),
    primaryDroppedCount: primaryResult.droppedCount || 0, shadowDroppedCount, shadowWriteFailed,
  };
}

/**
 * Run metadata, inside the primary's transaction and under its lock, so two
 * reviews cannot interleave findings and verdict; in a savepoint, so a failed
 * metadata statement keeps the findings.
 * @param {import('../../db/query.mjs').TxClient} client  the primary's transaction
 * @returns {Promise<{verdictPersisted: boolean, metaSkippedFields: string[]}>}
 */
async function writeReviewMeta(client, runId, fields) {
  try {
    const meta = await withTx(async () => {
      const r = await updateRunMeta(runId, fields);
      // updateRunMeta swallows its error; throwing rolls back to the savepoint.
      if (r?.ok === false) throw Object.assign(new Error('run metadata write failed'), { skippedFields: r.skippedFields });
      return r;
    });
    // `undefined` = nothing to write, which is not a failure.
    return { verdictPersisted: true, metaSkippedFields: meta?.skippedFields ?? [] };
  } catch (err) {
    process.stderr.write(`  [learning] recordFinalReviewFindings: ${err.message}\n`);
    // An aborted transaction would let COMMIT turn silently into ROLLBACK.
    await client.query('SELECT 1');
    return { verdictPersisted: false, metaSkippedFields: err.skippedFields ?? [] };
  }
}

/**
 * Delete the rows of ONE (run, pass_name) population that the new snapshot no
 * longer raises AND that carry no completed ruling on either axis and no
 * recorded remediation (`UNRULED_WHERE`) — the prune half of Seam 3. Compares
 * the COMPLETE identity `(finding_fingerprint, bucket)`, bucket compared
 * null-safely (`IS NOT DISTINCT FROM`), against `keptKeys` — the exact rows
 * `recordFindings` just wrote for this pass, never re-derived (Gemini
 * plan-gate R1 H2): the same fingerprint legitimately recurs across buckets
 * within one pass_name, so a fingerprint-only comparison could prune a row in
 * one bucket while a same-fingerprint row survives in another, or vice versa.
 *
 * A labelled or remediated absentee is evidence and is kept — its
 * `finding_fingerprint` no longer appearing in the new snapshot is itself
 * information, not grounds to erase what a human or agent recorded about it.
 *
 * @param {import('../../db/query.mjs').TxClient} client
 * @param {{runId: string, passName: string, keptKeys: {fingerprint:string, bucket:string|null}[]}} args
 * @returns {Promise<number>} rows pruned
 */
async function pruneUnrecordedUnruled(client, { runId, passName, keptKeys }) {
  const fingerprints = keptKeys.map((k) => k.fingerprint);
  const buckets = keptKeys.map((k) => k.bucket ?? null);
  const res = await client.query(
    `DELETE FROM audit_findings AS f
      WHERE f.run_id = $1 AND f.pass_name = $2
        AND ${UNRULED_WHERE}
        AND NOT EXISTS (
          SELECT 1 FROM unnest($3::text[], $4::text[]) AS k(fp, b)
          WHERE k.fp = f.finding_fingerprint AND k.b IS NOT DISTINCT FROM f.bucket
        )`,
    [runId, passName, fingerprints, buckets]
  );
  const pruned = res.rowCount ?? 0;
  if (pruned > 0) {
    process.stderr.write(`  [learning] recordFinalReviewFindings: pruned ${pruned} unruled absentee(s) from ${passName}\n`);
  }
  return pruned;
}

/**
 * Human-adjudication writeback for a final-review finding (plan D6).
 *
 * Maps the user-facing verb to the existing CHECK enum (20260508120000):
 * accepted → 'accepted-permanent', dismissed → 'dismissed'.
 *
 * **Bucket is RESOLVED, not hardcoded.** The original scoped every update to
 * `bucket = 'shadow-only'` so a fingerprint present in two buckets could not be
 * ambiguously matched (R2 M2 — a real hazard worth keeping). But the CLI is
 * named generically, so that hardcode silently made every PRIMARY final-review
 * finding unadjudicable: the update matched nothing and still reported success.
 * Found 2026-07-18 trying to label a refuted Gemini finding — `{ok: true,
 * updated: 0}`, the same unverified-write-success class this codebase treats as
 * HIGH elsewhere. So instead:
 *
 *   - explicit `bucket` (including `null` for primary) → scope to exactly that
 *   - omitted + exactly one bucket matches → adjudicate it (the common case;
 *     identical behaviour to before for the shadow queue)
 *   - omitted + several buckets match → REFUSE and name them, preserving the
 *     R2-M2 disambiguation intent without pretending to know which was meant
 *   - nothing matches → `ok: false` with a reason, never a silent success
 *
 * Also writes `adjudication_outcome` + `decided_at` alongside `user_action`,
 * mirroring the model-A/B sibling (`setFindingOutcome`). Writing only
 * `user_action` left an adjudicated finding invisible to every ground-truth
 * query that keys on those columns — labelled to a human, unlabelled to the
 * learner.
 *
 * @param {string} runId
 * @param {string} fingerprint  finding_fingerprint of the finding
 * @param {'accepted'|'dismissed'} action
 * @param {{bucket?: string|null}} [opts] - omit to auto-resolve; pass explicitly to disambiguate
 * @returns {Promise<{ok: boolean, updated: number, cloud: boolean, reason?: string, buckets?: Array<string|null>}>}
 */
export async function adjudicateFinalReviewFinding(runId, fingerprint, action, opts = {}) {
  // Validate the CALL SHAPE before touching the environment. `isCloudEnabled()`
  // used to run first, so a caller bug (a typo'd action literal) on a
  // cloud-disabled machine silently returned `{ok:false, reason:'cloud-disabled'}`
  // instead of the clear "must be 'accepted' or 'dismissed'" throw — a
  // programming error misreported as an environment condition, and only
  // reachable in an environment where cloud happens to be off (found via CI:
  // main's own postgres-parity `db-suite` job runs this suite with
  // AUDIT_DB_URL deliberately unset for the drift-justification step's
  // destructive-guard isolation, so the test — which asserts the rejection
  // unconditionally — never saw it on a developer machine where a personal
  // ~/.audit-loop.env silently re-populates AUDIT_DB_URL on every import of
  // config.mjs/db/client.mjs, masking the ordering bug there).
  const userAction = action === 'accepted' ? 'accepted-permanent'
    : action === 'dismissed' ? 'dismissed'
    : null;
  if (!userAction) throw new Error(`adjudicateFinalReviewFinding: action must be 'accepted' or 'dismissed', got '${action}'`);
  if (!await isCloudEnabled()) return { ok: false, updated: 0, cloud: false, reason: 'cloud-disabled' };
  const outcome = action === 'accepted' ? 'accepted' : 'dismissed';
  if (!await columnExists('audit_findings', 'bucket', many, isCloudEnabled)) {
    process.stderr.write('  [learning] adjudicate: bucket column absent — run migration 20260610120000\n');
    return { ok: false, updated: 0, cloud: true, reason: 'bucket-column-absent' };
  }
  try {
    if (!await runOwnedBy(runId, opts.repoId)) return { ok: false, updated: 0, cloud: true, reason: 'foreign-run' };
    const resolved = await resolveFindingBucket(runId, fingerprint, opts);
    if (!resolved.ok) return { ...resolved, updated: 0, cloud: true };
    // Write by the resolved row's `id` (write-boundary-hardening plan Phase
    // 4) — never by re-deriving a `(run_id, fingerprint, bucket)` predicate a
    // second time, which leaves a TOCTOU window between "which row did we
    // mean" and "which row did we actually update".
    // Disposition + ledger row in ONE transaction (applyFinalReviewDisposition):
    // a close that leaves no `finding_adjudication_events` row is what made the
    // 2026-09-14 sweep of 435 findings unreconstructable — plan §7.2.
    const updated = await applyFinalReviewDisposition(resolved.id, { userAction, outcome, rationale: opts.rationale });
    if (updated === 0) {
      // Reachable only on a concurrent delete between the probe and the write.
      return { ok: false, updated: 0, cloud: true, reason: 'no-rows-affected' };
    }
    return { ok: true, updated, cloud: true, bucket: resolved.bucket };
  } catch (err) {
    process.stderr.write(`  [learning] adjudicateFinalReviewFinding failed: ${err.message}\n`);
    return { ok: false, updated: 0, cloud: true, reason: `db-error: ${err.message}` };
  }
}

/**
 * Resolve which `bucket` (and, critically, which ROW `id`) a (runId,
 * fingerprint) pair refers to.
 *
 * Extracted so `adjudicateFinalReviewFinding` and `recordFinalReviewFix` share
 * ONE disambiguation oracle — a second copy would be free to drift, and the
 * rule it encodes (never guess between primary and shadow) is exactly the one
 * whose violation would corrupt the A/B comparison.
 *
 * write-boundary-hardening plan Phase 4 (debt 49e4b2b29f9f/c4a5540210a8): the
 * previous `SELECT DISTINCT bucket` query silently collapsed two rows that
 * share a fingerprint AND a bucket value but differ in `pass_name` (e.g. a
 * `'merged'`-pass finding and a `'final-review'`-pass finding, both
 * `bucket=NULL`) into a single DISTINCT bucket — so the "ambiguous, refuse"
 * branch never fired even though the identity was genuinely ambiguous, and a
 * caller's subsequent `bucket`-only `WHERE` would match BOTH rows. This
 * queries every matching ROW (not `DISTINCT bucket`) and refuses whenever
 * more than one row remains after applying whatever the caller supplied —
 * whether that ambiguity is across buckets or, now, across pass_names within
 * one bucket. Reason vocabulary (`no-match` / `no-match-in-bucket` /
 * `ambiguous-bucket`) is unchanged so existing callers/tests keep working;
 * `ok:true` now also carries the resolved row's `id`, so a caller can write
 * back `WHERE id = $resolvedId` instead of re-deriving a `(run_id,
 * fingerprint, bucket)` predicate a second time.
 *
 * Scoped to `pass_name IN ('final-review', 'final-review-shadow')`
 * (round-1 audit M1): both callers (`adjudicateFinalReviewFinding`,
 * `recordFinalReviewFix`) are final-review-specific commands, but the
 * un-scoped query previously let an UNAMBIGUOUS single match from a
 * different pass_name population (e.g. a `'merged'`-pass row with no
 * final-review counterpart) resolve silently — the multi-row ambiguity
 * check above only catches the case where MULTIPLE rows collide; a lone
 * wrong-population match never triggered it.
 *
 * @param {string} runId
 * @param {string} fingerprint
 * @param {{bucket?: string|null}} [opts] - omit to auto-resolve; pass explicitly to disambiguate
 * @returns {Promise<{ok: true, id: string, bucket: string|null} | {ok: false, reason: string, buckets?: Array<string|null>}>}
 */
async function resolveFindingBucket(runId, fingerprint, opts = {}) {
  const rows = await many(
    `SELECT id, bucket FROM audit_findings
      WHERE run_id = $1 AND finding_fingerprint = $2
        AND pass_name IN ('final-review', 'final-review-shadow')`,
    [runId, fingerprint]
  );
  if (rows.length === 0) return { ok: false, reason: 'no-match' };
  if (Object.prototype.hasOwnProperty.call(opts, 'bucket')) {
    const bucket = opts.bucket;
    const matching = rows.filter((r) => r.bucket === bucket);
    if (matching.length === 0) {
      return { ok: false, reason: 'no-match-in-bucket', buckets: [...new Set(rows.map((r) => r.bucket))] };
    }
    if (matching.length > 1) {
      // Same fingerprint AND same (caller-supplied) bucket, but more than one
      // row — differing only by pass_name. Still ambiguous; the caller's
      // explicit bucket did not fully pin down a single row.
      return { ok: false, reason: 'ambiguous-bucket', buckets: [bucket] };
    }
    return { ok: true, id: matching[0].id, bucket };
  }
  const distinctBuckets = [...new Set(rows.map((r) => r.bucket))];
  if (distinctBuckets.length > 1 || rows.length > 1) {
    // Do NOT guess. Either two DIFFERENT bucket values share this fingerprint
    // (primary vs shadow — the original check), OR one bucket value is shared
    // by more than one row (the pass_name-blind-spot this fix closes).
    // Collapsing either would corrupt the A/B comparison the shadow
    // experiment exists to make, or silently target the wrong row.
    return { ok: false, reason: 'ambiguous-bucket', buckets: distinctBuckets };
  }
  return { ok: true, id: rows[0].id, bucket: rows[0].bucket };
}

/**
 * Record that a final-review finding was actually FIXED, with the commit.
 *
 * **Why this exists — the shadow A/B could not measure its own headline claim.**
 * `adjudicateFinalReviewFinding` writes the *adjudication* axis (accepted /
 * dismissed). The *remediation* axis (`remediation_state`, `fix_commit_sha`)
 * had exactly one writer, `markFindingsRemediation`, whose sole caller projects
 * from the `/audit-code` LEDGER (legacy-production-audit.mjs). Final-review
 * shadow findings carry `pass_name='final-review-shadow'` and are adjudicated
 * through a different path, so they never enter that ledger — no code path
 * could ever set their remediation state. The only fix-related CLI was
 * `list-unlocked-fixes`, a read.
 *
 * So "14 accepted, 0 converted to fixes" — the single strongest argument that
 * the second gate produces observations rather than caught defects — was not a
 * measurement. It was an artifact of there being no way to record the other
 * outcome. Four wine-cellar-app findings had genuinely shipped fixes
 * (wine-cellar-app#193) and would still have read 0.
 *
 * Kept as a SEPARATE command rather than an `--action fixed` on the adjudication
 * CLI, because this repo's two-axis model (AGENTS.md: `adjudicationOutcome` +
 * `remediationState`) is load-bearing: "accepted" and "fixed" are orthogonal
 * facts, and collapsing them would make "accepted but not yet fixed" —
 * precisely the state worth counting — unrepresentable.
 *
 * Refuses a `dismissed` finding: recording a fix for something judged a
 * non-issue is incoherent. Allows a not-yet-adjudicated one, so a fix-first
 * workflow is not blocked.
 *
 * @param {string} runId
 * @param {string} fingerprint
 * @param {{bucket?: string|null, commitSha?: string|null, state?: 'fixed'|'verified'|'regressed'}} [opts]
 * @returns {Promise<{ok: boolean, updated: number, cloud: boolean, reason?: string, buckets?: Array<string|null>, bucket?: string|null}>}
 */
export async function recordFinalReviewFix(runId, fingerprint, opts = {}) {
  if (!await isCloudEnabled()) return { ok: false, updated: 0, cloud: false, reason: 'cloud-disabled' };
  const state = opts.state ?? 'fixed';
  if (!TERMINAL_REMEDIATION.has(state)) {
    return { ok: false, updated: 0, cloud: true, reason: `non-terminal state "${state}"` };
  }
  if (!await columnExists('audit_findings', 'bucket', many, isCloudEnabled)) {
    process.stderr.write('  [learning] record-fix: bucket column absent — run migration 20260610120000\n');
    return { ok: false, updated: 0, cloud: true, reason: 'bucket-column-absent' };
  }
  try {
    if (!await runOwnedBy(runId, opts.repoId)) return { ok: false, updated: 0, cloud: true, reason: 'foreign-run' };
    const resolved = await resolveFindingBucket(runId, fingerprint, opts);
    if (!resolved.ok) return { ...resolved, updated: 0, cloud: true };
    const bucket = resolved.bucket;

    // write-boundary-hardening plan Phase 4 (debt fb6936368272/14b6898621c4):
    // the dismissal check used to be a separate SELECT followed by an
    // unconditional UPDATE — another writer could dismiss the finding in the
    // window between them. Folded into one atomic conditional UPDATE, by
    // `id` (never a re-derived predicate), via `finding-write.mjs` with
    // `isCallerTx:false` — this is a standalone action, not part of a larger
    // caller-owned transaction, so a 0-row result comes back as a typed
    // outcome rather than a thrown exception. A completed dismissal on
    // EITHER axis (final-review-credit-projection.md Seam 1) still closes
    // this off, checked in the WHERE clause instead of a preceding read.
    const patch = { remediation_state: state };
    if (opts.commitSha != null) patch.fix_commit_sha = opts.commitSha;
    const setCols = Object.keys(patch);
    const sets = setCols.map((k, i) => `${k} = $${i + 2}`).join(', ');
    const result = await applyFindingWrite(
      { query },
      {
        text: `UPDATE audit_findings SET ${sets}
                WHERE id = $1
                  AND user_action IS DISTINCT FROM 'dismissed'
                  AND adjudication_outcome IS DISTINCT FROM 'dismissed'`,
        values: [resolved.id, ...setCols.map((k) => patch[k])],
      },
      { isCallerTx: false }
    );
    if (result.outcome === 'failed') {
      // round-2 audit H1: a genuine write ERROR (the query threw) must not
      // fall into the 0-row investigation below — that branch's conclusion
      // ("no-rows-affected" / "dismissed-cannot-be-fixed") asserts the
      // predicate ran and simply matched nothing, which is false here: the
      // statement never completed. Conflating the two told a caller "the
      // finding was already dismissed" when the real story was a DB error.
      process.stderr.write(`  [learning] recordFinalReviewFix write error for ${fingerprint}: ${result.error?.message}\n`);
      return { ok: false, updated: 0, cloud: true, reason: `db-error: ${result.error?.message}`, bucket };
    }
    if (result.outcome !== 'written') {
      // Zero rows is ambiguous between "the row is gone" and "it's now
      // dismissed" — resolving that does not change what was WRITTEN (the
      // atomic UPDATE above already correctly refused in both cases), only
      // what the caller is TOLD. This read is not part of the atomicity
      // guarantee; its own staleness is harmless.
      const still = await one(
        `SELECT user_action, adjudication_outcome FROM audit_findings WHERE id = $1`,
        [resolved.id]
      );
      if (still?.user_action === 'dismissed' || still?.adjudication_outcome === 'dismissed') {
        return { ok: false, updated: 0, cloud: true, reason: 'dismissed-cannot-be-fixed', bucket };
      }
      return { ok: false, updated: 0, cloud: true, reason: 'no-rows-affected', bucket };
    }
    return { ok: true, updated: result.affected, cloud: true, bucket, state };
  } catch (err) {
    process.stderr.write(`  [learning] recordFinalReviewFix failed: ${err.message}\n`);
    return { ok: false, updated: 0, cloud: true, reason: `db-error: ${err.message}` };
  }
}

/**
 * Read the shadow-A/B measurement surface for a repo by name (plan §6). Queries
 * BASE TABLES directly (no view — avoids the view/RLS-bypass question, R1 H5).
 * Returns {ok, cloud, repoId, buckets, shadowOnlyQueue, pendingQueue, runs} where:
 *   - buckets: per (source_model, bucket, severity) DISTINCT-fingerprint counts
 *     (COUNT DISTINCT — R3 M2 dedup at the query layer too).
 *   - shadowOnlyQueue: the human spot-check list — shadow-only findings with
 *     their adjudication state (user_action), newest first. Unchanged shape;
 *     `final-review-stats`'s worksheet is deliberately shadow-only and reads
 *     this field alone.
 *   - pendingQueue: `final-review-pending`'s read (docs/plans/skill-efficacy-census.md
 *     Phase 1) — shadow-only findings UNION ALL primary-bucket findings that are
 *     fixed/verified but never adjudicated (the label gap this plan closes),
 *     each row carrying its own `bucket` (never hardcoded downstream). Ordered
 *     by severity rank then recency at the SQL layer so the highest-leverage
 *     candidates survive `LIMIT queueLimit` when the true population exceeds
 *     it; `UNION ALL` is safe here only because the two branches' WHERE
 *     clauses partition mutually-exclusively on `bucket` — a row cannot match
 *     both, so no duplicate can occur by construction.
 *   - runs: per (final_review_model, final_review_shadow_model) run count +
 *     aggregate shadow token/latency cost (the operator's cost overlay).
 *
 * @param {string} repoName
 * @param {{queueLimit?: number, after?: {severityRank:number, createdAt:string, fingerprint:string, runId:string, findingId:string}|null}} [opts]
 *   `after` is the keyset cursor for `pendingQueue` — the LAST raw row of the
 *   previous page, in the queue's own total order. `createdAt` is the row's
 *   `created_at_cursor` (`created_at::text`, microsecond-exact), never a JS Date.
 */
export async function getFinalReviewStats(repoName, { queueLimit = 50, after = null } = {}) {
  if (!await isCloudEnabled()) return { ok: true, cloud: false, repoId: null, buckets: [], shadowOnlyQueue: [], pendingQueue: [], actionablePairs: [], runs: [], experimentRuns: [] };
  const repoRow = await one(`SELECT id FROM audit_repos WHERE name = $1 ORDER BY created_at DESC LIMIT 1`, [repoName]);
  const repoId = repoRow?.id || null;
  if (!repoId) return { ok: true, cloud: true, repoId: null, buckets: [], shadowOnlyQueue: [], pendingQueue: [], actionablePairs: [], runs: [], experimentRuns: [] };
  // Guard: bail cleanly on an un-migrated store (no source_model column).
  if (!await columnExists('audit_findings', 'source_model', many, isCloudEnabled)) {
    process.stderr.write('  [final-review-stats] source_model column absent — run migration 20260610120000\n');
    return { ok: false, cloud: true, repoId, buckets: [], shadowOnlyQueue: [], pendingQueue: [], actionablePairs: [], runs: [], experimentRuns: [], error: 'NOT_MIGRATED' };
  }
  try {
    const buckets = await many(
      `SELECT f.source_model, f.bucket, f.severity,
              COUNT(DISTINCT f.finding_fingerprint) AS n
         FROM audit_findings f
         JOIN audit_runs r ON r.id = f.run_id
        WHERE r.repo_id = $1
          AND f.pass_name IN ('final-review', 'final-review-shadow')
        GROUP BY f.source_model, f.bucket, f.severity
        ORDER BY f.source_model, f.bucket, f.severity`,
      [repoId]
    );
    const shadowOnlyQueue = await many(
      // `f.remediation_state` (final-review-credit-and-cheap-shadow §2.1): the
      // outcome classification reads BOTH axes, and this projection carried only
      // `user_action`. Without it a fixed-but-unadjudicated finding is
      // indistinguishable from a never-touched one — so the `/ship-checked` credit card
      // would either nag about a shipped fix forever or hide it by widening the
      // filter. One column; no new function.
      `SELECT f.run_id, f.finding_fingerprint, f.severity, f.category,
              f.primary_file, f.detail_snapshot, f.source_model,
              f.user_action, f.remediation_state, f.created_at
         FROM audit_findings f
         JOIN audit_runs r ON r.id = f.run_id
        WHERE r.repo_id = $1 AND f.bucket = 'shadow-only'
        ORDER BY f.created_at DESC
        LIMIT $2`,
      [repoId, queueLimit]
    );
    // The label-gap queue (docs/plans/skill-efficacy-census.md Phase 1): shadow-only
    // findings (unfiltered for actionability at the SQL level, same as
    // `shadowOnlyQueue` above — `finalReviewPendingCmd`'s JS-side `isActionable`
    // filter + `.slice(0, pageSize)` still owns that) UNION ALL primary-bucket
    // findings that are fixed/verified but never adjudicated. `bucket` is
    // selected explicitly (constant in the shadow branch, real in the primary
    // branch) so the CLI/renderer never has to hardcode it.
    // `severity_rank` is a projected OUTPUT COLUMN, not an inline ORDER BY
    // expression (manual-verification catch against the live store, round-3
    // M2 in docs/plans/skill-efficacy-census.md): Postgres rejects an
    // arbitrary expression in a UNION's trailing ORDER BY ("invalid
    // UNION/INTERSECT/EXCEPT ORDER BY clause") — only an output column name
    // or ordinal position is legal there, unlike a plain single SELECT.
    //
    // Keyset-paged since 2026-09-13; the SQL lives beside its predicates in
    // final-review-credit-population.mjs (`pendingQueueSql`) — see there for
    // the total order, the cursor predicate and the bind positions.
    const cursorParams = after ? [after.severityRank, after.createdAt, after.fingerprint, after.runId, after.findingId] : [];
    const pendingQueue = await many(pendingQueueSql({ cursor: !!after }), [repoId, queueLimit, ...cursorParams]);
    // Exact totals, INDEPENDENT of queueLimit. `shadowOnlyQueue` above is a
    // bounded page (default 50), so counting it would under-report the moment the
    // backlog exceeds the limit — and this repo already has ~63 unadjudicated
    // shadow findings, so that is the live case, not a hypothetical. Grouping by
    // the two axes keeps the result tiny (a handful of rows) and lets the pure
    // classifier own the semantics; SQL never encodes the rules.
    // Same two predicates `pendingQueue` uses, by construction. Counting only
    // the shadow branch (as this did until 2026-09-04) makes the card's header
    // describe a strict subset of its own list.
    // Grouped by BOTH axes since 2026-09-14: the classifier reads
    // `adjudication_outcome` too (final-review-credit-projection.md Seam 1), so a
    // group that omitted it would sum rows the classifier would place in
    // different classes.
    const actionablePairs = await many(
      `SELECT user_action, adjudication_outcome, remediation_state, COUNT(*) AS n FROM (
         SELECT f.user_action, f.adjudication_outcome, f.remediation_state FROM audit_findings f
           JOIN audit_runs r ON r.id = f.run_id WHERE ${CREDIT_BRANCH_SHADOW_WHERE}
         UNION ALL
         SELECT f.user_action, f.adjudication_outcome, f.remediation_state FROM audit_findings f
           JOIN audit_runs r ON r.id = f.run_id WHERE ${CREDIT_BRANCH_PRIMARY_LABEL_GAP_WHERE}
       ) credit_population
       GROUP BY user_action, adjudication_outcome, remediation_state`,
      [repoId]
    );
    // The two axes disagreeing in DIRECTION — a ship-time disposition that
    // closes against a triage ruling that accepts, or the reverse. Counted over
    // ALL of the repo's findings with both axes set (the credit population
    // filters `user_action` open and so could never contain one), independent
    // of the page, so the card can say it. `user_action` is the durable
    // override (the classifier reads it first); this makes the override visible
    // rather than silent. Measured 0 on 2026-09-14.
    const axisConflicts = Number((await one(
      `SELECT COUNT(*) AS n FROM audit_findings f JOIN audit_runs r ON r.id = f.run_id
        WHERE r.repo_id = $1
          AND ((f.user_action IN ('dismissed', 'auto_dismissed') AND f.adjudication_outcome IN ('accepted', 'severity_adjusted'))
            OR (f.user_action IN ('accepted-permanent', 'fix-now') AND f.adjudication_outcome = 'dismissed'))`,
      [repoId]
    ))?.n ?? 0);
    // `n` here is the DENOMINATOR of every per-run rate the final-review
    // experiment quotes ("~1.1 accepted HIGH/MED per run"). Replay runs — a
    // saved transcript pushed back through a reviewer to compare models — are
    // not audits of anything, so counting them deflates the rate by however many
    // replays were collected. Excluded by tag, and the count of what was
    // excluded is returned rather than dropped: a silent filter is how a reader
    // ends up trusting a number whose population they cannot see.
    //
    // The adjudication queue above deliberately does NOT filter. Judging a
    // replay's findings is the entire point of running one, and each queue row
    // carries its run_id, so an operator can always tell which is which.
    const experimentFilter = await columnExists('audit_runs', 'experiment_tag', many, isCloudEnabled)
      ? 'AND r.experiment_tag IS NULL' : '';
    const runs = await many(
      `SELECT r.final_review_model, r.final_review_shadow_model,
              COUNT(*) AS n,
              COALESCE(SUM(r.final_review_shadow_input_tokens), 0)  AS shadow_input_tokens,
              COALESCE(SUM(r.final_review_shadow_output_tokens), 0) AS shadow_output_tokens,
              COALESCE(SUM(r.final_review_shadow_latency_ms), 0)    AS shadow_latency_ms
         FROM audit_runs r
        WHERE r.repo_id = $1 AND r.final_review_model IS NOT NULL ${experimentFilter}
        GROUP BY r.final_review_model, r.final_review_shadow_model
        ORDER BY n DESC`,
      [repoId]
    );
    const experimentRuns = experimentFilter
      ? (await many(
          `SELECT r.experiment_tag, COUNT(*) AS n
             FROM audit_runs r
            WHERE r.repo_id = $1 AND r.final_review_model IS NOT NULL
              AND r.experiment_tag IS NOT NULL
            GROUP BY r.experiment_tag ORDER BY n DESC`,
          [repoId]
        ))
      : [];
    return { ok: true, cloud: true, repoId, buckets, shadowOnlyQueue, pendingQueue, actionablePairs, axisConflicts, runs, experimentRuns };
  } catch (err) {
    process.stderr.write(`  [final-review-stats] query failed: ${err.message}\n`);
    return { ok: false, cloud: true, repoId, buckets: [], shadowOnlyQueue: [], pendingQueue: [], actionablePairs: [], runs: [], experimentRuns: [], error: err.message };
  }
}
