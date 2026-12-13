/**
 * @fileoverview The historical follow-up runs: apparatus B/C, Sonnet+Gemini and single-model retro over known-defect commits.
 *
 * @module scripts/lib/solo-control/retro-commands
 */
import { PASS_PROMPTS } from '../prompt-seeds.mjs';
import { assertEgressSafe } from '../sensitive-egress-gate.mjs';
import { ShadowPassSchema } from '../audit-shadow.mjs';
import fs from 'node:fs';
import {
  OUT_DIR,
  optOrDie,
  policyOrDie,
  sFindingsPath,
  STAGE_TYPE,
  refusedFor,
  PASSES,
  runGeminiReview,
  runGeminiPass,
} from './run-env.mjs';
import { argOption, log, hasFlag } from '../cli-io.mjs';
import { positiveInt, assertResumableProvenance } from './hardening-guards.mjs';
import { resolveModel } from '../model-resolver.mjs';
import {
  coveredCommits,
  resumeArmFile,
  gateCellState,
  runMeasuredReview,
  reviewCommitState,
  baselineReviewCompleted,
} from './completion.mjs';
import { locateCommit, extractDiff } from './diff-extraction.mjs';
import path from 'node:path';
import { chunkDiff } from './chunk-diff.mjs';
import { runGptPass, dedupeFindings } from './apparatus-artifacts.mjs';
import { dupHash } from './cluster-propose.mjs';
import { atomicWriteFileSync } from '../file-io.mjs';

/** A resumed arm file must have been produced by the models and settings this run would use. */
function refuseMismatchedResume(priors, planned, force) {
  try { for (const prior of priors) assertResumableProvenance(prior, planned, force, { required: true }); }
  catch (err) { log(`FATAL: ${err.message}`); process.exit(2); }
}

/** One OSS structured-output pass over a chunk (mirrors audit-shadow's
 * callModelDefault OSS path — same schema, same prompt shape as the GPT pass). */
export async function runOssPass(client, ossModel, passName, diff, reasoning) {
  const system = PASS_PROMPTS[passName] || `Audit the code for ${passName} issues.`;
  const userPrompt = [
    `## Task\nAudit the code below for the "${passName}" concern. Return findings per the schema.`,
    `## Code (redacted)\n${diff}`,
  ].join('\n\n');
  assertEgressSafe(userPrompt, { label: `bc-retro:oss:${passName}` });
  const { ossStructuredCall } = await import('../oss-structured-output.mjs');
  const r = await ossStructuredCall(client, {
    model: ossModel, system, userPrompt, schema: ShadowPassSchema, schemaName: 'shadow_pass',
    reasoningEffort: reasoning, passName: `oss-${passName}`,
  });
  return { findings: r.result?.findings || [], usage: r.usage, conformant: r.conformant, failed: r.failed, error: r.error, ...(r.failed ? { state: 'provider-error' } : r.result ? {} : { state: 'conformance-miss' }) };
}

