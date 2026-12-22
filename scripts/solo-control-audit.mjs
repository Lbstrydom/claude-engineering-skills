#!/usr/bin/env node
/**
 * @fileoverview Solo author-model control ("arm S") — the NULL-HYPOTHESIS baseline
 * the A/B/C code-audit experiment lacks. A/B/C all compare heavyweight EXTERNAL
 * auditor pipelines against each other; none measures what the author-class model
 * (Sonnet-5) catches reviewing the same diff COLD, solo, with no GPT/OSS/Gemini
 * layer. If Sonnet-solo recovers most externally-accepted findings AND surfaces
 * real ones the apparatus missed, the external stack needs justification; if
 * external-only accepted findings dominate, it earns its keep.
 *
 * Design (from /brainstorm --with-gemini, 2026-07-04 — sessions 1783178984262 +
 * 1783179213097). Deliberately an OFFLINE script over the ledger diffs, NOT a 4th
 * arm in the shared-stage shadow harness (audit-shadow.mjs), for three reasons the
 * two external models converged on:
 *   1. COLD-DIFF, not in-context self-review — isolates author bias from context-
 *      window pollution; the true sibling to A/B/C (same frozen artifact + audit
 *      framing). In-context "did the coding session catch itself" is a later study.
 *   2. BLIND UNION RE-ADJUDICATION by a HUMAN — the existing accept/dismiss labels
 *      were produced BY the external pipeline, so grading S against them makes S a
 *      structural subset of the incumbent. `merge` emits a source-stripped, shuffled
 *      sheet; a human labels it; `score` unblinds. No LLM judge (Claude-judging-
 *      Claude / model-preference bias).
 *   3. PARALLEL FROZEN-DIFF is an UPPER BOUND on external marginal value (in prod,
 *      self-review would fix bugs first and change what the auditor sees). We do NOT
 *      model the sequential pipeline; we caveat it.
 *
 * FAIRNESS to A/B/C: runs the SAME 5 generation passes the arms run
 * (structure/wiring/backend/frontend/sustainability, from PASS_PROMPTS) with the
 * SAME per-pass system prompt + user-prompt shape as audit-shadow.mjs::runStage,
 * differing only in the model (Sonnet via the author-model backend) and the absence
 * of any downstream GPT-round / Gemini gate. Known asymmetries (caveated, not
 * corrected — smallest honest version): (a) input is the commit diff with `-W`
 * whole-function context, not the arms' full audit-context assembly; (b) no
 * extended-thinking effort parity with the arms' PASS_REASONING tiers.
 *
 * Outputs live under .audit-loop/solo-control/ (gitignored — category-A derived
 * artifact: a function of DB + git + an LLM call, not committed source).
 *
 * Usage:
 *   node scripts/solo-control-audit.mjs run   [--model <id>] [--label <S-x>] [--commits <sha,sha> | --corpus <path>] [--max-chars N] [--repeats N] [--sdk] [--resume]
 *                                             [--reasoning-effort <tier>] [--budget-usd N]
 *     --label is REQUIRED for any non-anthropic recipient (exp-5); optional for anthropic (auto-derived, unchanged).
 *     --corpus <path>: exp-5 pre-registered corpus JSON, filtered to entries eligible for the resolved recipient.
 *     --reasoning-effort: validated per recipient (anthropic low|medium|high|xhigh|max; deepseek low|high|max) — see REASONING_TIERS.
 *     --budget-usd: experiment-wide ceiling read from the shared call ledger before every cell (default 350).
 *   node scripts/solo-control-audit.mjs apparatus --commits <sha,sha> | --corpus <path> [--max-chars N] [--gpt-model <id>] [--gate-model <id>]
 *                                             [--gate-reasoning-effort <tier>] [--gate-only] [--resume] [--budget-usd N]
 *     --gpt-model defaults to the CONCRETE gpt-5.6-terra pin (never latest-gpt — the live catalog would silently upgrade it).
 *   node scripts/solo-control-audit.mjs score [--decide]   (--decide: exp-5 decision over the call ledger; drops partial commits cohort-wide)
 *   node scripts/solo-control-audit.mjs apparatus-bc --commits <sha,sha> [--max-chars N] [--force]
 *   node scripts/solo-control-audit.mjs merge [--severity high[,medium,low]] [--commits <sha,sha>]
 *                                             [--kd-candidates] [--medium-sample N] [--seed N] [--allow-apparatus-gaps] [--allow-unmeasured] [--overwrite-labeled]
 *   node scripts/solo-control-audit.mjs score
 *   node scripts/solo-control-audit.mjs judge-gpt [--csv <path>] [--out <name>] [--model <id>] [--batch-size N] [--max-diff-chars N]
 *   node scripts/solo-control-audit.mjs --selfcheck-relocation
 *
 * Multi-model: run `run` once per author model (e.g. --model claude-sonnet-5, then
 * --model claude-fable-5). Each writes S-findings-<label>.json (arm S-sonnet /
 * S-fable). `merge` unions ALL of them + the apparatus (A) into one blind sheet;
 * `score` reports each solo arm vs the apparatus AND against each other (the cost-
 * frontier three-way: clean Sonnet vs the apparatus vs clean Fable).
 *
 * Severity tiers (merge, all additive/opt-in beyond the HIGH default — converged
 * design from /brainstorm --with-gemini, 2026-07-06; HIGH-only alone was found
 * structurally biased by both external models):
 *   --severity high        (default) the auto-include tier — every cluster counted
 *                           directly via scoreArms.
 *   --kd-candidates         ADDS any-severity findings whose (commit,file) plausibly
 *                           match a curated docs/experiments/.../known-defects.json
 *                           rubric — recall-biased (path overlap only), protects the
 *                           one metric with real ground truth from a severity cutoff.
 *   --medium-sample <N>     ADDS a stratified, capped, seeded sample of N MEDIUM-only
 *                           clusters (commit x multi-arm strata) — Horvitz-Thompson-
 *                           weighted with a bootstrap 95% CI in `score`, not counted
 *                           directly (it's a sample, not the full population).
 *
 * @module scripts/solo-control-audit
 */

import './lib/help-guard-run.mjs'; import './lib/load-env.mjs'; // load repo-local .env (CLAUDE_BACKEND, AUDIT_DB_URL, keys)

