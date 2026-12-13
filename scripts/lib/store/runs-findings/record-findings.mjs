/**
 * @fileoverview Finding writes: record-time suppression, embeddings, row mapping and the bulk upsert.
 * Re-exported by `../runs-findings.mjs`, the public surface.
 *
 * @module scripts/lib/store/runs-findings/record-findings
 */
import { many, one, withTx } from '../../db/query.mjs';
import { getPool } from '../../db/client.mjs';
import { isCloudEnabled } from '../repo.mjs';
import { refuseForeignRun } from '../run-scope.mjs';
import { findingKeyString } from '../finding-identity.mjs';
import { applyFindingWrite } from '../finding-write.mjs';
import { detectClassificationColumns, columnExists } from '../column-probes.mjs';
import crypto from 'node:crypto';
import { fingerprintOf } from '../runs-findings-results.mjs';
import { semanticSuppressConfig } from '../../config.mjs';
import { partitionRecordTimeReRaises, toVectorLiteral } from '../../semantic-suppression.mjs';
import { embedText, findingEmbeddingSpace } from '../../embed-text.mjs';

/**
 * Prospective semantic re-raise suppression at the store-write boundary — the
 * promoted record-time hook (docs/research/pgvector-clustering-prototype.md).
 * Given the `merged` findings about to be recorded, drop the ones that are a
 * cosine re-raise of an existing OPEN finding in ANOTHER run of the same repo,
 * so the store never accumulates a reworded duplicate. Returns the findings to
 * record + the vectors to persist for the kept ones (future match targets).
 *
 * FAIL-OPEN end to end: disabled, cloud-off, no repo, or ANY error → returns
 * every finding unchanged. A suppressed finding loses only its learning-store
 * row, never its place in the audit's user-facing report (that is produced
 * elsewhere). So the worst a bug here can do is keep a duplicate row.
 */
async function applyRecordTimeSuppression(runId, findings, passName) {
  if (!semanticSuppressConfig.enabled || passName !== 'merged' || !Array.isArray(findings) || findings.length === 0) {
    return { kept: findings, vectorByFinding: null };
  }
  try {
    const pool = await getPool();
    if (!pool) return { kept: findings, vectorByFinding: null };
    const runRow = await one('SELECT repo_id FROM audit_runs WHERE id = $1', [runId]);
    const repoId = runRow?.repo_id;
    if (!repoId) return { kept: findings, vectorByFinding: null };
    // ONE space for the whole batch: `requestModel` goes on the wire (a bare
    // Azure deployment; the endpoint-qualified id 404s), `provenanceId` is what
    // gets persisted and compared. Both were `symbolIndexConfig.embedModel` —
    // the GEMINI default — even when embedText routed to Azure, so the stored
    // provenance did not describe the vectors that were made.
    const space = findingEmbeddingSpace();
    const embed = async (text) => {
      const { result } = await embedText(text, { dim: space.dim, model: space.requestModel });
      return result;
    };
    const { kept, suppressed, vectorByFinding } = await partitionRecordTimeReRaises({
      pool, repoId, runId, findings, embed,
      threshold: semanticSuppressConfig.threshold,
      requireSameFile: semanticSuppressConfig.requireSameFile,
      embeddingSpace: space,
      log: (m) => process.stderr.write(m + '\n'),
    });
    if (suppressed.length) {
      process.stderr.write(`  [semantic-suppress] recorded ${kept.length}, suppressed ${suppressed.length} re-raise(s) of existing open findings\n`);
    }
    return { kept, vectorByFinding, embeddingSpace: space };
  } catch (err) {
    process.stderr.write(`  [semantic-suppress] disabled for this batch (keep-all): ${err.message?.slice(0, 100)}\n`);
    return { kept: findings, vectorByFinding: null };
  }
}

