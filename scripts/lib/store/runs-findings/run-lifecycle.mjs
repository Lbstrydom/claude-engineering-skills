/**
 * @fileoverview audit_runs writes: start (with repo-scoped reuse), completion, metadata and the existence probe.
 * Re-exported by `../runs-findings.mjs`, the public surface.
 *
 * @module scripts/lib/store/runs-findings/run-lifecycle
 */
import { many, one, insertReturning, updateWhere, pgArray, withTx } from '../../db/query.mjs';
import { isCloudEnabled } from '../repo.mjs';
import { runOwnedBy } from '../run-scope.mjs';
import { captureIdentityColumns, reconcileReusedRunLinkage } from '../capture-identity.mjs';
import { probeColumnExistence, columnExists } from '../column-probes.mjs';

// ── audit_runs ─────────────────────────────────────────────────────────────

/**
 * Insert a new audit_runs row. Returns the new run's id, or null when
 * cloud is disabled / the insert fails.
 */
/**
 * Symmetric repo-identity match for `recordRunStart`'s reuse paths
 * (write-boundary-hardening plan Phase 6, debt 68dc4939db8b/6706b21a3335).
 * The prior guard only refused reuse when BOTH `existing.repo_id` and
 * `repoId` were present and differed — a mixed case (one side null, the
 * other set) silently allowed reuse in either direction: a legacy row with
 * a null `repo_id`, or a caller that forgot to thread `repoId`. Reuse is now
 * allowed only when both are non-null and equal, or both are null/absent
 * (the genuine single-tenant/local-only case) — any mixed case refuses.
 * @param {string|null|undefined} a
 * @param {string|null|undefined} b
 * @returns {boolean}
 */
function repoIdentityMatches(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a === b;
}

export async function recordRunStart(repoId, planFile, mode, { scopeMode, commitSha, branch, planId, runId, experimentTag, auditSessionId, auditRound, standaloneReason } = {}) {
  if (!await isCloudEnabled()) return null;
  // Run-unification (WS1 §1.2/§1.3b): when the orchestrator threads an explicit
  // `runId`, REUSE the existing audit_runs row so all rounds of one audit share
  // a single run_id. Idempotent — a second call with the same runId returns it
  // without inserting a duplicate or clobbering round-1 metadata. When `runId`
  // is absent (manual single-shot /audit-code) behaviour is byte-identical to
  // before (mint a fresh row).
  if (runId) {
    try {
      const existing = await one(`SELECT id, repo_id FROM audit_runs WHERE id = $1`, [runId]);
      if (existing?.id) {
        // Repo-scoped reuse (Gemini H2): the store is single-TENANT but
        // multi-REPO — many consumer repos share it. A run_id must belong to
        // THIS audit's repo; reusing a row whose repo_id differs would attach
        // these findings to another repo's run. A randomUUID run_id never
        // legitimately collides across repos, so a mismatch means a
        // mis-threaded id — refuse to reuse (return null → the audit proceeds
        // cloud-degraded rather than corrupting another repo's run).
        if (!repoIdentityMatches(existing.repo_id, repoId)) {
          process.stderr.write(`  [learning] recordRunStart: run_id ${runId} belongs to a different repo — refusing reuse\n`);
          return null;
        }
        return reconcileReusedRunLinkage(existing, { auditSessionId }); // reuse — do not re-insert; adopt a now-known session
      }
    } catch (err) {
      process.stderr.write(`  [learning] recordRunStart reuse-probe failed: ${err.message}\n`);
      // fall through to insert with the explicit id
    }
  }
  const row = {
    ...(runId ? { id: runId } : {}),
    repo_id: repoId,
    plan_file: planFile,
    mode,
    rounds: 0,
    total_findings: 0,
    accepted_count: 0,
    dismissed_count: 0,
    fixed_count: 0,
    ...(scopeMode ? { scope_mode: scopeMode } : {}),
    ...(commitSha ? { commit_sha: commitSha } : {}),
    ...(branch ? { branch } : {}),
    ...(planId ? { plan_id: planId } : {}),
    // Probed, not assumed: an un-migrated store would reject the whole INSERT on
    // an unknown column, turning a descriptive label into a run-registration
    // failure — the graceful-degradation invariant runs the other way.
    ...(experimentTag && await columnExists('audit_runs', 'experiment_tag', many, isCloudEnabled)
      ? { experiment_tag: experimentTag } : {}),
    ...(await captureIdentityColumns({ auditSessionId, auditRound, unifiedRun: Boolean(runId), standaloneReason })),
  };
  try {
    const out = await insertReturning('audit_runs', row, { returning: ['id'] });
    return out?.id ?? null;
  } catch (err) {
    // Race-safe idempotency (WS1 §1.3b R1-H2): the SELECT-then-INSERT reuse
    // probe above has a TOCTOU window — two concurrent recordRunStart calls
    // with the same explicit runId can both miss the SELECT and race the
    // INSERT. The loser hits a PK unique-violation (SQLSTATE 23505); reuse the
    // existing row instead of failing, so reuse never creates a second row and
    // never returns null for a run that actually exists.
    if (runId && err?.code === '23505') {
      const existing = await one(`SELECT id, repo_id FROM audit_runs WHERE id = $1`, [runId]).catch(() => null);
      // Same repo-scoped guard as the primary reuse path (Gemini R2): never
      // reuse a row that raced in for a DIFFERENT repo — that would attach this
      // audit's findings to another repo's run.
      if (existing?.id && repoIdentityMatches(existing.repo_id, repoId)) {
        return reconcileReusedRunLinkage(existing, { auditSessionId });
      }
    }
    process.stderr.write(`  [learning] recordRunStart failed: ${err.message}\n`);
    return null;
  }
}

