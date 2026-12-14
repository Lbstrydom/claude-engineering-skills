#!/usr/bin/env node
/**
 * @fileoverview Thin CLI for the auditor-role path of the model swap-in
 * evaluation harness. Screening tier (oracle mode, Tier C, always
 * available, deterministic) grades a candidate's structured
 * defect-localization extraction against a seeded stratified subset of
 * `known-defects.json`. Promotion tier (comparative mode) drives the full
 * production 5-pass generation for candidate + baseline
 * (`arm-generation.mjs::runAuditGenerationArm`) over a larger KD subset,
 * then grades Tier A/B via `blind-judge.mjs` (when `--judge` is supplied
 * and lineage independence holds) or Tier C via the same structured-
 * extraction path screening uses.
 *
 * Plan: docs/plans/model-swap-eval-harness.md — File-Level Plan Phase 3.
 *
 * @module scripts/model-eval-auditor
 */

import './lib/help-guard-run.mjs'; import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from './lib/child-process.mjs';
import { fileURLToPath } from 'node:url';

import { refreshModelCatalog } from './lib/model-resolver.mjs';
import { mulberry32 } from './lib/rng.mjs';
import {
  resolveCandidateRoute, resolveEvaluationTier, buildComparisonEvidenceFromRoutes,
  _internals as routeCatalogInternals,
} from './lib/model-eval/route-catalog.mjs';
import { extractStructured } from './lib/model-eval/structured-extractor.mjs';
import { scoreDefectLocalization } from './lib/model-eval/deterministic-scorer.mjs';
import { computeVerdict } from './lib/model-eval/verdict.mjs';
import { loadCorpusCase, CorpusCaseUnavailable, CORPUS_LOADER_VERSION } from './lib/model-eval/known-defect-corpus.mjs';
import { selectPool, selectionStamp, validateCorpus, SUITES, SUBSETS } from './lib/model-eval/corpus-selection.mjs';
import { EgressGateError } from './lib/model-eval/egress-path-scan.mjs';
import { runAuditGenerationArm } from './lib/model-eval/arm-generation.mjs';
import { runBlindJudgeProtocol } from './lib/model-eval/blind-judge.mjs';
import { AUDITOR_SCOPE_VALUES, EFFORT_LEVELS, TIER_C_MAX_OUTPUT_TOKENS, deriveControlsApplied } from './lib/comparison/controls.mjs';
import { isCanonicalizableNumber } from './lib/comparison/lock.mjs';
import { PASS_PROMPTS } from './lib/prompt-seeds.mjs';
import { buildAuditorPrompt, AuditorExtractionSchema } from './lib/model-eval/structured-extractor.mjs';
import { z } from 'zod';
import { assembleCostRows, buildUsageEvent } from './lib/model-eval/cost.mjs';
import { CANONICAL_ARMS, buildCandidateArm } from './lib/audit-arms.mjs';
import { parseThresholdConfig } from './lib/model-eval/config/schema.mjs';
import { createEvalRun, updateEvalRunTerminal, EvalRunAlreadyActiveError } from './lib/store/model-eval.mjs';
import { resolveRepoIdentity } from './lib/repo-identity.mjs';
import { writeOutput } from './lib/file-io.mjs';
import { argOption } from './lib/cli-io.mjs';
import { RunPreflightError, parseJsonArg, BUDGET_STOPPED_EXIT_CODE } from './lib/model-eval/cli-shared.mjs';
import { createArmBudgetMeter } from './lib/comparison/spend.mjs';
// D7a layering fix — runManifestDriver moved to a lib module (was defined
// here); this entry point is now a thin shim calling it, same shape D2's
// bakeoff-collect.mjs/campaign.mjs reduction already establishes elsewhere in
// this plan. DEFAULT_CORPUS_PATH moved WITH it (executors.mjs's own
// auditorPrepareContext needs it too — one definition, not two).
import { runManifestDriver } from './lib/model-eval/manifest-driver.mjs';
import { DEFAULT_CORPUS_PATH } from './lib/model-eval/executors.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { assertDistinctRoutes, detectUndistinguishable, persistRawOutputs } from './lib/model-eval/instrument-guards.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_THRESHOLDS_PATH = path.join(__dirname, 'lib', 'model-eval', 'config', 'auditor-thresholds.json');
const BASELINE_ARM = CANONICAL_ARMS.find((a) => a.id === 'A'); // production GPT audit — the real baseline

// ── Live prompt/schema identity hashes (auditor-controls-execution-wiring.md
// §2 Bucket 2) ───────────────────────────────────────────────────────────
// Canonical sentinel input — never real diff content. The point is to hash
// the STATIC template structure buildAuditorPrompt produces, not
// interpolated data, so the hash is stable across KD cases and only changes
// when the template ITSELF changes.
const CANONICAL_PROMPT_INPUT = { evidenceHunk: '<CANON>', filePaths: ['<CANON>'] };

function sha256Hex8(input) {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 8);
}

/** Computed fresh (never cached) so a live code edit is reflected immediately
 * — this is the whole point of comparing against a DECLARED, potentially
 * stale, manifest value. */
function tierCPromptHash() {
  return sha256Hex8(JSON.stringify(buildAuditorPrompt(CANONICAL_PROMPT_INPUT)));
}

function tierCSchemaHash() {
  return sha256Hex8(JSON.stringify(z.toJSONSchema(AuditorExtractionSchema)));
}

/**
 * `--passes` parser — auditor-controls-execution-wiring.md §2.5. Validates
 * against `PASS_PROMPTS`'s own keys (the actual registered generation-pass
 * vocabulary — NOT `config.mjs`'s `PASS_NAMES`, which includes a review step
 * and omits real generation passes; see the plan's Gemini-gate round-1 G4
 * rebuttal), rejects empty/duplicate entries. Returns `undefined` for an
 * absent/empty raw string (the "omitted" state Bucket 3 depends on), never
 * an empty array.
 * @param {string|undefined} raw
 * @returns {string[]|undefined}
 */
function parsePasses(raw) {
  if (!raw) return undefined;
  const entries = raw.split(',').map((s) => s.trim());
  if (entries.some((e) => e === '')) {
    throw new RunPreflightError('invalid_passes', `--passes: empty entry in "${raw}" — comma-separated pass names must not contain blanks`);
  }
  const seen = new Set();
  for (const e of entries) {
    if (seen.has(e)) throw new RunPreflightError('invalid_passes', `--passes: duplicate entry "${e}" in "${raw}"`);
    seen.add(e);
    if (!Object.hasOwn(PASS_PROMPTS, e)) {
      throw new RunPreflightError('invalid_passes', `--passes: "${e}" is not a registered pass (known: ${Object.keys(PASS_PROMPTS).join(', ')})`);
    }
  }
  return entries;
}