import { assertResumableBackend, resumeArmFile, gateCellState } from './lib/solo-control/completion.mjs';
import fs from 'node:fs';
import {
  OUT_DIR,
  optOrDie,
  policyOrDie,
  STAGE_TYPE,
  armLabelFor,
  sFindingsPath,
  repoIdentityFor,
  PASSES,
  budgetBreached,
  recordCall,
  CALL_LEDGER_PATH,
  runClaudeGateReview,
  runGptGateReview,
  runGeminiReview,
  buildGateReviewPrompt,
  geminiUsageOrNull,
} from './lib/solo-control/run-env.mjs';
import { argOption, hasFlag, log, finishAndExit } from './lib/cli-io.mjs';
import { resolveModel, resolveDeepseekCreds } from './lib/model-resolver.mjs';
import { resolveMistralCreds } from './lib/solo-control/cold-pass-support.mjs';
import {
  positiveInt,
  nonNegativeNumber,
  assertResumableProvenance,
  budgetStopLine,
  findingsDigest,
} from './lib/solo-control/hardening-guards.mjs';
import { classifyRecipient } from './lib/solo-control/recipient.mjs';
import { assertReasoningTier, REASONING_TIERS } from './lib/solo-control/cold-pass-support.mjs';
import { loadCorpus, entriesEligibleForRecipient } from './lib/solo-control/corpus.mjs';
import { resolveShadowArmsWithToggle } from './lib/arm-eval/toggle.mjs';
import { discoverCommits, partitionDiscoveredRows } from './lib/solo-control/store-queries.mjs';
import { resumedOut, authorizeAll } from './lib/solo-control/run-guards.mjs';
import { createAnthropicClient } from './lib/anthropic-client.mjs';
import { locateCommit, treeExists, extractAuditedDiff, extractDiff } from './lib/solo-control/diff-extraction.mjs';
import path from 'node:path';
import { resolveAndAuthorize } from './lib/solo-control/policy.mjs';
import { chunkDiff, continuationMarker } from './lib/solo-control/chunk-diff.mjs';
import { retryBudgetVerdict, fingerprintVerdict, usageUnknownFor } from './lib/solo-control/cell-guards.mjs';
import { readLedger } from './lib/solo-control/ledger.mjs';
import { costFromUsage } from './lib/model-pricing.mjs';
import {
  runPass,
  runDeepseekPass,
  runMistralPass,
  mistralText,
  buildColdPassPrompt,
  ColdPassSchema,
  JSON_CONTRACT,
  sumUsage,
} from './lib/solo-control/cold-pass.mjs';
import { dupHash } from './lib/solo-control/cluster-propose.mjs';
import { atomicWriteFileSync } from './lib/file-io.mjs';
import {
  pregatePath,
  sha256hex,
  creditSharedPassRows,
  runGptPass,
  dedupeFindings,
  gatePath,
  PREGATE_BASE_ARM,
} from './lib/solo-control/apparatus-artifacts.mjs';
import { cmdApparatusBC, cmdSonnetGeminiRetro, cmdSoloPassRetro } from './lib/solo-control/retro-commands.mjs';
import { cmdMerge, cmdScore, cmdJudgeGpt } from './lib/solo-control/adjudication-commands.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';

// ── subcommands ──────────────────────────────────────────────────────────────

/** Pure resume/incremental decision (tests/solo-control-dispatch.test.mjs):
 * which requested units still need a run, given what perCommit already
 * records as 'ran'. Resume key is `unit.resumeKey`, matched against a
 * perCommit entry's `unitKey` (falling back to the legacy `.sha` field for
 * entries written before this composite key existed, where `sha` alone WAS
 * the resume key). --force ignores prior coverage entirely; --resume is
 * documented sugar for the (already-incremental) default and additionally
 * refuses to combine with --force (starting over and resuming are opposites). */
function planIncrementalRun({ units, prior, force, resume, backend = null }) {
  if (force && resume) throw new Error('--force and --resume are mutually exclusive (start over vs continue from checkpoint)');
  // The transport is part of the measurement; the rule lives beside the other
  // resume decisions in `solo-control/completion.mjs`.
  assertResumableBackend(prior, backend, force);
  const covered = new Set(force || !prior ? [] : prior.perCommit.filter((c) => c.state === 'ran').map((c) => c.unitKey || c.sha));
  return { commits: units.filter((u) => !covered.has(u.resumeKey)), covered };
}