/**
 * Update a completed run with final stats + cost / cache telemetry.
 * Best-effort.
 */
/**
 * What a drained completion may still write. `rounds` defaults to 1 on a run that never completed, so `total_duration_ms`
 * (written only by completion) says one landed. A landed completion of this round or later keeps its totals; the one thing
 * still taken from an equal round is an `incomplete` tally, so a lost write is not left reading as a clean run.
 */
function drainedPatch(cur, stats, update) {
  if (cur.total_duration_ms == null) return update;
  const rounds = Number.isInteger(stats.rounds) ? stats.rounds : 0;
  if (cur.rounds < rounds) return update;
  if (cur.rounds > rounds || update.run_status !== 'incomplete' || cur.run_status === 'incomplete') return null;
  return { run_status: update.run_status, ...(update.write_outcomes !== undefined ? { write_outcomes: update.write_outcomes } : {}) };
}

// `fromSpill`: a drained artifact is an EARLIER completion; it must not overwrite one that landed since.
export async function recordRunComplete(runId, stats, { repoId, fromSpill = false } = {}) {
  if (!runId) return { applied: false, rows: 0, reason: 'no-run-id' };
  if (!await isCloudEnabled()) return { applied: false, rows: 0, reason: 'cloud-off' };
  const update = {
    rounds: stats.rounds,
    total_findings: stats.totalFindings,
    accepted_count: stats.accepted,
    dismissed_count: stats.dismissed,
    fixed_count: stats.fixed,
    total_cost_estimate: stats.costEstimate,
    total_duration_ms: stats.durationMs,
  };
  if (stats.geminiVerdict != null) update.gemini_verdict = stats.geminiVerdict; // a null must not erase a verdict already written
  if (stats.diffLinesChanged != null) update.diff_lines_changed = stats.diffLinesChanged;
  if (stats.diffFilesChanged != null) update.diff_files_changed = stats.diffFilesChanged;
  if (stats.sessionCacheHit != null) update.session_cache_hit = stats.sessionCacheHit;
  if (stats.mapReducePasses != null) update.map_reduce_passes = pgArray(stats.mapReducePasses); // genuine text[]
  if (stats.cacheInputTokens != null) update.cache_input_tokens = stats.cacheInputTokens;
  if (stats.cacheCachedTokens != null) update.cache_cached_tokens = stats.cacheCachedTokens;
  if (stats.cacheHitRate != null) update.cache_hit_rate = stats.cacheHitRate;
  if (stats.cacheEstimatedSavingsPct != null) update.cache_estimated_savings_pct = stats.cacheEstimatedSavingsPct;
  // cache_seed_enabled is a later-migration column — probe-guard it so a
  // pre-migration store skips ONLY this field instead of failing the whole
  // run-completion update (R1-H2: ADD COLUMN IF NOT EXISTS protects the
  // migration, not this UPDATE).
  if (stats.cacheSeedEnabled != null
      && await columnExists('audit_runs', 'cache_seed_enabled', many, isCloudEnabled)) {
    update.cache_seed_enabled = stats.cacheSeedEnabled;
  }
  // Same probe-guard, same reason (migration 20260808190000). These two carry
  // the seed A/B's control arm: `cache_seed_eligible` says the run COULD have
  // seeded, `cache_seed_skip_reason` says why it did not. Without them a
  // seed-OFF row is ambiguous between "withheld" and "impossible", and the
  // cohorts are not comparable.
  if (stats.cacheSeedEligible != null
      && await columnExists('audit_runs', 'cache_seed_eligible', many, isCloudEnabled)) {
    update.cache_seed_eligible = stats.cacheSeedEligible;
  }
  if (stats.cacheSeedSkipReason != null
      && await columnExists('audit_runs', 'cache_seed_skip_reason', many, isCloudEnabled)) {
    update.cache_seed_skip_reason = stats.cacheSeedSkipReason;
  }
  // Write-durability outcomes (migration 20260812080000, durability plan
  // decision 3). Same probe-guard as the columns above so a pre-migration store
  // skips ONLY these fields instead of failing the whole completion update.
  //
  // `write_outcomes` is passed RAW — the jsonb write seam serialises it
  // (AGENTS.md: never hand-JSON.stringify a jsonb column).
  if (stats.writeOutcomes != null
      && await columnExists('audit_runs', 'write_outcomes', many, isCloudEnabled)) {
    update.write_outcomes = stats.writeOutcomes;
  }
  // Suppression provenance (migration 20260417120000 — the column predates this
  // writer by four months and was populated on 0 of 741 rows until 2026-08-13).
  // Carries the ruling-set denominator, so a round that had nothing to suppress
  // WITH stops reading like one that found nothing to suppress. Passed RAW —
  // the jsonb write seam serialises it. Same probe-guard as its siblings.
  if (stats.suppressionStats != null
      && await columnExists('audit_runs', 'suppression_stats', many, isCloudEnabled)) {
    update.suppression_stats = stats.suppressionStats;
  }
  // `run_status` carries the honest completion state. A run that produced
  // findings it could not record is `incomplete`, and that has to be a column
  // rather than a log line — the whole point of decision 3 is that a counter
  // nobody can query is not a completion contract.
  if (stats.runStatus != null
      && await columnExists('audit_runs', 'run_status', many, isCloudEnabled)) {
    update.run_status = stats.runStatus;
  }
  try {
    if (!await runOwnedBy(runId, repoId)) return { applied: false, rows: 0, reason: 'foreign-run', error: new Error(`recordRunComplete: audit_runs ${runId} belongs to another repo`) };
    const write = async () => {
      const cur = fromSpill ? await one('SELECT * FROM audit_runs WHERE id = $1 FOR UPDATE', [runId]) : null;
      const patch = cur ? drainedPatch(cur, stats, update) : update;
      return patch && updateWhere('audit_runs', patch, { id: runId });
    };
    const res = fromSpill ? await withTx(write) : await write();
    // `applied` so the drain retires the artifact: there is nothing left for it to write.
    if (res === null) return { applied: true, rows: 0, reason: 'superseded' };
    // An UPDATE that matched nothing is NOT a completed write. Postgres reports
    // success for a WHERE that selected zero rows, so a replayed completion
    // against a run row that never existed (or was deleted) would otherwise
    // return a receipt saying it applied — the unverified-write-success class
    // this plan exists to remove, reproduced inside its own reporting path.
    if ((res?.rowCount ?? 0) === 0) {
      // Carries an ERROR, not just a reason (final gate G2). Without it the
      // drain reads a non-throwing `{applied:false}` as a clean decline — not
      // the artifact's fault, so `attempts` is not incremented — and because
      // `audit.runComplete` is KEYED, the artifact stays queued and is retried
      // on every drain for ever. A plain Error classifies `retryable: false`
      // (measured), so it quarantines on the FIRST failure, which is right: a
      // run row that does not exist now will not exist later.
      return {
        applied: false,
        rows: 0,
        reason: 'run-row-absent',
        error: new Error(`recordRunComplete: no audit_runs row with id ${runId} — nothing to complete`),
      };
    }
    return { applied: true, rows: res.rowCount };
  } catch (err) {
    process.stderr.write(`  [learning] recordRunComplete failed: ${err.message}\n`);
    return { applied: false, rows: 0, reason: 'write-failed', error: err };
  }
}