// ── Deterministic stratified KD selection ──────────────────────────────────
// Round-2 audit M2: the same corpusVersion+role+tier always yields the same
// subset. mulberry32 now lives in scripts/lib/rng.mjs (shared-lib,
// arch-drift-duplication-cleanup plan) — this file already imports heavily
// from scripts/lib/* (model-resolver, model-eval/*, audit-arms), so the
// original "no runtime dependency" rationale for a local copy didn't
// actually hold; deduplicated instead of pragma'd.
function seedFromString(s) {
  return crypto.createHash('sha256').update(s).digest().readUInt32BE(0);
}

/**
 * Stratifies `defects` by severity, then round-robins across severity
 * groups (each group internally seed-shuffled) until `n` are picked —
 * spreads the sample across severities rather than exhausting the largest
 * group first. Exported for direct testing.
 * @param {Array<object>} defects
 * @param {{seed: number, n: number}} args
 */
export function stratifiedSelectKDs(defects, { seed, n }) {
  const rng = mulberry32(seed);
  const bySeverity = new Map();
  for (const d of defects) {
    const key = d.severity || 'UNKNOWN';
    if (!bySeverity.has(key)) bySeverity.set(key, []);
    bySeverity.get(key).push(d);
  }
  // Deterministic group order (sorted keys), each group seed-shuffled.
  const groups = [...bySeverity.keys()].sort().map((k) => {
    const arr = [...bySeverity.get(k)];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  });
  const selected = [];
  let round = 0;
  while (selected.length < n && groups.some((g) => g.length > round)) {
    for (const g of groups) {
      if (selected.length >= n) break;
      if (g[round]) selected.push(g[round]);
    }
    round++;
  }
  return selected;
}

// ── Tier-C scoring (shared by screen-tier's single-arm oracle path AND
// promotion-tier's dual-arm comparative path — the mechanism is identical,
// only the caller decides how many times to run it). ────────────────────

/**
 * One Tier-C arm: extract per KD case, score deterministically.
 *
 * Returns the raw per-case extraction (`perCase`) and one usage event per
 * extraction call alongside the metrics. Both used to be dropped here, which
 * made the runbook's "read the raw per-case extraction output before
 * believing any low recall" impossible from a harness run, and left
 * screen-tier `cost` permanently null (2026-10-01, experiment 7). They reach
 * the `--out` JSON, never the store row's `evidence` — per-case model text is
 * not something the persisted bundle has ever carried.
 * `_extractStructured` is a test seam (same convention as arm-generation's
 * `_runMultiPassCodeAudit`); production never passes it.
 *
 * `meter` (D6): checked after every case, the auditor's billable unit. On a
 * stop the loop ends BEFORE the next case is sent, the partial `perCase`/
 * `usageEvents` are kept (they were paid for), and `metrics` is `null`: a
 * score over however many cases happened to fit is the partial-denominator
 * result the comparison plan exists to prevent.
 * @param {{route: object, cases: Array<object>, role?: string, dials?: object, runId: string, armLabel: string,
 *   meter?: ReturnType<typeof createArmBudgetMeter>|null, _extractStructured?: Function}} args
 */
async function scoreArmTierC({ route, cases, role = 'auditor', dials, runId, armLabel, meter = null, _extractStructured = extractStructured }) {
  const candidateOutputs = [];
  const expectedRubrics = [];
  const perCase = [];
  const usageEvents = [];
  const candidateRef = route.deploymentId ?? route.resolvedModel;
  // honoredDials captured from the FIRST call only (Gemini-gate round-1 G2
  // fix) — dials are constant per arm (every KD case in this loop shares the
  // same `controls`), so the first call's honoredDials is representative of
  // the whole arm; there is no path from this loop's later iterations back
  // out to the caller that needs a second capture.
  let honoredDials;
  for (const { visibleInput, hiddenGroundTruth } of cases) {
    const { data, usage, requiredRetry, honoredDials: hd } = await _extractStructured({
      role, route, rawContext: { evidenceHunk: visibleInput.diff, filePaths: visibleInput.files }, dials,
    });
    if (honoredDials === undefined) honoredDials = hd;
    const output = { file: data.defectLocation.file, description: data.defectLocation.description };
    candidateOutputs.push(output);
    expectedRubrics.push({ files: hiddenGroundTruth.files, expectedFindingRubric: hiddenGroundTruth.expectedFindingRubric });
    // buildUsageEvent tags an absent/one-sided usage object `usageStatus:
    // 'missing'` with `costUsd: null` — never a fabricated $0.
    const usageEvent = buildUsageEvent({
      runId, role, phase: 'extraction', armId: armLabel, candidateRef,
      resolvedModel: route.resolvedModel, pricingModel: route.pricingModel, deploymentId: route.deploymentId ?? null,
      provider: route.provider, usage, capturedAt: new Date().toISOString(),
    });
    usageEvents.push(usageEvent);
    perCase.push({
      kdId: hiddenGroundTruth.kdId, ...output, requiredRetry: requiredRetry === true,
      expectedFiles: hiddenGroundTruth.files,
      usage: { usageStatus: usageEvent.usageStatus, inputTokens: usageEvent.inputTokens, outputTokens: usageEvent.outputTokens, costUsd: usageEvent.costUsd },
    });
    if (meter) {
      meter.record(usageEvent.costUsd);
      const stop = meter.check();
      if (stop.stop) {
        return {
          metrics: null, raw: null, honoredDials, perCase, usageEvents,
          budgetStop: { reason: stop.reason, casesCompleted: perCase.length, casesPlanned: cases.length },
        };
      }
    }
  }
  const scored = scoreDefectLocalization(candidateOutputs, expectedRubrics);
  return { metrics: { recall: scored.recall, falsePositiveRate: scored.falsePositiveRate, f1: scored.f1 }, raw: scored, honoredDials, perCase, usageEvents, budgetStop: null };
}

/**
 * The result for a run the budget stopped (D6), shared by both tiers so a
 * stopped run looks the same wherever it stopped. No verdict, no metrics: it
 * scored nothing. `cost` is what the run actually spent, which is exactly what
 * the next attempt's budget check must subtract.
 */
