/**
 * @fileoverview The waves whose detection is mechanical: architecture, orphan and event-wiring (import graph), then
 * duplication and adjacency (diff). Each caches its pass result and reports whether it ran.
 *
 * @module scripts/lib/audit/mechanical-waves
 */
import { cachePassResult } from './pass-result-cache.mjs';
import { runArchitecturePass } from './architecture-pass.mjs';
import { runOrphanIntroducedPass, resolveOrphanScopeRefs } from './orphan-pass.mjs';
import { runEventWiringSymmetryPass } from './event-wiring-pass.mjs';
import { runDuplicationPass } from './duplication-pass.mjs';
import { runAdjacencyPass } from './adjacency-pass.mjs';

export async function runGraphWaves({
  openai, shouldRunPass, focusBlock, planContent, historyBlock, ledgerFile, ledger, impactSet, isR2Plus,
  auditBaseCommit, workingTreeDirty, debtRunId, learningWritesAllowed,
}) {
  // ── Wave 1.5: Architecture Intent (NEW, PR-A 2026-05-11) ─────────────────
  // Opt-in: only runs when docs/architecture-intent.md AND
  // .audit-loop/domain-map.json both exist.
  let archResult = {
    result: { pass_name: 'architecture', findings: [], summary: 'pass not run' },
    usage: { input_tokens: 0, cached_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 },
    latencyMs: 0,
  };
  let archState = 'SKIPPED_NO_ARCH_INTENT_DOC';
  let archReportForOrphan = null;
  if (shouldRunPass('architecture')) {
    const archOut = await runArchitecturePass({
      openai, repoRoot: process.cwd(), focusBlock, planContent, historyBlock,
      ledgerFile, impactSet, isR2Plus,
    });
    archState = archOut.state;
    archResult = archOut.result;
    archReportForOrphan = archOut.archReport;
  } else {
    archState = 'SKIPPED_PASS_FILTER';
  }
  process.stderr.write(`  [architecture] ${archState}\n`);
  archResult._state = archState;
  cachePassResult('architecture', archResult);

  // ── Wave 1.5b: Orphan-Introduced check (dead-code phase 1, 2026-05-12) ────
  // Deterministic mechanical pass — no LLM cost. Reuses the HEAD import graph
  // from the architecture pass (shared dep-cruiser invocation).
  // Plan: docs/plans/dead-code-phase-1-orphan-introduced.md
  let orphanResult = {
    result: { pass_name: 'orphan-introduced', findings: [], summary: 'pass not run' },
    usage: { input_tokens: 0, cached_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 },
    latencyMs: 0,
  };
  let orphanState = 'SKIPPED_NO_GRAPH';
  if (shouldRunPass('orphan-introduced')) {
    // audit-orchestrator-hardening H1 (hardening-implementation audit round
    // 2): this used to do its OWN independent raw JSON.parse of ledgerFile,
    // completely bypassing Phase 2's `validateLedgerForR2` schema
    // validation — a malformed entry that Phase 2 would reject/skip could
    // still reach orphan analysis through this parallel path. Reuse the
    // SAME validated `ledger` (declared above, reassigned to
    // `{version:1, entries: validEntries}` in R2+ mode) rather than
    // re-reading the file — one validated ledger object, one consumer path.
    const ledgerForOrphan = isR2Plus ? ledger : null;
    // Scope this wave to the SAME range the rest of the audit uses: a clean tree
    // means "audit my last commit" (base..HEAD); a dirty tree means "audit my
    // uncommitted work", which routes through the resolver's working-tree mode
    // (Gemini-R3/H3 — tracked diff vs HEAD + untracked files). This used to be
    // two hard-coded literals below a comment describing the mode it never
    // selected. resolveOrphanScopeRefs owns the decision and says why the clean
    // arm must NOT be `null`.
    const orphanScope = resolveOrphanScopeRefs({ auditBaseCommit, workingTreeDirty });
    const orphanOut = await runOrphanIntroducedPass({
      archReport: archReportForOrphan,
      repoRoot: process.cwd(),
      baseRef: orphanScope.baseRef,
      headRef: orphanScope.headRef,
      runId: debtRunId,
      planContent,
      ledger: ledgerForOrphan,
      learningWritesAllowed,
    });
    orphanState = orphanOut.state;
    orphanResult = orphanOut.result;
  } else {
    orphanState = 'SKIPPED_PASS_FILTER';
  }
  process.stderr.write(`  [orphan-introduced] ${orphanState} — ${orphanResult.result.findings.length} findings\n`);
  orphanResult._state = orphanState;
  cachePassResult('orphan-introduced', orphanResult);

  // ── Wave 1.5c: event-wiring-symmetry check (docs/plans/event-wiring-symmetry.md) ──
  // Deterministic mechanical pass — no LLM cost. Committed-range-only (see
  // runEventWiringSymmetryPass's docstring for why it does not follow
  // orphan's dirty-tree branch).
  let eventWiringResult = {
    result: { pass_name: 'event-wiring-symmetry', findings: [], summary: 'pass not run' },
    usage: { input_tokens: 0, cached_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 },
    latencyMs: 0,
  };
  let eventWiringState = 'SKIPPED_PASS_FILTER';
  if (shouldRunPass('event-wiring-symmetry')) {
    const ledgerForEventWiring = isR2Plus ? ledger : null;
    const eventWiringOut = await runEventWiringSymmetryPass({
      repoRoot: process.cwd(),
      auditBaseCommit,
      runId: debtRunId,
      ledger: ledgerForEventWiring,
      planContent,
      learningWritesAllowed,
    });
    eventWiringState = eventWiringOut.state;
    eventWiringResult = eventWiringOut.result;
  }
  process.stderr.write(`  [event-wiring-symmetry] ${eventWiringState} — ${eventWiringResult.result.findings.length} findings\n`);
  eventWiringResult._state = eventWiringState;
  cachePassResult('event-wiring-symmetry', eventWiringResult);

  return { archState, archResult, orphanState, orphanResult, eventWiringState, eventWiringResult };
}

