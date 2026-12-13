#!/usr/bin/env node
/**
 * @fileoverview Independent final reviewer for the audit loop.
 *
 * This script provides an unbiased third-model perspective after Claude (author)
 * and GPT (auditor) have converged. The default reviewer is Gemini whenever
 * GEMINI_API_KEY is present; otherwise an active Azure profile (Foundry Opus),
 * else public Claude Opus. The default is overridable per-repo via the
 * FINAL_REVIEW_PROVIDER setting (see `set-provider`) or per-invocation via
 * --provider. See selectProvider() for the full precedence.
 *
 * Usage:
 *   node scripts/gemini-review.mjs review <plan-file> <transcript-file>         # Full review
 *   node scripts/gemini-review.mjs review <plan-file> <transcript-file> --json   # JSON output
 *   node scripts/gemini-review.mjs review <plan-file> <transcript-file> --out <file>  # File output
 *   node scripts/gemini-review.mjs set-provider <gemini|azure-claude|anthropic|openai-compatible|openrouter|default>  # Persist the per-repo reviewer
 *   node scripts/gemini-review.mjs ping                                          # Verify API connectivity
 *
 * Requires: GEMINI_API_KEY or ANTHROPIC_API_KEY in .env or environment
 *
 * @module scripts/gemini-review
 */

// dotenv loaded by lib/config.mjs (worktree-safe discovery)
import './lib/help-guard-run.mjs'; import { statSync } from 'node:fs'; import { geminiRequestConfig } from './lib/gemini-client.mjs';
import { once } from 'node:events';
import crypto from 'node:crypto';
import { z } from 'zod';
import { buildClassificationRubric } from './lib/prompt-seeds.mjs';
import { readFileOrDie, extractPlanPaths, writeOutput, isAuditInfraFile, resolveInfraScope, atomicWriteFileSync } from './lib/file-io.mjs';
import { formatFindings } from './lib/findings.mjs';
import { readProjectContext, initAuditBrief } from './lib/context.mjs';
import { finalReviewConfig } from './lib/config.mjs';
import { describeAzureRoute, describeTransportFailure } from './lib/azure-route-report.mjs';
import { SHADOW_PROVIDER_SPECS, shadowModelMatchesFamily } from './lib/final-review/provider-specs.mjs';
import { createOpenAIClient } from './lib/openai-client.mjs';
import { createAnthropicClient } from './lib/anthropic-client.mjs';
import { getRepoContext } from './lib/repo-context.mjs';
import { assertRepoRoot } from './lib/assert-repo-root.mjs';
import { recordFinalReviewMarker, readGateEvidenceSnapshot, registerPendingReview } from './lib/final-review-marker.mjs';
import { isRefuted } from './lib/audit/finding-verification.mjs';
import { isCloudEnabled } from './lib/store/repo.mjs';
import { sumUsage } from './lib/model-pricing.mjs';
import { resolveAndClassify, classifyPath } from './lib/sensitive-paths.mjs';
import { redactSecretsWithCount } from './lib/sensitive-egress-gate.mjs';
import {
  isReducedScope, isNonBlindScope, selectInScopeCodeFiles, resolveFinalReviewInfraScope, selectFinalReviewCodePaths,
} from './lib/final-review/scope.mjs';
import { buildReviewEnvelope } from './lib/final-review/envelope.mjs';
import { serializePrimaryForGap } from './lib/final-review/gap-projection.mjs';
import { summariseCodeCoverage, applyCoverageGate, formatCodeCoverageSegment, summariseRequiredReceived, applyRequiredSubjectsGate } from './lib/final-review/code-coverage.mjs';
import { makeTieredCodeRenderer } from './lib/final-review/code-render.mjs';
import { resolveFinalReviewHunks } from './lib/audit/final-review-hunks.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
// NOTE: lib/llm-wrappers.mjs provides shared wrappers for learning/refinement/evolution paths.
// This subsystem keeps the specialized `callReviewer` seam (lib/final-review/transport.mjs;
// thinkingConfig + one abort-correct timeout across all transports) because the final
// review requires high-budget reasoning and precise, background-safe timeout/termination
// handling.

// ── Terminal lifecycle (background-safe termination) ─────────────────────────
//
// The success path used to RETURN from main() and rely on natural event-loop
// drain, so a lingering LLM-SDK keep-alive socket blocked exit — invisible
// foreground (the harness reaps on its own timeout) but an indefinite hang in a
// detached background run (no reaper). These three primitives guarantee the CLI
// always terminates:
//   - `_terminalState` makes `finishAndExit` idempotent (running → finishing →
//     exited), so a watchdog racing a successful emit can never replace a clean
//     exit with 124.
//   - `_watchdogTimer` is the process-level hard deadline; NOT unref'd (it must
//     preempt a wedged await — timers still fire while a socket read is pending).
//   - `_activeReviewController` lets the watchdog abort the in-flight review
//     (releasing the socket) BEFORE it force-exits, so 124 is a real teardown.
let _terminalState = 'running';
let _watchdogTimer = null;
let _activeReviewController = null;

/**
 * The single terminal exit for the review CLI (real, fixture, and catch paths
 * all route through it). Idempotent; awaits a bounded, EPIPE-safe stdout drain
 * before exiting. Exit safety does NOT depend on the drain — with `--out` the
 * artifact is already written synchronously; the drain only avoids truncating
 * the one-line stdout summary on a slow pipe.
 * @param {number} code
 */
async function finishAndExit(code) {
  if (_terminalState !== 'running') return; // idempotent — second caller (e.g. watchdog) no-ops
  _terminalState = 'finishing';
  if (_watchdogTimer) { clearTimeout(_watchdogTimer); _watchdogTimer = null; }
  try {
    if (process.stdout.writableLength > 0) {
      // Race the real 'drain' against a short cap so a wedged/closed pipe can
      // never re-introduce the hang this whole change exists to remove.
      let capTimer;
      const cap = new Promise((r) => { capTimer = setTimeout(r, 2000); });
      await Promise.race([once(process.stdout, 'drain'), cap]);
      clearTimeout(capTimer);
    }
  } catch { /* EPIPE / stream error — proceed straight to exit */ }
  _terminalState = 'exited';
  process.exit(code);
}

/**
 * Arm the hard-deadline watchdog for review mode. On fire: abort the in-flight
 * review first (release the socket), then route through the same idempotent
 * finishAndExit(124). Deliberately not unref'd.
 */
function armReviewWatchdog() {
  _watchdogTimer = setTimeout(() => {
    process.stderr.write(
      `  [final-review] hard deadline ${(finalReviewConfig.hardDeadlineMs / 1000).toFixed(0)}s exceeded ` +
      `— aborting in-flight review and exiting 124\n`,
    );
    try { _activeReviewController?.abort('hard-deadline'); } catch { /* ignore */ }
    void finishAndExit(124);
  }, finalReviewConfig.hardDeadlineMs);
}