function budgetStoppedResult({ budgetStop, usageEvents, perCaseOutputs, honoredDials, evidence, meter }) {
  return {
    verdict: null, nextAction: null, metrics: null, honoredDials,
    budgetStop: { ...budgetStop, spentUsd: meter.costEvidence === 'known' ? meter.spentUsd : null },
    evidence: { ...evidence, budgetStop },
    cost: costFromEvents(usageEvents),
    perCaseOutputs,
  };
}

/**
 * `{totalUsd, byRow}` — the SAME cost shape promotion tier already persists.
 * `totalUsd` is null when any row is unpriced or missing usage: a partial sum
 * would read as the whole spend.
 * @param {Array<object>} usageEvents
 */
function costFromEvents(usageEvents) {
  if (usageEvents.length === 0) return null;
  const byRow = assembleCostRows(usageEvents);
  const totalUsd = byRow.every((r) => r.totalUsd != null) ? byRow.reduce((acc, r) => acc + r.totalUsd, 0) : null;
  return { totalUsd, byRow };
}

// ── Screening tier (oracle mode, Tier C) ────────────────────────────────

async function runScreenTier({ runId, candidateRoute, cases, corpusVersion, selectedKdIds, thresholds, dials, meter, stamp = {} }) {
  const { metrics, honoredDials, perCase, usageEvents, budgetStop } = await scoreArmTierC({ route: candidateRoute, cases, dials, runId, armLabel: 'CAND', meter });
  const routeEvidence = routeCatalogInternals.toRouteEvidence(candidateRoute);
  if (budgetStop) {
    return budgetStoppedResult({
      budgetStop, usageEvents, honoredDials, meter, perCaseOutputs: { candidate: perCase },
      evidence: { mode: 'oracle', selectedKdIds, corpusVersion, corpusLoaderVersion: CORPUS_LOADER_VERSION, ...stamp, routeEvidence },
    });
  }
  const { verdict, nextAction, reasons } = computeVerdict({
    mode: 'oracle', role: 'auditor', tier: 'screen', routeEvidence,
    candidateMetrics: metrics, sampleSize: cases.length, minSampleSize: thresholds.screen.minSampleSize,
    corpusVersion, thresholds: thresholds.screen.thresholds,
  });
  return {
    verdict, nextAction, metrics, honoredDials,
    evidence: { mode: 'oracle', selectedKdIds, corpusVersion, corpusLoaderVersion: CORPUS_LOADER_VERSION, ...stamp, routeEvidence, reasons },
    cost: costFromEvents(usageEvents),
    perCaseOutputs: { candidate: perCase },
  };
}

// ── Promotion tier (comparative mode) ───────────────────────────────────