/**
 * Persist embeddings for just-recorded kept findings so they become future
 * match targets. Best-effort, keyed by fingerprint→id from the INSERT
 * RETURNING — a missing embedding only weakens future dedup, never breaks
 * recording. "Best-effort" no longer means "silent": every write is verified
 * via `rowCount` and every failure is logged + counted so the caller can
 * report it, matching the 0-row-update precedent already established in this
 * file (`markFindingsRemediation`) rather than trusting a resolved promise as
 * proof a row landed.
 *
 * Tenant/run scoping: `finding_embeddings` carries no repo_id of its own (see
 * supabase/migrations/20260721120000_finding_embeddings_prototype.sql) — the
 * write is scoped through the same unit every other write in this file trusts,
 * `run_id` (see `adjudicateFinalReviewFinding`, `markFindingsRemediation`), by
 * requiring the target finding_id to belong to THIS runId before the row is
 * written. A run belongs to exactly one repo (recordRunStart's repo-scoped
 * reuse guard), so this also closes the cross-repo case: a finding_id that
 * resolves to a different run — including one in a different repo — writes
 * zero rows instead of silently attaching an embedding to another tenant's
 * finding.
 *
 * Exported (undecorated, like `buildFindingAdjudicationPatch` /
 * `normalizeRemediationUpdates` below) so the write-verification and
 * run-scoping behaviour is directly unit-testable without a live DB.
 *
 * `isCallerTx` (write-boundary-hardening plan Phase 7, debt 3c3f95142582):
 * routed through `finding-write.mjs`'s `applyFindingWrite` with
 * `expectAffected: null` — this function does not know in advance whether a
 * `WHERE EXISTS(...)`-guarded row will match (0 or 1 is both legitimate), so
 * it skips the count check entirely rather than asserting a specific number.
 * A 0-row result is NOT a Postgres error, and NOT itself a sign the
 * transaction is poisoned, so it stays a per-row `failed` count exactly as
 * before. A genuinely THROWN error (constraint violation, bad vector
 * literal, connection issue) is what poisons a caller-supplied transaction —
 * previously swallowed unconditionally by this function's own `try`/`catch`
 * even when `exec` was the caller's open transaction client, so the caller's
 * later `COMMIT` silently degraded to `ROLLBACK` with no signal. `isCallerTx`
 * makes that propagate instead, mirroring `recordFindings`' own
 * `if (opts.client) throw err` for its own statement — set from the SAME
 * `!!opts.client` `recordFindings` already computes, not re-derived.
 *
 * `idByKey` (round-2 audit H4 — renamed from `idByFingerprint`): keyed by
 * `findingKeyString({fingerprint, bucket})`, not fingerprint alone. Write-
 * boundary-hardening plan Phase 3 made it possible for TWO findings sharing a
 * fingerprint but differing in bucket to both persist in one batch — a
 * fingerprint-only map could then only hold ONE of their ids (`Map` silently
 * overwrites on a duplicate key), so the other's embedding would be attached
 * to the WRONG finding_id. `hasBucket` must be the SAME value the caller used
 * to build `idByKey`, so the lookup key agrees with how it was built.
 *
 * @param {boolean} [isCallerTx] - true when `exec` is inside an open transaction
 * @param {boolean} [hasBucket] - whether this store has the `bucket` column;
 *   must match what the caller used when building `idByKey`
 * @returns {Promise<{persisted: number, failed: number}>}
 */
export async function persistKeptEmbeddings(exec, keptFindings, vectorByFinding, idByKey, runId, embeddingSpace, isCallerTx = false, hasBucket = false) {
  const result = { persisted: 0, failed: 0 };
  if (!vectorByFinding || vectorByFinding.size === 0) return result;
  // The space these vectors were ACTUALLY made in, passed down from the call
  // that made them. Re-resolving it here would look identical today and
  // mislabel the batch the moment the two resolutions can disagree — the exact
  // shape of the bug being fixed. The fallback covers only direct unit-test
  // callers; production always threads it.
  const space = embeddingSpace || findingEmbeddingSpace();
  for (const f of keptFindings) {
    const vec = vectorByFinding.get(f);
    if (!vec) continue;
    const key = findingKeyString({ fingerprint: fingerprintOf(f), bucket: hasBucket ? normaliseBucket(f._bucket) : undefined });
    const id = idByKey.get(key);
    if (!id) continue;
    const text = (typeof f.detail === 'string' ? f.detail : '').slice(0, 500);
    const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
    // expectAffected:null — a 0-row EXISTS-guard miss must NOT be treated the
    // same as a thrown error by applyFindingWrite; only a real exception
    // should propagate under isCallerTx:true. This function decides what a
    // 0-row result means (below), applyFindingWrite decides only whether an
    // EXCEPTION propagates.
    //
    // round-5 audit M1: embeddings are explicitly BEST-EFFORT (this whole
    // function's contract — one failed write must cost one embedding, never
    // the batch), but under isCallerTx:true a thrown error does not merely
    // fail JS-side: Postgres itself aborts the OUTER transaction at the
    // statement level, poisoning the primary findings that were ALREADY
    // inserted earlier in that same transaction — the exact "one bad
    // optional write costs the whole batch" failure this file's guards exist
    // to prevent, now happening one level up. `withTx`'s own re-entrant
    // SAVEPOINT nesting (it auto-detects the active transaction via
    // AsyncLocalStorage — no client threading needed) isolates each write:
    // a failure rolls back only its savepoint, so it costs exactly this one
    // embedding, and the outer transaction (the findings that matter) stays
    // valid. Caught HERE, not left to propagate — the savepoint rollback
    // already cleanly undid the damage, so this is now genuinely safe to
    // treat as a per-item failure, same as the isCallerTx:false path always
    // has.
    let write;
    try {
      // round-6 audit H3: `toVectorLiteral(vec)` throws synchronously (a
      // malformed/non-finite vector) and MUST be inside this try — building
      // it before the try block let that one exception bypass everything
      // below, including the round-5 savepoint isolation, and propagate
      // straight out to poison the outer transaction: the exact failure this
      // whole fix exists to prevent, just reached through a different door.
      const statement = {
        text: `INSERT INTO finding_embeddings (finding_id, embedding, embedding_model, dimension, snapshot_hash)
               SELECT $1::uuid, $2::vector, $3, $4, $5
                WHERE EXISTS (SELECT 1 FROM audit_findings af WHERE af.id = $1::uuid AND af.run_id = $6::uuid)
               ON CONFLICT (finding_id) DO UPDATE SET embedding=EXCLUDED.embedding, embedding_model=EXCLUDED.embedding_model, dimension=EXCLUDED.dimension, snapshot_hash=EXCLUDED.snapshot_hash, created_at=now()`,
        values: [id, toVectorLiteral(vec), space.provenanceId, space.dim, hash, runId],
      };
      // round-6 audit H1: the nested `withTx` callback must write through
      // the CLIENT `withTx` ITSELF HANDS BACK, never through the outer
      // closured `exec` — they only happen to be the same reference today
      // because every current caller threads `exec` in from an
      // AsyncLocalStorage-tracked client. Using the callback's own parameter
      // instead makes this correct BY CONSTRUCTION (the write always targets
      // whatever connection `withTx` is actually managing — a re-entrant
      // SAVEPOINT on the parent when one is active, or a fresh top-level
      // transaction otherwise) rather than by that coincidence holding.
      write = isCallerTx
        ? await withTx((spClient) => applyFindingWrite(spClient, statement, { expectAffected: null, isCallerTx: true }))
        : await applyFindingWrite(exec, statement, { expectAffected: null, isCallerTx: false });
    } catch (err) {
      result.failed++;
      process.stderr.write(`  [semantic-suppress] embedding persistence failed for finding ${id} (savepoint rolled back, outer transaction intact): ${err.message?.slice(0, 150)}\n`);
      continue;
    }
    if (write.outcome === 'failed') {
      result.failed++;
      process.stderr.write(`  [semantic-suppress] embedding persistence failed for finding ${id}: ${write.error?.message?.slice(0, 150)}\n`);
      continue;
    }
    if (write.affected === 0) {
      result.failed++;
      process.stderr.write(`  [semantic-suppress] embedding write affected 0 rows for finding ${id} (run ${runId}) — not persisted\n`);
      continue;
    }
    result.persisted++;
  }
  return result;
}