// ── Schemas (relocated to lib/final-review/output-schemas.mjs) ─────────────────
// Pure relocation (docs/plans/gemini-review-decomposition.md Phase 1) —
// GeminiFinalReviewSchema + ANTHROPIC_REVIEW_TOOL_NAME keep being re-exported
// at the top level here (test-import contract); AnthropicReviewToolSchema
// keeps flowing through the existing _internals object below.
export {
  GeminiFinalReviewSchema,
  ANTHROPIC_REVIEW_TOOL_NAME,
} from './lib/final-review/output-schemas.mjs';
import {
  GeminiFinalReviewSchema,
  GeminiFinalReviewJsonSchema,
  OpenAiFinalReviewJsonSchema,
  AnthropicReviewToolSchema,
} from './lib/final-review/output-schemas.mjs';

// ── System Prompt (relocated to lib/final-review/prompts.mjs) ──────────────────
import {
  getReviewPrompt,
  setRoleAddendum,
  PLAN_MODE_BLOCK,
  ADJUDICATOR_ONLY_ADDENDUM,
} from './lib/final-review/prompts.mjs';

// ── Unified reviewer call seam (relocated to lib/final-review/transport.mjs) ───
// Pure relocation (Phase 2). ANTHROPIC_MIN_CACHEABLE_TOKENS keeps being
// re-exported at the top level (widened General rule — every symbol this
// file exported before the move keeps being exported after it).
export { ANTHROPIC_MIN_CACHEABLE_TOKENS } from './lib/final-review/transport.mjs';
import {
  callReviewer,
  streamAnthropicMessage,
  REVIEW_TRANSPORTS,
  GEMINI_THINKING_BUDGET_BY_EFFORT, forcedToolOptions } from './lib/final-review/transport.mjs';

// ── Provider descriptor catalog (relocated to lib/final-review/providers.mjs) ──
// Pure relocation (Phase 2). selectProvider / applyProviderSetting /
// SETTING_PROVIDERS keep being re-exported at the top level (test-import
// contract — see the plan's widened General rule); PROVIDERS /
// resolveCompatCreds / resolveOpenRouterCreds keep flowing through the
// existing _internals object below.
export {
  selectProvider,
  applyProviderSetting,
  SETTING_PROVIDERS,
} from './lib/final-review/providers.mjs';
import { routeLineFor, finalReviewProvider, declareAuditProcessOrExit } from './lib/audit-route-line.mjs';
import {
  PROVIDERS,
  resolveCompatCreds,
  resolveOpenRouterCreds,
  selectProvider,
  resolveProviderSetting,
  applyProviderSetting,
  runSetProvider,
  buildClient,
  refreshProviderModels,
  reviewerModelOf,
} from './lib/final-review/providers.mjs';

// ── Shadow review (relocated to lib/final-review/shadow.mjs) ───────────────────
// Pure relocation (Phase 3). None of these were previously top-level exports
// (only _internals entries — no test imports them directly), so no top-level
// re-export is owed; _internals below keeps flowing through unchanged.
// shadow.mjs now imports its four post-review dependencies from post-review.mjs
// below (not from this file — Phase 4 retargeted that edge), and this file
// imports its own entry points back from shadow.mjs — the one PERMANENT
// two-file cycle (runReviewWithRetry / runShadowAndPersist; see shadow.mjs's
// fileoverview), safe under ESM because nothing on either side runs at module
// top level, and no longer a cross-domain edge now that both files are
// `audit-orchestration` (.audit-loop/domain-map.json).
import {
  resolveShadow,
  buildShadowClient,
  mapRouteToShadowProvider,
  resolveModelEvalShadowOverride,
  dedupByHash,
  diffFindingBuckets,
  shadowErrorBlock,
  buildFinalReviewPersistPayload,
  runShadowAndPersist,
  resolveShadowEnvelopeScope,
} from './lib/final-review/shadow.mjs';

// ── Post-review findings pipeline (relocated to lib/final-review/post-review.mjs) ──
// Pure relocation (Phase 4). applyExistenceGate / applyScopeFilter /
// recordNewFindings keep being re-exported at the top level (test-import
// contract — see the plan's widened General rule); applyDebtSuppression /
// addSemanticIds / recordGeminiOutcomes were never top-level exports (the
// first two were a temporary Phase-3-only export for shadow.mjs's benefit,
// now retired — shadow.mjs imports them from here instead).
export {
  applyExistenceGate,
  applyScopeFilter,
  recordNewFindings,
} from './lib/final-review/post-review.mjs';
import {
  applyDebtSuppression,
  applyExistenceGate,
  applyScopeFilter,
  addSemanticIds,
  recordNewFindings,
  recordGeminiOutcomes,
  applyPriorRoundSuppression,
  buildDebtPromptBlock,
  debtSuppressionContextOf,
} from './lib/final-review/post-review.mjs';
// Round cap + code-computed gate disposition (field report 2026-09-26).
import { parseReviewArgs, REVIEW_FLAGS } from './lib/final-review/review-args.mjs';
import { attachRerunHint, refuseExistingOut } from './lib/final-review/rerun-hint.mjs';
import { planTranscriptBatches, reviewBatches } from './lib/final-review/batching.mjs';
import { assertKnownFlags } from './lib/cli-io.mjs';
import {
  validateRoundArgs, parsePriorResult, priorFindingsOf, buildPriorRoundBlock, stampGateDisposition,
} from './lib/final-review/round-gate.mjs';
// Run-id recovery (extracted; the public names keep being exported from here).
export {
  shouldWarnMissingRunId, canAttemptRunIdRecovery, MISSING_RUN_ID_WARNING, RUN_ID_MARKER_MAX_AGE_MS, recoverRunIdFromMarker,
} from './lib/final-review/run-id-recovery.mjs';
import { resolveReviewRunId } from './lib/final-review/run-id-recovery.mjs';
import { recordFinalReviewCall, finalReviewCostUsd, reviewedTreeFromTranscript } from './lib/telemetry/final-review-call.mjs';
import { describeFinalGate } from './lib/final-review/gate-label.mjs';

// ── Review Orchestrator ────────────────────────────────────────────────────────

/**
 * Run the final review with the selected provider (see the PROVIDERS catalog).
 * @param {string} provider - 'gemini' | 'claude-opus' | 'gpt'
 * @param {object} client - Provider-specific client
 * @param {string} planContent
 * @param {string} transcriptContent - JSON string of full audit transcript
 * @param {string} projectContext
 * @returns {Promise<{result: object, usage: object, latencyMs: number}>}
 */
