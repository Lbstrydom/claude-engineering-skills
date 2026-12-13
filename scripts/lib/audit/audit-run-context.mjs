/**
 * @fileoverview Builds the `AuditRunContext` both code-audit paths (legacy and tiered) run from.
 *
 * @module scripts/lib/audit/audit-run-context
 */
import fs from 'node:fs';
import { classifyProviderReadiness } from './provider-readiness.mjs';
import { tieredAuditConfig } from '../config.mjs';
import { createOpenRouterClient } from '../openai-client.mjs';
import { createAnthropicClient } from '../anthropic-client.mjs';
import { ossStructuredCall } from '../oss-structured-output.mjs';
import { createGeminiReviewSubprocessAdapters } from './final-adjudication.mjs';

// ── Context builder (tiered-recall pipeline Phase 11, audit-plan fix M1) ──

/**
 * Maps `openai-audit.mjs`'s `main()` already-parsed CLI args into an
 * `AuditRunContext` — the orchestration-relevant subset of
 * `runMultiPassCodeAudit`'s former ~19 loose params (excludes CLI-
 * presentation-only concerns: `jsonMode` stays in the wrapper; the final
 * `--out` write happens in the wrapper too, though `outFile` itself IS
 * carried on `ctx` — see `AuditRunContextSchema`'s docblock for why).
 *
 * Constructs the four `providers` handles ONCE via the existing guarded
 * factories, per the plan's explicit instruction — so no stage module
 * constructs a provider SDK client itself:
 *   - `openai`          — passed through (already constructed by `main()`)
 *   - `anthropicClient`  — `createAnthropicClient()` (used by
 *     `discovery-portfolio.mjs`'s Sonnet cold-pass generator)
 *   - `ossCall`          — a bound `(opts) => ossStructuredCall(client, opts)`
 *     over a `createOpenAIClient({oss:{...}})` client pointed at OpenRouter
 *     (mirrors the existing `audit-shadow.mjs::callModelDefault` pattern)
 *   - `geminiReviewCall` + `geminiCleanRegionCall` — Phase 12's REAL
 *     subprocess adapters (`createGeminiReviewSubprocessAdapters`), wired
 *     2026-07-13 as part of the Close-out shadow-validation flip. TWO
 *     handles, not one: `runFinalAdjudication`'s adapters have different
 *     signatures (`reviewCall(envelope)` vs `cleanRegionCall(file)`), so
 *     the earlier single-handle design could never have served both.
 *     Construction is cheap and spawn-lazy (no subprocess until Stage 2
 *     actually calls one); the adapters resolve `gemini-review.mjs` as a
 *     module-relative sibling, correct in both the source and consumer
 *     (`scripts/.claude-skills/`) layouts.
 *
 * @param {object} cliArgs - the same options object `main()` already builds
 *   for its (pre-Phase-11) `runMultiPassCodeAudit(...)` call.
 * @returns {Promise<import('../schemas.mjs').AuditRunContext>}
 */