/**
 * Non-destructive partial update of run metadata (only the supplied
 * fields are written). Best-effort.
 */
/**
 * @returns {Promise<{ok: boolean}|undefined>} `{ok:false}` on a caught write
 *   failure (write-boundary-hardening plan Phase 10) — mechanical, not new
 *   error-handling: the existing `try`/`catch` below already caught this
 *   outcome and only logged it; this makes it ALSO a return value so
 *   `recordFinalReviewFindings` can tell. Every pre-existing caller ignores
 *   the return value, so this is additive. `undefined` (the early returns
 *   above) means "nothing to write" — a different case from a write that was
 *   attempted and failed.
 */
export async function updateRunMeta(runId, meta, deps = {}) {
  // `deps` (round-3 audit H2 test seam): mirrors the injectable `deps = {}`
  // pattern `getRunFindings`/`getRunMeta` already use in this same file.
  // Defaults are the real store — production behavior is unchanged; a test
  // can inject `many`/`isCloudEnabled`/`updateWhereFn` to exercise the new
  // transient-vs-confirmed-absent branch without a live DB.
  const { many: manyFn = many, isCloudEnabled: cloudFn = isCloudEnabled, updateWhere: updateWhereFn = updateWhere, repoId } = deps;
  if (!runId) return;
  const update = {};
  if (meta.geminiVerdict != null)  update.gemini_verdict   = meta.geminiVerdict;
  if (meta.labeled != null)        update.labeled          = meta.labeled;
  if (meta.acceptedCount != null)  update.accepted_count   = meta.acceptedCount;
  if (meta.dismissedCount != null) update.dismissed_count  = meta.dismissedCount;
  // round-3 audit H2 (GPT deliberation: compromise, MEDIUM): this function
  // backs verdict persistence (`geminiVerdict` above), so a caller-supplied
  // optional field silently vanishing on an EXHAUSTED TRANSIENT probe — not a
  // confirmed-absent column — while the write still reports `{ok:true}` is
  // misleading in exactly the way GPT's ruling singled out. `probeColumnExistence`
  // exposes `definitive` so this one write site can tell the two apart and
  // surface a `partial` outcome; every other `columnExists` boolean-context
  // caller in this file is deliberately untouched (GPT explicitly rejected
  // widening all ~25 of them — that risks aborting a whole batch for one
  // optional field, the exact failure this file's guards exist to prevent).
  const skippedFields = [];
  async function tryColumn(value, table, col, updateKey) {
    if (value == null) return;
    const { present, definitive } = await probeColumnExistence(table, col, manyFn, cloudFn);
    if (present) { update[updateKey] = value; return; }
    if (!definitive) skippedFields.push(col);
  }
  // Final-review model attribution + shadow cost telemetry (migration
  // 20260610120000). columnExists-guarded so the write degrades cleanly on an
  // un-migrated store (omit the absent column rather than fail the UPDATE).
  await tryColumn(meta.finalReviewModel, 'audit_runs', 'final_review_model', 'final_review_model');
  await tryColumn(meta.finalReviewShadowModel, 'audit_runs', 'final_review_shadow_model', 'final_review_shadow_model');
  await tryColumn(meta.finalReviewShadowInputTokens, 'audit_runs', 'final_review_shadow_input_tokens', 'final_review_shadow_input_tokens');
  await tryColumn(meta.finalReviewShadowOutputTokens, 'audit_runs', 'final_review_shadow_output_tokens', 'final_review_shadow_output_tokens');
  await tryColumn(meta.finalReviewShadowLatencyMs, 'audit_runs', 'final_review_shadow_latency_ms', 'final_review_shadow_latency_ms');
  // Model-A/B/C v2 assignment grain (migration 20260701140000). Set by the
  // generation shadow when the experiment runs; columnExists-guarded so a
  // pre-migration store degrades cleanly (omit the absent column).
  await tryColumn(meta.assignmentId, 'audit_runs', 'assignment_id', 'assignment_id');
  await tryColumn(meta.stageType, 'audit_runs', 'stage_type', 'stage_type');
  await tryColumn(meta.phase, 'audit_runs', 'phase', 'phase');
  await tryColumn(meta.promptVariant, 'audit_runs', 'prompt_variant', 'prompt_variant');
  await tryColumn(meta.attempt, 'audit_runs', 'attempt', 'attempt');
  await tryColumn(meta.armOrderSeed, 'audit_runs', 'arm_order_seed', 'arm_order_seed');
  if (Object.keys(update).length === 0) {
    // round-4 audit M1: a bare early-return-to-`undefined` here previously
    // discarded `skippedFields` whenever EVERY field the caller supplied was
    // an optional one that hit the transient-probe-skip path (round-3 H2) —
    // `undefined` reads as "nothing was supplied", which is a different fact
    // from "something real was supplied but couldn't be verified writable".
    // Report the latter honestly: nothing was written (`ok:false`, there is
    // no update to run), but `skippedFields` is still surfaced.
    if (skippedFields.length > 0) {
      process.stderr.write(`  [learning] updateRunMeta: run ${runId} — every supplied field was skipped on an unresolved schema probe (${skippedFields.join(', ')}); nothing written\n`);
      return { ok: false, partial: true, skippedFields };
    }
    return;
  }
  if (!await cloudFn()) return;
  try {
    // round-2 audit H1: previously returned `{ok:true}` whenever the query
    // did not THROW, never checking whether it actually matched a row — so a
    // stale/invalid `runId` (the row already deleted, or never existed)
    // reported success identically to a real write.
    if (!await runOwnedBy(runId, repoId)) {
      process.stderr.write(`  [learning] updateRunMeta: run ${runId} belongs to another repo — not written\n`);
      return { ok: false, reason: 'foreign-run' };
    }
    const { rowCount } = await updateWhereFn('audit_runs', update, { id: runId });
    if (rowCount === 0) {
      process.stderr.write(`  [learning] updateRunMeta: 0 rows matched for run ${runId} — not written\n`);
      return { ok: false };
    }
    if (skippedFields.length > 0) {
      process.stderr.write(`  [learning] updateRunMeta: run ${runId} — wrote but SKIPPED ${skippedFields.length} supplied field(s) on an unresolved schema probe (${skippedFields.join(', ')}); this write is PARTIAL, not a confirmed column-absence degrade\n`);
      return { ok: true, partial: true, skippedFields };
    }
    return { ok: true };
  } catch (err) {
    process.stderr.write(`  [learning] updateRunMeta failed: ${err.message}\n`);
    return { ok: false };
  }
}