export async function runFinalReview(provider, client, planContent, transcriptContent, projectContext, auditMode = 'code', modelOverride = null, options = {}) {
  // `envelopeScope` defaults to 'full' so an omitted options bag is
  // byte-identical to the pre-extraction behaviour (plan KD-1: threaded as a
  // parameter, NOT as a second module-global — `_roleAddendum` already has a
  // documented non-reentrancy caveat and adding a consumer would compound it).
  const { envelopeScope = 'full', primaryResult = null, roundBlock = '', allowInfraScope = false, forceToolChoice = false } = options;
  const reduced = isReducedScope(envelopeScope);

  // Parse transcript to extract code file paths for direct code inclusion
  let transcript;
  try {
    transcript = JSON.parse(transcriptContent);
  } catch {
    // If not JSON, treat as markdown transcript
    transcript = { raw: transcriptContent };
  }

  // Resolve the code-file set (final-review/scope.mjs owns the rules): `full` keeps the historical set, reduced scopes narrow to
  // the in-scope diff. The bundle's own modules (`isAuditInfraFile`) are withheld only when the audit did not admit them: the
  // reviewer inherits the audit's decision, so it never silently skips a file the audit was about (fleet p-…095b).
  const infraScope = resolveFinalReviewInfraScope({ flag: allowInfraScope, transcript, repoRoot: process.cwd(), oracle: resolveInfraScope });
  const { codePaths, codeExcluded } = selectFinalReviewCodePaths({
    reduced, transcript, planContent, infraAdmitted: infraScope.admitted, extractPlanPaths,
    deps: {
      exists: (p) => { try { return statSync(p).isFile(); } catch { return false; } },
      // resolveAndClassify, NOT classifyPath: `changed_files` is transcript-supplied and read into a prompt that egresses, so a
      // path resolving through a symlink into ~/.ssh must be caught (INC-001). It realpaths and fails CLOSED.
      isSensitive: (p) => { try { return resolveAndClassify(p, { repoRoot: process.cwd() }).category === 'sensitive'; } catch { return true; } },
      // Name-only, never touches the filesystem: safe on a deleted path, where the canonicalising check would throw.
      isSensitiveLexical: (p) => classifyPath(p) === 'sensitive',
      isInfra: isAuditInfraFile,
    },
  });
  // The declared diff set drives the render's PRIORITY, not just its selection:
  // changed files are rendered whole before any budget is spent on ambient
  // context (code-render.mjs). Returns `{text, stats}` — the stats are what
  // make `_envelope.truncated` a measurement instead of a claim.
  const changedFilesDeclared = Array.isArray(transcript.changed_files) ? transcript.changed_files : [];
  // Hunks from the audit's own diff base (transcript `_diffBase`): changed files render as hunk windows and the coverage
  // counts the changed lines the reviewer never saw. No base → today's render, lines reported unmeasured (plan D1/D4).
  const hunks = resolveFinalReviewHunks({ transcript, changedFiles: changedFilesDeclared });
  const renderCode = makeTieredCodeRenderer({ changedFiles: changedFilesDeclared, reduced, hunksFor: hunks.hunksFor });

  // Phase D.4: tell the reviewer which debt topics the audit rounds already settled so it does not
  // re-surface them. Read through the ONE accessor (the envelope is nested under rounds[], never
  // top-level) and rendered by the block builder that shares the stage's eligibility predicate.
  const debtBlock = buildDebtPromptBlock(debtSuppressionContextOf(transcript));

  // Scope block: when the transcript declares changed_files, surface them
  // explicitly so the reviewer knows which files are this PR's responsibility
  // vs which are inlined for context.  Filtered post-hoc by applyScopeFilter().
  const changedFiles = Array.isArray(transcript.changed_files) ? transcript.changed_files : [];
  let scopeBlock = '';
  if (changedFiles.length > 0) {
    scopeBlock = [
      '## Files In Scope (PR diff)',
      'These are the files this PR modified.  new_findings[] entries MUST cite one of these.',
      'Other files in "Code Files" below are inlined for context only — issues there are',
      'pre-existing and out-of-scope for this audit.',
      '',
      ...changedFiles.map(f => `- ${f}`),
      '',
    ].join('\n');
  }

  // Adaptive repo-context (Phase 3 — adaptive-context-blast-radius): give
  // the final reviewer the repo file inventory so it can FALSIFY factual
  // "missing module" claims in the transcript instead of only judging the
  // deliberation. T1 (with the changed files) for a code review; T0 for a
  // plan review. Non-blocking — a failure just omits the block.
  // Reduced scopes drop this block entirely (~8000 tokens) — it is the single
  // largest bounded saving available, and a second reviewer working from the
  // diff does not need a repo-wide inventory to find what the first missed.
  let repoContextBlock = '';
  if (!reduced) {
    try {
      const rc = getRepoContext({
        tier: auditMode === 'plan' ? 'T0' : 'T1',
        scope: auditMode === 'plan' ? 'plan' : 'diff',
        targetPaths: changedFiles, baseDir: process.cwd(),
      });
      if (rc.block) {
        repoContextBlock = `## Repository Context (tier ${rc.resolvedTier})\n${rc.block}`;
      }
      // LOG the structured coverage; never re-render it. `rc.block` already
      // carries the one rendering (repo-context.mjs's one-rendering rule) —
      // emitting it again here would put two differently-formatted coverage
      // statements in front of the model. This line is for the OPERATOR.
      if (rc.truncated) {
        const dropped = (rc.coverage?.sections || [])
          .filter((x) => x.state !== 'full')
          .map((x) => `${x.id}=${x.state}(${x.shown}/${x.total})`).join(' ');
        process.stderr.write(
          `  [repo-context] tier ${rc.requestedTier}→${rc.resolvedTier} `
          + `(~${rc.tokensEst} tok) TRUNCATED ${dropped || '(unitemised)'}\n`);
      }
    } catch { /* non-blocking */ }
  }

  // `gap` only: the primary's findings, bounded + projected + labelled untrusted.
  const gapProjection = isNonBlindScope(envelopeScope)
    ? serializePrimaryForGap(primaryResult)
    : null;

  // Envelope assembly + budget live in lib/final-review/envelope.mjs (KD-2):
  // pure, injectable code reader, so the byte-identity contract for `full` and
  // the truncation order for `thin`/`gap` are unit-testable without a CLI.
  const built = buildReviewEnvelope({
    scope: envelopeScope,
    projectContext, planContent, repoContextBlock, scopeBlock,
    transcript, debtBlock,
    gapBlock: gapProjection?.block ?? '',
    // Truncation step 3: re-render the gap block smaller rather than slicing
    // its string, so its field caps, severity ordering and omission marker
    // survive the trim.
    renderGap: gapProjection
      ? (budget) => serializePrimaryForGap(primaryResult, { maxChars: budget })
      : null,
    codePaths, renderCode,
  });
  let userPrompt = built.userPrompt;

  // Defence-in-depth secret scan over the ASSEMBLED envelope (KD-8). Per-file
  // provenance enforcement already happened upstream in readFilesAsContext,
  // where provenance still exists; this is the net under the PROSE blocks
  // (plan, transcript, project context, debt) that have no other coverage, and
  // it covers every provider rather than only the newest one.
  //
  // The gentle `secret-patterns` redactor, deliberately NOT `sanitizer.mjs` —
  // the blanket variant redacts any 20+ char token and would shred findings
  // prose and code snippets (AGENTS.md).
  const scanned = redactSecretsWithCount(userPrompt);
  userPrompt = scanned.text;
  // How much of the DIFF actually reached the model. Distinct from
  // `truncated`, which counts drops without knowing which of them mattered.
  const codeCoverage = summariseCodeCoverage(built.accounting.codeRender, changedFilesDeclared, { hunksFor: hunks.hunksFor, requested: codePaths, isDeleted: hunks.isDeleted });
  // Per --require subject: received or not (the audit wrote the list to the transcript; the key is absent when none was declared).
  const requiredReceived = summariseRequiredReceived(built.accounting.codeRender, transcript.required_subjects, { hunksFor: hunks.hunksFor, changedFiles: changedFilesDeclared });
  const envelopeAccounting = {
    ...built.accounting,
    codeCoverage,
    ...(requiredReceived.length > 0 ? { requiredSubjects: requiredReceived } : {}),
    hunkEvidence: { base: hunks.base, evidence: hunks.evidence, reason: hunks.reason },
    redactions: scanned.redacted,
    codeExcluded,
    infraScope,
    gapFindings: gapProjection
      ? { included: gapProjection.included, omitted: gapProjection.omitted }
      : null,
  };

  const descriptor = PROVIDERS[provider];
  if (!descriptor) throw new Error(`[final-review] unknown provider "${provider}"`);
  // modelOverride (shadow reviewer) wins over the provider's resolved model.
  const selectedModel = modelOverride || descriptor.resolveModel();
  const shadowTag = modelOverride ? ' [shadow]' : '';
  process.stderr.write(`\n── ${descriptor.label} Final Review${shadowTag} ──\n`);
  process.stderr.write(`  Model: ${selectedModel}\n`);
  process.stderr.write(`  Context: ~${(userPrompt.length / 4).toFixed(0)} tokens (estimated)\n`);
  process.stderr.write(`  Code coverage: ${codeCoverage.state.toUpperCase()} — ${codeCoverage.reason} [diff evidence: ${hunks.reason}]\n`);

  // Append classification rubric so new_findings populate the required envelope.
  const classificationBlock = buildClassificationRubric({
    sourceKind: 'REVIEWER',
    sourceName: selectedModel
  });
  let systemPrompt = getReviewPrompt() + classificationBlock;
  if (auditMode === 'plan') {
    systemPrompt += PLAN_MODE_BLOCK;
  }
  systemPrompt += roundBlock; // round >= 2 only: settled prior-round findings (round-gate.mjs)

  // REQUEST IDENTITY. Hash what actually determines the model's answer, so
  // "are these two arms different?" is a comparison, not an investigation.
  //
  // It took token-count archaeology across five result files plus a read of
  // runShadowReview to establish that the bake-off's `opus` and `solo-opus`
  // arms issue the SAME request — a shadow runs blind on the same transcript,
  // plan and context as the primary, and only the downstream BUCKETING differs.
  // An arm table cannot tell you that; two equal fingerprints can.
  //
  // Four inputs because those are what a provider's answer is a function of:
  // the model, both prompt halves, and the reasoning dial. Deliberately NOT
  // max_tokens (a ceiling, not a steer) and NOT the gateway routing extras
  // (which decide WHERE a request runs, not what it asks). Truncated to 16 hex:
  // this distinguishes a handful of arms, it is not a security boundary.
  const requestFingerprint = crypto.createHash('sha256')
    .update(`${selectedModel}\u0000${finalReviewConfig.reasoningEffort}\u0000${systemPrompt}\u0000${userPrompt}`)
    .digest('hex').slice(0, 16);

  // REQUEST IDENTITY, ambient-independent — `requestFingerprint`'s companion,
  // ADDITIVE exactly like `bucketsMatched` further down, and for the same
  // reason: the field above keeps its exact prior meaning, so no collected
  // snapshot is invalidated and this stays off a CONTRACT_EPOCH bump.
  //
  // WHY IT EXISTS. `requestFingerprint` hashes the bytes we sent, and on a
  // `full` envelope those bytes include `repoContextBlock` — a listing of the
  // WORKING TREE (`gitInventory` = tracked ∪ untracked-but-unignored, minus
  // deletions), re-read uncached on every call. Its header line carries the
  // file COUNT, so one file appearing anywhere in the repo moves the hash even
  // when it sorts far past the block's truncation cut. Measured 2026-08-20 on
  // this repo: two back-to-back calls with `tests/historical-replay.fixture.mjs`
  // (written by tests/test-guard-false-green.test.mjs) created between them
  // fingerprinted e9939e1e… vs bfd414f0…, and back to e9939e1e… once removed.
  //
  // That makes the hash a poor answer to the question its consumer asks.
  // `summary.mjs`'s reroll detection intersects fingerprint SETS, so ambient
  // drift can only ever LOSE a pair — and an empty `rerollPairs` reads as "no
  // rerolls", never "unknown". One such miss is already in the recorded log
  // (snapshot d49d421591de, `opus` vs `solo-opus` — the very pair
  // comparison/fingerprint.mjs's docstring says the machinery exists to catch).
  // `armRequestFingerprint` refuses this same class one module over: "a
  // fingerprint depending on mutable remote state is a WORSE failure than the
  // reroll D4 exists to catch". This is that failure with LOCAL mutable state.
  //
  // So: hash the caller-determined request, ambient block replaced by a fixed
  // token. Two arms whose identities match are sampling one distribution — an
  // incidental inventory delta is not a treatment variable.
  //
  // Elided PRE-redaction (`built.userPrompt`), where the block sits verbatim:
  // `repoContextBlock` is non-empty only when `!reduced`, and the `full` path
  // never truncates, so the substring is guaranteed present. Redaction is a
  // deterministic function of content and cannot make two identical requests
  // differ, so hashing before it costs no fidelity and saves a second pass over
  // a ~200KB string.
  //
  // `ri1:`-prefixed so it can never collide with a bare-hex `requestFingerprint`
  // when a consumer unions the two sets, and so a stored value states which
  // contract produced it.
  const identityPrompt = repoContextBlock
    ? built.userPrompt.replace(repoContextBlock, '<ambient:repo-context>')
    : built.userPrompt;
  // Never assume the elision landed. If a block existed and the substring was
  // not found, the identity would silently degrade to ambient-dependent — the
  // "check that checks nothing" failure. Recorded, never swallowed.
  const ambientElided = repoContextBlock ? identityPrompt !== built.userPrompt : true;
  const requestIdentity = `ri1:${crypto.createHash('sha256')
    .update(`${selectedModel}\u0000${finalReviewConfig.reasoningEffort}\u0000${systemPrompt}\u0000${identityPrompt}`)
    .digest('hex').slice(0, 16)}`;
  envelopeAccounting.ambientElided = ambientElided;
  envelopeAccounting.repoContextDigest = repoContextBlock
    ? crypto.createHash('sha256').update(repoContextBlock).digest('hex').slice(0, 16)
    : null;

  // `userPrompt` is the single egress envelope — assembled once above via
  // readFilesAsContext (sensitive-path filtered + secret-redacted). Every
  // transport adapter receives only this string; none re-reads files (C3).
  const call = await callReviewer(client, {
    transportKind: descriptor.transportKind(),
    model: selectedModel,
    systemPrompt,
    userPrompt,
    zodSchema: GeminiFinalReviewSchema,
    jsonSchema: GeminiFinalReviewJsonSchema,
    toolSchema: AnthropicReviewToolSchema,
    passName: `${provider}-review`,
    // Optional per-descriptor gateway body fields (`openrouter`, `xai`).
    requestExtras: descriptor.requestExtras?.(),
    // Only descriptors that opt in (`structuredOutput: true`) ask for the schema.
    // Azure Foundry shares the openai adapter and deliberately does NOT.
    openAiJsonSchema: descriptor.structuredOutput ? OpenAiFinalReviewJsonSchema : undefined,
    // `_activeReviewController` is owned HERE (the watchdog that reads it
    // stays in this file) — `callReviewer` (now in transport.mjs) no longer
    // writes it directly, per the plan's Symbol/Dependency Matrix.
    onController: (c) => { _activeReviewController = c; }, forceToolChoice,
  });
  // Stamped on the RESULT, not just returned, so it survives every downstream
  // path unchanged — the primary's `--out` JSON spreads `{...result}`, and the
  // shadow block copies it explicitly. A value only on the return object would
  // be lost at the first hop that rebuilds its own envelope, which is exactly
  // how the shadow's cache-token counts went missing.
  // A verdict issued over ZERO coverage of the changed code is not a pass, no
  // matter what the model said. Applied BEFORE the result is stamped and
  // returned, so every downstream consumer sees the gated verdict.
  const coverageGate = applyCoverageGate(call.result, codeCoverage);
  applyRequiredSubjectsGate(call.result, envelopeAccounting.requiredSubjects);
  if (coverageGate.downgraded) {
    process.stderr.write(
      `  [final-review] COVERAGE GATE: verdict ${coverageGate.from} → ${coverageGate.to} `
      + `— ${codeCoverage.reason}\n`);
  }
  call.result._requestFingerprint = requestFingerprint;
  // Stamped alongside, for the same survives-every-downstream-hop reason.
  call.result._requestIdentity = requestIdentity;
  call.result._envelope = envelopeAccounting;
  return { ...call, requestFingerprint, requestIdentity, envelope: envelopeAccounting };
}

