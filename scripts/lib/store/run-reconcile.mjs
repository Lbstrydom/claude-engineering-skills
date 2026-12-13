/**
 * @fileoverview The ledger-reconciliation writers (`markRunFindingsNeedsTriage`, `markRunFindingsAutoDismissed`). Split out of
 * runs-findings.mjs (size ratchet: that file may not grow); re-exported from there, so every import path is unchanged.
 * @module scripts/lib/store/run-reconcile
 */
import { many } from '../db/query.mjs';
import { isCloudEnabled } from './repo.mjs';
import { strictColumnExists } from './column-probes.mjs';
import { auditPopulationGuard, runRepoGuard } from './run-scope.mjs';

/**
 * Input check shared by both writers. An empty fingerprint list is a legitimate no-op and cloud-off is a supported mode; a missing
 * run id or a non-array list is a CALLER BUG and must not read as "nothing to reconcile" (code-audit R1 H8).
 * @returns {Promise<null | {ok: boolean, updated: number, reason?: string, error?: string}>} a result to return, or null to proceed
 */
async function reconcileInputRefusal(runId, fingerprints) {
  if (!runId || !Array.isArray(fingerprints)) return { ok: false, updated: 0, reason: 'bad-input', error: 'runId and a fingerprints array are required' };
  return fingerprints.length === 0 || !await isCloudEnabled() ? { ok: true, updated: 0 } : null;
}

/** `updated` rows, except that a ZERO with a repo guard on is probed: a run another repo owns is a refusal, not "nothing matched". */
async function reconcileResult(runId, repoId, rows) {
  const updated = Array.isArray(rows) ? rows.length : 0;
  if (updated === 0 && repoId != null
      && (await many(`SELECT 1 FROM audit_runs WHERE id = $1 AND repo_id = $2`, [runId, repoId])).length === 0) {
    return { ok: false, updated: 0, reason: 'foreign-run', error: `run ${runId} is not owned by repo ${repoId} (or does not exist)` };
  }
  return { ok: true, updated };
}

/**
 * Reconciliation writeback (WS1 §1.3b R2-H3): flag findings the final ledger
 * never adjudicated as `needs_triage` rather than leaving them silently
 * `pending`/null, so a truncated ledger can't dark-drop a finding. Idempotent
 * and NON-destructive — only rows with no terminal `adjudication_outcome` and
 * no existing user_action (or already `needs_triage`) are touched, so a real
 * accepted/dismissed outcome is never clobbered on a re-run.
 * @param {string} runId
 * Scoped to the AUDIT population (`run-scope.mjs`: never a final-review/model-ab row sharing the fingerprint) and, when
 * `repoId` is given, to the repo that owns the run. `ok:true, updated:0` = nothing matched; `ok:false, error` = the write failed.
 * @param {string[]} fingerprints  finding_fingerprint values the ledger omitted
 * @param {{repoId?: string|null}} [opts]
 * @returns {Promise<{ok: boolean, updated: number, error?: string}>}
 */
export async function markRunFindingsNeedsTriage(runId, fingerprints, { repoId } = {}) {
  const refused = await reconcileInputRefusal(runId, fingerprints);
  if (refused) return refused;
  try {
    const params = [runId, fingerprints];
    const rows = await many(
      `UPDATE audit_findings
          SET user_action = 'needs_triage'
        WHERE run_id = $1
          AND finding_fingerprint = ANY($2::text[])
          AND adjudication_outcome IS NULL
          AND (user_action IS NULL OR user_action = 'needs_triage')
          AND ${auditPopulationGuard(params)} ${runRepoGuard('run_id', params, repoId)}
        RETURNING id`,
      params,
    );
    return await reconcileResult(runId, repoId, rows);
  } catch (err) {
    process.stderr.write(`  [learning] markRunFindingsNeedsTriage failed: ${err.message}\n`);
    return { ok: false, updated: 0, error: err.message };
  }
}

/**
 * Sibling of `markRunFindingsNeedsTriage` for CONTROL-STATE marker findings
 * (e.g. `ADJACENCY_INCOMPLETE` — see `scripts/lib/audit/control-markers.mjs`):
 * a ledger never adjudicates them because they are not real findings, so
 * without this they'd fall through to the same `needs_triage` reconciliation
 * as a genuinely un-ruled finding and clutter the human triage queue with
 * byte-identical machine noise. Routes them to their own terminal
 * `auto_dismissed` bucket instead — `pending_triage_findings` only selects
 * `needs_triage`, so this alone keeps them off the weekly digest. Same
 * guard shape as `markRunFindingsNeedsTriage`: idempotent, and never
 * clobbers a real adjudication or a differing prior user_action.
 * @param {string} runId
 * @param {string[]} fingerprints  finding_fingerprint values identified as control markers
 * @param {string} reason  human-readable dismiss_reason (which control-marker class matched)
 * @param {{repoId?: string|null}} [opts]  same population + repo scoping and outcome shape as `markRunFindingsNeedsTriage`
 * @returns {Promise<{ok: boolean, updated: number, error?: string}>}
 */
export async function markRunFindingsAutoDismissed(runId, fingerprints, reason, { repoId } = {}) {
  const refused = await reconcileInputRefusal(runId, fingerprints);
  if (refused) return refused;
  try {
    // Own-model telemetry gap 3: a control marker's class is known by construction.
    const hasClass = await strictColumnExists('audit_findings', 'dismiss_reason_class', many, isCloudEnabled);
    const params = [runId, fingerprints, reason || 'control-marker: auto-dismissed (not a real finding)'];
    const rows = await many(
      `UPDATE audit_findings
          SET user_action = 'auto_dismissed',
              dismiss_reason = $3${hasClass ? ", dismiss_reason_class = 'control-marker'" : ''}
        WHERE run_id = $1
          AND finding_fingerprint = ANY($2::text[])
          AND adjudication_outcome IS NULL
          AND (user_action IS NULL OR user_action IN ('needs_triage', 'auto_dismissed'))
          AND ${auditPopulationGuard(params)} ${runRepoGuard('run_id', params, repoId)}
        RETURNING id`,
      params,
    );
    return await reconcileResult(runId, repoId, rows);
  } catch (err) {
    process.stderr.write(`  [learning] markRunFindingsAutoDismissed failed: ${err.message}\n`);
    return { ok: false, updated: 0, error: err.message };
  }
}
