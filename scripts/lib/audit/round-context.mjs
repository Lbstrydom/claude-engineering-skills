/**
 * @fileoverview What a round's prompts are built from: the R2+ ledger preflight and impact set, then the shared history,
 * file-list, repository and requirements blocks.
 *
 * @module scripts/lib/audit/round-context
 */
import { computeImpactSet } from '../ledger.mjs';
import { getRepoContext } from '../repo-context.mjs';
import { getRequirementsContext, rubricNote, rubricMeta, rubricNotices } from '../requirements/context.mjs';
import { validateLedgerForR2 } from './run-persistence.mjs';

export function prepareRoundContext({ round, ledgerFile, changedFiles, found }) {
  // ── R2+ initialization ──────────────────────────────────────────────────────
  const isR2Plus = round >= 2;
  let ledger = null, impactSet = [];
  let suppressionUnavailable = false;
  // Entries validateLedgerForR2 drops as malformed. Travels into _executionMeta
  // alongside suppressionUnavailable (see the merged-result assembly below):
  // the stderr line it used to be reported on exclusively is not a channel the
  // convergence verdict, the result JSON, or an operator reading either can see.
  let ledgerInvalidEntryCount = 0;
  // Ruling-set provenance for `audit_runs.suppression_stats` — see
  // `buildSuppressionStats`. Stays null on R1, where suppression never runs.
  let ledgerStats = null;

  if (isR2Plus) {
    process.stderr.write(`\n═══ R${round} MODE ═══\n`);

    // Preflight: validate ledger before relying on it for suppression.
    // Phase 2 (audit-orchestrator-hardening): validateLedgerForR2 now also
    // per-entry schema-validates the ledger and returns `validEntries` —
    // the ONLY consumer of the ledger file's contents from here on. We no
    // longer separately re-read + re-parse the file (the pre-Phase-2
    // behavior called validateLedgerForR2 for its boolean/logging side
    // effect only, then re-read the SAME file independently for actual use
    // — silently accepting a structurally-present-but-per-entry-malformed
    // `entries` array as "valid," never a suppression-logic merge).
    const ledgerValidation = validateLedgerForR2(ledgerFile, round);
    if (!ledgerValidation.valid) suppressionUnavailable = true;
    ledgerInvalidEntryCount = ledgerValidation.invalidEntryCount ?? 0;
    ledgerStats = ledgerValidation.valid
      ? {
        entryCount: ledgerValidation.entryCount ?? 0,
        // The denominator: how many RULINGS suppression had to match against.
        adjudicated: ledgerValidation.validEntries?.length ?? 0,
        pending: ledgerValidation.pendingEntryCount ?? 0,
        invalid: ledgerInvalidEntryCount,
      }
      : { unavailable: true };

    if (ledgerValidation.valid && ledgerFile) {
      // Re-wrap as {version:1, entries: validEntries} (Gemini gate fix G2,
      // round 2 of that gate) — applyLedgerSuppression/suppressReRaises's
      // existing contract is `if (!ledger || !Array.isArray(ledger.entries))
      // return {kept: findings, dropped: []}`; it expects an OBJECT with an
      // `.entries` array property, not a bare array. Passing `validEntries`
      // directly would make `ledger.entries` `undefined` on every call,
      // silently disabling suppression entirely — the exact opposite of
      // this phase's purpose.
      ledger = { version: 1, entries: ledgerValidation.validEntries };
    } else if (ledgerFile) {
      // Ledger file present but validation failed (missing/corrupt/malformed
      // top-level shape) — validateLedgerForR2 already logged the specific
      // reason; degrade to no suppression.
      ledger = { version: 1, entries: [] };
    } else {
      process.stderr.write(`  [ledger] No --ledger provided; R2+ suppression disabled\n`);
      ledger = { version: 1, entries: [] };
    }

    // Compute impact set
    impactSet = computeImpactSet(changedFiles, found);
    process.stderr.write(`  [R2+] Impact: ${impactSet.length} files (${changedFiles.length} changed + ${impactSet.length - changedFiles.length} dependents)\n`);
  }

  return { isR2Plus, ledger, impactSet, suppressionUnavailable, ledgerInvalidEntryCount, ledgerStats };
}