// ── Output Formatting ──────────────────────────────────────────────────────────

function formatReviewResult(result, usage, latencyMs, provider) {
  const lines = [];
  const descriptor = PROVIDERS[provider];
  const selectedModel = descriptor ? descriptor.resolveModel() : provider;
  const gate = gateOf(provider, selectedModel);
  lines.push(`# Final gate — ${descriptor?.label ?? provider} (${provider} / ${selectedModel})`);
  lines.push(`- **Model**: ${selectedModel} | **Latency**: ${(latencyMs / 1000).toFixed(1)}s`);
  if (gate.independenceNote) lines.push(`- **Independence**: ${gate.independenceNote}`);
  lines.push(`- **Tokens**: ${usage.input_tokens} in / ${usage.output_tokens} out (${usage.thinking_tokens} thinking)`);
  lines.push('');

  // Verdict
  const VERDICT_ICONS = { APPROVE: '✅', CONCERNS: '⚠️', CONCERNS_REMAINING: '⚠️', REJECT: '❌' };
  const icon = VERDICT_ICONS[result.verdict] ?? '❌';
  lines.push(`## Verdict: ${icon} **${result.verdict}**`);
  lines.push(`**Gate**: ${result.gateDisposition ?? 'n/a'}${result.gateDispositionDetail?.reasons?.length ? ` — ${result.gateDispositionDetail.reasons.join('; ')}` : ''}`);
  lines.push(`**Coverage**: ${result._envelope?.codeCoverage ? `${formatCodeCoverageSegment(result._envelope.codeCoverage)} — ${result._envelope.codeCoverage.reason}` : 'not measured'}`, '');

  // Deliberation quality
  const dq = result.deliberation_quality;
  lines.push('## Deliberation Quality');
  lines.push(`- **Claude bias detected**: ${dq.claude_bias_detected ? 'YES' : 'No'}`);
  lines.push(`- **GPT false positives**: ${dq.gpt_false_positive_count}`);
  lines.push(`- **Deliberation fair**: ${dq.deliberation_was_fair ? 'Yes' : 'NO'}`);
  lines.push(`- **Summary**: ${dq.quality_summary}`);
  lines.push('');

  // Architectural coherence
  lines.push(`## Architectural Coherence: **${result.architectural_coherence}**`);
  lines.push('');

  // Wrongly dismissed
  if (result.wrongly_dismissed?.length > 0) {
    lines.push('## Wrongly Dismissed Findings');
    lines.push('');
    for (const wd of result.wrongly_dismissed) {
      lines.push(`### [${wd.original_finding_id}] → Should be ${wd.recommended_severity}`);
      lines.push(`- **Why**: ${wd.reason_claude_was_wrong}`);
      // A mechanically-refuted absence claim must be flagged where the operator
      // reads the finding. Without this the only signal was a stderr line the
      // report reader never sees, and the claim is re-argued in prose instead.
      if (isRefuted(wd)) {
        lines.push(`- **REFUTED (repo inventory)**: ${wd.verification?.verificationReason || 'the cited entity exists'} — this claim is mechanically false; do not re-argue it.`);
      }
      lines.push('');
    }
  }

  // New findings
  if (result.new_findings?.length > 0) {
    lines.push('## New Findings (missed by both models)');
    lines.push(formatFindings(result.new_findings));
  }

  // Over-engineering
  if (result.over_engineering_flags?.length > 0) {
    lines.push('## Over-Engineering Flags');
    lines.push('');
    for (const flag of result.over_engineering_flags) {
      lines.push(`- ${flag}`);
    }
    lines.push('');
  }

  // Overall reasoning
  lines.push('## Overall Assessment');
  lines.push('');
  lines.push(result.overall_reasoning);

  return lines.join('\n');
}