export async function cmdApparatusBC() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const commitsArg = argOption('commits');
  if (!commitsArg) { log('apparatus-bc requires --commits <sha,sha,...> (the known-defect commits).'); process.exit(2); }
  const requested = commitsArg.split(',').map((s) => s.trim()).filter(Boolean);
  const maxChars = optOrDie(positiveInt, 'max-chars', '45000');
  const maxDiffChars = optOrDie(positiveInt, 'max-diff-chars', '600000');
  const force = hasFlag('force');
  const recipientPolicy = policyOrDie(); // every model below receives a diff — the policy is consulted per commit, before extraction

  const { createOpenAIClient, createOpenRouterClient } = await import('../openai-client.mjs');
  const { zodTextFormat } = await import('openai/helpers/zod');
  const { PASS_REASONING } = await import('../config.mjs');
  try { const mr = await import('../model-resolver.mjs'); await mr.refreshModelCatalog?.(); } catch { /* offline */ }
  const ossModel = resolveModel('latest-oss-reasoner');
  const gptModel = resolveModel('latest-gpt');
  const geminiModel = resolveModel('latest-pro');
  const gptClient = await createOpenAIClient({ purpose: 'gpt' });
  const ossClient = await createOpenRouterClient();

  const destB = sFindingsPath('B');
  const destC = sFindingsPath('C');
  const priorB = fs.existsSync(destB) ? JSON.parse(fs.readFileSync(destB, 'utf8')) : null;
  const priorC = fs.existsSync(destC) ? JSON.parse(fs.readFileSync(destC, 'utf8')) : null;
  const provenance = { ossModel, gptModel, geminiModel, maxChars };
  refuseMismatchedResume([priorB, priorC], provenance, force);
  const covered = force ? new Set() : coveredCommits([priorB, priorC]); // BOTH arms' reviews must have run
  const commits = requested.filter((sha) => !covered.has(sha));
  const outB = resumeArmFile(priorB, { force, rerun: commits,
    fresh: { armLabel: 'B', model: 'oss(pending)+gpt-round+gemini', stageType: STAGE_TYPE, generatedFor: [], findings: [], perCommit: [] } });
  const outC = resumeArmFile(priorC, { force, rerun: commits,
    fresh: { armLabel: 'C', model: 'oss(pending)+gemini', stageType: STAGE_TYPE, generatedFor: [], findings: [], perCommit: [] } });
  outB.model = `oss(${ossModel})+gpt-round(${gptModel})+gemini(${geminiModel})`;
  outC.model = `oss(${ossModel})+gemini(${geminiModel})`;
  outB.provenance = outC.provenance = provenance;
  outB.generatedFor = [...new Set([...(outB.generatedFor || []), ...requested])];
  outC.generatedFor = [...new Set([...(outC.generatedFor || []), ...requested])];

  if (commits.length === 0) { log(`All ${requested.length} commit(s) already covered for B/C — nothing to do (use --force to re-audit).`); process.exit(0); }
  log(`Apparatus B/C retro — oss=${ossModel} (shared) · gpt-round=${gptModel} (B only) · gemini=${geminiModel} · ${commits.length} new commit(s)`);

  for (const sha of commits) {
    const short = sha.slice(0, 8);
    const root = locateCommit(sha);
    if (!root) { log(`  ${short}: NOT FOUND in any local repo root — skipped`); outB.perCommit.push({ sha, state: 'not-found' }); outC.perCommit.push({ sha, state: 'not-found' }); continue; }
    const refused = refusedFor([ossModel, gptModel, geminiModel], root, recipientPolicy);
    if (refused) { log(`  ${short}: POLICY REFUSED (${refused}) — skipped, not sent`); for (const o of [outB, outC]) o.perCommit.push({ sha, repo: path.basename(root), state: 'policy-refused', error: refused }); continue; }
    let ext;
    try { ext = extractDiff(root, sha); }
    catch (err) {
      const state = String(err?.message).includes('[egress-gate]') ? 'egress-refused' : 'diff-error';
      log(`  ${short}: ${state} (${err.message}) — skipped`);
      outB.perCommit.push({ sha, state }); outC.perCommit.push({ sha, state });
      continue;
    }
    if (!ext.diff) { log(`  ${short}: no auditable (non-sensitive) files — skipped`); outB.perCommit.push({ sha, state: 'no-clean-files' }); outC.perCommit.push({ sha, state: 'no-clean-files' }); continue; }
    if (ext.diff.length > maxDiffChars) {
      log(`  ${short}: diff ${ext.diff.length} chars exceeds --max-diff-chars ${maxDiffChars} — RECORDED as diff-too-large`);
      outB.perCommit.push({ sha, repo: path.basename(root), state: 'diff-too-large', diffChars: ext.diff.length });
      outC.perCommit.push({ sha, repo: path.basename(root), state: 'diff-too-large', diffChars: ext.diff.length });
      continue;
    }
    const chunks = chunkDiff(ext.diff, maxChars);
    log(`  ${short}: ${path.basename(root)} · ${ext.diff.length} chars${chunks.length > 1 ? ` · ${chunks.length} chunks` : ''}`);

    // Shared oss-gen — ONE execution serves both B and C (compute-sharing,
    // matches the live harness's own DAG — decision 1/§ generation stages).
    const ossFindings = []; let ossMissed = 0; // a failed/unparsed generation pass leaves BOTH arms incomplete
    for (const passName of PASSES) {
      for (const chunk of chunks) {
        try {
          const r = await runOssPass(ossClient, ossModel, passName, chunk, PASS_REASONING[passName] ?? null);
          ossFindings.push(...r.findings); if (gateCellState(r) !== 'ok') ossMissed++;
        } catch (err) {
          if (String(err?.message).includes('[egress-gate]')) throw err;
          ossMissed++; log(`      ! oss ${passName} failed: ${String(err?.message).slice(0, 120)} — pass unmeasured`);
        }
      }
    }

    // B-only: one independent GPT round over the SAME chunks (the diversity probe).
    const gptRoundFindings = []; let gptMissed = 0; // B only
    for (const passName of PASSES) {
      for (const chunk of chunks) {
        try {
          const r = await runGptPass(gptClient, zodTextFormat, gptModel, passName, chunk, PASS_REASONING[passName] ?? null);
          gptRoundFindings.push(...r.findings); if (gateCellState(r) !== 'ok') gptMissed++;
        } catch (err) { gptMissed++; log(`      ! gpt-round ${passName} failed: ${String(err?.message).slice(0, 120)} — pass unmeasured`); }
      }
    }

    // Per-arm Gemini: B reviews oss+gpt-round union; C reviews oss-gen alone.
    const bUpstream = dedupeFindings([...ossFindings, ...gptRoundFindings]);
    const cUpstream = dedupeFindings(ossFindings);
    const bRev = await runMeasuredReview(() => runGeminiReview(geminiModel, bUpstream, ext.diff)); // the whole diff, not chunk 0
    const cRev = await runMeasuredReview(() => runGeminiReview(geminiModel, cUpstream, ext.diff));
    for (const [a, rev] of [['B', bRev], ['C', cRev]]) if (!rev.measured) log(`      ! gemini(${a}) did not review: ${rev.error}`);
    const bAll = dedupeFindings([...ossFindings, ...gptRoundFindings, ...bRev.findings]);
    const cAll = dedupeFindings([...ossFindings, ...cRev.findings]);
    const toRow = (f, model) => ({
      commit: sha, repo: path.basename(root), model, pass: 'apparatus-bc',
      severity: f.severity, category: f.category, section: f.section || (ext.files[0] || ''),
      detail: f.detail, risk: f.risk, recommendation: f.recommendation, is_quick_fix: !!f.is_quick_fix, importance: f.importance ?? null, pre_existing: f.pre_existing ?? null, newly_reachable: f.newly_reachable ?? null,
      _dup: dupHash(f.category, f.section, f.detail),
    });
    for (const f of bAll) outB.findings.push(toRow(f, outB.model));
    for (const f of cAll) outC.findings.push(toRow(f, outC.model));
    log(`      → B: ${bAll.length} finding(s), C: ${cAll.length} finding(s)`);
    outB.perCommit.push({ sha, repo: path.basename(root), ...reviewCommitState(ossMissed + gptMissed ? { measured: false, error: `${ossMissed + gptMissed} generation pass(es) unmeasured` } : bRev), findings: bAll.length, chunks: chunks.length });
    outC.perCommit.push({ sha, repo: path.basename(root), ...reviewCommitState(ossMissed ? { measured: false, error: `${ossMissed} oss pass(es) unmeasured` } : cRev), findings: cAll.length, chunks: chunks.length });
    atomicWriteFileSync(destB, JSON.stringify(outB, null, 2)); // checkpoint per commit
    atomicWriteFileSync(destC, JSON.stringify(outC, null, 2));
  }
  atomicWriteFileSync(destB, JSON.stringify(outB, null, 2));
  atomicWriteFileSync(destC, JSON.stringify(outC, null, 2));
  log(`\nWrote ${outB.findings.length} total arm-B findings → ${path.relative(process.cwd(), destB)}`);
  log(`Wrote ${outC.findings.length} total arm-C findings → ${path.relative(process.cwd(), destC)}`);
}

