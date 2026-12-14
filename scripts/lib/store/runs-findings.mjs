/**
 * @fileoverview Audit-runs + findings + pass-stats + adjudication domain.
 *
 * Part of the postgres-parity M3 split. The hottest part of the audit-loop
 * persistence surface — every audit run lands here, every finding is
 * recorded here, and every adjudication event mutates here.
 *
 * Functions by domain:
 *   audit_runs:      recordRunStart, recordRunComplete, updateRunMeta,
 *                    getAuditRunConvergence, getRunMeta (dashboard read)
 *   audit_findings:  recordFindings, getRunFindingOutcomeCounts,
 *                    getRunFindings (dashboard read)
 *                    (+ _resetClassificationColumnCache test seam)
 *   audit_pass_stats: recordPassStats, updatePassStatsPostDeliberation,
 *                    getPassTimings
 *   suppression_events: recordSuppressionEvents
 *   finding_adjudication_events: recordAdjudicationEvent
 *
 * This file only re-exports: each responsibility lives in `./runs-findings/`, and a new
 * store function goes in the module that owns its responsibility.
 *
 * The dashboard read queries (getRunFindings / getRunMeta) power the read-only
 * audit-run findings viewer (docs/plans/dashboard-audit-run-viewer.md).
 *
 * @module scripts/lib/store/runs-findings
 */

export { _resetClassificationColumnCache, _resetPassStatsRoundColumnCache, _resetRunReadColumnCache } from './column-probes.mjs';
export { buildSuppressionEventRows, recordSuppressionEvents, reopenReason } from './runs-findings-results.mjs';
export { buildFindingRow, filterPersistableRows, persistKeptEmbeddings, recordFindings } from './runs-findings/record-findings.mjs';
export { auditRunExists, recordRunComplete, recordRunStart, updateRunMeta } from './runs-findings/run-lifecycle.mjs';
export { adjudicateFinalReviewFinding, getFinalReviewStats, recordFinalReviewFindings, recordFinalReviewFix } from './runs-findings/final-review.mjs';
export { getPassTimings, recordPassStats, updatePassStatsPostDeliberation } from './runs-findings/pass-stats.mjs';
export { getAuditFindingConversionRate, getAuditRunConvergence, getAuditRunWindowCounts, getRecentFindingsByRepo, getRunFindingOutcomeCounts, getRunFindings, getRunMeta } from './runs-findings/run-reads.mjs';
export { applyRemediationVerificationResults, buildLedgerTerminalIndex, markFindingsRemediation, normalizeRemediationUpdates, reconcileRemediationProjection, selectReconcileTargets } from './runs-findings/remediation.mjs';
export { markRunFindingsNeedsTriage, markRunFindingsAutoDismissed } from './run-reconcile.mjs';

// ── finding_adjudication_events ────────────────────────────────────────────
// Moved to ./adjudication-events.mjs (own-model telemetry slice 1; this file may not grow).
// `applyFinalReviewDisposition`/`buildCreditLedgerRow` are deliberately NOT re-exported:
// they are adjudicateFinalReviewFinding's own collaborators, not public store API, and
// this line is inside learning-store.mjs's `export *` reach (tests/learning-store-exports).
export { buildFindingAdjudicationPatch, adjudicationEventRefusal, recordAdjudicationEvent } from './adjudication-events.mjs';