// ── Main ───────────────────────────────────────────────────────────────────────

// ── main() helpers — keep main() under cognitive-complexity 15 ────────────

/**
 * Minimal reachability request per transport — the smallest call that proves the
 * endpoint, the credential, the auth header AND the model/deployment name are
 * all correct together. Keyed by the same `transportKind()` the real review
 * dispatches on, so a ping can never exercise a different route than a review.
 * @type {Record<string, (client: object, model: string) => Promise<string>>}
 */
const PING_TRANSPORTS = {
  async gemini(client, model) {
    const r = await client.models.generateContent({ model, contents: 'Reply with exactly: ready', config: geminiRequestConfig() });
    return (r.text || '').trim();
  },
  async anthropic(client, model) {
    const r = await client.messages.create({
      model, max_tokens: 32, messages: [{ role: 'user', content: 'Reply with exactly: ready' }],
    });
    return (r.content?.[0]?.text || '').trim();
  },
  async openai(client, model) {
    // max_tokens, not max_completion_tokens — must match REVIEW_TRANSPORTS.openai's
    // real request body, or the ping validates a shape the review never sends and
    // can pass while the real call 400s on a gateway strict about the param name.
    const r = await client.chat.completions.create({
      model, max_tokens: 32, messages: [{ role: 'user', content: 'Reply with exactly: ready' }],
    });
    return (r.choices?.[0]?.message?.content || '').trim();
  },
};