async function runPromotionTier({
  runId, repoId, candidateRoute, baselineRoute, judgeRoute, cases, corpusVersion, selectedKdIds, thresholds, repoRoots, stamp = {},
  scope, passes, dials, meter,
}) {
  const { computedJudgeTier } = resolveEvaluationTier({ mode: 'comparative', candidateRoute, baselineRoute, judgeRoute });
  const usageEvents = [];
  let candidateMetrics, baselineMetrics, honoredDials, perCaseOutputs = null;
  // D6: set when the per-arm budget stops this run between billable units.
  // Every call this run makes (candidate, baseline, judge) is paid for on this
  // arm's behalf, so all of them are metered.
  let budgetStop = null;

  if (computedJudgeTier === 'A' || computedJudgeTier === 'B') {
    // Generate candidate + baseline findings for every KD case, then blind-judge each.
    //
    // Round-1 audit H4/H8 fix — SERIALIZED, never Promise.all: runAuditGenerationArm
    // does process.chdir(auditInput.repoRoot) around its runMultiPassCodeAudit call
    // (necessary — that pipeline's file reads resolve against process.cwd()), and
    // chdir is GLOBAL PROCESS STATE. Running candidate+baseline concurrently would
    // let one call's chdir clobber the other's expected cwd mid-flight — a real race,
    // not a hypothetical one. runMultiPassCodeAudit itself has no repoRoot override
    // parameter (verified directly), so serializing here is the correct, minimal fix
    // rather than a larger, riskier refactor of the frozen production pipeline.
    const candidateArm = buildCandidateArm(candidateRoute, { id: 'CAND' });
    let candidateCaught = 0, baselineCaught = 0;
    const abCases = [];
    let candidateFindingsTotal = 0, candidateFalseCount = 0, baselineFindingsTotal = 0, baselineFalseCount = 0;
    for (const kdCase of cases) {
      const auditInput = { diff: kdCase.visibleInput.diff, files: kdCase.visibleInput.files, repoRoot: kdCase.repoRoot, treeSha: kdCase.treeSha };
      // scope/passes (auditor-controls-execution-wiring.md, Phase 2) reach
      // BOTH the candidate and baseline arm identically — lesson (b),
      // controls.mjs's own header: arms must share one dial or the
      // comparison measures the setting, not the model.
      const candGen = await runAuditGenerationArm({ arm: candidateArm, auditInput, route: candidateRoute, runId, role: 'auditor', scope, passes });
      const baseGen = await runAuditGenerationArm({ arm: BASELINE_ARM, auditInput, route: baselineRoute, runId, role: 'auditor', scope, passes });
      usageEvents.push(candGen.usageEvent, baseGen.usageEvent);

      const kdId = kdCase.hiddenGroundTruth.kdId;
      // Round-1 audit H5/H9 fix — repoId (not null) so appendJudgeBatch's
      // NOT NULL repo_id column write succeeds; commitSha set to the KD's OWN
      // id (not null) so the resume/dedup key is meaningful PER CASE within
      // this run — commit_sha is a free-form text column (not FK'd to a real
      // git sha), and using null for every case collapses the resume check
      // (`commitSha ? ... : null`) to always-false, silently defeating the
      // resume mechanism blind-judge.mjs documents.
      const judgeResult = await runBlindJudgeProtocol({
        runId, repoId, role: 'auditor', unit: 'findings-vs-diff',
        candidateFindings: candGen.findings, baselineFindings: baseGen.findings,
        // kdId prefixed so the judge's `matches` field (JUDGE_SYSTEM: "a KD-NNN
        // id... ONLY if... the finding actually describes that KD's defect")
        // has a concrete id to reference for THIS case.
        knownDefectsRubric: `${kdId}: ${kdCase.hiddenGroundTruth.expectedFindingRubric}`,
        commitSha: kdId, diff: kdCase.visibleInput.diff,
        candidateRoute, baselineRoute, judgeRoute,
      });
      let judgeEvent = null;
      if (judgeResult.usage) {
        judgeEvent = buildUsageEvent({
          runId, role: 'auditor', phase: 'judge', armId: null, candidateRef: judgeRoute.deploymentId ?? judgeRoute.resolvedModel,
          resolvedModel: judgeRoute.resolvedModel, pricingModel: judgeRoute.pricingModel, deploymentId: judgeRoute.deploymentId,
          provider: judgeRoute.provider, usage: judgeResult.usage, capturedAt: new Date().toISOString(),
        });
        usageEvents.push(judgeEvent);
      }
      if (meter) {
        meter.record(candGen.usageEvent.costUsd);
        meter.record(baseGen.usageEvent.costUsd);
        // A resumed judge batch made no new call (blind-judge returns usage
        // null for it), so there is nothing to record. A FRESH judge call
        // with no usage was paid for at an unknown price: unknown, not skipped.
        if (judgeEvent) meter.record(judgeEvent.costUsd);
        else if (!judgeResult.resumed) meter.record(null);
      }

      // Round-1 audit H6 fix — "recall" must be PER-KNOWN-DEFECT (did the
      // candidate catch THIS case's defect, one boolean per case), not a raw
      // finding-count ratio (candidateTP/candidateTotal was precision-shaped:
      // it measured "of the findings this arm happened to generate, how many
      // were accepted," which inflates when an arm generates FEWER findings —
      // exactly backwards for a recall metric). A case is "caught" iff any
      // finding in that bucket was graded proven/actionable AND matched to
      // THIS kd via the judge's `matches` field.
      abCases.push({ kdId, candidateFindings: candGen.findings, baselineFindings: baseGen.findings, gradings: judgeResult.gradings });
      const caughtBy = (bucket) => judgeResult.gradings.some((g) => g.bucket === bucket && g.matches === kdId && (g.label === 'proven' || g.label === 'actionable'));
      if (caughtBy('candidate')) candidateCaught++;
      if (caughtBy('baseline')) baselineCaught++;
      for (const g of judgeResult.gradings) {
        const isFalse = g.label === 'false' || g.label === 'plausible';
        if (g.bucket === 'candidate') { candidateFindingsTotal++; if (isFalse) candidateFalseCount++; }
        else if (g.bucket === 'baseline') { baselineFindingsTotal++; if (isFalse) baselineFalseCount++; }
      }
      const stop = meter?.check();
      if (stop?.stop) {
        budgetStop = { reason: stop.reason, casesCompleted: cases.indexOf(kdCase) + 1, casesPlanned: cases.length };
        break;
      }
    }
    // recall = fraction of KD cases caught (the correct denominator — known
    // defects, not generated findings). falsePositiveRate = noise rate among
    // this arm's OWN generated findings (mirrors solo-control/scoring.mjs's
    // own established falseRate convention) — computed as a real number, not
    // left null: auditor-thresholds.json's promotion.thresholds.comparative
    // DOES declare maxFalsePositiveRatioVsBaseline, and computeVerdict's
    // requiredMetric() throws on a null value a threshold actually
    // references — f1 stays null since no configured threshold reads it.
    perCaseOutputs = { cases: abCases };
    candidateMetrics = {
      recall: cases.length > 0 ? candidateCaught / cases.length : null,
      falsePositiveRate: candidateFindingsTotal > 0 ? candidateFalseCount / candidateFindingsTotal : 0,
      f1: null,
    };
    baselineMetrics = {
      recall: cases.length > 0 ? baselineCaught / cases.length : null,
      falsePositiveRate: baselineFindingsTotal > 0 ? baselineFalseCount / baselineFindingsTotal : 0,
      f1: null,
    };
  } else {
    // Tier C — same structured-extraction mechanism as screening, run twice.
    // Serialized to match the Tier A/B path above (Round-1 H4/H8) — neither
    // scoreArmTierC call chdirs, but keeping both branches' concurrency
    // model consistent avoids re-introducing the same class of bug if a
    // future edit adds a chdir-dependent step to either path.
    // dials reach both calls (lesson (b) — one shared dial), but this run's
    // OWN evidence is about the CANDIDATE arm being evaluated (the baseline
    // is a fixed reference point, not itself a scored arm in the
    // manifest-driven n-arm sense) — candScore's honoredDials is what
    // `deriveControlsApplied` in main() needs.
    // One meter across both passes: the baseline pass is paid for on this
    // arm's behalf too. A candidate-pass stop skips the baseline pass.
    const candScore = await scoreArmTierC({ route: candidateRoute, cases, dials, runId, armLabel: 'CAND', meter });
    const baseScore = candScore.budgetStop
      ? { metrics: null, usageEvents: [], perCase: [], budgetStop: null }
      : await scoreArmTierC({ route: baselineRoute, cases, dials, runId, armLabel: BASELINE_ARM.id, meter });
    candidateMetrics = candScore.metrics;
    baselineMetrics = baseScore.metrics;
    honoredDials = candScore.honoredDials;
    usageEvents.push(...candScore.usageEvents, ...baseScore.usageEvents);
    perCaseOutputs = { candidate: candScore.perCase, baseline: baseScore.perCase };
    if (candScore.budgetStop) budgetStop = { ...candScore.budgetStop, phase: 'candidate' };
    else if (baseScore.budgetStop) budgetStop = { ...baseScore.budgetStop, phase: 'baseline' };
  }

  if (budgetStop) {
    return {
      ...budgetStoppedResult({
        budgetStop, usageEvents, perCaseOutputs, honoredDials, meter,
        evidence: { mode: 'comparative', selectedKdIds, corpusVersion, corpusLoaderVersion: CORPUS_LOADER_VERSION, ...stamp, computedJudgeTier },
      }),
      computedJudgeTier,
    };
  }

  const costRows = usageEvents.length > 0 ? assembleCostRows(usageEvents) : [];
  // Keyed by ARM, not candidateRef alone: a candidate that resolves to the
  // same model as the `latest-gpt` baseline shares its candidateRef, and a
  // candidateRef-only lookup handed both sides the candidate's row.
  const candidateCostRow = costRows.find((r) => r.armId === 'CAND');
  const baselineCostRow = costRows.find((r) => r.armId === BASELINE_ARM.id);
  const costDelta = (candidateCostRow || baselineCostRow) ? {
    candidateCostUsd: candidateCostRow?.totalUsd ?? null,
    baselineCostUsd: baselineCostRow?.totalUsd ?? null,
  } : null;

  const comparisonEvidence = buildComparisonEvidenceFromRoutes({ candidateRoute, baselineRoute, judgeRoute });
  const { verdict, nextAction, reasons } = computeVerdict({
    mode: 'comparative', role: 'auditor', tier: 'promotion', comparisonEvidence,
    candidateMetrics, baselineMetrics, sampleSize: cases.length, minSampleSize: thresholds.promotion.minSampleSize,
    costDelta, thresholds: thresholds.promotion.thresholds,
  });

  // Experiment 7: two arms that scored identically are not a verdict. Reported, never a stored value.
  const comparison = detectUndistinguishable([
    { armId: 'CAND', metrics: candidateMetrics, cases: cases.length },
    { armId: BASELINE_ARM.id, metrics: baselineMetrics, cases: cases.length },
  ]);
  return {
    verdict, nextAction, metrics: candidateMetrics, comparison,
    // computedJudgeTier doubles as the branch selector deriveControlsApplied
    // needs in main() ('A'/'B' => Tier A/B; 'C' => Tier-C fallback) — honoredDials
    // is only ever set on the Tier-C-fallback branch above (undefined on A/B,
    // matching deriveControlsApplied's own "false when present on tier-a-b,
    // regardless of honoredDials" rule).
    computedJudgeTier, honoredDials,
    evidence: {
      mode: 'comparative', selectedKdIds, corpusVersion, corpusLoaderVersion: CORPUS_LOADER_VERSION,
      computedJudgeTier, baselineMetrics, reasons,
      candidateRef: candidateRoute.deploymentId ?? candidateRoute.resolvedModel,
      baselineRef: baselineRoute.deploymentId ?? baselineRoute.resolvedModel,
      judgeRef: judgeRoute ? (judgeRoute.deploymentId ?? judgeRoute.resolvedModel) : null,
    },
    // Whole-run spend (candidate + baseline + judge), null when any row is
    // unpriced — the earlier `?? 0` sum read a half-priced run as complete.
    cost: costFromEvents(usageEvents),
    // --out only (main() persists named fields, never this one).
    perCaseOutputs,
  };
}