/**
 * Existence probe for one audit_runs row. Used by the deterministic
 * `finalize-outcomes` step (WS1 §1.3b R2-H2) to distinguish "cloud off"
 * (graceful no-op) from "cloud on but the run_id genuinely does not exist"
 * (a hard error — the orchestrator threaded a bad id).
 * @param {string} runId
 * @returns {Promise<boolean>}
 */
/**
 * Tri-state on purpose: `true` present, `false` genuinely absent, **`null` the
 * probe could not be performed**.
 *
 * It used to collapse a failed query into `false`, and its one caller renders
 * that as "run_id not found in audit_runs (cloud is configured) — was --run-id
 * threaded correctly?". With the store merely unreachable, that message blames
 * the operator's argument for a connectivity failure and sends them looking in
 * the wrong place. A boolean cannot carry three outcomes.
 *
 * An absent `runId` is still `false` — that is a real answer, not a failed probe.
 */
export async function auditRunExists(runId, { repoId } = {}) {
  if (!runId) return false;
  if (!await isCloudEnabled()) return null;
  try {
    const row = await one(`SELECT id FROM audit_runs WHERE id = $1${repoId == null ? '' : ' AND repo_id = $2'}`, repoId == null ? [runId] : [runId, repoId]);
    return !!row?.id;
  } catch {
    return null;
  }
}

// ── ledger reconciliation writers: moved to ./run-reconcile.mjs (this file may not grow) ──
export { markRunFindingsNeedsTriage, markRunFindingsAutoDismissed } from '../run-reconcile.mjs';