/**
 * `ping` — prove the CONFIGURED final reviewer is reachable.
 *
 * It used to ignore `--provider` entirely and branch on
 * `GEMINI_API_KEY`/`ANTHROPIC_API_KEY`, which made it useless in exactly the
 * situation it exists for: on an Azure-only machine neither variable is set, so
 * the one diagnostic an operator reaches for when the reviewer is failing
 * answered "Error: set GEMINI_API_KEY or ANTHROPIC_API_KEY" — advice that is
 * wrong for that install and says nothing about the route actually in use.
 *
 * Now it walks the same path a review does: `--provider` (or the persisted
 * `FINAL_REVIEW_PROVIDER`, or auto-detect) → `selectProvider` → the descriptor's
 * own `assertReady` → its own `buildClient` → its own transport.
 */
async function runPing(args = []) {
  const providerIdx = args.indexOf('--provider');
  const providerOverride = providerIdx !== -1 && args[providerIdx + 1] ? args[providerIdx + 1] : null;
  const provider = selectProviderOrExit(providerOverride || resolveProviderSetting());
  const descriptor = PROVIDERS[provider];
  const model = descriptor.resolveModel();
  const kind = descriptor.transportKind();
  const ping = PING_TRANSPORTS[kind];
  if (!ping) {
    console.error(`Error: provider "${provider}" has no ping transport for kind "${kind}".`);
    process.exit(1);
  }
  // Report the route BEFORE the call, so a hang or a 401 is still attributable.
  console.log(`ping ${descriptor.label} · provider=${provider} · transport=${kind} · model=${model}${describeAzureRoute(provider)}`);
  try {
    const client = await descriptor.buildClient();
    const text = await ping(client, model);
    console.log(`✓ ${model}: ${text}`);
    process.exit(0);
  } catch (err) {
    console.error(`✗ ${model}: ${describeTransportFailure(err, provider)}`);
    process.exit(1);
  }
}

function isJsonTruncationError(err) {
  return err.truncated === true || err.message?.includes('Unterminated string')
    || err.message?.includes('JSON')
    || err.message?.includes('parse');
}

export async function runReviewWithRetry(provider, client, planContent, transcriptContent, projectContext, auditMode, modelOverride = null, options = {}) {
  const MAX_ATTEMPTS = 2;
  let txContent = transcriptContent;
  let billed = null, attemptOptions = options; // billed: usage of failed-but-answered attempts, each billed so each is summed in
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const r = await runFinalReview(provider, client, planContent, txContent, projectContext, auditMode, modelOverride, attemptOptions);
      return { ...r, usage: billed ? sumUsage(billed, r.usage) : r.usage, transcriptContent: txContent };
    } catch (err) {
      billed = sumUsage(billed, err.usage ?? null);
      if (billed) err.usage = billed;
      const forced = attempt < MAX_ATTEMPTS && forcedToolOptions(err, options, attempt); // AIO-3: prose answer, retry with the tool call forced
      if (forced) { attemptOptions = forced; continue; } if (!isJsonTruncationError(err) || attempt >= MAX_ATTEMPTS) throw err;
      process.stderr.write(`  [final-review] JSON truncation on attempt ${attempt} — retrying with conciseness instruction...\n`);
      txContent = JSON.stringify({
        ...JSON.parse(txContent),
        _retryHint: 'IMPORTANT: Your previous response was truncated. Be MORE CONCISE in all string fields. Keep quality_summary under 500 chars and overall_reasoning under 1500 chars.',
      });
    }
  }
  throw new Error('unreachable');
}

/**
 * `--role adjudicator-only` (Phase 12) — a NEW sibling function that wraps
 * `runReviewWithRetry`/`runFinalReview` from OUTSIDE, mirroring the
 * already-shipped `runShadowReview`/`runShadowAndPersist` pattern above
 * (lines ~913-1041): it injects a role-specific system-prompt addendum via
 * the `lib/final-review/prompts.mjs`-owned `_roleAddendum` toggle
 * `getReviewPrompt()` reads (set through the exported `setRoleAddendum`,
 * since the state itself lives in that module now), without modifying
 * `runFinalReview`'s own body at all. Used by the tiered-recall audit
 * pipeline's Stage 2 adjudicator (`scripts/lib/audit/final-adjudication.mjs`)
 * to re-verify one candidate/clean-region file per subprocess call.
 * @returns {Promise<{result: object, usage: object, latencyMs: number, transcriptContent: string}>}
 */
export async function runAdjudicatorOnlyReview(provider, client, planContent, transcriptContent, projectContext, auditMode, modelOverride = null, options = {}) {
  setRoleAddendum(ADJUDICATOR_ONLY_ADDENDUM);
  try {
    return await runReviewWithRetry(provider, client, planContent, transcriptContent, projectContext, auditMode, modelOverride, options);
  } finally {
    setRoleAddendum(null);
  }
}

const gateOf = (provider, model) => describeFinalGate({ provider, model, authorModel: process.env.AUDIT_AUTHOR_TIER_HINT || null });
/** The summary-line segment naming the gate by role — ONE spelling for the live and fixture paths. */
const gateSegment = (gate) => ` | ${gate.label}${gate.independenceNote ? ` — ${gate.independenceNote}` : ''}`;

function emitReviewOutput(result, usage, latencyMs, provider, jsonMode, outFile, gateSummary, noClobber = false) {
  if (jsonMode || outFile) {
    const model = reviewerModelOf(provider);
    const data = { ...result, _model: model, _provider: provider, _usage: { ...usage, costUsd: finalReviewCostUsd(usage, model) } };
    data._gate = gateOf(provider, data._model);
    if (outFile) {
      const newCount = result.new_findings?.length ?? 0;
      const dismissedCount = result.wrongly_dismissed?.length ?? 0;
      const codeSeg = formatCodeCoverageSegment(result._envelope?.codeCoverage);
      const summaryLine = `Verdict: ${result.verdict} | ${gateSummary} | New: ${newCount} | Wrongly dismissed: ${dismissedCount} | ${(latencyMs / 1000).toFixed(0)}s${codeSeg ? ` | ${codeSeg}` : ''}${gateSegment(data._gate)}`;
      writeOutput(data, outFile, summaryLine, { noClobber });
    } else {
      console.log(JSON.stringify(data, null, 2));
    }
    return;
  }
  console.log(formatReviewResult(result, usage, latencyMs, provider));
}

/**
 * Test-only, deterministic fixture path for `--provider fixture` (plan
 * Phase 12, audit-plan fix M1 round 3) — rejected outside `NODE_ENV=test`
 * (mirrors how `--role`'s own closed value set is validated). Skips ALL
 * real provider client construction and network calls; writes a canned,
 * schema-valid `GeminiFinalReviewSchema` result straight to `--out`. Reads
 * `transcript.rounds[0].findings[0].id` + the test-only
 * `transcript._fixtureVerdict` field so a caller (the subprocess-adapter
 * test) can deterministically drive either verdict-mapping branch without
 * a live model call — this is the SAME kind of test-gated determinism this
 * repo already uses for provider stubbing elsewhere, just crossing a
 * subprocess boundary instead of a function-call boundary.
 */