async function cmdRun() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const modelArg = argOption('model') || 'latest-sonnet';
  // Refresh the live catalog so a sentinel picks up a newly-shipped author model
  // (e.g. Sonnet 5) automatically — same as the heavy audit entry points. Best-
  // effort: offline → silent fallback to the static pool.
  try { const mr = await import('./lib/model-resolver.mjs'); await mr.refreshModelCatalog?.(); } catch { /* offline */ }
  const model = resolveModel(modelArg);
  const maxChars = optOrDie(positiveInt, 'max-chars', '45000'); // per-chunk cap (~11k tok); larger chunks slow claude -p past its timeout
  const commitsArg = argOption('commits');
  const corpusArg = argOption('corpus');
  const force = hasFlag('force');
  const resume = hasFlag('resume');
  // xN arm (the confound-breaker). N sequential samples per pass×chunk. Original
  // design (Gemini-R2-HIGH): a non-zero temperature, because at temp 0 the N samples
  // are identical and collapse to x1; only the sdk backend could set it (cli claude -p
  // can't), so --repeats>1 forces sdk. No recipient takes one any more (see
  // effectiveTemperature); --temperature is parsed only to report it as ignored.
  const repeats = optOrDie(positiveInt, 'repeats', '1'); // 0 / 2.5 / junk used to run silently as a DIFFERENT experiment
  const temperature = repeats > 1 ? Number.parseFloat(argOption('temperature', '1.0')) : null;
  // Diff-size sanity cap: a mega-commit (repo-import / 2000-file initial release)
  // would grind for hours across dozens of chunks. Skip + RECORD (state
  // 'diff-too-large', listed in perCommit — never silently dropped) so scoring can
  // report the defect as unscored-by-refusal rather than missed.
  const maxDiffChars = optOrDie(positiveInt, 'max-diff-chars', '600000');
  // NO-OP since 2026-11-15 (cmdRun is always sdk). Still read so assertKnownFlags
  // keeps accepting it, and logged so a run that passed it knows it was inert.
  const useSdk = hasFlag('sdk');
  const budgetUsd = optOrDie(nonNegativeNumber, 'budget-usd', '350'); // plan §8 ceiling, experiment-wide

  // exp-5: preflight-load the recipient policy ALWAYS (Security Considerations
  // §2 — "missing policy ⇒ refuse", below every entry path, before any client is
  // constructed). Fatal for the whole run: a missing/malformed policy file is an
  // operator setup error, not a per-commit condition.
  const recipientPolicy = policyOrDie();
  const recipient = classifyRecipient(model);

  // --reasoning-effort: validated against THIS recipient's tier table, so a
  // tier the provider would silently alias never lands in the manifest as
  // something it was not (see REASONING_TIERS). Null ⇒ provider default.
  let reasoningEffort;
  try { reasoningEffort = assertReasoningTier(recipient, argOption('reasoning-effort') || null); }
  catch (err) { log(`FATAL: ${err.message}`); process.exit(2); }
  // No recipient takes a temperature (DeepSeek thinking mode ignores it; Claude
  // rejects it, see runPass) — the manifest must not carry a value nobody sent.
  const effectiveTemperature = null;
  if (repeats > 1) {
    log('  note: ' + recipient + ' takes no temperature' + (argOption('temperature') != null ? ` (--temperature ${temperature} ignored)` : '') + ' — the x' + repeats + ' union relies on the model\'s own stochastic decoding; samplingDegenerate will report if the repeats did not vary.');
  }

  // --label: armLabelFor only knows how to derive a distinct label for the
  // Anthropic sub-families (sonnet/opus/haiku/fable) this file's original
  // solo-control experiment uses — every other recipient collapses to the
  // generic 'S' bucket, which is a silent cross-experiment collision, not a
  // cosmetic gap. So --label is required for every NON-anthropic recipient
  // (exp-5's DeepSeek arm and beyond); the pre-existing anthropic-only
  // `solo-control:catchup` npm script and its documented invocation are
  // unaffected (armLabelFor already gives them a safe, distinct label).
  const labelArg = argOption('label');
  if (recipient !== 'anthropic' && !labelArg) {
    log(`FATAL: --label is required for recipient "${recipient}" (armLabelFor has no safe auto-derivation outside the anthropic family — every unlabelled non-anthropic run would collide on the generic "S" bucket).`);
    process.exit(2);
  }

  // Normalize every entry path into ONE `units` shape so the rest of this
  // function doesn't branch per-item. Manual `--commits`/`--corpus` give bare
  // real-commit shas (unchanged legacy shape, `git show` is correct for them —
  // see `extractDiff`'s docstring). Auto-discovery gives
  // `{commitSha, auditedSha, auditedTree}` records needing the dirty/clean-
  // branching `extractAuditedDiff` below (the audited-tree identity fix — a
  // bare `git show <sha>` is wrong when the audit ran against a dirty tree).
  let units, unresolvedIncompleteIdentityCount = 0;
  if (corpusArg) {
    const corpus = loadCorpus(corpusArg, recipientPolicy);
    // entriesEligibleForRecipient returns corpus entry IDS, not shas — map
    // back through the entries themselves to the field this runner needs.
    const eligibleIds = new Set(entriesEligibleForRecipient(corpus, recipient));
    const eligibleEntries = corpus.entries.filter((e) => eligibleIds.has(e.id));
    units = eligibleEntries.map((e) => ({ mode: 'manual', resumeKey: e.sha, commitSha: e.sha, auditedSha: null, auditedTree: null }));
    if (commitsArg) log(`  (--corpus given — ignoring --commits; ${units.length}/${corpus.entries.length} corpus entries are eligible for recipient "${recipient}")`);
  } else if (commitsArg) {
    units = commitsArg.split(',').map((s) => s.trim()).filter(Boolean)
      .map((sha) => ({ mode: 'manual', resumeKey: sha, commitSha: sha, auditedSha: null, auditedTree: null }));
  } else {
    // SELF-GATE on the arm-eval/shadow toggle: the standing policy is "run the
    // solo control WHENEVER the shadow is on". So the audit skills fire
    // `solo-control:catchup` UNCONDITIONALLY (backgrounded) and this no-ops
    // when the toggle is off — the on/off decision lives in ONE place (the
    // toggle), not duplicated in each SKILL. An explicit --commits / --corpus /
    // --force is a manual override that bypasses the gate.
    if (!force) {
      const shadow = resolveShadowArmsWithToggle();
      if (!shadow.enabled) { log('arm-eval/shadow toggle is OFF — solo control no-op (use --force, --commits, or --corpus to run anyway).'); process.exit(0); }
    }
    const discovered = await discoverCommits(STAGE_TYPE);
    unresolvedIncompleteIdentityCount = discovered.unresolvedIncompleteIdentityCount;
    units = discovered.resolved.map((u) => ({ mode: 'discovered', resumeKey: `${u.auditedSha}:${u.auditedTree}`, ...u }));
  }
  if (units.length === 0) { log('No target commits found (no B/C audit-code shadow units yet, or no corpus entries eligible for this recipient).'); process.exit(0); }
  if (unresolvedIncompleteIdentityCount > 0) {
    log(`⚠ ${unresolvedIncompleteIdentityCount} B/C shadow row(s) lack audited_sha and/or audited_tree — excluded (unresolved-incomplete-identity), not audited.`);
  }

  // The -xN suffix disambiguates AUTO-DERIVED labels (S-sonnet vs S-sonnet-x3).
  // An explicit --label is the operator naming the arm — exp-5's registry says
  // `--label C --repeats 3` and scores arm "C", not "C-x3".
  const baseLabel = armLabelFor(model, labelArg);
  const label = (!labelArg && repeats > 1) ? `${baseLabel}-x${repeats}` : baseLabel;
  const dest = sFindingsPath(label);

  // INCREMENTAL accumulation (standing-policy use): merge onto any prior file for
  // this arm and skip commits already successfully audited, so repeated/scheduled
  // runs only cover NEW shadow commits and data grows monotonically. `--force`
  // re-audits everything; `--resume` is the same skip logic, named explicitly for
  // the "continuing an interrupted run" case (mutually exclusive with --force).
  const prior = fs.existsSync(dest) ? JSON.parse(fs.readFileSync(dest, 'utf8')) : null;
  let plan;
  // The transport this run will use, in the same spelling `provenance.backend`
  // records, so the guard compares like with like rather than a normalised
  // form that would silently agree.
  const plannedBackend = recipient === 'anthropic' ? 'sdk' : recipient;
  try {
    plan = planIncrementalRun({ units, prior, force, resume, backend: plannedBackend });
    assertResumableProvenance(prior, { resolvedModel: model, reasoningEffort: reasoningEffort ?? null, repeats, maxChars }, force);
  } catch (err) { log(`FATAL: ${err.message}`); process.exit(2); }
  const { commits, covered } = plan;
  const requestedCommitShas = units.map((u) => u.commitSha);
  const out = resumedOut(prior, { force, fresh: { armLabel: label, model, modelArg, stageType: STAGE_TYPE, generatedFor: requestedCommitShas, findings: [], perCommit: [] }, rerunShas: commits.map((u) => ({ sha: u.commitSha, unitKey: u.resumeKey })), patch: { model, modelArg, generatedFor: [...new Set([...(prior?.generatedFor || []), ...requestedCommitShas])] } });
  out.armLabel = label;
  out.manifest = { ...(out.manifest || {}), resolvedModel: model, recipient, systemFingerprint: (out.manifest && out.manifest.systemFingerprint) || null };

  if (commits.length === 0) { log(`All ${units.length} commit(s) already covered for ${label} — nothing to do (use --force to re-audit).`); process.exit(0); }

  // ── recipient-specific client construction (AFTER the policy preflight
  // above, BEFORE any per-commit dispatch — no client for a refused recipient
  // is ever constructed) ─────────────────────────────────────────────────────
  // ALWAYS `sdk` since 2026-11-15: every pass passes `system`, which cli accepts
  // and then outranks with its own agent persona, so the former `undefined`
  // default recorded conformance misses that were transport failures — on a
  // spend-bearing harness whose rows are compared ACROSS arms. The seam now
  // throws on `system`. Cost: these runs bill ANTHROPIC_API_KEY instead of
  // Max-20x credit; accepted, since an arm answering off-contract has no value
  // at any price. `--sdk` survives as a logged no-op.
  const backend = 'sdk';
  let anthropicClient = null, deepseekClient = null, mistralClient = null;
  if (recipient === 'anthropic') {
    // LITERAL, not forwarded through `backend`: anthropic:pin:gate cannot check
    // a variable, so accepting `{ backend }` would be accepting a bare claim.
    try { anthropicClient = await createAnthropicClient({ backend: 'sdk' }); }
    catch (err) {
      log(`FATAL: cannot create the sdk client: ${err.message}`);
      log('  This arm is sdk-only (every pass sends `system`, which cli cannot honour), so ANTHROPIC_API_KEY or an Azure Claude route is required.');
      process.exit(2);
    }
  } else if (recipient === 'deepseek') {
    const { createOpenAIClient } = await import('./lib/openai-client.mjs');
    const creds = resolveDeepseekCreds();
    if (!creds.apiKey) { log('FATAL: recipient "deepseek" needs DEEPSEEK_API_KEY.'); process.exit(2); }
    deepseekClient = await createOpenAIClient({ oss: { baseURL: creds.baseUrl, apiKey: creds.apiKey } });
  } else if (recipient === 'mistral') {
    const { createOpenAIClient } = await import('./lib/openai-client.mjs');
    const creds = resolveMistralCreds();
    if (!creds.apiKey) { log('FATAL: recipient "mistral" needs MISTRAL_API_KEY.'); process.exit(2); }
    mistralClient = await createOpenAIClient({ oss: { baseURL: creds.baseUrl, apiKey: creds.apiKey } });
  } else {
    log(`FATAL: recipient "${recipient}" has no cold-dispatch adapter wired in cmdRun yet (only anthropic/deepseek/mistral today).`);
    process.exit(2);
  }
  log(`Solo control — arm=${label} · model=${model} (${modelArg}) · recipient=${recipient}, ${commits.length} new commit(s)${covered.size ? ` (${covered.size} already covered)` : ''}${repeats > 1 ? ` · repeats=${repeats} temp=${effectiveTemperature ?? 'n/a'}` : ''}${reasoningEffort ? ` · effort=${reasoningEffort}` : ''}${useSdk ? ' · --sdk (no-op: always sdk)' : ''} · backend=sdk · budget=$${budgetUsd}, stage=${STAGE_TYPE}`);

  // Provenance (§12.5): pin what actually ran so the experiment is reproducible + fair.
  out.provenance = {
    repeats, temperature: effectiveTemperature,
    temperatureNote: repeats > 1 ? `${recipient} takes no temperature; variance is the model's own stochastic decoding (see samplingDegenerate)` : null,
    reasoningEffort: reasoningEffort ?? null,
    backend: recipient === 'anthropic' ? backend : recipient, maxChars, resolvedModel: model, budgetUsd,
  };
  out.usage = { input_tokens: out.usage?.input_tokens || 0, output_tokens: out.usage?.output_tokens || 0 };
  const tokensBefore = { ...out.usage };
  let samplingVariedUnits = 0, samplingTotalUnits = 0;

  for (const unit of commits) {
    const sha = unit.commitSha; // display/label — the join key `cmdMerge`/`fetchExternalFindings` expect, unchanged
    const short = sha.slice(0, 8);
    const ledgerUnit = unit.mode === 'discovered' ? unit.resumeKey : null; // manual commits keep their cell ids
    const root = locateCommit(unit.auditedSha || sha);
    if (!root) { log(`  ${short}: NOT FOUND in any local repo root — skipped`); out.perCommit.push({ sha, unitKey: unit.resumeKey, state: 'not-found' }); continue; }
    if (unit.mode === 'discovered' && !treeExists(root, unit.auditedTree)) {
      log(`  ${short}: audited_tree ${unit.auditedTree.slice(0, 8)} not resolvable in ${path.basename(root)} — skipped (unresolved-object-missing)`);
      out.perCommit.push({ sha, unitKey: unit.resumeKey, state: 'unresolved-object-missing' });
      continue;
    }

    // exp-5 recipient-policy check — per commit, so a run spanning REPO_ROOTS
    // that resolve to different repos is authorized (or refused) individually,
    // never blanket-approved off the first commit's repo.
    const repoIdentity = repoIdentityFor(root);
    try { resolveAndAuthorize({ model, repoIdentity, policy: recipientPolicy }); }
    catch (err) { log(`  ${short}: POLICY REFUSED (${err.message}) — skipped, not sent`); out.perCommit.push({ sha, unitKey: unit.resumeKey, repo: path.basename(root), state: 'policy-refused', error: err.message }); continue; }

    let ext;
    try { ext = unit.mode === 'discovered' ? extractAuditedDiff(root, unit) : extractDiff(root, sha); }
    catch (err) {
      if (String(err?.message).includes('[egress-gate]')) { log(`  ${short}: EGRESS REFUSAL (${err.message}) — skipped, not sent`); out.perCommit.push({ sha, unitKey: unit.resumeKey, state: 'egress-refused' }); continue; }
      log(`  ${short}: diff extraction failed (${err.message}) — skipped`); out.perCommit.push({ sha, unitKey: unit.resumeKey, state: 'diff-error', error: err.message }); continue;
    }
    if (!ext.diff) { log(`  ${short}: no auditable (non-sensitive) files — skipped`); out.perCommit.push({ sha, unitKey: unit.resumeKey, state: 'no-clean-files', skippedSensitive: ext.skippedSensitive }); continue; }
    if (ext.diff.length > maxDiffChars) {
      log(`  ${short}: diff ${ext.diff.length} chars exceeds --max-diff-chars ${maxDiffChars} — RECORDED as diff-too-large (unscored-by-refusal, not missed)`);
      out.perCommit.push({ sha, unitKey: unit.resumeKey, repo: path.basename(root), state: 'diff-too-large', diffChars: ext.diff.length });
      continue;
    }
    const chunks = chunkDiff(ext.diff, maxChars);
    log(`  ${short}: ${path.basename(root)} · ${ext.files.length} file(s) · ${ext.diff.length} chars${chunks.length > 1 ? ` · ${chunks.length} chunks` : ''}${ext.skippedSensitive.length ? ` · ${ext.skippedSensitive.length} sensitive skipped` : ''}`);

    // 5 passes × N chunks, unioned + deduped by _dup so a finding re-raised across
    // chunks/passes counts once (light map-reduce — full coverage, no truncation bias).
    const seen = new Set();
    let commitFindings = 0;
    const commitConformance = {}; // passName -> {attempts, misses} — surfaced in perCommit
    // for post-hoc eval: a temperature-driven conformance miss degrades to 0
    // findings for that repeat (never crashes), but a skewed miss rate on one pass
    // should be visible in scoring, not silently absorbed as "the model found less".
    let fingerprintDrift = false;
    let providerErrorCells = 0;
    let budgetHit = null;
    cells: for (const passName of PASSES) {
      for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
        const chunk = chunks[chunkIndex];
        // xN: N sequential samples per pass×chunk (never concurrent — Gemini-R1-MEDIUM,
        // avoids 429s). Union their findings; detect sampling degeneracy.
        const rawTexts = [];
        const findings = [];
        for (let rep = 0; rep < repeats; rep++) {
          // Budget ceiling at the preflight of EVERY cell (plan §8) — this cell is
          // recorded as provider-error, the commit as budget-exceeded (a partial,
          // so score drops it cohort-wide), and the run stops. Never spent past.
          budgetHit = budgetBreached(budgetUsd);
          if (budgetHit) {
            recordCall({ arm: label, unit: ledgerUnit, commit: sha, purpose: 'pass', pass: passName, chunkIndex, repeatIndex: rep, resolvedModel: model, recipient, usage: null, state: 'provider-error' });
            break cells;
          }
          const beforeRetry = (u, noUsage, timedOutUsage) => retryBudgetVerdict(readLedger(CALL_LEDGER_PATH), budgetUsd, u, model, costFromUsage, { replyWithoutUsage: noUsage, timedOutUsage });
          const r = recipient === 'anthropic'
            ? await runPass(anthropicClient, model, passName, chunk, { reasoningEffort, beforeRetry })
            : recipient === 'mistral'
              ? await runMistralPass(mistralClient, model, passName, chunk, { beforeRetry })
              : await runDeepseekPass(deepseekClient, model, passName, chunk, { reasoningEffort, beforeRetry });
          // Onto the file itself, so this commit's checkpoint carries the tokens it paid for.
          if (r.usage) { out.usage.input_tokens += r.usage.input_tokens || 0; out.usage.output_tokens += r.usage.output_tokens || 0; }
          if (r.rawText != null) rawTexts.push(r.rawText);
          // A provider error (no reply on any attempt) is an UNMEASURED cell, not a conformance miss: it must not
          // enter the miss-rate denominator, and the commit below reads provider-error so a resume re-runs it.
          if (r.providerError) providerErrorCells++;
          else { const cc = (commitConformance[passName] ||= { attempts: 0, misses: 0 }); cc.attempts++; if (r.conformanceMiss) cc.misses++; }

          // DeepSeek fingerprint pin (plan §2/§8) — see fingerprintVerdict: the first fingerprint seeds the pin, a drifted OR
          // missing one refuses just this cell (provider-error, findings discarded), never crashes the run or mixes snapshots.
          let cellState = r.providerError ? 'provider-error' : r.conformanceMiss ? 'conformance-miss' : 'ok';
          const fp = r.providerError ? { pin: out.manifest.systemFingerprint, refuse: null } : fingerprintVerdict({ recipient, pinned: out.manifest.systemFingerprint, got: r.systemFingerprint });
          out.manifest.systemFingerprint = fp.pin;
          if (fp.refuse) {
            log(`      ⚠ FINGERPRINT ${fp.refuse === 'missing' ? 'MISSING' : 'DRIFT'} on ${passName} chunk ${chunkIndex} rep ${rep}: manifest pinned "${out.manifest.systemFingerprint}", got "${r.systemFingerprint ?? ''}" — refusing this cell, not mixing snapshots.`);
            cellState = 'provider-error';
            fingerprintDrift = true;
          }
          recordCall({
            arm: label, unit: ledgerUnit, commit: sha, purpose: 'pass', pass: passName, chunkIndex, repeatIndex: rep,
            resolvedModel: model, recipient, usage: r.usage, state: cellState, usageUnknown: usageUnknownFor(r, fp), timedOutUsage: r.timedOutUsage,
          });
          if (r.budgetStop) { budgetHit = budgetBreached(budgetUsd) || { spentUsd: 0, reason: 'unmeasured', unmeasured: 1, complete: false }; break cells; }
          if (cellState !== 'provider-error') findings.push(...r.findings);
        }
        if (repeats > 1) {
          samplingTotalUnits++;
          if (new Set(rawTexts).size > 1) samplingVariedUnits++; // outputs actually varied
        }
        for (const f of findings) {
          const file = f.section || (ext.files[0] || '');
          const h = dupHash(f.category, file, f.detail);
          if (seen.has(h)) continue;
          seen.add(h);
          out.findings.push({
            commit: sha, unitKey: unit.resumeKey, repo: path.basename(root), model, pass: passName,
            severity: f.severity, category: f.category, section: file,
            detail: f.detail, risk: f.risk, recommendation: f.recommendation,
            is_quick_fix: !!f.is_quick_fix, importance: f.importance ?? null, pre_existing: f.pre_existing ?? null, newly_reachable: f.newly_reachable ?? null, _dup: h,
          });
          commitFindings++;
        }
      }
    }
    const misses = Object.values(commitConformance).reduce((a, c) => a + c.misses, 0);
    const attempts = Object.values(commitConformance).reduce((a, c) => a + c.attempts, 0);
    log(`      → ${commitFindings} finding(s)${misses ? ` (${misses}/${attempts} conformance misses — see perCommit.conformanceByPass)` : ''}`);
    const state = budgetHit ? 'budget-exceeded' : (fingerprintDrift || providerErrorCells) ? 'provider-error' : 'ran';
    out.perCommit.push({
      sha, unitKey: unit.resumeKey, repo: path.basename(root), state, findings: commitFindings,
      chunks: chunks.length, skippedSensitive: ext.skippedSensitive, conformanceByPass: commitConformance,
      // The DENOMINATOR score's completion check derives cell-completeness
      // against (plan §3 "Execution contract"): passes × chunks × repeats for
      // THIS commit — a structural fact only the runner knows.
      expectedCells: PASSES.length * chunks.length * repeats,
      ...(fingerprintDrift ? { error: 'fingerprint-drift' } : providerErrorCells ? { error: `${providerErrorCells} cell(s) got no provider reply` } : {}),
      ...(budgetHit ? { error: 'budget', spentUsd: budgetHit.spentUsd } : {}),
    });
    // Per-commit checkpoint (matches cmdApparatus's existing pattern) — a run
    // spanning many commits survives an interruption having lost at most the
    // ONE commit in flight, not everything since the last invocation.
    atomicWriteFileSync(dest, JSON.stringify(out, null, 2));
    if (budgetHit) {
      log(budgetStopLine(budgetHit, budgetUsd, short));
      process.exit(3);
    }
  }

  // Degeneracy guard (Gemini-R2-HIGH): if NO pass×chunk produced varied samples, the
  // xN arm never actually iterated (temperature ineffective) — flag it so scoring
  // treats it as x1, never as if it had iterated.
  if (repeats > 1) {
    out.samplingDegenerate = samplingTotalUnits > 0 && samplingVariedUnits === 0;
    out.samplingVariedUnits = samplingVariedUnits;
    out.samplingTotalUnits = samplingTotalUnits;
    if (out.samplingDegenerate) {
      log(`⚠ SAMPLING DEGENERATE: all ${samplingTotalUnits} pass×chunk unit(s) returned byte-identical repeats — the x${repeats} arm did NOT iterate (temperature ineffective). It is effectively x1; scoring must not credit iteration.`);
    } else {
      log(`sampling varied on ${samplingVariedUnits}/${samplingTotalUnits} unit(s).`);
    }
  }
  // File-level conformance rollup by pass, across ALL commits (this run + prior
  // incremental ones) — one place to read "was this arm's data thinner on pass X"
  // rather than scanning every perCommit entry.
  const rollup = {};
  for (const pc of out.perCommit) {
    if (!pc.conformanceByPass) continue;
    for (const [passName, c] of Object.entries(pc.conformanceByPass)) {
      const r = (rollup[passName] ||= { attempts: 0, misses: 0 });
      r.attempts += c.attempts; r.misses += c.misses;
    }
  }
  for (const r of Object.values(rollup)) r.missRate = r.attempts > 0 ? +(r.misses / r.attempts).toFixed(3) : 0;
  out.conformanceByPass = rollup;
  const worstPass = Object.entries(rollup).sort((a, b) => b[1].missRate - a[1].missRate)[0];
  if (worstPass && worstPass[1].missRate > 0.15) {
    log(`⚠ Conformance skew: '${worstPass[0]}' pass missed ${(worstPass[1].missRate * 100).toFixed(0)}% of attempts (${worstPass[1].misses}/${worstPass[1].attempts}) — that pass's recall for this arm should be read with this caveat.`);
  }

  atomicWriteFileSync(dest, JSON.stringify(out, null, 2));
  log(`\nWrote ${out.findings.length} total ${label} findings (${covered.size ? '+' + covered.size + ' prior commits' : 'fresh'}) → ${path.relative(process.cwd(), dest)}`);
  log(`Tokens this run: ${out.usage.input_tokens - tokensBefore.input_tokens} in / ${out.usage.output_tokens - tokensBefore.output_tokens} out. Next: run other author models, then \`merge\`.`);
}