// A re-record carrying NULL here must not erase a value an earlier write set (audit-telemetry-capture Decision 3).
const KEEP_WHEN_NULL = new Set(['source_model', 'stage', 'arm']);
// ── audit_findings ─────────────────────────────────────────────────────────

/** The closed domain of the final-review diff bucket (app-layer enforced). */
const VALID_BUCKETS = new Set(['both', 'primary-only', 'shadow-only']);

/**
 * Stand-in written to the NOT NULL `category` column when a producer omits it.
 * Deliberately self-describing rather than a neutral 'unknown': the value shows
 * up in dashboards and adjudication worksheets, so it should read as a producer
 * defect, not as a legitimate category.
 *
 * Deliberately NOT exported: `scripts/learning-store.mjs` re-exports this module
 * with `export *`, and that barrel's surface is pinned to callable functions only
 * (`tests/learning-store-exports.test.mjs`). Widening a pinned public contract to
 * let a test import a string is the wrong trade — the test asserts the value from
 * source instead.
 */
const MISSING_CATEGORY_MARKER = '(missing — producer omitted category)';


/**
 * Coerce a value to a closed column domain, or to null (logging the reject).
 *
 * Every CHECK-constrained nullable column on this table needs this, and for a
 * sharper reason than tidiness: a constraint violation inside a caller-supplied
 * transaction poisons the tx, so the COMMIT silently degrades to ROLLBACK and
 * the ENTIRE batch disappears with no error reaching the caller (the same
 * mechanism documented at the NOT-NULL write boundary below). One bad value must
 * cost one field, never the batch.
 */
function normaliseEnum(value, valid, label) {
  if (value == null) return null;
  if (valid.has(value)) return value;
  process.stderr.write(`  [learning] unexpected ${label} value '${value}' coerced to null\n`);
  return null;
}

/** Coerce a bucket value to the valid domain or null (logs unexpected values). */
function normaliseBucket(b) {
  return normaliseEnum(b, VALID_BUCKETS, 'bucket');
}

/** The closed domain `verifyExistenceFindings` emits, mirroring the DB CHECK in
 *  20260813120000. App-layer enforced for the same reason `bucket` is: an
 *  out-of-domain value would fail the CHECK, and a constraint violation inside a
 *  caller-supplied transaction poisons the tx — so the whole batch would vanish
 *  on one bad value, which is the failure this boundary exists to prevent. */
const VALID_VERIFICATIONS = new Set(['refuted', 'confirmed', 'requires_verification']);

/** The severity vocabulary — the same domain `severity` has always carried
 *  (`audit_findings_severity_check`) and the same one `schemas.mjs` declares for
 *  `verdictSeverity`. `verdict_severity` was the only one of the three new
 *  columns without a guard until the round-1 audit (M1) named the asymmetry. */
const VALID_SEVERITIES = new Set(['HIGH', 'MEDIUM', 'LOW']);