function runFixtureReview({ transcriptFile, outFile, jsonMode, round = null, prior = null, noClobber = false }) {
  let transcript = {};
  try {
    transcript = JSON.parse(readFileOrDie(transcriptFile));
  } catch { /* malformed/non-JSON transcript — fixture still returns a canned result */ }

  const findingId = transcript?.rounds?.[0]?.findings?.[0]?.id ?? null;
  const wantReversed = transcript?._fixtureVerdict === 'reversed' && !!findingId;
  const wantMissed = transcript?._fixtureVerdict === 'missed_candidate';
  const targetFile = Array.isArray(transcript?.changed_files) ? transcript.changed_files[0] : 'fixture.js';

  const result = GeminiFinalReviewSchema.parse({
    verdict: 'CONCERNS',
    deliberation_quality: {
      claude_bias_detected: false, gpt_false_positive_count: 0,
      deliberation_was_fair: true, quality_summary: 'fixture canned result — no live model call made.',
    },
    new_findings: wantMissed ? [{
      id: 'F1', severity: 'MEDIUM', category: 'Fixture', section: targetFile || 'fixture.js',
      detail: 'fixture canned missed-candidate finding', risk: 'fixture risk',
      recommendation: 'fixture recommendation', is_quick_fix: false, is_mechanical: false, is_reopened: false,
      importance: 'important', pre_existing: false, newly_reachable: false,
      release_blocking: false, blocking_basis: 'none', principle: 'fixture', classification: { sonarType: 'CODE_SMELL', effort: 'EASY', sourceKind: 'REVIEWER', sourceName: 'fixture' },
    }] : [],
    wrongly_dismissed: wantReversed ? [{
      original_finding_id: findingId, reason_claude_was_wrong: 'fixture canned reversal', recommended_severity: 'MEDIUM',
    }] : [],
    over_engineering_flags: [],
    architectural_coherence: 'Adequate',
    overall_reasoning: 'fixture canned result — no live model call made (NODE_ENV=test, --provider fixture).',
  });
  applyPriorRoundSuppression(result, priorFindingsOf(prior));
  addSemanticIds(result, 'gemini');
  const gateSummary = stampGateDisposition(result, round);
  const data = { ...result, _model: 'fixture', _provider: 'fixture', _usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0 } };
  data._gate = gateOf('fixture', 'fixture');
  const summaryLine = `Verdict: ${result.verdict} | ${gateSummary} | New: ${result.new_findings.length} | Wrongly dismissed: ${result.wrongly_dismissed.length} | fixture (no live call)${gateSegment(data._gate)}`;
  if (outFile) {
    writeOutput(data, outFile, summaryLine, { noClobber });
  } else if (jsonMode) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(formatReviewResult(result, { input_tokens: 0, output_tokens: 0, thinking_tokens: 0 }, 0, 'fixture'));
  }
  return finishAndExit(0);
}

/**
 * The provider the CLI will use, or a printed refusal and exit 1. Readiness
 * THROWS in the provider catalog (ProviderNotReadyError) — deciding what a
 * failure does to the process is this CLI's job, not the catalog's.
 */
