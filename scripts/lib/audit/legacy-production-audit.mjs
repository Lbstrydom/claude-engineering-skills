/**
 * @fileoverview `runLegacyProductionAudit` — the extracted, unchanged current
 * production code-audit path (GPT 5-pass orchestration + R2+ suppression +
 * ledger write + verdict computation), plus `buildAuditRunContext`, the
 * builder that maps `openai-audit.mjs`'s `main()` parsed CLI args into an
 * `AuditRunContext`.
 *
 * Tiered-recall audit pipeline Phase 11 — a PURE RELOCATION of
 * `runMultiPassCodeAudit`'s original ~1600-line body out of
 * `scripts/openai-audit.mjs` (no behavior change beyond taking one `ctx`
 * param instead of ~19 loose params, and setting `generatorOutcomes`/
 * `runStatus` on the return — see the docblock on `runLegacyProductionAudit`
 * below). This file is also where the plan's other code-audit-orchestration-
 * specific helpers physically relocate to (confirmed single-mode via a
 * direct symbol-use inventory before this phase started, not assumed from
 * plan prose — audit-plan fix H3, round 4): `printCostPreflight` was
 * EXCLUDED from that inventory result (deviation from the plan's literal
 * text — see the comment at its former call site in `openai-audit.mjs`) —
 * direct-code inspection showed it is called from `main()` itself for ALL
 * THREE modes (code/plan/rebuttal), never from inside the orchestration
 * loop, so it stays in `openai-audit.mjs` rather than being relocated here.
 *
 * The five mode-agnostic GPT-calling primitives (`_callGPTOnce`, `callGPT`,
 * `safeCallGPT`, `getPassPrompt`, `buildCachePrompt`) are NOT here — they
 * live in the neutral `./llm-helpers.mjs` (Gemini gate fix G2, round 3):
 * this file imports `runLegacyProductionAudit`'s entry point FROM
 * `openai-audit.mjs`'s perspective, so if those primitives lived here
 * instead, `openai-audit.mjs`'s multi-mode `main()` (plan/rebuttal calls
 * them directly, confirmed via `grep` — audit-plan fix H3) would need to
 * import them back FROM this file, a genuine two-file A-imports-B/B-imports-A
 * cycle. `llm-helpers.mjs` is the third, neutral module both files import
 * FROM, eliminating the cycle structurally.
 *
 * Plan: docs/plans/tiered-recall-audit-pipeline.md Phase 11.
 *
 * @module scripts/lib/audit/legacy-production-audit
 */

// dotenv loaded by lib/config.mjs (worktree-safe discovery)
import path from 'node:path';
import { z } from 'zod';
import { ProducerFindingSchema, WiringIssueSchema } from '../schemas.mjs';
import {
  renderedNoFileBodies,
  readFilesAsContextDetailed,
  normalizePath,
  parseDiffContent,
  extractPlanPaths,
  mergeScopeFiles,
  classifyFiles,
  auditSubjectFileGuard,
} from '../file-io.mjs';
import { collectAuditSubjectFiles } from '../audit-scope.mjs';
import { startCoverage, makeCoverageInput } from './file-coverage.mjs';
import { readFilesAsAnnotatedContextDetailed } from '../diff-annotation.mjs';
import { withPathRulesBlock } from './path-rules-context.mjs';
import { admittedRequiredPaths, widenScopeWithRequired } from './required-subjects.mjs';
import { createRoundCanary } from './canary.mjs';
import { setChunkingObserver } from '../code-analysis.mjs';
import { prepareAuditRecheck } from './ruling-recheck.mjs';
import { readProjectContextForPass, extractPlanForPass } from '../context.mjs';
import { buildLanguageContext } from '../language-profiles.mjs';
import { executeAllTools, coverageToolsFrom, normalizeToolResults, formatLintSummary } from '../linter.mjs';
import { finalizePriorRoundOutcomes } from '../finalize-outcomes.mjs';
import { buildContext } from '../../bandit.mjs';
import { openaiConfig, PASS_NAMES } from '../config.mjs';
import { MODEL, getPassPrompt, buildCachePrompt, safeCallGPT } from './llm-helpers.mjs';
import { writeLearningState, computePassLimits } from '../robustness.mjs';
import { initResultCache, cachePassResult, cacheWaveResults, cleanupCache } from './pass-result-cache.mjs';
import {
  shouldMapReduce,
  shouldMapReduceHighReasoning,
  runMapReducePass,
  resetSeedTelemetry,
  PassFindingsSchema,
} from './map-reduce-scheduler.mjs';
import { finalizeRun } from './run-finalization.mjs';
import { describeDepth, resolveAuditDepth } from './audit-depth.mjs';
import { readDiffFile } from './diff-input.mjs';
import { READ_BUDGETS } from './read-budgets.mjs';
import {
  PASS_BACKEND_RUBRIC,
  PASS_FRONTEND_RUBRIC,
  PASS_SUSTAINABILITY_RUBRIC,
  buildClassificationRubric,
  LINE_ANCHOR_BLOCK,
  RENDER_MARKER_BLOCK,
} from '../prompt-seeds.mjs';
import { getActiveRevisionId } from '../prompt-registry.mjs';
import '../audit-store-writers.mjs';
import { setUpAuditRun } from './run-setup.mjs';
import { prepareRoundContext, buildPromptContext } from './round-context.mjs';
import { runGraphWaves, runDiffWaves } from './mechanical-waves.mjs';
// ── Code Audit Pass Schemas (moved from openai-audit.mjs — tiered-recall
// pipeline Phase 11: used exclusively by this file's orchestration loop) ──

// PassFindingsSchema moved to map-reduce-scheduler.mjs (imported above) —
// legacy-production-audit-decomposition Phase 2.

const StructurePassSchema = z.object({
  pass_name: z.literal('structure'),
  files_planned: z.number().int(),
  files_found: z.number().int(),
  files_missing: z.number().int(),
  missing_files: z.array(z.string().max(120)).max(30),
  export_mismatches: z.array(z.object({
    file: z.string().max(120),
    expected: z.string().max(200),
    actual: z.string().max(200)
  })).max(20),
  findings: z.array(ProducerFindingSchema).max(15),
  summary: z.string().max(500)
});

const WiringPassSchema = z.object({
  pass_name: z.literal('wiring'),
  wiring_issues: z.array(WiringIssueSchema).max(20),
  findings: z.array(ProducerFindingSchema).max(10),
  summary: z.string().max(500)
});

const SustainabilityPassSchema = z.object({
  pass_name: z.literal('sustainability'),
  findings: z.array(ProducerFindingSchema).max(15),
  dead_code: z.array(z.string().max(200)).max(20),
  quick_fix_warnings: z.array(z.string().max(300)).max(10),
  summary: z.string().max(500)
});