export function buildPromptContext({
  historyContext, planFound, found, missing, addedFromScope, scopeMode, changedFiles,
  planless = false, auditBaseCommit = null, workingTreeDirty = false, baseDir = process.cwd(),
}) {
  // History context for round 2+ (prevents re-raising resolved findings)
  const historyBlock = historyContext ? `\n${historyContext}\n` : '';

  // Heading names both sources: conflating "the plan referenced this" with
  // "this changed and is in scope" is what let a changed file look reviewed.
  let fileListContext = `## Files In Scope (${planFound.length} referenced by the plan, ${missing.length} missing`
    + (addedFromScope.length ? `, ${addedFromScope.length} changed but not plan-referenced` : '') + `)\n\n`
    + (missing.length ? `**Missing:** ${missing.join(', ')}\n\n` : '')
    + `**Found:** ${found.join(', ')}\n`
    + (addedFromScope.length
      ? `\n**Changed but NOT referenced by the plan** (in scope because they changed; the plan may need updating): ${addedFromScope.join(', ')}\n`
      : '');

  // Adaptive repo-context block (Phase 3 — adaptive-context-blast-radius):
  // give the auditor the file inventory + import adjacency so it cannot
  // hallucinate "missing module" for unchanged-but-imported files. Lives
  // in the cacheable stable prefix. T1 for diff scope, T3 for full.
  try {
    const tier = scopeMode === 'full' ? 'T3' : 'T1';
    const rc = getRepoContext({
      tier, scope: scopeMode || 'diff',
      targetPaths: changedFiles || [], baseDir: process.cwd(),
    });
    if (rc.block) {
      fileListContext += `\n\n## Repository Context (tier ${rc.resolvedTier})\n${rc.block}\n`;
      process.stderr.write(`  [repo-context] tier ${rc.requestedTier}→${rc.resolvedTier} (~${rc.tokensEst} tok)${rc.degraded ? ` [degraded: ${rc.fallbackReason}]` : ''}\n`);
      // Without this line the operator has no signal that the model is being
      // handed a partial file list — which is precisely how the silent
      // truncation went unnoticed for 1214 commits.
      if (rc.truncated) {
        const dropped = (rc.coverage?.sections || [])
          .filter((x) => x.state !== 'full')
          .map((x) => `${x.id}=${x.state}(${x.shown}/${x.total})`).join(' ');
        process.stderr.write(`  [repo-context] TRUNCATED ${dropped || '(unitemised)'}\n`);
      }
    }
  } catch (err) {
    process.stderr.write(`  [repo-context] skipped (non-blocking) — ${err.message}\n`);
  }

  // Requirements rubric (Plan-Phase B — requirements-layer): the de-facto-requirements ledger as an audit rubric, so a pass can
  // flag a diff that violates a repo invariant. Static across rounds → cacheable msg #1. Non-blocking: absent / unreadable → ''.
  let requirementsRubric = '', requirementsMeta = null;
  const reqTargets = (changedFiles && changedFiles.length) ? changedFiles : found;
  try {
    // A code audit with a plan gets the tested wording and its rules; one without a plan keeps today's (rules-in-audits §2.1).
    const rq = getRequirementsContext({
      targetPaths: reqTargets, baseDir, plannedCodeAudit: !planless, fork: { auditBase: auditBaseCommit, workingTreeDirty },
    });
    if (rq.block || rq.omitted.length) {
      requirementsRubric = rq.block;
      requirementsMeta = rubricMeta(rq);
      process.stderr.write(`  [requirements] rubric: ${rq.inScopeCount} in-scope / ${rq.indexCount} indexed (~${rq.tokensEst} tok)${rubricNote(rq)}${rq.stale ? ' [stale]' : ''}${rq.uncoveredTargets.length ? ` [${rq.uncoveredTargets.length} uncovered]` : ''}\n`);
      for (const line of rubricNotices(rq)) process.stderr.write(line);
    }
  } catch (err) {
    process.stderr.write(`  [requirements] skipped (non-blocking) — ${err.message}\n`);
  }

  return { historyBlock, fileListContext, requirementsRubric, requirementsMeta, reqTargets };
}