/**
 * Map ONE finding to its `audit_findings` row. Pure — every schema-dependent
 * choice arrives in `columns`, so no probe runs here.
 *
 * Exported undecorated (like `buildFindingAdjudicationPatch` /
 * `normalizeRemediationUpdates` below) so the column contract is directly
 * unit-testable without a live DB. It was inline in `recordFindings`, where the
 * one invariant most worth pinning — that `severity` keeps the MODEL's value
 * while the gate's verdict lands in its own column — was unreachable by any test.
 *
 * @param {object} f - the finding, optionally carrying the gate's `.verification`
 * @param {{runId:string, passName:string, round:number, columns:object}} ctx
 * @returns {object} the row, ready for the bulk INSERT
 */
export function buildFindingRow(f, { runId, passName, round, columns = {} }) {
  const base = {
    run_id: runId,
    // Same oracle as the dedup above and the embedding lookup — three
    // spellings of one identity is how a key silently stops matching itself.
    finding_fingerprint: fingerprintOf(f),
    pass_name: passName,
    // The MODEL's severity, never the gate-effective one. Same rule the
    // no-severity drop below states: this is the metric the A/B stopping rule
    // counts, so it is never fabricated — and audit M2 makes the model's claim
    // immutable. The gate's verdict goes to `verdict_severity` instead.
    severity: f.severity,
    category: f.category,
    primary_file: f._primaryFile || f.section,
    detail_snapshot: f.detail?.slice(0, 600),
    round_raised: round,
  };
  if (columns.hasClassification) {
    base.sonar_type = f.classification?.sonarType ?? null;
    base.effort = f.classification?.effort ?? null;
    base.source_kind = f.classification?.sourceKind ?? null;
    base.source_name = f.classification?.sourceName ?? null;
  }
  // f._sourceModel / f._bucket are stamped by the final-review diff; absent
  // (null) for normal audit-pass findings, which is the correct value.
  if (columns.hasSourceModel) base.source_model = f._sourceModel ?? null;
  // App-layer validation of the bucket domain (plan R3 M5 / cluster-A M5,M7,M10:
  // the migration deliberately has no DB CHECK — Postgres lacks idempotent
  // ADD CONSTRAINT — so the write boundary enforces the literal domain here).
  // Deliberately RAW here, not coerced — bucket participates in finding
  // IDENTITY (round-3 audit H1: coercing an invalid value to null here would
  // silently reassign it onto the DIFFERENT, real identity null legitimately
  // carries). `filterPersistableRows` below validates and drops on an
  // out-of-domain value instead; this field is only ever coerced-to-null
  // for a genuinely absent/null source value, which is already correct.
  if (columns.hasBucket) base.bucket = f._bucket ?? null;
  if (columns.hasStage) base.stage = f._stage ?? null;
  // v2 hybrid attribution: `arm` is stamped by the shadow ONLY on arm-specific
  // stages (gemini/gpt-round); null for shared/production findings (the view
  // derives those). is_quick_fix comes straight off the finding object.
  if (columns.hasArm) base.arm = f._arm ?? null;
  if (columns.hasIsQuickFix) base.is_quick_fix = f.is_quick_fix ?? null;
  // Deterministic existence-gate verdict (migration 20260813120000). Read
  // straight off the sibling object the gate attaches — NOT re-derived, so this
  // module cannot become a second spelling of `effectiveSeverity`. A finding the
  // gate never looked at keeps NULL in all three, which is deliberately distinct
  // from `requires_verification` ("looked, could not decide").
  if (columns.hasVerification) {
    base.verification = normaliseEnum(f.verification?.verification, VALID_VERIFICATIONS, 'verification');
    base.verification_reason = f.verification?.verificationReason ?? null;
    base.verdict_severity = normaliseEnum(f.verification?.verdictSeverity, VALID_SEVERITIES, 'verdict_severity');
  }
  return base;
}

/**
 * The NOT-NULL write-boundary guard (2026-07-26), extracted to a pure
 * function — same reason `buildFindingRow` was pulled out of `recordFindings`
 * above: the decision needs to be directly unit-testable without a live DB.
 *
 * `finding_fingerprint` has always had a `|| 'unknown'` fallback; `severity`
 * and `category` had none, yet both are NOT NULL with no DB default. One
 * malformed row therefore aborted the whole INSERT — and inside a
 * caller-supplied transaction that poisons the tx, so the subsequent COMMIT
 * silently degrades to ROLLBACK and the entire batch disappears with no error
 * reaching the caller. Found live: the Opus shadow reviewer returned a finding
 * with a null `category`, which discarded the PRIMARY reviewer's findings too.
 *
 * Coerce vs skip is deliberately asymmetric:
 *  - `category` is descriptive → coerce to a visible defect marker so the row
 *    survives. `detail_snapshot` is what a human grades; keeping the row keeps
 *    it gradeable, and the marker makes the provider bug visible IN THE DATA
 *    rather than only in a log line that scrolls away.
 *  - `severity` is the metric → NEVER fabricated. The shadow A/B's stopping
 *    rule counts HIGH/MEDIUM findings; inventing a severity would corrupt the
 *    exact number the row exists to feed. Drop it, loudly — keyed on
 *    `VALID_SEVERITIES.has(row.severity)`, not mere truthiness: a truthy but
 *    out-of-domain value (e.g. a producer emitting `"CRITICAL"`) previously
 *    survived this guard and hit the DB's `severity` CHECK constraint instead,
 *    triggering the exact same whole-batch-lost failure this guard exists to
 *    prevent — just one step later, and with no application-level warning.
 *
 * `bucket` (round-3 audit H1) gets the SAME drop-not-coerce treatment as
 * `severity`, for the same structural reason: it participates in finding
 * IDENTITY (the dedup key below, the DB's ON CONFLICT target,
 * `pruneUnrecordedUnruled`'s comparison) rather than being purely
 * descriptive like `category`. `buildFindingRow` deliberately does NOT
 * coerce an out-of-domain bucket to null before this point — null is a
 * REAL, DIFFERENT identity value (the one primary/no-bucket findings
 * legitimately carry), so coercing here would silently reassign an
 * invalid-bucket finding onto an unrelated finding's identity slot instead
 * of dropping it. Checked via `'bucket' in row` rather than a separate
 * `hasBucket` flag — `buildFindingRow` only ever sets the property at all
 * when the store has the column, so property presence already carries
 * that signal without this pure function needing `columns` threaded in.
 *
 * @param {object[]} mappedRows - rows already produced by `buildFindingRow`
 * @returns {{rows: object[], droppedFingerprints: string[], droppedBucketFingerprints: string[], coercedCategories: number}}
 */