const QuickfixPassSchema = z.object({
  pass_name: z.literal('quickfix'),
  findings: z.array(ProducerFindingSchema).max(15),
  summary: z.string().max(500)
});

// ── Code-audit-orchestration-specific thresholds (moved from openai-audit.mjs
// — only this file's orchestration loop reads this one) ─────────────────────
const BACKEND_SPLIT_THRESHOLD = openaiConfig.backendSplitThreshold;

// shouldMapReduce/shouldMapReduceHighReasoning moved to map-reduce-scheduler.mjs
// (imported above) — legacy-production-audit-decomposition Phase 2.

// Resolve prompts at module load (uses registry if available, seeds otherwise)
const PASS_STRUCTURE_SYSTEM = getPassPrompt('structure');
const PASS_WIRING_SYSTEM = getPassPrompt('wiring');
const PASS_BACKEND_SYSTEM = getPassPrompt('backend');
const PASS_FRONTEND_SYSTEM = getPassPrompt('frontend');
const PASS_SUSTAINABILITY_SYSTEM = getPassPrompt('sustainability');
// runArchitecturePass (+ PASS_ARCH_INTENT_SYSTEM, groundArchFindingsToReport, formatViolationsForPrompt, deriveFindingsFromReport) moved to architecture-pass.mjs — legacy-production-audit-decomposition Phase 3.
// initResultCache/cachePassResult/cacheWaveResults/cleanupCache/
// normalizeFindingsForOutput moved to pass-result-cache.mjs (imported above) —
// legacy-production-audit-decomposition Phase 1.

/**
 * The one definition of "is this file inside `--files` scope".
 *
 * The bidirectional-substring predicate was written out at SIX call sites
 * (backend, frontend, routes, services, sustainability, quickfix). Six copies
 * of a scope rule are six things to keep in step, and a scope predicate that
 * disagrees with itself across passes silently audits different file sets per
 * pass — which no test would catch, because each pass looks locally correct.
 *
 * Semantics are preserved EXACTLY, deliberately: matching is bidirectional
 * (`f.includes(ff) || ff.includes(f)`) so a caller may pass either a full path
 * or a fragment. Tightening it to equality or a suffix match here would silently
 * narrow every pass's scope, which is a behaviour change wearing a refactor's
 * clothes.
 *
 * Stays here (not extracted to pass-result-cache.mjs, despite sitting in its
 * source line range): this is a spine/multi-pass-shared utility, not
 * cache-lifecycle logic, and its only caller is this file's own orchestration
 * body (legacy-production-audit-decomposition Pre-Phase-1 gate finding).
 *
 * @param {string[]|null} fileFilter
 * @returns {(files: string[]) => string[]} identity when no filter is set
 */
function scopeToFileFilter(fileFilter) {
  if (!fileFilter) return (files) => files;
  return (files) => files.filter((f) => fileFilter.some((ff) => f.includes(ff) || ff.includes(f)));
}

// ── Ledger preflight, suppression stats, dedup-id, shadow-failure and
// write-outcome-tally helpers moved out (legacy-production-audit-
// decomposition Phase 4): validateLedgerForR2/buildSuppressionStats now live
// in run-persistence.mjs (validateLedgerForR2 imported above for the
// pre-wave R2+ preflight; buildSuppressionStats has no call site left in
// this file — its backwards-compat re-export was removed at Phase 5
// close-out), classifyShadowFailureSafe in run-telemetry.mjs,
// dedupReplacementId in finding-assembly.mjs, tallyWriteOutcomes in
// robustness.mjs (imported above — this file still calls it directly for the
// pre-wave writes at :688/:727).
/**
 * The extracted production pass-orchestration loop (Waves 1-4, merge/dedup,
 * R2+ suppression, ledger write, verdict computation) — a pure relocation of
 * `runMultiPassCodeAudit`'s original body (tiered-recall pipeline Phase 11),
 * with no behavior change beyond: (a) taking one `ctx: AuditRunContext` param
 * instead of ~19 loose params (destructured back into the SAME local names
 * below, so the rest of this function's ~1600 lines are untouched), (b) the
 * Phase 10 `return mergedResult` (already present pre-extraction), and
 * (c) setting `generatorOutcomes: []` / `runStatus: 'complete'` on the return
 * (this branch has no discovery-portfolio generators to report).
 *
 * CLI-presentation concerns (`jsonMode`, the final `--out` write / pretty
 * print) are NOT part of `ctx` — they stay in `openai-audit.mjs`'s `main()`,
 * operating on this function's return value. `outFile` IS part of `ctx`
 * (deviation from the plan's literal field list — see the module docblock
 * in `../schemas.mjs` `AuditRunContextSchema` for why): it is genuinely used
 * internally for artifact-path resolution (the pass-result recovery cache's
 * directory, and R2+'s prior-round-outcome finalisation via the
 * `<sid>-r<N>-result.json` naming convention) — a location HINT for
 * orchestration bookkeeping, distinct from "write the final result to disk",
 * which is the wrapper's job.
 *
 * @param {import('../schemas.mjs').AuditRunContext} ctx
 * @returns {Promise<import('../schemas.mjs').AuditRunResult>}
 */
export async function runLegacyProductionAudit(ctx) {
  // Top-level cache-lifecycle guarantee (Gemini gate G1, round 1 correction):
  // cleanupCache() must run on EVERY exit path — success, a thrown error from
  // any wave, or a thrown error from the finalization coordinator — not just
  // the success path. A narrower try/finally scoped to the coordinator alone
  // (the round-4 draft) is unreachable when an earlier wave throws before the
  // coordinator is ever invoked, which is exactly the leak Gemini caught.
  // This wrapper is the ENTIRE reason runLegacyProductionAuditImpl exists as a
  // separate function: wrapping ~1200 lines of an already-huge body in an
  // inline try/finally would mean re-indenting the whole function for a
  // one-line guarantee at both ends.
  try {
    return await runLegacyProductionAuditImpl(ctx);
  } finally {
    cleanupCache();
  }
}