// ── Sonnet+Gemini retro (net-new only) — a targeted, cost-minimal follow-up ──
//
// Answers a specific question that arose from discussing the main result: is
// "Sonnet writes/audits, Gemini reviews" (2 distinct models) meaningfully
// different from "GLM audits, Gemini reviews" (arm C — also 2 distinct
// models, but neither is the likely author model)? Deliberately CHEAP: reuses
// the EXISTING S-sonnet findings as the baseline (zero regen cost) and only
// spends on ONE Gemini net-new pass per commit — never regenerates Sonnet's
// side. Writes ONLY Gemini's incremental additions (armLabel 'SG-gemini-only')
// so the caller can combine them with S-sonnet's ALREADY-BLIND-GRADED rows
// instead of re-grading everything from scratch.

export async function cmdSonnetGeminiRetro() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const commitsArg = argOption('commits');
  if (!commitsArg) { log('sonnet-gemini-retro requires --commits <sha,sha,...>.'); process.exit(2); }
  const requested = commitsArg.split(',').map((s) => s.trim()).filter(Boolean);
  const force = hasFlag('force');

  const sonnetPath = sFindingsPath('S-sonnet');
  if (!fs.existsSync(sonnetPath)) { log('No S-findings-S-sonnet.json — run `run --model claude-sonnet-5` first.'); process.exit(1); }
  const sonnetData = JSON.parse(fs.readFileSync(sonnetPath, 'utf8'));
  const sonnetByCommit = new Map();
  for (const f of sonnetData.findings) { if (!sonnetByCommit.has(f.commit)) sonnetByCommit.set(f.commit, []); sonnetByCommit.get(f.commit).push(f); }

  try { const mr = await import('../model-resolver.mjs'); await mr.refreshModelCatalog?.(); } catch { /* offline */ }
  const geminiModel = resolveModel('latest-pro');
  const recipientPolicy = policyOrDie();

  const dest = sFindingsPath('SG-gemini-only');
  const prior = fs.existsSync(dest) ? JSON.parse(fs.readFileSync(dest, 'utf8')) : null;
  const provenance = { geminiModel };
  refuseMismatchedResume([prior], provenance, force);
  const covered = force ? new Set() : coveredCommits([prior]);
  const commits = requested.filter((sha) => !covered.has(sha));
  const out = resumeArmFile(prior, { force, rerun: commits,
    fresh: { armLabel: 'SG-gemini-only', model: `gemini(${geminiModel})-net-new-over-sonnet`, stageType: STAGE_TYPE, generatedFor: [], findings: [], perCommit: [] } });
  out.model = `gemini(${geminiModel})-net-new-over-sonnet`;
  out.provenance = provenance;
  out.generatedFor = [...new Set([...(out.generatedFor || []), ...requested])];

  if (commits.length === 0) { log(`All ${requested.length} commit(s) already covered — nothing to do (use --force to re-run).`); process.exit(0); }
  log(`Sonnet+Gemini retro (net-new only) — baseline=S-sonnet (reused, no regen) · gemini=${geminiModel} · ${commits.length} commit(s)`);

  for (const sha of commits) {
    const short = sha.slice(0, 8);
    const sonnetFindings = sonnetByCommit.get(sha) || [];
    const base = baselineReviewCompleted(sonnetData, sha); // findings are not completion: a partial baseline holds findings too
    if (!base.completed) { log(`  ${short}: S-sonnet review did not complete (latest state: ${base.state ?? 'none on record'}) — skipped, gemini net-new over a partial baseline is not a review`); out.perCommit.push({ sha, state: 'sonnet-baseline-incomplete', error: `S-sonnet latest state: ${base.state ?? 'none'}` }); continue; }
    const root = locateCommit(sha);
    if (!root) { log(`  ${short}: NOT FOUND in any repo root — skipped`); out.perCommit.push({ sha, state: 'not-found' }); continue; }
    const refused = refusedFor([geminiModel], root, recipientPolicy);
    if (refused) { log(`  ${short}: POLICY REFUSED (${refused}) — skipped, not sent`); out.perCommit.push({ sha, repo: path.basename(root), state: 'policy-refused', error: refused }); continue; }
    let ext;
    try { ext = extractDiff(root, sha); }
    catch (err) {
      const state = String(err?.message).includes('[egress-gate]') ? 'egress-refused' : 'diff-error';
      log(`  ${short}: ${state} — skipped`); out.perCommit.push({ sha, state }); continue;
    }
    const rev = await runMeasuredReview(() => runGeminiReview(geminiModel, sonnetFindings, ext.diff));
    if (!rev.measured) log(`      ! gemini did not review: ${rev.error} — commit recorded review-unmeasured`);
    for (const f of rev.findings) {
      out.findings.push({
        commit: sha, repo: path.basename(root), model: out.model, pass: 'gemini-net-new',
        severity: f.severity, category: f.category, section: f.section || (ext.files[0] || ''),
        detail: f.detail, risk: f.risk, recommendation: f.recommendation, is_quick_fix: !!f.is_quick_fix, importance: f.importance ?? null, pre_existing: f.pre_existing ?? null, newly_reachable: f.newly_reachable ?? null,
      });
    }
    log(`  ${short}: sonnet baseline ${sonnetFindings.length} (reused) → gemini net-new ${rev.findings.length}`);
    out.perCommit.push({ sha, repo: path.basename(root), ...reviewCommitState(rev), sonnetBaseline: sonnetFindings.length, geminiNetNew: rev.findings.length });
    atomicWriteFileSync(dest, JSON.stringify(out, null, 2));
  }
  atomicWriteFileSync(dest, JSON.stringify(out, null, 2));
  log(`\nWrote ${out.findings.length} total gemini-net-new finding(s) → ${path.relative(process.cwd(), dest)}`);
  log('Combine with S-sonnet\'s EXISTING (already blind-graded) findings for these commits to get the full "SG" arm — do not re-grade the reused Sonnet rows.');
}