export async function buildAuditRunContext(cliArgs) {
  const {
    openai, planContent, projectContext = '', historyContext = '',
    passFilter = null, fileFilter = null, round = 1, ledgerFile = null, diffFile = null,
    changedFiles = [], auditBaseCommit = null, repoProfile = null, bandit = null, fpTracker = null, noLedger = false,
    noTools = false, strictLint = false, noDebtLedger = false, readOnlyDebt = false,
    debtLedgerPath = undefined, debtEventsPath = undefined, escalateRecurring = null,
    sessionCacheHit = null, scopeMode = null, planFile = null, runId = null, auditIdentity = null, allowInfraScope = false,
    outFile = null, model = null, allowTiered = false, __runDuplicationAnalysis = null, __runAdjacencyAnalysis = null,
    coverageChanged = null, coverageExcluded = null, requiredSubjects = null,
    // docs/plans/stage0-evidence-relevance-split.md decision #5: the tiered
    // pipeline's Stage 0 blame/impact adapters need the current HEAD sha
    // (import-graph freshness validation) and dirty-tree status (both
    // adapters degrade to their safe 'unknown' default on a dirty tree —
    // a graph/blame check built against a committed HEAD can't see
    // uncommitted changes). Resolved once by openai-audit.mjs's `main()`
    // (the one CLI entrypoint) using the SAME git primitives its own
    // --scope=diff dirty-check already uses, and threaded through
    // unchanged — no new resolution logic here. `runLegacyProductionAudit`
    // never reads either field, so this is purely additive.
    commitSha = null, workingTreeDirty = false,
  } = cliArgs;

  // Only construct the tiered-pipeline-only provider handles when the
  // tiered pipeline can actually RUN — as the gating path (`pipelineEnabled`)
  // OR as the Close-out shadow (`shadowEnabled`, 2026-07-13: the original
  // `pipelineEnabled`-only gate meant a shadow-validation run got
  // `anthropicClient: null, ossCall: null` and failed its discovery portfolio
  // on the first call, deterministically — the entire shadow window would
  // have produced zero comparison data). `runLegacyProductionAudit` never
  // reads these handles, so the default (both flags off) run still pays no
  // construction cost — "every phase remains additive/env-var-gated" holds.
  //
  // AND the call site must assert `allowTiered` (same day, the shadow-flip
  // incident fix): the env flags alone are NOT sufficient — they load from
  // the shared ~/.audit-loop.env in every Node process in every repo,
  // INCLUDING test runs whose harnesses stub only the `openai` argument and
  // cannot stub these independently-constructed handles. With the shadow
  // flag flipped on, fully-mocked unit tests started executing the real
  // tiered pipeline (real GLM/Sonnet calls, real gemini-review subprocess
  // spawns) — the full suite went 54s → 6.5min, observed live. Execution
  // eligibility is a per-CALL property that only the production CLI
  // entrypoint asserts (`main()` passes `allowTiered: true`); programmatic
  // callers (tests, model-eval generation arms) default false and stay
  // hermetic regardless of env.
  let anthropicClient = null;
  // Why the client was (or wasn't) constructed — see the catch below. Absent
  // construction attempt (tiered off) stays `not-attempted`, distinct from a
  // failure: "we never tried" must never render as "it broke".
  let anthropicReadiness = { state: 'not-attempted', message: 'tiered pipeline/shadow disabled' };
  let ossCall = null;
  let geminiReviewCall = null;
  let geminiCleanRegionCall = null;
  if ((tieredAuditConfig.pipelineEnabled || tieredAuditConfig.shadowEnabled) && allowTiered) {
    try {
      // Forced `backend: 'sdk'` — NOT the ambient CLAUDE_BACKEND-resolved
      // default. This handle is used SOLELY for discovery-portfolio.mjs's
      // Sonnet generator, which requires `tool_choice:{type:'tool',…}` to
      // get structured findings back. The `cli` backend's messages.create()
      // silently drops `tools`/`tool_choice` (by design, for its original
      // single-shot-text callers — see anthropic-client.mjs) and returns
      // plain text instead, which the generator's `tool_use` check then
      // fails — a REQUIRED generator failure, so every round fell back to
      // legacy. Root-caused 2026-07-14: with CLAUDE_BACKEND=cli active
      // locally since 2026-06-29, 20/20 Close-out shadow observations across
      // two repos were silent no-op fallbacks, not real comparisons. This
      // handle needs the real Messages API tool-calling surface regardless
      // of what the rest of the process is configured to use.
      anthropicClient = await createAnthropicClient({ backend: 'sdk' });
      anthropicReadiness = { state: 'available' };
    } catch (err) {
      // Construction stays NON-BLOCKING — the legacy audit does not need this
      // client, and hard-failing here would break every keyless legacy run.
      // But `null` alone conflates four different causes: credentials missing,
      // malformed configuration, transport/SDK init failure, and a future
      // regression in construction. The tiered shadow then reported all of
      // them as one generic "providers.anthropicClient unavailable", which is
      // how 51 records from a single keyless session read as intermittent
      // flakiness for two days. Classify instead — a diagnostic that lies is
      // worse than none (see tiered-shadow-summary.mjs's own note).
      anthropicReadiness = classifyProviderReadiness(err);
      process.stderr.write(
        `  [ctx] anthropicClient unavailable [${anthropicReadiness.state}] ` +
        `(non-blocking — only the tiered pipeline's Sonnet generator needs it): ${anthropicReadiness.message}\n`
      );
    }
    try {
      const ossClient = await createOpenRouterClient();
      ossCall = (opts) => ossStructuredCall(ossClient, opts);
    } catch (err) {
      process.stderr.write(`  [ctx] ossCall unavailable (non-blocking — only the tiered pipeline's discovery portfolio needs it): ${err.message}\n`);
    }
    try {
      // Spawn-lazy: construction writes/spawns nothing — the subprocess only
      // runs when Stage 2 actually invokes an adapter.
      const adapters = createGeminiReviewSubprocessAdapters({ repoRoot: process.cwd() });
      geminiReviewCall = adapters.reviewCall;
      geminiCleanRegionCall = adapters.cleanRegionCall;
    } catch (err) {
      process.stderr.write(`  [ctx] gemini adjudication adapters unavailable (non-blocking — the tiered pipeline fails fast with a clear cause if Stage 2 is reached): ${err.message}\n`);
    }
  }

  // Load-bearing for the tiered pipeline's Stage 0 evidence-triage
  // (evidence-triage.mjs `verifyAnchor`: `if (!diffText) return
  // 'unverifiable'`) — found 2026-07-15 after the first real shadow
  // observations landed: `diffText` was read in 3 places across
  // discovery-portfolio.mjs/tiered-pipeline.mjs/evidence-triage.mjs but
  // never ASSIGNED anywhere in the whole codebase, so every single
  // commission-type finding's anchor was unconditionally unverifiable —
  // Stage 0 rejected 100% of candidates on every one of the first 4 real
  // `complete` shadow runs (10-18 raw candidates, 0 verified, every time;
  // not model-recall noise — deterministic). `runLegacyProductionAudit`
  // never needed this (it re-reads `diffFile` itself, independently, for
  // its own line/file-count metadata just above) — this is purely
  // additive for tiered/shadow consumers, changes nothing for the legacy
  // path. Best-effort, NEVER throws: a genuinely broken `--diff` is
  // already validated loudly, with a detailed error, by the legacy path's
  // own read a few hundred lines above — duplicating that failure mode
  // here (which runs for EVERY audit, tiered or not, before either path
  // has started) would turn a currently-recoverable-by-legacy state into
  // a hard crash for runs that never even reach the tiered pipeline.
  let diffText = null;
  if (diffFile) {
    try {
      diffText = fs.readFileSync(diffFile, 'utf-8');
    } catch (err) {
      // Still fail-open — the comment above says why throwing HERE would crash
      // runs that never reach the tiered pipeline — but no longer silent. The
      // "legacy path surfaces it loudly" claim is true TODAY only because the
      // legacy read runs for every audit; when the tiered pipeline runs instead
      // (`AUDIT_TIERED_PIPELINE_ENABLED`), nothing else reads this file and
      // `diffText: null` reaches adjacency-detector / evidence-triage as an
      // ABSENT diff rather than an unreadable one. One line makes those two
      // states distinguishable in the log without changing control flow.
      process.stderr.write(`  [ctx] --diff "${diffFile}" unreadable (${err.code || err.message}) — diffText degraded to null\n`);
    }
  }

  return {
    planContent, projectContext, historyContext,
    passFilter, fileFilter, round, ledgerFile, diffFile, diffText, changedFiles, auditBaseCommit, __runDuplicationAnalysis, __runAdjacencyAnalysis, repoProfile, bandit, fpTracker,
    noLedger, noTools, strictLint, noDebtLedger, readOnlyDebt, debtLedgerPath, debtEventsPath,
    escalateRecurring, scopeMode, planFile, runId, auditIdentity, allowInfraScope,
    outFile, model, sessionCacheHit, allowTiered, commitSha, workingTreeDirty, coverageChanged, coverageExcluded, requiredSubjects,
    generatorOutcomes: [],
    // `anthropicReadiness` travels WITH the client so a downstream consumer can
    // tell a routine keyless skip from a real construction defect, instead of
    // inferring one meaning from `anthropicClient === null` (WS-B2).
    providers: { openai, anthropicClient, anthropicReadiness, ossCall, geminiReviewCall, geminiCleanRegionCall },
  };
}