async function runLegacyProductionAuditImpl(ctx) {
  // `let`, not `const` (plan deviation, noted): the observation-mode view swap
  // below reassigns `bandit`, and a const destructure would throw. This file
  // touches it only via addArm; the (possibly swapped) binding is handed to the
  // persistence stage, which owns flush/syncBanditArms. No ctx.bandit re-read.
  let {
    planContent, projectContext, historyContext = '',
    passFilter = null, fileFilter = null, round = 1, ledgerFile = null, diffFile = null,
    changedFiles = [], auditBaseCommit = null, repoProfile = null, bandit = null, fpTracker = null, noLedger = false,
    noTools = false, strictLint = false, noDebtLedger = false, readOnlyDebt = false,
    debtLedgerPath = undefined, debtEventsPath = undefined, escalateRecurring = null,
    sessionCacheHit = null, scopeMode = null, planFile = null, runId = null, auditIdentity = null, allowInfraScope = false,
    outFile = null, providers = {}, noCloudRecording = false,
    coverageChanged = null, coverageExcluded = null, requiredSubjects = null,
    // In ctx since buildAuditRunContext but not destructured until 2026-08-13 (the orphan wave could not tell a dirty
    // tree from a clean one and hard-coded its range): see resolveOrphanScopeRefs.
    workingTreeDirty = false,
    planless = false, // a code audit with no plan: the rubric keeps its old wording (rules-in-audits §2.1)
  } = ctx;
  const { openai } = providers;

  // May THIS run write learning state (cloud or local)? One policy, one place.
  // noCloudRecording marks an observation-only run (tiered shadow /
  // verify-anchor-contract): it must be able to READ bandit/fpTracker so its
  // suppression behaviour stays faithful to the real audit, but must never
  // persist — the real, concurrent gating audit is the only writer. This
  // boolean closes the CLOUD channel at the tail's sync sites; the view swap
  // below closes the LOCAL channel (addArm._save / flush on a shared
  // instance). Both are needed: the tail's arms sync reads the map directly,
  // regardless of which store the bandit carries.
  const learningWritesAllowed = !noCloudRecording;
  // Swap BEFORE any use — the local's complete in-function use surface is
  // the arm registration, the tail flush, and the tail arms sync.
  if (!learningWritesAllowed && bandit) bandit = bandit.nonPersistingView();
  const totalStart = Date.now();
  resetSeedTelemetry(); // reset run-scoped cache-seed flags (CLI = one run/process)

  // Initialize pass result cache — survives merge crashes
  initResultCache(outFile);

  // Deterministic outcome capture: finalize the prior round's outcomes before
  // running round N's audit (best-effort, never blocks). See the helper above.
  // 062e1be1: gated on learningWritesAllowed — this call previously ran
  // unconditionally, writing learning-outcome state even during a shadow/
  // observation-only (noCloudRecording) run. finalizePriorRoundOutcomes
  // already catches and logs its own internal failures (never throws), so
  // no result-checking is needed here beyond the policy gate.
  await writeLearningState(learningWritesAllowed, () => finalizePriorRoundOutcomes({ outFile, round, ledgerFile }));

  // Count diff lines for metadata (lines starting with + or - but not +++ / ---)
  let diffLinesChanged = null;
  let diffFilesChanged = null;
  // One snapshot of the patch: the counts here and the hunk map below must describe the same text.
  // `ctx.diffText` is the context builder's; a caller that builds its own ctx has none.
  const diffContent = diffFile ? ctx.diffText ?? readDiffFile(diffFile) : null;
  if (diffFile) {
    const lines = diffContent.split('\n');
    diffLinesChanged = lines.filter(l => (l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---')).length;
    diffFilesChanged = (diffContent.match(/^diff --git/mg) || []).length || changedFiles.length;
  }
  if (diffFilesChanged == null && changedFiles.length > 0) diffFilesChanged = changedFiles.length;

  // Track which passes trigger map-reduce
  const mapReducePasses = [];
  const EMPTY_FINDINGS = { pass_name: 'empty', findings: [], quick_fix_warnings: [], summary: 'Pass skipped or failed.' };
  const EMPTY_STRUCTURE = { pass_name: 'structure', files_planned: 0, files_found: 0, files_missing: 0, missing_files: [], export_mismatches: [], findings: [], summary: 'Pass skipped.' };
  const EMPTY_WIRING = { pass_name: 'wiring', wiring_issues: [], findings: [], summary: 'Pass skipped.' };
  const EMPTY_SUSTAIN = { pass_name: 'sustainability', findings: [], dead_code: [], quick_fix_warnings: [], summary: 'Pass skipped.' };

  // 1. Gather and classify files
  // `planFound` is what the PLAN references (and is what `missing`/`allPaths`
  // continue to describe — plan-accounting must keep meaning the plan).
  // `found` is what this audit will actually READ: the plan's files UNION any
  // scope-supplied file the plan never mentioned. Before this union, `--files`
  // and `--scope diff` were filters only, so a changed file absent from the
  // plan was intersected away and read by no pass — see mergeScopeFiles.
  const { found: planFound, missing, allPaths } = extractPlanPaths(planContent, { allowInfraFiles: allowInfraScope });
  const requiredPaths = admittedRequiredPaths(requiredSubjects); // --require: admitted whatever the class (required-subjects.mjs)
  const { files: found, addedFromScope, rejected: scopeRejected } = mergeScopeFiles(
    planFound, widenScopeWithRequired(fileFilter, requiredPaths), { allowInfraFiles: allowInfraScope, requiredPaths },
  );
  if (fileFilter) fileFilter = widenScopeWithRequired(fileFilter, requiredPaths);
  if (addedFromScope.length > 0) {
    process.stderr.write(
      `  [scope] +${addedFromScope.length} changed file(s) not referenced by the plan, now in scope: `
      + `${addedFromScope.slice(0, 5).join(', ')}${addedFromScope.length > 5 ? ` (+${addedFromScope.length - 5} more)` : ''}\n`,
    );
  }
  if (scopeRejected.length > 0) {
    // Never silent: a scope file dropped by the admission guards (infra,
    // non-source extension, absent on disk) is information, not noise.
    process.stderr.write(
      `  [scope] ${scopeRejected.length} scope file(s) not admitted (infra/extension/not-on-disk): `
      + `${scopeRejected.slice(0, 5).join(', ')}${scopeRejected.length > 5 ? ` (+${scopeRejected.length - 5} more)` : ''}\n`,
    );
  }
  // Build LanguageContext from RAW found files BEFORE category-based classification.
  // classifyFiles() has JS-centric patterns (lacks Python test/frontend detection),
  // so Python files may end up in "backend" bucket silently — but langContext
  // must see them all for dependency resolution + package-root detection.
  const langContext = buildLanguageContext(found);
  if (langContext.pythonPackageRoots.length > 1) {
    process.stderr.write(`  [lang] Python package roots: ${langContext.pythonPackageRoots.join(', ')}\n`);
  }
  const { backend, frontend, shared } = classifyFiles(found);

  // Cloud run row, spill drain, cloud FP policy and debt memory (run-setup.mjs).
  const {
    cloudRunId, cloudRepoId, cloudFpPolicy, debtContext, debtLedger, debtRunId, newlyEscalated, writeOutcomes,
  } = await setUpAuditRun({
    ctx, repoProfile, noCloudRecording, learningWritesAllowed, planFile, scopeMode, runId, auditIdentity,
    changedFiles, diffLinesChanged, diffFilesChanged, round, auditBaseCommit, noDebtLedger, readOnlyDebt,
    debtLedgerPath, debtEventsPath, escalateRecurring,
  });

  // Split backend into routes vs services for manageable chunk sizes
  const backendRoutes = backend.filter(f => f.includes('/routes/'));
  const backendServices = backend.filter(f => !f.includes('/routes/'));
  const splitBackend = backend.length > BACKEND_SPLIT_THRESHOLD;

  // A supplied --diff is the hunk evidence in EVERY round: R1 renders its windows (plain reader, R1 rubric — no
  // suppression); R2+ alone also annotates with it. Keyed on the declared diff, never the round (audit-hunk-window-coverage D7).
  const diffMap = diffFile ? parseDiffContent(diffContent, path.basename(diffFile)) : null;
  // Every pass's reads are measured here (`_coverage`); `renderFor` is byte-identical to the readers it replaces.
  const { recorder: coverageRecorder, renderFor } = startCoverage({ getDiffMap: () => diffMap, plain: readFilesAsContextDetailed, annotated: readFilesAsAnnotatedContextDetailed, setChunkingObserver, coverageChanged, changedFiles, fileFilter });
  const {
    isR2Plus, ledger, impactSet, suppressionUnavailable, ledgerInvalidEntryCount, ledgerStats,
  } = prepareRoundContext({ round, ledgerFile, changedFiles, found });

  // One verdict per ruling, from one snapshot, for both the prompts and suppression.
  const { recheck: rulingRecheck, staleTopicIds } = prepareAuditRecheck(ledger, debtLedger.entries);

  // Phase 6: Register prompt variants as bandit arms using revision IDs
  // Build context for contextual bandit selection
  const banditContext = repoProfile ? buildContext(repoProfile) : null;
  if (bandit) {
    for (const pass of PASS_NAMES) {
      const revId = getActiveRevisionId(pass) || 'default';
      bandit.addArm(pass, revId, null, { promptRevisionId: revId });
    }
  }

  process.stderr.write(`\nMulti-pass code audit: ${found.length} files in scope (${planFound.length} from the plan + ${addedFromScope.length} changed-not-planned), ${missing.length} missing, ${allPaths.size} referenced\n`);
  process.stderr.write(`  Backend: ${backend.length} files (${backendRoutes.length} routes, ${backendServices.length} services) + ${shared.length} shared\n`);
  process.stderr.write(`  Frontend: ${frontend.length} files + ${shared.length} shared\n`);
  if (splitBackend) process.stderr.write(`  Backend split: YES (>${BACKEND_SPLIT_THRESHOLD} files → separate route + service passes)\n`);

  let { historyBlock, fileListContext, requirementsRubric, requirementsMeta, reqTargets } = buildPromptContext({
    historyContext, planFound, found, missing, addedFromScope, scopeMode, changedFiles, planless, auditBaseCommit, workingTreeDirty,
  });
  ctx.requirementsRubric = requirementsMeta; // reaches the round JSON as `_requirementsRubric`
  requirementsRubric = withPathRulesBlock(requirementsRubric, { targetPaths: reqTargets, baseDir: process.cwd() }, ctx); // .claude/rules tripwires for the files in scope
  // Wrapper: thread the requirements rubric into every pass prompt, and (AUDIT_CANARY=1 only) plant the known-answer canary.
  const roundCanary = createRoundCanary(process.env, { seed: `${round || 1}:${Date.now()}` });
  const passPrompt = (opts) => roundCanary.plant(buildCachePrompt({ ...opts, requirementsRubric, staleTopicIds }), opts);

  // When --files is specified, scope quality passes to those files + their shared deps
  // This enables delta-only auditing on Round 2+
  const inScope = scopeToFileFilter(fileFilter);
  const scopedBackend = inScope(backend);
  const scopedFrontend = inScope(frontend);
  const scopedBackendRoutes = inScope(backendRoutes);
  const scopedBackendServices = inScope(backendServices);

  const effectiveRoutes = fileFilter ? scopedBackendRoutes : backendRoutes;
  const effectiveServices = fileFilter ? scopedBackendServices : backendServices;
  const effectiveBackend = fileFilter ? scopedBackend : backend;
  const effectiveFrontend = fileFilter ? scopedFrontend : frontend;
  const subjectFiles = collectAuditSubjectFiles({
    backend: effectiveBackend, frontend: effectiveFrontend, shared: inScope(shared),
    routes: splitBackend ? effectiveRoutes : [], services: splitBackend ? effectiveServices : [],
  });

  // Refuse an empty subject before any audit pass can send a prompt.
  {
    const guardMsg = auditSubjectFileGuard({
      scopeMode, subjectFileCount: subjectFiles.size, hasFileFilter: Boolean(fileFilter),
      foundCount: found.length, referencedCount: allPaths.size,
    });
    if (guardMsg) throw new Error(guardMsg);
    if ((scopeMode !== 'full' || fileFilter) && subjectFiles.size > 0) {
      // The string cannot show an empty render (footers for omitted/sensitive files are non-empty); the stats can.
      const { context: probe, stats: probeStats } = readFilesAsContextDetailed([...subjectFiles], READ_BUDGETS['subject-probe']);
      if (!probe || !probe.trim() || renderedNoFileBodies(probeStats)) {
        throw new Error(`audit aborted — ${subjectFiles.size} file(s) resolved but assembled to EMPTY implementation context (unreadable / sensitive-filtered / oversized); refusing to emit a verdict over an empty prompt.`);
      }
    }
  }

  if (fileFilter) {
    process.stderr.write(`  File scope: ${fileFilter.length} files → ${scopedBackend.length} BE + ${scopedFrontend.length} FE in scope\n`);
  }

  // How deep this round goes, from the risk of the change. On `ctx` so the round record and the gate evidence read it.
  const depth = resolveAuditDepth({
    changed: coverageChanged, excluded: coverageExcluded, subject: fileFilter, scopeMode, passFilter, requested: ctx.depthArg,
  });
  ctx.auditDepth = depth;
  process.stderr.write(`  ${describeDepth(depth)}\n`);

  // Helper: should a pass run? Checks --passes filter, the round's depth and repo profile relevance
  const shouldRunPass = (name) => {
    if (passFilter && !passFilter.includes(name)) return false;
    if (depth.skippedPasses.includes(name)) {
      process.stderr.write(`  ${name} SKIPPED (depth light)\n`);
      return false;
    }
    if (repoProfile?.passRelevance && repoProfile.passRelevance[name] === false) {
      process.stderr.write(`  ${name} SKIPPED (repo profile: not relevant${repoProfile.passSkips?.[name] ? ` — ${repoProfile.passSkips[name]}` : ''})\n`);
      return false;
    }
    if (!depth.effectivePasses.includes(name)) depth.effectivePasses.push(name);
    return true;
  };

  // Inject priority focus areas from repo profile into system prompts
  const priorityBlock = repoProfile?.focusAreas?.length > 0
    ? `\n\nPRIORITY CHECKS for this codebase:\n${repoProfile.focusAreas.map(f => `- ${f}`).join('\n')}\n`
    : '';

  // Phase B: classification rubric appended to every pass prompt.
  // sourceName pulled from config so model changes don't require prompt edits.
  const classificationBlock = buildClassificationRubric({ sourceKind: 'MODEL', sourceName: MODEL });

  // ── Phase 0 (Phase C): Tool Pre-Pass ────────────────────────────────────────
  // Runs language-appropriate linters/type-checkers. Advisory-by-default:
  // tool findings are included in output but don't affect verdict math unless --strict-lint.
  // Opt-out via --no-tools for untrusted repos.
  let toolFindings = [];
  let lintContext = '';
  const toolCapability = {
    toolsAvailable: [],
    toolsFailed: [],
    strictLint,
    disabled: noTools,
    timestamp: Date.now(),
  };
  if (!noTools) {
    process.stderr.write('\n── Phase 0: Tool Pre-Pass ──\n');
    const toolStart = Date.now();
    // whole-repo tools + the PROJECT-scoped ones (dotnet); every non-clean tool state is kept for the coverage ledger
    const toolResults = await executeAllTools(found);
    toolCapability.coverageTools = coverageToolsFrom(toolResults);
    toolFindings = normalizeToolResults(toolResults);
    toolCapability.toolsAvailable = toolResults.filter(r => r.status === 'ok').map(r => r.toolId);
    toolCapability.toolsFailed = toolResults.filter(r => r.status !== 'ok').map(r => ({ id: r.toolId, status: r.status }));
    lintContext = formatLintSummary(toolFindings);
    const t = ((Date.now() - toolStart) / 1000).toFixed(1);
    process.stderr.write(`  [phase0] ${toolFindings.length} tool findings across ${toolCapability.toolsAvailable.length} tool(s) in ${t}s (strict-lint=${strictLint})\n`);
  } else {
    process.stderr.write('\n── Phase 0: Tool Pre-Pass SKIPPED (--no-tools) ──\n');
  }

  const focusBlock = priorityBlock + classificationBlock + (lintContext ? '\n\n' + lintContext : '');
  const lineFocusBlock = focusBlock + LINE_ANCHOR_BLOCK + RENDER_MARKER_BLOCK; // ProducerFindingSchema passes only (+ render markers, audit-render-cut-markers D3); architecture/duplication/adjacency keep focusBlock

  // Read shared files ONCE — reuse across passes that need them
  const sharedContext = shared.length > 0 ? renderFor('shared-context', shared, READ_BUDGETS['shared-context'], false) : '';

  // Estimate base context size (targeted context per pass, not full CLAUDE.md)
  const baseContextChars = 2000 + fileListContext.length + historyBlock.length; // ~2000 for targeted CLAUDE.md

  // 2. Wave 1: Structure + Wiring (mechanical, reasoning: low)
  // Skippable on Round 2+ via --passes (structure rarely changes after R1)
  const wave1Promises = [];

  // Captured once (Phase 3, audit-orchestrator-hardening) so the pass-result
  // registry can derive status:'skipped' without re-invoking shouldRunPass
  // (which has a stderr side effect on the repo-profile-skip branch).
  const runStructure = shouldRunPass('structure');
  if (runStructure) {
    const structureFiles = renderFor('structure', found, READ_BUDGETS.structure, false);
    const structureContextChars = baseContextChars + structureFiles.length;   // sized by what is sent (hunk-window plan D11)
    const structureLimits = computePassLimits(structureContextChars, 'low');
    process.stderr.write(`\n── Wave 1: Structure + Wiring (parallel, reasoning: low) ──\n`);
    wave1Promises.push(
      safeCallGPT(openai, {
        ...passPrompt({
          rubric: PASS_STRUCTURE_SYSTEM,
          focusBlock: lineFocusBlock,
          passName: 'structure',
          planContent,
          ledgerFile: isR2Plus ? ledgerFile : null,
          impactSet,
          isR2Plus,
          historyBlock,
          fileListContext,
          codeHeader: '## File Signatures',
          code: structureFiles,
        }),
        schema: StructurePassSchema,
        schemaName: 'structure_pass',
        reasoning: 'low',
        ...structureLimits,
        passName: 'structure'
      }, EMPTY_STRUCTURE)
    );
  } else {
    process.stderr.write(`\n── Wave 1: Structure SKIPPED (--passes) ──\n`);
    wave1Promises.push(Promise.resolve({ result: EMPTY_STRUCTURE, usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 }, latencyMs: 0 }));
  }

  const runWiring = shouldRunPass('wiring');
  if (runWiring) {
    const wiringFiles = found.filter(f => f.includes('/api/') || f.includes('/routes/'));
    const wiringCode = `${renderFor('wiring', wiringFiles, READ_BUDGETS.wiring, false)}\n\n## Shared Files\n${sharedContext}`;
    const wiringContextChars = baseContextChars + wiringCode.length;
    const wiringLimits = computePassLimits(wiringContextChars, 'low');
    wave1Promises.push(
      safeCallGPT(openai, {
        ...passPrompt({
          rubric: PASS_WIRING_SYSTEM,
          focusBlock: lineFocusBlock,
          passName: 'wiring',
          planContent,
          ledgerFile: isR2Plus ? ledgerFile : null,
          impactSet,
          isR2Plus,
          historyBlock,
          fileListContext,
          codeHeader: '## API & Route Files',
          code: wiringCode,
        }),
        schema: WiringPassSchema,
        schemaName: 'wiring_pass',
        reasoning: 'low',
        ...wiringLimits,
        passName: 'wiring'
      }, EMPTY_WIRING)
    );
  } else {
    process.stderr.write(`  Wiring SKIPPED (--passes)\n`);
    wave1Promises.push(Promise.resolve({ result: EMPTY_WIRING, usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 }, latencyMs: 0 }));
  }

  const [structureResult, wiringResult] = await Promise.all(wave1Promises);
  cacheWaveResults(['structure', 'wiring'], [structureResult, wiringResult]);

  const {
    archState, archResult, orphanState, orphanResult, eventWiringState, eventWiringResult,
  } = await runGraphWaves({
    openai, shouldRunPass, focusBlock, planContent, historyBlock, ledgerFile, ledger, impactSet, isR2Plus,
    auditBaseCommit, workingTreeDirty, debtRunId, learningWritesAllowed,
  });

  // 3. Wave 2: Backend + Frontend quality (deep, reasoning: high)
  process.stderr.write('\n── Wave 2: Quality passes (parallel, reasoning: high) ──\n');

  const wave2Promises = [];
  const backendPassNames = [];

  // Use scoped file lists when --files is specified (delta-only auditing)
  const beCtx = readProjectContextForPass('backend');
  const bePlan = extractPlanForPass(planContent, 'backend');
  if (shouldRunPass('backend')) {
    if (splitBackend) {
      if (effectiveRoutes.length > 0) {
        backendPassNames.push('be-routes');
        if (shouldMapReduceHighReasoning(effectiveRoutes)) {
          mapReducePasses.push('be-routes');
          process.stderr.write(`  [be-routes] ${effectiveRoutes.length} files — using map-reduce\n`);
          wave2Promises.push(
            runMapReducePass(openai, effectiveRoutes, 'be-routes', (unit, i, total, unitLabel) => passPrompt({
              rubric: isR2Plus ? PASS_BACKEND_RUBRIC : PASS_BACKEND_SYSTEM,
              focusBlock: lineFocusBlock,
              passName: 'be-routes',
              planContent,
              ledgerFile: isR2Plus ? ledgerFile : null,
              impactSet,
              isR2Plus,
              historyBlock,
              codeHeader: '## Code',
              code: unit._context,
              unitLabel,
            }), openaiConfig.backendMaxFilesPerUnit, { renderFor, coverageRecorder })
          );
        } else {
          const beRoutesCode = `${renderFor('be-routes', effectiveRoutes, READ_BUDGETS['be-routes'], !!(isR2Plus && diffMap))}\n\n## Shared Files\n${sharedContext}`;
          const limits = computePassLimits(baseContextChars + beRoutesCode.length, 'high');
          process.stderr.write(`  be-routes: ${effectiveRoutes.length} files → ${limits.maxTokens} tok / ${(limits.timeoutMs/1000).toFixed(0)}s\n`);
          wave2Promises.push(
            safeCallGPT(openai, {
              ...passPrompt({
                rubric: isR2Plus ? PASS_BACKEND_RUBRIC : PASS_BACKEND_SYSTEM,
                focusBlock: lineFocusBlock,
                passName: 'be-routes',
                planContent,
                ledgerFile: isR2Plus ? ledgerFile : null,
                impactSet,
                isR2Plus,
                historyBlock,
                codeHeader: '## Backend ROUTES',
                code: beRoutesCode,
              }),
              schema: PassFindingsSchema,
              schemaName: 'backend_routes_pass',
              reasoning: 'high',
              ...limits,
              passName: 'be-routes'
            }, EMPTY_FINDINGS)
          );
        }
      }
      if (effectiveServices.length > 0) {
        backendPassNames.push('be-services');
        if (shouldMapReduceHighReasoning(effectiveServices)) {
          mapReducePasses.push('be-services');
          process.stderr.write(`  [be-services] ${effectiveServices.length} files — using map-reduce\n`);
          wave2Promises.push(
            runMapReducePass(openai, effectiveServices, 'be-services', (unit, i, total, unitLabel) => passPrompt({
              rubric: isR2Plus ? PASS_BACKEND_RUBRIC : PASS_BACKEND_SYSTEM,
              focusBlock: lineFocusBlock,
              passName: 'be-services',
              planContent,
              ledgerFile: isR2Plus ? ledgerFile : null,
              impactSet,
              isR2Plus,
              historyBlock,
              codeHeader: '## Code',
              code: unit._context,
              unitLabel,
            }), openaiConfig.backendMaxFilesPerUnit, { renderFor, coverageRecorder })
          );
        } else {
          const beServicesCode = renderFor('be-services', effectiveServices, READ_BUDGETS['be-services'], !!(isR2Plus && diffMap));
          const limits = computePassLimits(baseContextChars + beServicesCode.length, 'high');
          process.stderr.write(`  be-services: ${effectiveServices.length} files → ${limits.maxTokens} tok / ${(limits.timeoutMs/1000).toFixed(0)}s\n`);
          wave2Promises.push(
            safeCallGPT(openai, {
              ...passPrompt({
                rubric: isR2Plus ? PASS_BACKEND_RUBRIC : PASS_BACKEND_SYSTEM,
                focusBlock: lineFocusBlock,
                passName: 'be-services',
                planContent,
                ledgerFile: isR2Plus ? ledgerFile : null,
                impactSet,
                isR2Plus,
                historyBlock,
                codeHeader: '## Backend SERVICES',
                code: beServicesCode,
              }),
              schema: PassFindingsSchema,
              schemaName: 'backend_services_pass',
              reasoning: 'high',
              ...limits,
              passName: 'be-services'
            }, EMPTY_FINDINGS)
          );
        }
      }
    } else if (effectiveBackend.length > 0) {
      backendPassNames.push('backend');
      if (shouldMapReduceHighReasoning(effectiveBackend)) {
        mapReducePasses.push('backend');
        process.stderr.write(`  [backend] ${effectiveBackend.length} files — using map-reduce\n`);
        wave2Promises.push(
          runMapReducePass(openai, effectiveBackend, 'backend', (unit, i, total, unitLabel) => passPrompt({
            rubric: isR2Plus ? PASS_BACKEND_RUBRIC : PASS_BACKEND_SYSTEM,
            focusBlock: lineFocusBlock,
            passName: 'backend',
            planContent,
            ledgerFile: isR2Plus ? ledgerFile : null,
            impactSet,
            isR2Plus,
            historyBlock,
            codeHeader: '## Code',
            code: unit._context,
            unitLabel,
          }), openaiConfig.backendMaxFilesPerUnit, { renderFor, coverageRecorder })
        );
      } else {
        const backendCode = `${renderFor('backend', effectiveBackend, READ_BUDGETS.backend, !!(isR2Plus && diffMap))}\n\n## Shared Files\n${sharedContext}`;
        const limits = computePassLimits(baseContextChars + backendCode.length, 'high');
        process.stderr.write(`  backend: ${effectiveBackend.length} files → ${limits.maxTokens} tok / ${(limits.timeoutMs/1000).toFixed(0)}s\n`);
        wave2Promises.push(
          safeCallGPT(openai, {
            ...passPrompt({
              rubric: isR2Plus ? PASS_BACKEND_RUBRIC : PASS_BACKEND_SYSTEM,
              focusBlock: lineFocusBlock,
              passName: 'backend',
              planContent,
              ledgerFile: isR2Plus ? ledgerFile : null,
              impactSet,
              isR2Plus,
              historyBlock,
              codeHeader: '## Backend Implementation Files',
              code: backendCode,
            }),
            schema: PassFindingsSchema,
            schemaName: 'backend_pass',
            reasoning: 'high',
            ...limits,
            passName: 'backend'
          }, EMPTY_FINDINGS)
        );
      }
    }
  } else {
    process.stderr.write(`  backend SKIPPED (--passes)\n`);
  }

  const runFrontend = shouldRunPass('frontend');
  // M6 (code-audit r1): dispatch and passRegistry used to check different
  // predicates (this flag vs bare runFrontend) — a pass can be "on" via
  // --passes but have zero frontend files, in which case no model call
  // happens and the registry must not report it as having ran.
  const frontendWillRun = runFrontend && effectiveFrontend.length > 0;
  if (frontendWillRun) {
    if (shouldMapReduceHighReasoning(effectiveFrontend)) {
      mapReducePasses.push('frontend');
      process.stderr.write(`  [frontend] ${effectiveFrontend.length} files — using map-reduce\n`);
      wave2Promises.push(
        runMapReducePass(openai, effectiveFrontend, 'frontend', (unit, i, total, unitLabel) => passPrompt({
          rubric: isR2Plus ? PASS_FRONTEND_RUBRIC : PASS_FRONTEND_SYSTEM,
          focusBlock: lineFocusBlock,
          passName: 'frontend',
          planContent,
          ledgerFile: isR2Plus ? ledgerFile : null,
          impactSet,
          isR2Plus,
          historyBlock,
          codeHeader: '## Code',
          code: unit._context,
          unitLabel,
        }), openaiConfig.frontendMaxFilesPerUnit, { renderFor, coverageRecorder })
      );
    } else {
      const frontendCode = `${renderFor('frontend', effectiveFrontend, READ_BUDGETS.frontend, !!(isR2Plus && diffMap))}\n\n## Shared Files\n${sharedContext}`;
      const limits = computePassLimits(baseContextChars + frontendCode.length, 'high');
      process.stderr.write(`  frontend: ${effectiveFrontend.length} files → ${limits.maxTokens} tok / ${(limits.timeoutMs/1000).toFixed(0)}s\n`);
      wave2Promises.push(
        safeCallGPT(openai, {
          ...passPrompt({
            rubric: isR2Plus ? PASS_FRONTEND_RUBRIC : PASS_FRONTEND_SYSTEM,
            focusBlock: lineFocusBlock,
            passName: 'frontend',
            planContent,
            ledgerFile: isR2Plus ? ledgerFile : null,
            impactSet,
            isR2Plus,
            historyBlock,
            codeHeader: '## Frontend Implementation Files',
            code: frontendCode,
          }),
          schema: PassFindingsSchema,
          schemaName: 'frontend_pass',
          reasoning: 'high',
          ...limits,
          passName: 'frontend'
        }, EMPTY_FINDINGS)
      );
    }
  } else if (!runFrontend) {
    process.stderr.write(`  frontend SKIPPED (--passes)\n`);
  }

  if (wave2Promises.length === 0) {
    wave2Promises.push(Promise.resolve({ result: EMPTY_FINDINGS, usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 }, latencyMs: 0 }));
  }
  const wave2Results = await Promise.all(wave2Promises);
  roundCanary.resolve(wave2Results, [...backendPassNames, 'frontend']); // strips canary findings BEFORE ledger suppression
  const backendResults = wave2Results.slice(0, backendPassNames.length);
  const frontendResult = wave2Results[backendPassNames.length] ?? { result: EMPTY_FINDINGS, usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 }, latencyMs: 0 };
  cacheWaveResults([...backendPassNames, 'frontend'], wave2Results);

  // 4. Wave 3: Sustainability (reasoning: medium)
  let sustainResult;
  const runSustainability = shouldRunPass('sustainability');
  if (runSustainability) {
    const sustainFiles = inScope(found);

    process.stderr.write(`\n── Wave 3: Sustainability (reasoning: medium) ──\n`);

    if (shouldMapReduce(sustainFiles)) {
      mapReducePasses.push('sustainability');
      process.stderr.write(`  [sustainability] ${sustainFiles.length} files — using map-reduce\n`);
      // Fix #3: Pass changedFileSet so unchanged map units skip retries
      const changedFileSet = changedFiles.length > 0 ? new Set(changedFiles.map(normalizePath)) : null;
      sustainResult = await runMapReducePass(openai, sustainFiles, 'sustainability', (unit, i, total, unitLabel) => passPrompt({
        rubric: isR2Plus ? PASS_SUSTAINABILITY_RUBRIC : PASS_SUSTAINABILITY_SYSTEM,
        focusBlock: lineFocusBlock,
        passName: 'sustainability',
        planContent,
        ledgerFile: isR2Plus ? ledgerFile : null,
        impactSet,
        isR2Plus,
        historyBlock,
        codeHeader: '## Code',
        code: unit._context,
        unitLabel,
      }), Infinity, { changedFileSet, renderFor, coverageRecorder });
    } else {
      const sustainCode = renderFor('sustainability', sustainFiles, READ_BUDGETS.sustainability, !!(isR2Plus && diffMap));
      const sustainContextChars = baseContextChars + sustainCode.length;
      const sustainLimits = computePassLimits(sustainContextChars, 'medium');
      process.stderr.write(`  ${sustainFiles.length} files → ${sustainLimits.maxTokens} tok / ${(sustainLimits.timeoutMs/1000).toFixed(0)}s\n`);

      sustainResult = await safeCallGPT(openai, {
        ...passPrompt({
          rubric: isR2Plus ? PASS_SUSTAINABILITY_RUBRIC : PASS_SUSTAINABILITY_SYSTEM,
          focusBlock: lineFocusBlock,
          passName: 'sustainability',
          planContent,
          ledgerFile: isR2Plus ? ledgerFile : null,
          impactSet,
          isR2Plus,
          historyBlock,
          codeHeader: '## All Implementation Files',
          code: sustainCode,
        }),
        schema: SustainabilityPassSchema,
        schemaName: 'sustainability_pass',
        reasoning: 'medium',
        ...sustainLimits,
        passName: 'sustainability'
      }, EMPTY_SUSTAIN);
    }
  } else {
    process.stderr.write(`\n── Sustainability SKIPPED (--passes) ──\n`);
    sustainResult = { result: EMPTY_SUSTAIN, usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 }, latencyMs: 0 };
  }

  cachePassResult('sustainability', sustainResult);

  // 4.5 Wave 4: Quickfix design-shortcut detector (reasoning: low — pattern match, not deep semantic)
  // Plan: docs/plans/brainstorm-quickfix-v1.md §B2.
  let quickfixResult;
  const EMPTY_QUICKFIX = { pass_name: 'quickfix', findings: [], summary: 'Pass skipped.' };
  const runQuickfix = shouldRunPass('quickfix');
  if (runQuickfix) {
    const qfFiles = inScope(found);
    process.stderr.write(`\n── Wave 4: Quickfix design-shortcuts (reasoning: low) ──\n`);
    const PASS_QUICKFIX_SYSTEM_LOCAL = getPassPrompt('quickfix');
    const qfRubric = PASS_QUICKFIX_SYSTEM_LOCAL;  // pass full prompt for low-reasoning consistency
    const qfCode = renderFor('quickfix', qfFiles, READ_BUDGETS.quickfix, !!(isR2Plus && diffMap));
    const qfContextChars = baseContextChars + qfCode.length;
    const qfLimits = computePassLimits(qfContextChars, 'low');
    process.stderr.write(`  ${qfFiles.length} files → ${qfLimits.maxTokens} tok / ${(qfLimits.timeoutMs/1000).toFixed(0)}s\n`);
    quickfixResult = await safeCallGPT(openai, {
      ...passPrompt({
        rubric: qfRubric,
        focusBlock: lineFocusBlock,
        passName: 'quickfix',
        planContent,
        ledgerFile: isR2Plus ? ledgerFile : null,
        impactSet,
        isR2Plus,
        historyBlock,
        codeHeader: '## All Implementation Files',
        code: qfCode,
      }),
      schema: QuickfixPassSchema,
      schemaName: 'quickfix_pass',
      reasoning: 'low',
      ...qfLimits,
      passName: 'quickfix'
    }, EMPTY_QUICKFIX);
    // Force is_quick_fix:true on every finding from this pass (defence — prompt asks but model may forget)
    if (quickfixResult?.result?.findings) {
      quickfixResult.result.findings = quickfixResult.result.findings.map(f => ({ ...f, is_quick_fix: true }));
    }
  } else {
    process.stderr.write(`\n── Quickfix SKIPPED (--passes) ──\n`);
    quickfixResult = { result: EMPTY_QUICKFIX, usage: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 }, latencyMs: 0 };
  }
  cachePassResult('quickfix', quickfixResult);

  const { runDuplication, duplicationResult, runAdjacency, adjacencyResult } = await runDiffWaves({
    openai, ctx, shouldRunPass, passPrompt, changedFiles, auditBaseCommit,
    focusBlock, planContent, historyBlock, ledgerFile, impactSet, isR2Plus,
  });

  // 5. Merge all pass results with semantic dedup
  const totalLatency = Date.now() - totalStart;

  // ── Phase 4 finalization (legacy-production-audit-decomposition) ────────
  // Delegates to finding-assembly.mjs (4b) -> run-telemetry.mjs (4d) ->
  // run-persistence.mjs (4c) via the thin run-finalization.mjs coordinator.
  // `writeOutcomes` is the SAME tally declared at the top of this function: pre-wave writes (audit.planLink,
  // audit.diffComplexity) already accumulated into it and it keeps accumulating through 4d/4c — never a fresh object.
  const finalizationData = {
    ctx, round, planFile, planContent, strictLint, changedFiles, impactSet,
    totalLatency, diffLinesChanged, diffFilesChanged, sessionCacheHit, mapReducePasses,
    ledgerFile, noLedger, ledger, ledgerStats, ledgerInvalidEntryCount, suppressionUnavailable,
    fpTracker, cloudFpPolicy, cloudRunId, cloudRepoId, noCloudRecording, learningWritesAllowed,
    bandit, debtLedger, debtContext, debtEventsPath, newlyEscalated, debtRunId, rulingRecheck,
    toolFindings, toolCapability, allPaths, found, missing, subjectFiles,
    runStructure, structureResult, runWiring, wiringResult, backendPassNames, backendResults,
    frontendWillRun, frontendResult, runSustainability, sustainResult, runQuickfix, quickfixResult,
    runDuplication, duplicationResult, runAdjacency, adjacencyResult,
    archState, archResult, orphanState, orphanResult, eventWiringState, eventWiringResult,
    isR2Plus, allowInfraScope, canary: roundCanary.outcome(),
    coverageInput: makeCoverageInput({ recorder: coverageRecorder, coverageChanged, changedFiles, fileFilter, coverageExcluded, diffMap, toolCapability, noTools, requiredSubjects }),
  };
  setChunkingObserver(null);
  const { mergedResult } = await finalizeRun(finalizationData, writeOutcomes);
  return mergedResult;
}