export function filterPersistableRows(mappedRows) {
  const rows = [];
  let coercedCategories = 0;
  const droppedFingerprints = [];
  const droppedBucketFingerprints = [];
  for (const row of mappedRows) {
    if (!VALID_SEVERITIES.has(row.severity)) {
      droppedFingerprints.push(row.finding_fingerprint);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(row, 'bucket') && row.bucket != null && !VALID_BUCKETS.has(row.bucket)) {
      droppedBucketFingerprints.push(row.finding_fingerprint);
      continue;
    }
    if (row.category == null || row.category === '') {
      row.category = MISSING_CATEGORY_MARKER;
      coercedCategories++;
    }
    rows.push(row);
  }
  return { rows, droppedFingerprints, droppedBucketFingerprints, coercedCategories };
}

/**
 * Insert a batch of findings rows. Optionally includes the Phase B
 * classification columns when the schema supports them.
 *
 * @param {string} runId
 * @param {object[]} findings
 * @param {string} passName  Role: 'structure'|'wiring'|…|'final-review'|'final-review-shadow'.
 * @param {number} round
 * @param {{client?: import('pg').PoolClient}} [opts]  When `client` is supplied
 *   the multi-row INSERT runs on that pg client (e.g. inside a `withTx`
 *   transaction) instead of grabbing its own pool connection. This lets a
 *   caller make a delete+insert atomic (final-review replace-persistence). The
 *   default `{}` preserves every existing call site byte-for-byte.
 *   **Invariant (write-boundary-hardening plan Phase 7)**: `opts.client`,
 *   when supplied, MUST be a client from an OPEN `withTx` frame (the one
 *   `persistKeptEmbeddings` finds via `getActiveTxClient()`) — a bare pool
 *   connection or a hand-issued `BEGIN` is a caller bug, not a mode. This function's
 *   own `if (opts.client) throw err` below already relied on that equivalence
 *   silently; `persistKeptEmbeddings`' `isCallerTx` parameter now inherits the
 *   same, now-documented, invariant instead of re-deriving it.
 *
 * **Returns a RECEIPT** (durability plan Phase 3). Every existing caller ignores
 * the return value, so this is additive — but `durableWrite`'s contract is that
 * a replay PROVES it applied, and `undefined` (what a cloud-off early return
 * produces) is read as *not* applied. Without a receipt the drain could not tell
 * "written" from "declined", which is the exact defect the plan's gate caught.
 * The `error` field carries the original error object, NOT a message: the drain
 * classifies on `err.code` (SQLSTATE / errno), and a string cannot be
 * classified.
 *
 * @returns {Promise<{applied: boolean, rows: number, keptKeys?: {fingerprint:string, bucket:string|null}[], droppedCount?: number, reason?: string, error?: unknown}>}
 */