// ── Main ──────────────────────────────────────────────────────────────────

async function main() {
  // Literal `--selfcheck-relocation` string handler — the repo's own
  // relocation-guard test greps for this exact substring (tests/relocation-
  // guard.test.mjs), so this must NOT be routed through the hasFlag()
  // helper (which builds the flag name dynamically and would defeat the
  // static string-presence check).
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); process.exit(0); }

  const candidateRaw = argOption('candidate');
  const manifestPath = argOption('manifest');
  const tier = argOption('tier');
  const judgeRaw = argOption('judge');
  const corpusPath = argOption('corpus', DEFAULT_CORPUS_PATH);
  const thresholdsPath = argOption('thresholds', DEFAULT_THRESHOLDS_PATH);
  const outFile = argOption('out');
  // Offline (no spend, no provider): score an existing expect_clean report against per-finding verdicts.
  const adjudicateReport = argOption('adjudicate-report');
  if (adjudicateReport) {
    const { indexAdjudications, scoreAdjudicated } = await import('./lib/model-eval/expect-clean-adjudication.mjs');
    const adjPath = argOption('adjudications');
    if (!adjPath) { process.stderr.write('[model-eval-auditor] --adjudicate-report needs --adjudications <file>\n'); process.exitCode = 2; return; }
    const report = JSON.parse(fs.readFileSync(adjudicateReport, 'utf8'));
    const idx = indexAdjudications(JSON.parse(fs.readFileSync(adjPath, 'utf8')));
    if (!idx.ok) { process.stderr.write(`[model-eval-auditor] invalid adjudications: ${idx.errors.join('; ')}\n`); process.exitCode = 2; return; }
    if (report.suite !== 'expect_clean' || !Array.isArray(report.perCase)) { process.stderr.write('[model-eval-auditor] --adjudicate-report needs an expect_clean report\n'); process.exitCode = 2; return; }
    if (idx.reportRunId && idx.reportRunId !== report.runId) { process.stderr.write(`[model-eval-auditor] these verdicts were made for report run ${idx.reportRunId}, not ${report.runId}\n`); process.exitCode = 2; return; }
    const a = scoreAdjudicated(report.perCase, idx.byKey, { partial: report.partial, budgetStop: report.budgetStop, costComplete: report.costComplete, bound: idx.reportRunId !== null, allFingerprinted: idx.allFingerprinted });
    a.boundToReport = idx.reportRunId !== null; // an array of verdicts is not bound to a run: ids are only unique within one run
    writeOutput({ source: { runId: report.runId, report: adjudicateReport, adjudications: adjPath }, adjudicated: a }, outFile,
      `[model-eval-auditor] adjudicated: falseClaims=${a.falseClaims} realDefects=${a.realDefects} nits=${a.nits} notClean=${a.notClean}/${a.measuredCases} cases${a.complete ? '' : ` INCOMPLETE (${a.incompleteReasons.join('; ')})`}`);
    process.exitCode = a.complete ? 0 : 3;
    return;
  }
  const extraRepoRoots = (argOption('repo-roots', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const repoRoots = [process.cwd(), ...extraRepoRoots];
  // D3a cohort passthrough (R1/H2) — set ONLY on a child process the
  // --manifest driver spawns for one scored arm, never on an operator's own
  // --candidate invocation. Threaded straight into createEvalRun below so a
  // manifest-driven run and a plain single-candidate run persist through the
  // SAME code path — the manifest is a declaration layer above execution,
  // never a second execution mechanism (REQ-safety-f0ef6d7d).
  const comparisonId = argOption('comparison-id');
  const armId = argOption('arm-id');
  const attemptRaw = argOption('attempt');
  const supersedePrior = process.argv.includes('--supersede-prior');

  // R3/H1 — --manifest is a DRIVER, not an alternative input. Exclusive-or
  // with --candidate would violate REQ-safety-f0ef6d7d (this CLI must refuse
  // to execute unless --candidate is supplied with a valid --tier); instead
  // --manifest expands into repeated single-candidate invocations, each with
  // a real --candidate. The two flags together are simply ambiguous about
  // which arm set was intended — refused before any provider call, and
  // before the try/catch below so this check can never be shadowed by that
  // block's error handling.
  if (candidateRaw && manifestPath) {
    console.error('[model-eval-auditor] --candidate and --manifest are mutually exclusive — --manifest already supplies --candidate once per scored arm');
    process.exit(2);
  }
  if (!candidateRaw && !manifestPath) {
    console.error('Usage: model-eval-auditor.mjs --candidate <CandidateSpec-json> --tier screen|promotion [--judge <CandidateSpec-json>] [--out <file>]\n   or: model-eval-auditor.mjs --manifest <path> --tier screen|promotion');
    process.exit(1);
  }
  if (tier !== 'screen' && tier !== 'promotion') { console.error(`--tier must be "screen" or "promotion", got "${tier}"`); process.exit(1); }

  // Round-15 empirical-verify fix — without this, a sentinel candidateSpec
  // (e.g. {kind:'sentinel', value:'latest-gpt'}) always resolved from the
  // stale STATIC_POOL (an empty CATALOG_CACHE in this process), silently
  // testing an old model release regardless of what's actually current.
  // Mirrors openai-audit.mjs / gemini-review.mjs's own startup call.
  try { await refreshModelCatalog(); } catch { /* silent — falls back to static */ }

  // ONE try/catch for both dispatch branches (manifest driver, single
  // candidate) — so a RunPreflightError raised while resolving/persisting the
  // manifest (bad role, refused subject path, comparison-persist failure)
  // reaches the SAME exit-2 handling as a single-candidate preflight failure,
  // rather than escaping uncaught because it was raised from a differently-
  // scoped try block.
  try {
    if (manifestPath) {
      await runManifestDriver({ manifestPath, tier, corpusFlagPath: argOption('corpus'), thresholdsPath, outFile, repoRoots });
      return;
    }
    const candidateSpec = parseJsonArg(candidateRaw, '--candidate');
    const candidateRoute = resolveCandidateRoute({ role: 'auditor', candidateSpec });
    if (candidateRoute.transport !== 'openai-compatible') {
      throw new RunPreflightError('unsupported_transport', `candidate route transport "${candidateRoute.transport}" is unsupported for the auditor role — requires openai-compatible`);
    }

    // controls.scope/controls.passes (Phase 2) — Tier-A/B-only dials,
    // validated at the SAME preflight boundary as everything else in this
    // block. `argOption` defaults to `null` (not `undefined`) when absent —
    // normalized to `undefined` below so an omitted flag reproduces today's
    // exact behavior (runAuditGenerationArm's own `scope ?? 'diff'`/
    // conditional-`passFilter`-key logic keys on `undefined`, not `null`).
    const scopeRaw = argOption('scope');
    if (scopeRaw !== null && !AUDITOR_SCOPE_VALUES.includes(scopeRaw)) {
      throw new RunPreflightError('invalid_scope', `--scope must be one of ${AUDITOR_SCOPE_VALUES.join('|')}, got "${scopeRaw}"`);
    }
    const scope = scopeRaw ?? undefined;
    const passes = parsePasses(argOption('passes')); // parsePasses treats null/''/undefined identically

    // controls.reasoningEffort/temperature/maxOutputTokens (Phase 3) —
    // Tier-C-only dials, same optional/validated-at-preflight treatment.
    const reasoningEffortRaw = argOption('reasoning-effort');
    if (reasoningEffortRaw !== null && !EFFORT_LEVELS.includes(reasoningEffortRaw)) {
      throw new RunPreflightError('invalid_reasoning_effort', `--reasoning-effort must be one of ${EFFORT_LEVELS.join('|')}, got "${reasoningEffortRaw}"`);
    }
    const reasoningEffort = reasoningEffortRaw ?? undefined;

    const temperatureRaw = argOption('temperature');
    let temperature;
    if (temperatureRaw !== null) {
      const n = Number(temperatureRaw);
      if (!Number.isFinite(n) || n < 0 || !isCanonicalizableNumber(n)) {
        throw new RunPreflightError('invalid_temperature', `--temperature must be a finite number >= 0, expressible in 6 decimal places (matches AuditorControlsSchema's own check), got "${temperatureRaw}"`);
      }
      temperature = n;
    }

    const maxOutputTokensRaw = argOption('max-output-tokens');
    let maxOutputTokens;
    if (maxOutputTokensRaw !== null) {
      const n = Number(maxOutputTokensRaw);
      if (!Number.isInteger(n) || n <= 0) {
        throw new RunPreflightError('invalid_max_output_tokens', `--max-output-tokens must be a positive integer, got "${maxOutputTokensRaw}"`);
      }
      if (n > TIER_C_MAX_OUTPUT_TOKENS) {
        throw new RunPreflightError('invalid_max_output_tokens', `--max-output-tokens (${n}) exceeds the Tier-C extraction ceiling (${TIER_C_MAX_OUTPUT_TOKENS}) — a caller asking for more than the boundary's own ceiling is a configuration error, not a request to silently clamp`);
      }
      maxOutputTokens = n;
    }
    const dials = { reasoningEffort, temperature, maxOutputTokens };

    // D6: what remains of this arm's budget for THIS attempt. Set by the
    // manifest driver, which has already subtracted the arm's spend on every
    // earlier attempt; an operator may also pass it on a plain --candidate run.
    // Absent means no ceiling, not a zero one.
    const budgetRaw = argOption('budget-remaining-usd');
    let budgetRemainingUsd = null;
    if (budgetRaw !== null) {
      const n = Number(budgetRaw);
      if (!Number.isFinite(n) || n <= 0) {
        throw new RunPreflightError('invalid_budget', `--budget-remaining-usd must be a finite number > 0, got "${budgetRaw}" (an exhausted budget is refused by the driver before spawning, never passed as 0)`);
      }
      budgetRemainingUsd = n;
    }
    const meter = createArmBudgetMeter({ budgetUsdPerArm: budgetRemainingUsd });

    // controls.promptTemplateId/outputSchemaId/toolPolicy/rounds (Phase 3) —
    // always-required on a manifest (Bucket 2), but stay OPTIONAL at this
    // CLI's own boundary: a bare --candidate invocation predates this plan
    // and must keep working with none of these flags. When present (always
    // the case for a manifest-driven spawn — see executors.mjs), they are
    // reconstructed into a controls-shaped object below for
    // deriveControlsApplied; enum/literal validation of their VALUES is the
    // schema's job at manifest-parse time (Phase 4), not re-litigated here.
    const promptTemplateIdRaw = argOption('prompt-template-id');
    const outputSchemaIdRaw = argOption('output-schema-id');
    const toolPolicyRaw = argOption('tool-policy');
    const roundsRaw = argOption('rounds');
    let rounds;
    if (roundsRaw !== null) {
      const n = Number(roundsRaw);
      if (!Number.isInteger(n) || n <= 0) {
        throw new RunPreflightError('invalid_rounds', `--rounds must be a positive integer, got "${roundsRaw}"`);
      }
      rounds = n;
    }
    // Reconstructed controls object (Gemini-gate round-2 G1 fix) — this
    // CLI's --candidate path has no manifest of its own; every field reaches
    // it only via a flag, so this object is what deriveControlsApplied sees
    // as `controls`, standing in for the manifest's own object.
    const reconstructedControls = {
      ...(scope !== undefined ? { scope } : {}),
      ...(passes !== undefined ? { passes } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(promptTemplateIdRaw !== null ? { promptTemplateId: promptTemplateIdRaw } : {}),
      ...(outputSchemaIdRaw !== null ? { outputSchemaId: outputSchemaIdRaw } : {}),
      ...(toolPolicyRaw !== null ? { toolPolicy: toolPolicyRaw } : {}),
      ...(rounds !== undefined ? { rounds } : {}),
    };

    const rawThresholds = JSON.parse(fs.readFileSync(thresholdsPath, 'utf8'));
    const thresholdsResult = parseThresholdConfig(rawThresholds);
    if (!thresholdsResult.ok) throw new RunPreflightError('invalid_threshold_config', `threshold config invalid: ${thresholdsResult.error}`);
    const thresholds = thresholdsResult.config;
    if (thresholds.role !== 'auditor') throw new RunPreflightError('invalid_threshold_config', `threshold config role must be "auditor", got "${thresholds.role}"`);

    const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8'));
    const corpusVersion = String(corpus.version);
    const minSampleSize = tier === 'screen' ? thresholds.screen.minSampleSize : thresholds.promotion.minSampleSize;
    const seed = seedFromString(`${corpusVersion}:auditor:${tier}`);
    const validation = validateCorpus(corpus, { requireCuration: path.resolve(corpusPath) === path.resolve(DEFAULT_CORPUS_PATH) });
    if (!validation.ok) throw new RunPreflightError('invalid_corpus', `known-defects.json is invalid: ${validation.errors.join('; ')}`);
    // The pool never holds an `invalidated` entry, and is narrowed to the requested suite and subset BEFORE the seeded draw.
    const suite = argOption('suite', 'detect');
    const subset = argOption('subset', 'full');
    if (!SUITES.includes(suite) || !SUBSETS.includes(subset)) throw new RunPreflightError('invalid_corpus_selection', `--suite must be one of ${SUITES.join('|')} and --subset one of ${SUBSETS.join('|')}`);
    const selectedKds = stratifiedSelectKDs(selectPool(corpus, { suite, subset }), { seed, n: minSampleSize });
    const stamp = selectionStamp(corpus, { suite, subset, seed, requestedN: minSampleSize, selected: selectedKds });
    if (selectedKds.length < minSampleSize) {
      throw new RunPreflightError('corpus_too_small', `known-defects.json has only ${selectedKds.length} usable entries; ${tier} tier needs minSampleSize=${minSampleSize}`);
    }

    const cases = [];
    const unavailable = [];
    for (const kd of selectedKds) {
      try {
        const { visibleInput, hiddenGroundTruth, repoRoot, treeSha } = loadCorpusCase({ kdEntry: kd, repoRoots });
        cases.push({ visibleInput, hiddenGroundTruth, repoRoot, treeSha });
      } catch (err) {
        if (err instanceof CorpusCaseUnavailable) unavailable.push({ kdId: kd.id, reason: err.reason, message: err.message });
        // An egress-gate refusal (sensitive path mention / secret pattern in
        // the KD's own diff) is a PERMANENT corpus-entry property, not a
        // transient fault — classify it as a preflight unavailability (clean
        // exit 2 naming the entry) instead of letting it escape as a fatal
        // crash (exit 1, stack trace). The gate itself still refused; this
        // only fixes how the refusal is reported. Dead entries should then
        // be removed from known-defects.json so the sampler can't redraw them.
        else if (err instanceof EgressGateError) unavailable.push({ kdId: kd.id, reason: 'egress_blocked', message: err.message });
        else throw err;
      }
    }
    // Never silently shrink the sample below what the seeded selector chose —
    // reproducibility (round-2 audit M2) means the SAME subset every time,
    // not "whatever happened to resolve this run."
    if (unavailable.length > 0) {
      throw new RunPreflightError('corpus_case_unavailable', `${unavailable.length}/${selectedKds.length} selected KD case(s) unavailable: ${unavailable.map((u) => `${u.kdId} (${u.reason})`).join(', ')}`);
    }

    // expect_clean is a REPORT (no verdict, so never a stored run): the real 5-pass generation arm, scored judge-free.
    if (suite === 'expect_clean') {
      const { runExpectCleanReport } = await import('./lib/model-eval/expect-clean-report.mjs');
      const reportRunId = `expect-clean-${Date.now()}`;
      const rep = await runExpectCleanReport({ runId: reportRunId, arm: buildCandidateArm(candidateRoute, { id: 'CAND' }), route: candidateRoute, cases, scope, passes, meter, capUsd: budgetRemainingUsd });
      const cost = costFromEvents(rep.usageEvents);
      writeOutput({ runId: reportRunId, mode: 'report', suite, ...rep.summary, perCase: rep.perCase, budgetStop: rep.budgetStop, partial: rep.budgetStop != null || rep.summary.failed > 0, costComplete: rep.unaccounted === 0, cost, evidence: { mode: 'expect_clean', scope: scope ?? 'diff', passes: passes ?? 'all', selectedKdIds: selectedKds.map((k) => k.id), corpusVersion, corpusLoaderVersion: CORPUS_LOADER_VERSION, ...stamp, routeEvidence: routeCatalogInternals.toRouteEvidence(candidateRoute) } },
        outFile, `[model-eval-auditor] expect_clean report: ${rep.summary.unmeasured ? 'UNMEASURED' : `UNADJUDICATED flagged=${rep.summary.flagged}/${rep.summary.cases} cases (a flagged rate, NOT false positives; adjudicate with --adjudicate-report)`} cases=${rep.summary.cases} failed=${rep.summary.failed}`);
      // A cap stop is a partial report; an unmeasured one (every generation failed) is a failed run, never a success exit.
      const { exitCodeFor } = await import('./lib/model-eval/expect-clean-report.mjs');
      process.exitCode = exitCodeFor(rep, BUDGET_STOPPED_EXIT_CODE);
      return;
    }

    // Promotion routes resolve (and the self-comparison refusal fires) BEFORE any store row or provider call.
    let baselineRoute = null;
    let judgeRoute = null;
    if (tier === 'promotion') {
      baselineRoute = resolveCandidateRoute({ role: 'auditor', candidateSpec: { kind: 'sentinel', value: BASELINE_ARM.generation.modelSentinel } });
      judgeRoute = judgeRaw ? resolveCandidateRoute({ role: 'auditor', candidateSpec: parseJsonArg(judgeRaw, '--judge') }) : null;
      assertDistinctRoutes(candidateRoute, baselineRoute);
    }

    const repoIdentity = resolveRepoIdentity();
    const runBundle = {
      repoId: repoIdentity.repoUuid, role: 'auditor', tier,
      candidateRef: { candidateSpec: candidateRoute.candidateSpec, resolvedModel: candidateRoute.resolvedModel, deploymentId: candidateRoute.deploymentId },
      status: 'running',
      // D3a cohort fields — set ONLY when this process was spawned by the
      // --manifest driver for one scored arm; every field is undefined (and
      // therefore omitted) on a plain --candidate invocation, which is what
      // keeps that path's persisted rows byte-identical to before D3a.
      ...(comparisonId ? {
        comparisonId, armId,
        attempt: attemptRaw != null ? Number(attemptRaw) : 1,
        supersedePrior,
      } : {}),
    };
    const created = await createEvalRun(runBundle);
    const runId = created.runId || `local-${Date.now()}`;

    let result;
    let branch;
    if (tier === 'screen') {
      result = await runScreenTier({ runId, candidateRoute, cases, corpusVersion, selectedKdIds: selectedKds.map((k) => k.id), thresholds, dials, meter, stamp });
      branch = 'tier-c';
    } else {
      result = await runPromotionTier({ runId, repoId: repoIdentity.repoUuid, candidateRoute, baselineRoute, judgeRoute, cases, corpusVersion, selectedKdIds: selectedKds.map((k) => k.id), thresholds, repoRoots, scope, passes, dials, meter, stamp });
      branch = result.computedJudgeTier === 'A' || result.computedJudgeTier === 'B' ? 'tier-a-b' : 'tier-c';
    }

    // Per-arm evidence — deriveControlsApplied is the ONE call site with the
    // full reconstructed controls object, the resolved branch, AND (for
    // Tier C) honoredDials/liveHashes (Gemini-gate round-1 G1/G2,
    // round-2 G1 fixes). liveHashes recomputed here — never inside
    // deriveControlsApplied itself, which lives in shared-lib and must not
    // import model-eval/** (§2 Bucket 2).
    const liveHashes = {
      promptTemplateId: tierCPromptHash(),
      outputSchemaId: tierCSchemaHash(),
    };
    const controlsApplied = deriveControlsApplied(reconstructedControls, { branch, honoredDials: result.honoredDials, liveHashes });

    // Raw per-case outputs persist on every tier, with or without --out (Category P: .audit/ is gitignored).
    // BEFORE the store's terminal write: a failed local write must not leave a completed row with no evidence.
    const rawOutputsPath = persistRawOutputs({ runId, tier: branch, perCaseOutputs: result.perCaseOutputs ?? null });
    // A budget stop is `stopped_budget`: terminal but not a success (so a
    // raised budget can resume the arm), carrying the cost it actually spent.
    const terminalBundle = result.budgetStop
      ? { status: 'stopped_budget', verdict: null, nextAction: null, metrics: null, cost: result.cost, evidence: result.evidence }
      : { status: 'completed', verdict: result.verdict, nextAction: result.nextAction, metrics: result.metrics, cost: result.cost, evidence: result.evidence };
    if (created.runId) {
      await updateEvalRunTerminal({ repoId: repoIdentity.repoUuid, runId: created.runId, expectedStatus: 'running', terminalBundle });
    }

    const summaryLine = result.budgetStop
      ? `[model-eval-auditor] tier=${tier} BUDGET-STOPPED (${result.budgetStop.reason}) after ${result.budgetStop.casesCompleted}/${result.budgetStop.casesPlanned} case(s), spent=${result.budgetStop.spentUsd ?? 'unknown'}: INCONCLUSIVE, not scored runId=${runId}`
      : result.comparison
        ? `[model-eval-auditor] tier=${tier} UNDISTINGUISHABLE: ${result.comparison.arms} arms scored identically on ${result.comparison.cases} case(s) (recall=${result.comparison.identical.recall}, falsePositiveRate=${result.comparison.identical.falsePositiveRate}); the stored verdict (${result.verdict}) is not a ranking runId=${runId} raw=${rawOutputsPath}`
        : `[model-eval-auditor] tier=${tier} verdict=${result.verdict} nextAction=${result.nextAction} runId=${runId} raw=${rawOutputsPath}`;
    // An indistinguishable promotion run reports no verdict in the output either; the stored value is kept under its own name.
    const reported = result.comparison ? { ...result, verdict: 'UNDISTINGUISHABLE', nextAction: null, storedVerdict: result.verdict, storedNextAction: result.nextAction } : result;
    writeOutput({ runId, tier, ...reported, controlsApplied, rawOutputsPath }, outFile, summaryLine);
    // exitCode, not process.exit(): the stdout above must drain first.
    if (result.budgetStop) process.exitCode = BUDGET_STOPPED_EXIT_CODE;
  } catch (err) {
    if (err instanceof EvalRunAlreadyActiveError) {
      console.error(`[model-eval-auditor] ${err.message}`);
      process.exit(3);
    }
    if (err instanceof RunPreflightError) {
      console.error(`[model-eval-auditor] preflight failed (${err.reason}): ${err.message}`);
      process.exit(2);
    }
    console.error(`[model-eval-auditor] fatal: ${err.stack || err.message}`);
    process.exit(1);
  }
}

// CLI entry — only fire main() when this module is executed directly, not
// when imported by tests (mirrors openai-audit.mjs's own guard).
if (isInvokedAsScript(import.meta.url)) {
  main();
}

/** Test-only surface — underscore signals private (mirrors file-io.mjs). */
export const _internals = { scoreArmTierC, costFromEvents };