async function cmdApparatus() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const commitsArg = argOption('commits');
  const corpusArg = argOption('corpus');
  const maxChars = optOrDie(positiveInt, 'max-chars', '45000');
  const maxDiffChars = optOrDie(positiveInt, 'max-diff-chars', '600000');
  const force = hasFlag('force');
  const resume = hasFlag('resume');
  const gateOnly = hasFlag('gate-only');
  const label = argOption('label', 'A'); // legacy default 'A' preserved for the pre-exp-5 caller
  const budgetUsd = optOrDie(nonNegativeNumber, 'budget-usd', '350'); // plan §8 ceiling, experiment-wide

  const recipientPolicy = policyOrDie();

  const { createOpenAIClient } = await import('./lib/openai-client.mjs');
  const { zodTextFormat } = await import('openai/helpers/zod');
  const { PASS_REASONING } = await import('./lib/config.mjs');
  try { const mr = await import('./lib/model-resolver.mjs'); await mr.refreshModelCatalog?.(); } catch { /* offline */ }
  // The incumbent's GPT is a CONCRETE PIN, not `latest-gpt`: the live-catalog
  // refresh above would resolve the sentinel to whatever OpenAI shipped most
  // recently (gpt-6-sol since the 2026-09-23 resolver fix, gpt-6-astra before
  // it — either way not the model exp-3 validated the apparatus against). Arm A is
  // "what production ran when the prior results were measured", so the id is
  // fixed here and recorded in provenance; a sentinel is still accepted for a
  // deliberate override.
  const gptModelArg = argOption('gpt-model', 'gpt-5.6-terra');
  const gptModel = resolveModel(gptModelArg);
  const gateModelArg = argOption('gate-model', 'latest-pro'); // legacy default preserved
  const gateModel = resolveModel(gateModelArg);
  // Gate ablation (plan §3): Flash/Pro (gemini) or Sonnet/Opus-class (anthropic)
  // — a third gate vendor would need a new branch below, same shape as cmdRun's
  // recipient dispatch. Never construct a client for a recipient not being used.
  const gateRecipient = classifyRecipient(gateModel);
  // Gate effort: an explicit tier for the anthropic/openai gates (validated
  // against that vendor's table); Gemini gates take no effort knob here.
  let gateReasoningEffort = null;
  if (gateRecipient === 'anthropic' || gateRecipient === 'openai') {
    try { gateReasoningEffort = assertReasoningTier(gateRecipient, argOption('gate-reasoning-effort', 'high')); }
    catch (err) { log(`FATAL: ${err.message.replace('--reasoning-effort', '--gate-reasoning-effort')}`); process.exit(2); }
  } else if (argOption('gate-reasoning-effort')) {
    log(`FATAL: --gate-reasoning-effort applies to an anthropic or openai gate; "${gateModel}" is ${gateRecipient}.`); process.exit(2);
  }
  const client = await createOpenAIClient({ purpose: 'gpt' }); // the 5-pass client; an openai gate reuses it with its own model id
  const anthropicGateClient = gateRecipient === 'anthropic' ? await createAnthropicClient({ backend: 'sdk' }) : null;
  if (!['gemini', 'anthropic', 'openai'].includes(gateRecipient)) {
    log(`FATAL: gate recipient "${gateRecipient}" has no adapter yet (gemini/anthropic/openai only).`); process.exit(2);
  }

  let requested;
  if (corpusArg) {
    const corpus = loadCorpus(corpusArg, recipientPolicy);
    // apparatus dispatches to BOTH openai (5-pass) and the gate's recipient per
    // commit — an entry must be eligible for the FULL pipeline, not just one leg.
    // entriesEligibleForRecipient returns entry IDS, not shas — map back
    // through the entries to the sha this runner needs (same fix as cmdRun).
    const openaiEligible = new Set(entriesEligibleForRecipient(corpus, 'openai'));
    const eligibleIds = new Set(entriesEligibleForRecipient(corpus, gateRecipient).filter((id) => openaiEligible.has(id)));
    requested = corpus.entries.filter((e) => eligibleIds.has(e.id)).map((e) => e.sha);
    if (commitsArg) log(`  (--corpus given — ignoring --commits; ${requested.length}/${corpus.entries.length} corpus entries are eligible for both openai and ${gateRecipient})`);
  } else if (commitsArg) {
    requested = commitsArg.split(',').map((s) => s.trim()).filter(Boolean);
  } else {
    log('apparatus requires --commits <sha,sha,...> or --corpus <path>.'); process.exit(2);
  }

  const dest = sFindingsPath(label);
  const prior = fs.existsSync(dest) ? JSON.parse(fs.readFileSync(dest, 'utf8')) : null;
  // cmdApparatus has no auto-discovery path (always manual --commits/--corpus),
  // so every unit's resumeKey is just its sha — wrap/unwrap around the shared
  // planIncrementalRun contract without changing this function's own sha-based loop body.
  const requestedUnits = requested.map((sha) => ({ mode: 'manual', resumeKey: sha, commitSha: sha, auditedSha: null, auditedTree: null }));
  let plan;
  try {
    plan = planIncrementalRun({ units: requestedUnits, prior, force, resume });
    assertResumableProvenance(prior, { gptModel, gateModel, gateReasoningEffort, ...(gateOnly ? {} : { maxChars }) }, force);
  } catch (err) { log(`FATAL: ${err.message}`); process.exit(2); }
  const commits = plan.commits.map((u) => u.commitSha);
  // resumeArmFile drops the findings of the commits about to be RE-RUN (a provider-error commit keeps partial findings yet is not
  // covered, so re-running it would append them twice); perCommit history is kept, the re-run's entry wins as the latest.
  const out = resumeArmFile(prior, { force, rerun: commits, fresh: { armLabel: label, model: `${gptModel}+${gateModel}`, modelArg: `apparatus(latest-gpt→${gateModelArg})`, stageType: STAGE_TYPE, generatedFor: [], findings: [], perCommit: [] } });
  out.generatedFor = [...new Set([...(out.generatedFor || []), ...requested])];
  out.armLabel = label;
  out.provenance = {
    composition: gateOnly ? 'gate-only(reuses saved pre-gate artifact)' : `gpt-5pass→${gateRecipient}-review`,
    gptModel, gptModelArg, gateModel, gateModelArg, gateRecipient, gateReasoningEffort, maxChars: gateOnly ? (prior?.provenance?.maxChars ?? null) : maxChars, budgetUsd, retro: true, // a --gate-only run did not chunk anything: it must not overwrite the chunk size the generation ran with
    note: 'NOT persisted to audit_findings — experiment-local (keeps Phase-1 ledger clean)',
  };

  if (commits.length === 0) { log(`All ${requested.length} commit(s) already covered for ${label} — nothing to do.`); process.exit(0); }
  log(`Apparatus retro — arm=${label} · ${gateOnly ? 'GATE-ONLY over saved pre-gate' : gptModel + ' 5-pass'} → ${gateModel} review · ${commits.length} new commit(s)`);

  /** Budget preflight for one apparatus cell (plan §8). On breach: record the
   * cell as provider-error, the commit as budget-exceeded, checkpoint, stop. */
  const guardBudget = (sha, purpose, pass, chunkIndex, resolvedModel, recipient) => {
    const hit = budgetBreached(budgetUsd);
    if (!hit) return false;
    recordCall({ arm: label, commit: sha, purpose, pass, chunkIndex, repeatIndex: 0, resolvedModel, recipient, usage: null, state: 'provider-error' });
    out.perCommit.push({ sha, state: 'budget-exceeded', error: 'budget', spentUsd: hit.spentUsd });
    atomicWriteFileSync(dest, JSON.stringify(out, null, 2));
    log(budgetStopLine(hit, budgetUsd, sha.slice(0, 8)));
    process.exit(3);
  };

  for (const sha of commits) {
    const short = sha.slice(0, 8);
    let ext, chunks, collected, repoBasename, passChunks;
    let genFailed = 0; // generation passes that got no provider reply: the pre-gate union is then incomplete
    let gateDiff; // what the gate reads: the WHOLE diff — generation ran on every chunk, so a gate shown chunk 0 judged "net-new" against a fraction of what the passes saw

    if (gateOnly) {
      const pgPath = pregatePath(sha);
      if (!fs.existsSync(pgPath)) { log(`  ${short}: --gate-only but no pre-gate artifact at ${pgPath} — skipped (run without --gate-only first)`); out.perCommit.push({ sha, state: 'no-pregate' }); continue; }
      const pregate = JSON.parse(fs.readFileSync(pgPath, 'utf8'));
      const recomputed = sha256hex(pregate.gateContext);
      if (recomputed !== pregate.gateContextSha256) {
        log(`  ${short}: PRE-GATE INTEGRITY MISMATCH (recorded ${pregate.gateContextSha256}, recomputed ${recomputed}) — refusing, not gating a possibly-altered artifact`);
        out.perCommit.push({ sha, state: 'pregate-integrity-mismatch' });
        continue;
      }
      // The context digest alone leaves the FINDINGS the gate is told to find the complement of unbound: edited findings
      // changed the gate's answer under an unchanged digest. New artifacts carry findingsSha256; a legacy one is flagged.
      if (pregate.findingsSha256 && pregate.findingsSha256 !== findingsDigest(pregate.findings)) {
        log(`  ${short}: PRE-GATE FINDINGS MISMATCH — the artifact's findings do not match the digest it was written with; refusing`);
        out.perCommit.push({ sha, state: 'pregate-integrity-mismatch' });
        continue;
      }
      if (!pregate.findingsSha256) log(`  ${short}: ⚠ legacy pre-gate artifact — its findings are not digest-bound (re-run without --gate-only to bind them)`);
      // A legacy artifact saved ONLY chunk 0 as the gate context: over a multi-chunk commit the gate would be shown a fraction of the diff.
      if (pregate.gateContextScope !== 'full' && (pregate.passChunks == null || pregate.passChunks > 1)) { // an artifact that recorded NO chunk count cannot be shown to be single-chunk
        log(`  ${short}: pre-gate artifact holds only chunk 0 of ${pregate.passChunks} — refusing a gate over a fraction of the diff (re-run without --gate-only)`);
        out.perCommit.push({ sha, state: 'pregate-chunk0-only' });
        continue;
      }
      // The union the gate is told to complement must be a COMPLETE one, from the generator this run claims.
      if (pregate.generationFailedCells > 0 || (pregate.gptModel && pregate.gptModel !== gptModel)) {
        log(`  ${short}: pre-gate artifact is not reusable (${pregate.generationFailedCells > 0 ? `${pregate.generationFailedCells} generation pass(es) never replied` : `generated by ${pregate.gptModel}, this run claims ${gptModel}`}) — re-run without --gate-only`);
        out.perCommit.push({ sha, state: 'pregate-incomplete' });
        continue;
      }
      gateDiff = pregate.gateContext;
      collected = pregate.findings;
      ext = { files: pregate.files || [] };
      chunks = [pregate.gateContext];
      passChunks = pregate.passChunks ?? null; // how many chunks the SHARED 5-pass rows span
      repoBasename = pregate.repo || null;
      try { const gRoot = locateCommit(sha); if (!gRoot) throw new Error('commit not locatable — repo identity unknown'); authorizeAll([gptModel, gateModel], repoIdentityFor(gRoot), recipientPolicy); }
      catch (err) { log(`  ${short}: POLICY REFUSED (${err.message}) — skipped, not sent`); out.perCommit.push({ sha, repo: repoBasename, state: 'policy-refused', error: err.message }); continue; }
      const credited = creditSharedPassRows(sha, label, pregate.spendIds ?? null);
      log(`  ${short}: gate-only, reusing pre-gate (${collected.length} finding(s), verified sha256; ${credited} shared 5-pass cell(s) credited to ${label})`);
    } else {
      const root = locateCommit(sha);
      if (!root) { log(`  ${short}: NOT FOUND — skipped`); out.perCommit.push({ sha, state: 'not-found' }); continue; }
      const repoIdentity = repoIdentityFor(root);
      try { authorizeAll([gptModel, gateModel], repoIdentity, recipientPolicy); }
      catch (err) { log(`  ${short}: POLICY REFUSED (${err.message}) — skipped, not sent`); out.perCommit.push({ sha, repo: path.basename(root), state: 'policy-refused', error: err.message }); continue; }
      try { ext = extractDiff(root, sha); }
      catch (err) {
        if (String(err?.message).includes('[egress-gate]')) { log(`  ${short}: EGRESS REFUSAL — skipped`); out.perCommit.push({ sha, state: 'egress-refused' }); continue; }
        log(`  ${short}: diff extraction failed (${err.message})`); out.perCommit.push({ sha, state: 'diff-error', error: err.message }); continue;
      }
      if (!ext.diff) { out.perCommit.push({ sha, state: 'no-clean-files' }); continue; }
      if (ext.diff.length > maxDiffChars) {
        log(`  ${short}: diff ${ext.diff.length} chars > cap — RECORDED diff-too-large`);
        out.perCommit.push({ sha, repo: path.basename(root), state: 'diff-too-large', diffChars: ext.diff.length });
        continue;
      }
      repoBasename = path.basename(root);
      chunks = chunkDiff(ext.diff, maxChars);
      passChunks = chunks.length;
      log(`  ${short}: ${repoBasename} · ${ext.diff.length} chars · ${chunks.length} chunk(s)`);
      const raw = [];
      const spendIds = [];
      // A regeneration removes the old artifact before it pays for anything: an interrupted run leaves none, and
      // --gate-only then refuses instead of gating over a union the latest rows do not describe.
      const writesPregate = label === PREGATE_BASE_ARM;
      if (writesPregate) fs.rmSync(pregatePath(sha), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      for (const passName of PASSES) {
        for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
          const chunk = chunks[chunkIndex];
          guardBudget(sha, 'pass', passName, chunkIndex, gptModel, 'openai');
          let r;
          try { r = await runGptPass(client, zodTextFormat, gptModel, passName, chunk, PASS_REASONING[passName] ?? null); }
          catch (err) {
            genFailed++;
            log(`      ! gpt ${passName} failed: ${String(err?.message).slice(0, 120)} — pass UNMEASURED`);
            recordCall({ arm: label, commit: sha, purpose: 'pass', pass: passName, chunkIndex, repeatIndex: 0, resolvedModel: gptModel, recipient: 'openai', usage: null, state: 'provider-error' });
            continue;
          }
          // 5-pass compute is SHARED with every --gate-only configuration that
          // later reuses this pregate artifact — but which those are is not
          // knowable here, so this row names no sharer: each gate-only run
          // credits itself via creditSharedPassRows (see its docstring for the
          // hardcoded-list bug this replaced). aggregateBudgetSpent still counts
          // the call once, by callId.
          spendIds.push(recordCall({ arm: label, commit: sha, purpose: 'pass', pass: passName, chunkIndex, repeatIndex: 0, resolvedModel: gptModel, recipient: 'openai', usage: r.usage, state: r.state ?? 'ok' }).spendId);
          for (const f of r.findings) raw.push(f);
        }
      }
      collected = dedupeFindings(raw); // "deduped 5-pass union" per plan §7
      // Write the immutable pre-gate artifact BEFORE calling any gate.
      gateDiff = ext.diff;
      if (writesPregate) atomicWriteFileSync(pregatePath(sha), JSON.stringify({
        sha, repo: repoBasename, files: ext.files, findings: collected, passChunks, spendIds, findingsSha256: findingsDigest(collected), gptModel, generationFailedCells: genFailed,
        gateContext: gateDiff, gateContextScope: 'full', gateContextSha256: sha256hex(gateDiff), writtenAt: new Date().toISOString(),
      }, null, 2));
    }

    // Gate — net-new over the deduped union (whichever way it was produced).
    // A commit whose generation passes never replied is re-run whole (its pre-gate artifact is refused for --gate-only), so a gate
    // over that INCOMPLETE union would be paid for and thrown away: no gate call, the gate cell stays provider-error.
    if (!genFailed) guardBudget(sha, 'gate', 'apparatus-gate', 0, gateModel, gateRecipient);
    let gateFindings = [], gateState = 'provider-error';
    if (genFailed) log(`      ! ${genFailed} generation pass(es) never replied — gate NOT called over an incomplete union`);
    else try {
      const r = gateRecipient === 'anthropic'
        ? await runClaudeGateReview(anthropicGateClient, gateModel, collected, gateDiff, { reasoningEffort: gateReasoningEffort })
        : gateRecipient === 'openai'
          ? await runGptGateReview(client, zodTextFormat, gateModel, collected, gateDiff, { reasoningEffort: gateReasoningEffort })
          : await runGeminiReview(gateModel, collected, gateDiff);
      gateState = gateCellState(r);
      if (gateState === 'provider-error') log(`      ! ${gateRecipient} gate did not review: ${r.error || r.skipped} — commit reads partial`);
      else gateFindings = r.findings;
      recordCall({ arm: label, commit: sha, purpose: 'gate', pass: 'apparatus-gate', chunkIndex: 0, repeatIndex: 0, resolvedModel: gateModel, recipient: gateRecipient, usage: r.usage || null, state: gateState });
    } catch (err) {
      log(`      ! ${gateRecipient} gate review failed: ${String(err?.message).slice(0, 120)}`);
      recordCall({ arm: label, commit: sha, purpose: 'gate', pass: 'apparatus-gate', chunkIndex: 0, repeatIndex: 0, resolvedModel: gateModel, recipient: gateRecipient, usage: null, state: 'provider-error' });
    }
    atomicWriteFileSync(gatePath(sha, gateModel), JSON.stringify({ sha, gateModel, state: gateState, findings: gateFindings }, null, 2));

    // Composite assembly: pre-gate union ∪ this gate's output, tagged stage.
    const seen = new Set();
    let commitFindings = 0;
    for (const f of collected) {
      const file = f.section || (ext.files[0] || '');
      const h = dupHash(f.category, file, f.detail);
      if (seen.has(h)) continue;
      seen.add(h);
      out.findings.push({ commit: sha, repo: repoBasename, model: out.model, pass: 'apparatus', stage: 'pregate', severity: f.severity, category: f.category, section: file, detail: f.detail, risk: f.risk, recommendation: f.recommendation, is_quick_fix: !!f.is_quick_fix, importance: f.importance ?? null, pre_existing: f.pre_existing ?? null, newly_reachable: f.newly_reachable ?? null, _dup: h });
      commitFindings++;
    }
    for (const f of gateFindings) {
      const file = f.section || (ext.files[0] || '');
      const h = dupHash(f.category, file, f.detail);
      if (seen.has(h)) continue;
      seen.add(h);
      out.findings.push({ commit: sha, repo: repoBasename, model: out.model, pass: 'apparatus', stage: 'gate', gateModel, severity: f.severity, category: f.category, section: file, detail: f.detail, risk: f.risk, recommendation: f.recommendation, is_quick_fix: !!f.is_quick_fix, importance: f.importance ?? null, pre_existing: f.pre_existing ?? null, newly_reachable: f.newly_reachable ?? null, _dup: h });
      commitFindings++;
    }
    log(`      → ${commitFindings} finding(s)`);
    out.perCommit.push({
      sha, repo: repoBasename, state: (genFailed || gateState === 'provider-error') ? 'provider-error' : 'ran', ...(genFailed ? { error: `${genFailed} generation pass(es) got no provider reply` } : gateState === 'provider-error' ? { error: 'gate did not review' } : {}), gateState, findings: commitFindings, chunks: chunks.length,
      // Denominator for score's completion check: the shared 5-pass rows (over
      // the chunk count the passes actually ran on — for a gate-only run that is
      // the ORIGINAL run's count, carried in the pregate artifact) + this gate.
      // null when a legacy pregate artifact predates passChunks: score then
      // treats the commit as partial rather than guessing a denominator.
      expectedCells: passChunks == null ? null : PASSES.length * passChunks + 1,
    });
    atomicWriteFileSync(dest, JSON.stringify(out, null, 2)); // checkpoint per commit
  }
  atomicWriteFileSync(dest, JSON.stringify(out, null, 2));
  log(`\nWrote ${out.findings.length} total ${label} findings → ${path.relative(process.cwd(), dest)}`);
}