export async function runDiffWaves({
  openai, ctx, shouldRunPass, passPrompt, changedFiles, auditBaseCommit,
  focusBlock, planContent, historyBlock, ledgerFile, impactSet, isR2Plus,
}) {
  // 4.6 Wave 5: Duplication detector (mechanical detection + low-reasoning LLM bouncer)
  // Plan: docs/plans/audit-code-duplication-wave.md. Extracted to runDuplicationPass
  // (2026-08-13) so the pass carries the {result, usage, latencyMs} contract its
  // bouncer call was silently dropping — see that function's docblock.
  const EMPTY_DUPLICATION = { pass_name: 'duplication', findings: [], summary: 'Pass skipped.' };
  let duplicationResult;
  // Bound once, not re-derived at the registry below: `ran` there reads this
  // exact decision, and a second `shouldRunPass` call is a second source of
  // truth for it.
  const runDuplication = shouldRunPass('duplication');
  if (runDuplication) {
    process.stderr.write(`\n── Wave 5: Duplication detector ──\n`);
    duplicationResult = await runDuplicationPass({
      openai, ctx, passPrompt, changedFiles, auditBaseCommit,
      focusBlock, planContent, historyBlock, ledgerFile, impactSet, isR2Plus,
    });
  } else {
    process.stderr.write(`\n── Duplication SKIPPED (--passes) ──\n`);
    duplicationResult = { result: EMPTY_DUPLICATION, usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 }, latencyMs: 0 };
  }
  cachePassResult('duplication', duplicationResult);

  // ── Wave 6: Containment adjacency ──────────────────────────────────────
  // Plan: docs/plans/adjacency-check-containment.md. Mechanical (no LLM in the
  // enumeration), mirroring Wave 5's two-stage shape: a deterministic detector
  // finds what exists, an LLM bouncer only judges what it is handed.
  //
  // Trigger is the FIX DIFF, not a finding — `section` is free prose (measured:
  // a line number in 6 of 1764 stored findings) and the enrichment regex
  // discards line numbers even when present, so a finding cannot carry an
  // anchor. A diff hunk always can, and a diff-driven trigger additionally
  // cannot self-trigger, so this wave can never churn on its own output.
  //
  // Extracted to runAdjacencyPass (2026-08-13) for the usage-contract reason
  // recorded on runDuplicationPass.
  const EMPTY_ADJACENCY = { pass_name: 'adjacency', findings: [], summary: 'Pass skipped.' };
  let adjacencyResult;
  const runAdjacency = shouldRunPass('adjacency');
  if (runAdjacency) {
    adjacencyResult = await runAdjacencyPass({
      openai, ctx, passPrompt, auditBaseCommit,
      focusBlock, planContent, historyBlock, ledgerFile, impactSet, isR2Plus,
    });
  } else {
    process.stderr.write(`\n── Adjacency SKIPPED (--passes) ──\n`);
    adjacencyResult = { result: EMPTY_ADJACENCY, usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 }, latencyMs: 0 };
  }
  cachePassResult('adjacency', adjacencyResult);

  return { runDuplication, duplicationResult, runAdjacency, adjacencyResult };
}