function selectProviderOrExit(choice) {
  try {
    return selectProvider(choice);
  } catch (err) {
    if (!err.providerNotReady) throw err;
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

async function main() {
  assertRepoRoot(import.meta.url);
  if (!declareAuditProcessOrExit()) return;   // AUDIT_ROUTE: the final review is an audit-family process (lib/audit-route.mjs)
  await refreshProviderModels();

  const args = process.argv.slice(2);
  const mode = args[0];
  if (mode === 'ping') return runPing(args);
  if (mode === 'set-provider') return runSetProvider(args[1]);

  // A typo'd flag must refuse, not run: `--rond 3` silently dropped is an UNCAPPED review.
  try { assertKnownFlags(args, REVIEW_FLAGS, { cli: 'gemini-review', from: 1 }); } catch (err) { console.error(`Error: ${err.message}`); process.exit(2); }
  let parsedArgs; try { parsedArgs = parseReviewArgs(args); } catch (err) { console.error(`Error: ${err.message}`); process.exit(2); }
  const { planFile, transcriptFile, jsonMode, outFile, providerOverride, auditMode, runId: cliRunId, role, envelopeScopeCli, campaignDigest, round: roundArg, priorPath, allowInfraScope, batch, noClobber } = parsedArgs;
  // The 2-round cap is CODE: --round 3+ is refused before any provider is built.
  const roundCheck = validateRoundArgs({ round: roundArg, priorPath });
  const priorCheck = roundCheck.ok && priorPath ? parsePriorResult(readFileOrDie(priorPath)) : { ok: true, prior: null };
  if (!roundCheck.ok || !priorCheck.ok) {
    console.error(`Error: ${roundCheck.error ?? priorCheck.error}`);
    process.exit(1);
  }
  const { round } = roundCheck;
  const clobber = refuseExistingOut(outFile, noClobber);   // before any provider spend; the exclusive write still decides a race
  if (clobber) { console.error(`Error: ${clobber}`); process.exit(1); }
  const { prior } = priorCheck;
  if (mode !== 'review' || !planFile || !transcriptFile) {
    console.error('Usage: node scripts/gemini-review.mjs review <plan-file> <transcript-file> [--json] [--out <file>] [--provider gemini|azure-claude|anthropic|openai-compatible|openrouter] [--mode plan|code] [--role adjudicator-only] [--run-id <audit_runs.id>] [--envelope-scope full|thin|gap] [--campaign-digest <hex>] [--round 1|2] [--prior <round-1 result.json>] [--batch] [--no-clobber]');
    console.error('       node scripts/gemini-review.mjs set-provider <gemini|azure-claude|anthropic|openai-compatible|openrouter|default>');
    console.error('       node scripts/gemini-review.mjs ping');
    process.exit(1);
  }
  if (auditMode !== 'plan' && auditMode !== 'code') {
    console.error(`Error: --mode must be "plan" or "code", got "${auditMode}"`);
    process.exit(1);
  }
  if (role !== null && role !== 'adjudicator-only') {
    console.error(`Error: --role must be "adjudicator-only", got "${role}"`);
    process.exit(1);
  }
  // Campaign-safety refusal BEFORE any provider work — even the fixture path. It
  // used to fire inside runShadowAndPersist, after the primary was billed.
  try { resolveShadowEnvelopeScope({ envelopeScopeCli, campaignDigest }); } catch (err) { console.error(`Error: ${err.message}`); process.exit(1); }
  // Test-only deterministic fixture path (Phase 12) — accepted ONLY under
  // NODE_ENV=test, skips all real provider construction / network calls.
  if (providerOverride === 'fixture') {
    if (process.env.NODE_ENV !== 'test') {
      console.error('Error: --provider fixture is test-only (requires NODE_ENV=test).');
      process.exit(1);
    }
    return runFixtureReview({ transcriptFile, outFile, jsonMode, round, prior, noClobber });
  }
  // Arm the hard-deadline watchdog for the whole review (incl. cloud persistence)
  // so a detached background run can never hang — the harness gives it no reaper.
  armReviewWatchdog();
  // CLI --provider wins; else the persistent FINAL_REVIEW_PROVIDER setting; else auto-detect.
  const provider = selectProviderOrExit(providerOverride || resolveProviderSetting());
  process.stderr.write(routeLineFor('final review', [finalReviewProvider(provider)])); // route + key FILE, never a value
  const planContent = readFileOrDie(planFile);
  const transcriptContent = readFileOrDie(transcriptFile);
  const reviewedEvidence = readGateEvidenceSnapshot(process.cwd()); // what this review is OF; the marker refuses evidence that moved meanwhile
  // Shadow any earlier approval from the moment this review starts: if this one never records (crash, or the marker lock goes to
  // another review), the earlier APPROVE must not keep standing beside a verdict that was never written (fleet proposal 0ace).
  const pendingReview = auditMode === 'code' ? registerPendingReview({ repoRoot: process.cwd() }) : undefined;
  if (pendingReview && !pendingReview.ok) {
    process.stderr.write(`  [final-review-marker] FATAL: could not register this review as pending (${pendingReview.code}) — an earlier approval would stay readable while it runs; no review was started\n`);
    await finishAndExit(1);
  }
  // Bound to THIS transcript (run-id-recovery.mjs) — so it is read first.
  const runId = resolveReviewRunId({ cliRunId, auditMode, cloudEnabled: await isCloudEnabled(), transcriptContent, repoRoot: process.cwd() });
  await initAuditBrief();
  const projectContext = readProjectContext();
  const client = await buildClient(provider);

  try {
    // `--role adjudicator-only` routes through the sibling wrapper that
    // injects the role-specific system-prompt addendum; default (no --role)
    // is runReviewWithRetry, plus the settled-items block only on --round 2.
    const roundOpts = { ...(prior ? { roundBlock: buildPriorRoundBlock(prior, round) } : {}), allowInfraScope };
    // One review of one transcript; `--batch` calls it once per batch, with that batch's narrowed transcript.
    const reviewOne = async (transcriptContent) => {
      const r = role === 'adjudicator-only'
        ? await runAdjudicatorOnlyReview(provider, client, planContent, transcriptContent, projectContext, auditMode, null, roundOpts)
        : await runReviewWithRetry(provider, client, planContent, transcriptContent, projectContext, auditMode, null, roundOpts);
      const { result, transcriptContent: usedTranscript } = r;
      await applyDebtSuppression(result, usedTranscript);
      await applyScopeFilter(result, usedTranscript);
      applyPriorRoundSuppression(result, priorFindingsOf(prior));
      applyExistenceGate(result);
      addSemanticIds(result, provider);
      return r;
    };
    // --batch: a diff too big for one envelope → disjoint batches, one verdict (final-review/batching.mjs). null → one review.
    const reviewedTree = reviewedTreeFromTranscript(transcriptContent);   // the tree the review input names, not the one on disk
    const batchPlan = batch ? planTranscriptBatches(transcriptContent) : null;
    const { result, usage, latencyMs, transcriptContent: usedTranscript = transcriptContent } = batchPlan
      ? await reviewBatches(batchPlan, reviewOne, { provider, stamp: (res) => stampGateDisposition(res, round) })
      : await reviewOne(transcriptContent);
    const gateSummary = stampGateDisposition(result, round);  if (reviewedTree) result._reviewedTree = reviewedTree;   // the marker refuses evidence naming another tree
    if (!batchPlan) attachRerunHint(result, { args });   // a PARTIAL unbatched review carries its own --batch rerun (stderr + result._rerun)
    // Primary reviewer's resolved concrete model id (for source_model attribution)
    // — the descriptor's own, so every provider is named, not just three.
    const primaryModel = reviewerModelOf(provider);
    await recordFinalReviewCall({ runId, model: primaryModel, provider, usage, latencyMs, auditedTree: reviewedTree });   // metadata only; never throws
    // Shadow reviewer + cloud persistence — runs BEFORE emit so the --out
    // artifact carries the _shadow block (R1 M1). Observation-only for an
    // ACTUAL PROVIDER CALL failure — that half still never throws out (its own
    // try/catch keeps the primary review unaffected). NOT observation-only for
    // a config-level campaign-safety refusal — and that now fires in the
    // preflight above, before any client exists, so it cannot reach here.
    // Phase 4: resolved UNCONDITIONALLY (independent of FINAL_REVIEW_SHADOW,
    // round-6 audit H4) — a non-null result overrides the ordinary shadow
    // resolution for this invocation only when a Tier A/B eval is active.
    const modelEvalOverride = await resolveModelEvalShadowOverride();
    // `runReviewWithRetry` is this file's own function — shadow.mjs cannot
    // import it without a permanent cross-file cycle (see shadow.mjs's
    // fileoverview), so it is threaded through as an explicit dependency.
    await runShadowAndPersist(result, primaryModel, runId, { planContent, transcriptContent: usedTranscript, projectContext, auditMode }, { modelEvalOverride, envelopeScopeCli, campaignDigest, runReviewWithRetry, reviewRound: round });
    emitReviewOutput(result, usage, latencyMs, provider, jsonMode, outFile, gateSummary, noClobber);
    recordGeminiOutcomes(result, primaryModel);
    await finishAndExit(recordFinalReviewMarker({ auditMode, result, repoRoot: process.cwd(), reviewedEvidence, pending: pendingReview }) ? 1 : 0); // never rely on natural drain; a marker that cannot be made safe is fatal
  } catch (err) {
    // Route-enriched for the Azure provider (a bare 401/404 there names neither
    // the endpoint nor the credential variable); byte-identical `err.message`
    // for every other provider. This path already avoids the worse failure —
    // it never emits a review verdict — so what was missing was attribution,
    // not a new artifact contract.
    console.error(`Error: ${describeTransportFailure(err, provider)}`);
    await finishAndExit(1);
  }
}

// Test-only exports for the shadow A/B internals (mirrors the project's
// _internals pattern, e.g. anthropic-client.mjs). Underscore signals private.
export const _internals = {
  resolveShadow,
  shadowErrorBlock,
  diffFindingBuckets,
  dedupByHash,
  shadowModelMatchesFamily,
  SHADOW_PROVIDER_SPECS,
  resolveModelEvalShadowOverride,
  mapRouteToShadowProvider,
  buildShadowClient,
  GEMINI_THINKING_BUDGET_BY_EFFORT,
  runShadowAndPersist,
  buildFinalReviewPersistPayload,
  callReviewer,
  REVIEW_TRANSPORTS,
  PING_TRANSPORTS,
  PROVIDERS,
  resolveCompatCreds,
  resolveOpenRouterCreds,
  AnthropicReviewToolSchema,
  streamAnthropicMessage,
};

// Auto-run only when invoked directly (node scripts/gemini-review.mjs ...),
// not when imported by a test — lets tests exercise selectProvider() in-process.
if (isInvokedAsScript(import.meta.url)) {
  main();
}