// ── main ─────────────────────────────────────────────────────────────────────

async function main() {
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); process.exit(0); }
  const cmd = process.argv[2];
  try {
    if (cmd === 'run') await cmdRun();
    else if (cmd === 'apparatus') await cmdApparatus();
    else if (cmd === 'apparatus-bc') await cmdApparatusBC();
    else if (cmd === 'sonnet-gemini-retro') await cmdSonnetGeminiRetro();
    else if (cmd === 'solo-pass-retro') await cmdSoloPassRetro();
    else if (cmd === 'merge') await cmdMerge();
    else if (cmd === 'score') await cmdScore();
    else if (cmd === 'judge-gpt') await cmdJudgeGpt();
    else { log('Usage: solo-control-audit.mjs run|apparatus|apparatus-bc|sonnet-gemini-retro|solo-pass-retro|merge|score|judge-gpt  (see file header)'); process.exit(2); }
  } catch (err) {
    log(`FATAL: ${err?.stack || err?.message || err}`);
    process.exit(1);
  }
  await finishAndExit(0);
}

// Guarded so tests can `import` this module for `_internals` (pure helpers
// like chunkDiff) without triggering a live CLI run + process.exit.
if (isInvokedAsScript(import.meta.url)) main();

export const _internals = {
  chunkDiff, continuationMarker, planIncrementalRun, repoIdentityFor, buildColdPassPrompt,
  sha256hex, gatePath, pregatePath, extractDiff, extractAuditedDiff, locateCommit, treeExists, partitionDiscoveredRows,
  runClaudeGateReview, runGeminiReview, runGptGateReview, buildGateReviewPrompt, gateCellState,
  runPass, runDeepseekPass, runMistralPass, mistralText, REASONING_TIERS, assertReasoningTier, geminiUsageOrNull, budgetBreached, PASSES,
  ColdPassSchema, JSON_CONTRACT, sumUsage, creditSharedPassRows, PREGATE_BASE_ARM, runGptPass,
};