// ── Solo-pass retro (GPT alone / Gemini alone, no review layer) ──────────────
//
// The missing apples-to-apples test: arm A's saved data blends GPT's 5-pass
// generation with Gemini's net-new review under ONE tag ('apparatus') — the
// two can't be separated after the fact. And everywhere Gemini appears in
// this experiment (arm A/B/C, the Sonnet+Gemini follow-up) it only ever did
// the constrained "find what's missing" job, never the SAME open-ended
// "audit this diff cold" task GPT/GLM/Sonnet all got. This runs BOTH models
// through the identical from-scratch 5-pass task, no review step, so their
// standalone generator quality is directly comparable for the first time.

export async function cmdSoloPassRetro() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const commitsArg = argOption('commits');
  const engine = argOption('engine');
  if (!commitsArg || (engine !== 'gpt' && engine !== 'gemini')) {
    log('solo-pass-retro requires --commits <sha,sha,...> and --engine gpt|gemini.'); process.exit(2);
  }
  const requested = commitsArg.split(',').map((s) => s.trim()).filter(Boolean);
  const maxChars = optOrDie(positiveInt, 'max-chars', '45000');
  const maxDiffChars = optOrDie(positiveInt, 'max-diff-chars', '600000');
  const force = hasFlag('force');

  try { const mr = await import('../model-resolver.mjs'); await mr.refreshModelCatalog?.(); } catch { /* offline */ }
  const { PASS_REASONING } = await import('../config.mjs');
  let gptClient = null, zodTextFormat = null, model;
  if (engine === 'gpt') {
    const { createOpenAIClient } = await import('../openai-client.mjs');
    ({ zodTextFormat } = await import('openai/helpers/zod'));
    gptClient = await createOpenAIClient({ purpose: 'gpt' });
    model = resolveModel('latest-gpt');
  } else {
    model = resolveModel('latest-pro');
  }
  const recipientPolicy = policyOrDie();

  const label = engine === 'gpt' ? 'GPT-alone' : 'Gemini-alone';
  const dest = sFindingsPath(label);
  const prior = fs.existsSync(dest) ? JSON.parse(fs.readFileSync(dest, 'utf8')) : null;
  const provenance = { model, maxChars };
  refuseMismatchedResume([prior], provenance, force);
  const covered = force ? new Set() : coveredCommits([prior]);
  const commits = requested.filter((sha) => !covered.has(sha));
  const out = resumeArmFile(prior, { force, rerun: commits,
    fresh: { armLabel: label, model, stageType: STAGE_TYPE, generatedFor: [], findings: [], perCommit: [] } });
  out.model = model;
  out.provenance = provenance;
  out.generatedFor = [...new Set([...(out.generatedFor || []), ...requested])];

  if (commits.length === 0) { log(`All ${requested.length} commit(s) already covered — nothing to do (use --force).`); process.exit(0); }
  log(`Solo-pass retro (${label}, no review layer) — model=${model} · ${commits.length} commit(s)`);

  for (const sha of commits) {
    const short = sha.slice(0, 8);
    const root = locateCommit(sha);
    if (!root) { log(`  ${short}: NOT FOUND in any repo root — skipped`); out.perCommit.push({ sha, state: 'not-found' }); continue; }
    const refused = refusedFor([model], root, recipientPolicy);
    if (refused) { log(`  ${short}: POLICY REFUSED (${refused}) — skipped, not sent`); out.perCommit.push({ sha, repo: path.basename(root), state: 'policy-refused', error: refused }); continue; }
    let ext;
    try { ext = extractDiff(root, sha); }
    catch (err) {
      const state = String(err?.message).includes('[egress-gate]') ? 'egress-refused' : 'diff-error';
      log(`  ${short}: ${state} — skipped`); out.perCommit.push({ sha, state }); continue;
    }
    if (!ext.diff) { log(`  ${short}: no auditable (non-sensitive) files — skipped`); out.perCommit.push({ sha, state: 'no-clean-files' }); continue; }
    if (ext.diff.length > maxDiffChars) {
      log(`  ${short}: diff ${ext.diff.length} chars exceeds --max-diff-chars ${maxDiffChars} — RECORDED as diff-too-large`);
      out.perCommit.push({ sha, repo: path.basename(root), state: 'diff-too-large', diffChars: ext.diff.length });
      continue;
    }
    const chunks = chunkDiff(ext.diff, maxChars);
    log(`  ${short}: ${path.basename(root)} · ${ext.diff.length} chars${chunks.length > 1 ? ` · ${chunks.length} chunks` : ''}`);

    const collected = [];
    let unmeasured = 0; // a skipped/failed/unparsed pass: the commit is incomplete, not "found less"
    for (const passName of PASSES) {
      for (const chunk of chunks) {
        try {
          const r = engine === 'gpt'
            ? await runGptPass(gptClient, zodTextFormat, model, passName, chunk, PASS_REASONING[passName] ?? null)
            : await runGeminiPass(model, passName, chunk);
          collected.push(...r.findings); if (gateCellState(r) !== 'ok') unmeasured++;
        } catch (err) {
          if (String(err?.message).includes('[egress-gate]')) throw err;
          unmeasured++; log(`      ! ${passName} failed: ${String(err?.message).slice(0, 120)} — pass unmeasured`);
        }
      }
    }
    for (const f of collected) {
      out.findings.push({
        commit: sha, repo: path.basename(root), model, pass: 'solo-generator',
        severity: f.severity, category: f.category, section: f.section || (ext.files[0] || ''),
        detail: f.detail, risk: f.risk, recommendation: f.recommendation, is_quick_fix: !!f.is_quick_fix, importance: f.importance ?? null, pre_existing: f.pre_existing ?? null, newly_reachable: f.newly_reachable ?? null,
      });
    }
    log(`      → ${collected.length} finding(s)`);
    out.perCommit.push({ sha, repo: path.basename(root), ...reviewCommitState({ measured: !unmeasured, error: `${unmeasured} pass call(s) unmeasured` }), findings: collected.length, chunks: chunks.length });
    atomicWriteFileSync(dest, JSON.stringify(out, null, 2));
  }
  atomicWriteFileSync(dest, JSON.stringify(out, null, 2));
  log(`\nWrote ${out.findings.length} total ${label} finding(s) → ${path.relative(process.cwd(), dest)}`);
}