// Test-export gate — mirrors openai-audit.mjs's `__testExports` /
// `AUDIT_EXPORTS_FOR_TESTS` pattern (audit-orchestrator-hardening plan).
// Exposes internals this file doesn't otherwise export, for Tier-1
// deterministic unit tests. Production runs never set the env var, so this
// export is `undefined` and the test scaffolding is dead code at runtime.
// initResultCache/cachePassResult/cleanupCache/collectReducePassStatuses
// (pass-result-cache.mjs) and runMapReducePass/decideSeed
// (map-reduce-scheduler.mjs) are gone from this object — their test
// consumers now import them directly from their new modules
// (legacy-production-audit-decomposition Phases 1-2). The remaining fields
// stay here until their own phase extracts them.
// resolveOrphanScopeRefs/runOrphanIntroducedPass (orphan-pass.mjs) and
// writeLearningState (robustness.mjs) are gone from this object — their test
// consumers now import them directly from their new modules
// (legacy-production-audit-decomposition Phase 3). validateLedgerForR2/
// buildSuppressionStats (run-persistence.mjs), classifyShadowFailureSafe
// (run-telemetry.mjs) and dedupReplacementId (finding-assembly.mjs) are gone
// too, same reason (Phase 4) — their test consumers now import them directly.
// The remaining fields stay here until their own phase extracts them.
export const __testExports = process.env.AUDIT_EXPORTS_FOR_TESTS === '1'
  ? {
      // Now the single definition of --files scope for all six quality passes,
      // so its semantics are worth pinning directly rather than inferring from
      // six call sites.
      scopeToFileFilter,
    }
  : undefined;