export async function recordFindings(runId, findings, passName, round, opts = {}) {
  if (!runId) return { applied: false, rows: 0, reason: 'no-run-id' };
  if (!await isCloudEnabled()) return { applied: false, rows: 0, reason: 'cloud-off' };
  const refused = await refuseForeignRun(runId, opts.repoId, 'recordFindings');
  // Inside a caller's transaction a failed query has aborted it: rethrow, as the write path below does.
  if (refused?.reason === 'write-failed' && opts.client) throw refused.error;
  if (refused) return refused;
  const hasClassification = await detectClassificationColumns();
  // Final-review attribution columns (migration 20260610120000) — written
  // only when present so the path degrades cleanly on an un-migrated store.
  const hasSourceModel = await columnExists('audit_findings', 'source_model', many, isCloudEnabled);
  const hasBucket = await columnExists('audit_findings', 'bucket', many, isCloudEnabled);
  // Model-A/B/C generation-shadow attribution (migration 20260701120000): the
  // PRODUCING stage (oss-gen|gpt-round|gemini). Null for normal/baseline findings
  // — the correct value (baseline provenance = stage NULL in the scorer view).
  const hasStage = await columnExists('audit_findings', 'stage', many, isCloudEnabled);
  // Model-A/B/C v2 (migration 20260701140000): the explicit `arm` tag on
  // arm-specific stages (gemini|gpt-round) + the `is_quick_fix` quality input.
  // Both null/absent for normal findings — probe-guarded so an un-migrated store
  // is byte-identical.
  const hasArm = await columnExists('audit_findings', 'arm', many, isCloudEnabled);
  const hasIsQuickFix = await columnExists('audit_findings', 'is_quick_fix', many, isCloudEnabled);
  // Deterministic existence-gate verdict (migration 20260813120000). One probe
  // covers all three columns — they land in a single migration, so a store with
  // `verification` has the other two. Probe-guarded like every column above, so
  // an un-migrated store writes byte-identical rows rather than failing.
  const hasVerification = await columnExists('audit_findings', 'verification', many, isCloudEnabled);
  // Prospective semantic re-raise suppression (record-time hook). Fail-open:
  // returns every finding when disabled or on any error. Only `merged` findings
  // (the code-audit path that carries the measured churn) are considered.
  const { kept: suppressionKept, vectorByFinding, embeddingSpace } = await applyRecordTimeSuppression(runId, findings, passName);
  const columns = { hasClassification, hasSourceModel, hasBucket, hasStage, hasArm, hasIsQuickFix, hasVerification };
  // A side Map from row -> its originating raw finding (never a property ON
  // the row — `cols = Object.keys(rows[0])` below builds the INSERT column
  // list directly from row keys, so any extra property would try to become a
  // column). Needed downstream to recover `keptFindings` for
  // `persistKeptEmbeddings`, which keys `vectorByFinding` by raw-finding
  // object identity — lost once rows go through filter+dedup by value.
  const rowToFinding = new Map();
  const mappedRows = suppressionKept.map((f) => {
    const row = buildFindingRow(f, { runId, passName, round, columns });
    rowToFinding.set(row, f);
    return row;
  });

  // NOT-NULL + domain write-boundary guard (2026-07-26; severity-domain check
  // added round-1 audit H18, bucket-domain check added round-3 audit H1) runs
  // BEFORE dedup (round-2 code-audit H4/H5) — the pure decision lives in
  // `filterPersistableRows` above; this call site only owns the I/O (logging).
  // Order is load-bearing: dedup below keeps only the FIRST occurrence of a
  // key, on the assumption that "a later duplicate carries no information the
  // first does not." An invalid/missing-severity or out-of-domain-bucket
  // occurrence breaks that assumption — if it happened to be the first of its
  // key, dedup would consume the key's one slot and a later, VALID occurrence
  // of the same key would never be reached. Filtering for persistability
  // first means dedup only ever chooses among rows that were already going
  // to survive.
  const { rows: persistableRows, droppedFingerprints, droppedBucketFingerprints, coercedCategories } = filterPersistableRows(mappedRows);
  if (coercedCategories > 0) {
    process.stderr.write(
      `  [learning] WARNING: ${coercedCategories} ${passName} finding(s) had no category — `
      + `the producer omitted a REQUIRED field. Persisted as "${MISSING_CATEGORY_MARKER}" so the `
      + 'batch is not lost; fix the producer\'s structured-output contract.\n'
    );
  }
  if (droppedFingerprints.length > 0) {
    // Never a silent cap — name what was dropped and why (AGENTS.md).
    process.stderr.write(
      `  [learning] WARNING: dropped ${droppedFingerprints.length} ${passName} finding(s) with a missing or `
      + `invalid severity (${droppedFingerprints.join(', ')}) — severity is the metric the A/B stopping rule `
      + 'counts, so it is never fabricated or coerced. These findings are NOT persisted.\n'
    );
  }
  if (droppedBucketFingerprints.length > 0) {
    process.stderr.write(
      `  [learning] WARNING: dropped ${droppedBucketFingerprints.length} ${passName} finding(s) with an out-of-domain bucket `
      + `(${droppedBucketFingerprints.join(', ')}) — an invalid bucket cannot be coerced to null without colliding with a `
      + 'DIFFERENT, legitimate null-bucket identity. These findings are NOT persisted.\n'
    );
  }
  // Single count covering EVERY drop reason (severity + bucket) — every
  // `droppedCount` consumer below (the terminal early-return, the bulk-insert
  // return, and recordFinalReviewFindings' own all-dropped guard) needs "how
  // many rows failed to land", not "why", so a caller checking completeness
  // can't miss a whole drop CLASS just because it only summed one list.
  const droppedTotalCount = droppedFingerprints.length + droppedBucketFingerprints.length;

  // ── Intra-batch fingerprint dedup (durability plan Phase 3) ───────────────
  // `audit_findings_run_fingerprint_uniq_full` (migration 20260812070000) makes
  // `(run_id, finding_fingerprint)` unique, and a multi-row INSERT carrying the
  // same fingerprint twice would now abort the WHOLE batch (23505) where it
  // previously wrote two rows. `ON CONFLICT DO UPDATE` does not rescue it
  // either — Postgres refuses to affect one row twice in a single command
  // (21000). So the collapse has to happen before the statement is built, and
  // (see above) after severity/bucket validation — never before it.
  //
  // Keep the FIRST occurrence: the batch is ordered, and a later duplicate of an
  // already-VALID-and-seen key carries no information the first does not. Never
  // silent — a dropped finding is exactly what this plan exists to make visible.
  //
  // Keyed on (fingerprint, bucket) via findingKeyString, not fingerprint alone
  // (write-boundary-hardening plan Phase 3, fixing debt 1b5bce68d2ce/883d3001f45f):
  // the DB-level ON CONFLICT target a few lines below is already scoped by
  // pass_name+bucket, so an intra-batch dedup on fingerprint alone silently
  // collapsed a same-fingerprint-different-bucket pair BEFORE that correctly-
  // scoped statement ever ran. Read straight off the already-built row's own
  // `finding_fingerprint`/`bucket` fields — never recomputed a second time —
  // so the dedup key can never drift from what actually lands in the row.
  // Only scoped by bucket when this store has the column at all (`hasBucket`);
  // an un-migrated store has no column to disambiguate on, matching the DB
  // conflict target's own `hasBucket` condition.
  const rows = [];
  const seenKeys = new Set();
  let intraBatchDuplicates = 0;
  for (const row of persistableRows) {
    const key = findingKeyString({ fingerprint: row.finding_fingerprint, bucket: hasBucket ? row.bucket : undefined });
    if (seenKeys.has(key)) { intraBatchDuplicates++; continue; }
    seenKeys.add(key);
    rows.push(row);
  }
  if (intraBatchDuplicates > 0) {
    process.stderr.write(
      `  [learning] ${intraBatchDuplicates} ${passName} finding(s) shared a fingerprint with an earlier one in the `
      + 'same batch and were collapsed — (run_id, finding_fingerprint) is unique, so they could not both be rows.\n'
    );
  }
  // Terminal, not pending: this payload will map to zero rows however often it
  // is replayed (the drops above are deterministic in the payload), so a spilled
  // artifact that lands here must be retired rather than retried forever.
  // `droppedCount` is deliberately reported even on the terminal early-return
  // below (final-review-credit-projection.md Seam 3 / audit-code cluster A R1
  // H17): a caller doing replace-by-snapshot (recordFinalReviewFindings) must
  // be able to tell "the round genuinely raised nothing" from "a producer
  // defect silently rejected part of the batch" — pruning on the latter would
  // treat rows the round never actually re-examined as absent and erase them.
  if (rows.length === 0) return { applied: true, rows: 0, reason: 'no-persistable-rows', keptKeys: [], droppedCount: droppedTotalCount };
  // Bulk INSERT — homogeneous rows by construction. Use the caller's tx client
  // when provided (atomic delete+insert); otherwise grab a pool connection.
  try {
    const exec = opts.client ?? await getPool();
    if (!exec) return { applied: false, rows: 0, reason: 'no-pool' };
    const cols = Object.keys(rows[0]);
    const params = [];
    const valueGroups = rows.map((row) => {
      const placeholders = cols.map((c) => {
        params.push(row[c]);
        return `$${params.length}`;
      });
      return `(${placeholders.join(', ')})`;
    });
    // UPSERT, not INSERT (durability plan Phase 3). A spilled batch is replayed
    // by a later drain, and a plain INSERT would abort on any row the first
    // attempt already committed — the partial-write case is precisely what the
    // spill exists to finish. `audit_findings_run_fingerprint_pass_bucket_uniq`
    // is the arbiter; it is a FULL (non-partial) unique index, so a bare
    // conflict target resolves it (the partial index in 20260812060000 could
    // not — measured 42P10).
    //
    // SCOPED BY pass_name AND bucket (20260812090000 then 20260812100000,
    // fixing two increasingly narrow versions of the same defect). The SAME
    // fingerprint legitimately recurs: across pass_names
    // (`recordFinalReviewFindings` writes primary under pass_name='final-review'
    // and shadow under pass_name='final-review-shadow'), AND within ONE
    // pass_name, distinguished only by `bucket` — `resolveFindingBucket`
    // (the function `adjudicateFinalReviewFinding`/`recordFinalReviewFix`
    // depend on) resolves purely on `(run_id, finding_fingerprint, bucket)`,
    // no pass_name in its WHERE clause, so pass_name alone was NOT sufficient:
    // measured live, a same-pass_name same-fingerprint pair differing only in
    // bucket still hit 23505 under the pass_name-only key. Only the 'merged'
    // pass_name (the durability plan's own replay target) ever needed strict
    // cross-batch fingerprint idempotency; scoping by pass_name AND bucket
    // gives it that without constraining every other writer of this table.
    //
    // `bucket` is COALESCE'd to '' in the index (and must be here, identically,
    // for the conflict target to resolve against an EXPRESSION index) because
    // it is nullable — NULL for every 'merged'-pass row — and Postgres treats
    // NULL as distinct within a unique index, so a raw (uncoalesced) bucket
    // column would not have deduplicated 'merged' findings at all, reopening
    // the exact defect 070000 fixed (706 duplicate rows, measured then).
    //
    // Conditional on `hasBucket` (an un-migrated store lacks the column
    // entirely — referencing it in SQL would be an undefined-column error, not
    // a graceful degrade) — matches every other `hasX`-guarded column in this
    // function.
    //
    // DO UPDATE rather than DO NOTHING for two reasons: `RETURNING` yields a row
    // for conflicting keys too, which the embedding persistence below needs to
    // map fingerprint→id; and a re-record of the same finding should refresh the
    // columns this statement owns. Adjudication columns are NOT in `cols`, so a
    // replay cannot overwrite a human ruling.
    const conflictTarget = hasBucket
      ? `run_id, finding_fingerprint, pass_name, (COALESCE(bucket, ''))`
      : `run_id, finding_fingerprint, pass_name`;
    const updatable = cols.filter((c) => c !== 'run_id' && c !== 'finding_fingerprint' && c !== 'pass_name' && c !== 'bucket');
    const conflict = updatable.length > 0
      ? `ON CONFLICT (${conflictTarget}) DO UPDATE SET ${updatable.map((c) => (KEEP_WHEN_NULL.has(c) ? `"${c}" = COALESCE(EXCLUDED."${c}", audit_findings."${c}")` : `"${c}" = EXCLUDED."${c}"`)).join(', ')}`
      : `ON CONFLICT (${conflictTarget}) DO NOTHING`;
    const sql = `INSERT INTO audit_findings (${cols.map((c) => `"${c}"`).join(', ')})
                 VALUES ${valueGroups.join(', ')}
                 ${conflict}
                 RETURNING id, finding_fingerprint${hasBucket ? ', bucket' : ''}`;
    const inserted = await exec.query(sql, params);
    // RETURNING is the only witness that a row landed (a BEFORE trigger or a
    // policy can skip one without an error) — a short count is a failed write.
    if ((inserted.rowCount ?? 0) !== rows.length) throw new Error(`${inserted.rowCount} of ${rows.length} row(s) landed`);
    // Persist embeddings for the kept findings so they become future dedup
    // targets. Best-effort; keyed by (fingerprint,bucket) via findingKeyString,
    // NOT fingerprint alone (round-2 audit H4) — a bare Map keyed by
    // finding_fingerprint silently collapses two rows this batch legitimately
    // persisted at different buckets (Phase 3 made that possible), attaching
    // an embedding to the wrong finding_id. `bucket` is only in the RETURNING
    // list — and only read here — when `hasBucket`, matching every other
    // `hasBucket`-guarded reference in this function.
    if (vectorByFinding && vectorByFinding.size > 0) {
      const idByKey = new Map((inserted.rows || []).map((r) =>
        [findingKeyString({ fingerprint: r.finding_fingerprint, bucket: hasBucket ? r.bucket : undefined }), r.id]));
      // Recover the raw findings behind the rows that actually made it through
      // filter + dedup, in the same order — see `rowToFinding` above.
      const keptFindings = rows.map((row) => rowToFinding.get(row));
      const embedResult = await persistKeptEmbeddings(exec, keptFindings, vectorByFinding, idByKey, runId, embeddingSpace, !!opts.client, hasBucket);
      if (embedResult.failed > 0) {
        process.stderr.write(`  [semantic-suppress] embedding persistence: ${embedResult.persisted} ok, ${embedResult.failed} failed this batch\n`);
      }
    }
    // The complete identity of every row this batch wrote (final-review-credit-
    // projection.md Seam 3 / R1 H2) — (finding_fingerprint, bucket), bucket
    // preserved as NULL, not coalesced. A caller doing a replace-by-snapshot
    // (recordFinalReviewFindings) needs this to prune exactly what left the
    // snapshot, scoped to the SAME pass_name/bucket space the upsert wrote —
    // deriving it from the upserted rows themselves, never re-guessed.
    const keptKeys = rows.map((row) => ({ fingerprint: row.finding_fingerprint, bucket: row.bucket ?? null }));
    return { applied: true, rows: rows.length, keptKeys, droppedCount: droppedTotalCount };
  } catch (err) {
    process.stderr.write(`  [learning] recordFindings failed: ${err.message}\n`);
    // RETHROW when running inside a caller-supplied transaction (2026-07-26).
    // Swallowing here is right for the standalone-pool callers — findings
    // telemetry is best-effort and must never break an audit. But inside a tx
    // the caller owns commit/rollback, and a failed statement has already put
    // Postgres in an aborted state: the caller's COMMIT then silently degrades
    // to a ROLLBACK, so it believes it persisted while everything vanished.
    // That is the unverified-write-success class this codebase treats as HIGH.
    // Surfacing it lets the caller decide (and, for the final review, keep the
    // primary's rows even when the shadow's are unwritable).
    if (opts.client) throw err;
    // The error object, not its message: `durableWrite`'s classifier reads
    // `err.code` to tell a store outage (abort the drain, charge nothing) from a
    // bad row (quarantine it). A stringified error is unclassifiable.
    return { applied: false, rows: 0, reason: 'write-failed', error: err };
  }
}
