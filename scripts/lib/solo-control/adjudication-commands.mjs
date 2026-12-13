/**
 * @fileoverview Blind adjudication: build the sheet (merge), grade it with a second rater (judge-gpt), and score it.
 *
 * @module scripts/lib/solo-control/adjudication-commands
 */
import { parseCsv, csvLine } from './csv.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { argOption, hasFlag, log } from '../cli-io.mjs';
import {
  BLIND_CSV,
  OUT_DIR,
  optOrDie,
  BLIND_MAP,
  policyOrDie,
  refusedFor,
  listSFindings,
  STAGE_TYPE,
  CALL_LEDGER_PATH, repoSlugFor
} from './run-env.mjs';
import {
  positiveInt,
  realPath,
  protectedOutputProblem,
  judgeGradeVerdict,
  LEGACY_JUDGE_IDENTITY,
  validateGradings,
  rowSig,
  sheetPairingProblems,
  decisionArms, sheetHumanWork
} from './hardening-guards.mjs';
import { resolveModel } from '../model-resolver.mjs';
import { sha256hex } from './apparatus-artifacts.mjs';
import {
  seedResumedGrades,
  qualifyBatchCluster,
  splitApparatusGaps,
  labelCoverage,
  decisionStatusFor,
  blockVerdictUnlessFinal, nextBatchIndex
} from './run-guards.mjs';
import { atomicWriteFileSync } from '../file-io.mjs';
import { locateCommit, extractDiff } from './diff-extraction.mjs';
import { runGptJudgeBatch } from './judge.mjs';
import { unmeasuredCommits, commitsCompleteForAllArms } from './completion.mjs';
import { scopeExternalToUnits } from './unit-scope.mjs';
import { fetchExternalFindings } from './store-queries.mjs';
import { dupHash } from './cluster-propose.mjs';
import { createAnthropicClient } from '../anthropic-client.mjs';
import { seededShuffle } from '../audit-shadow.mjs';
import { readLedger, aggregateCostForArm } from './ledger.mjs';

// ── GPT independent judge (blind adjudication, second rater) ─────────────────
//
// Companion to `apparatus` (which uses GPT to GENERATE findings) — this uses GPT
// to GRADE the blind sheet, an independent second rater alongside the Claude-
// subagent pass. Directly tests the "Claude-judging-Claude" bias concern
// (docs/research/runbooks/solo-control-experiment.md design point 2) by having a different model
// family blind-grade the SAME rows. GPT has no live git access via the API, so
// each commit's FULL diff (the same chunkDiff-fixed evidence the generation
// passes saw, but sent WHOLE here — no re-chunking, so the judge never grades
// against a lone fragment) is embedded directly in the prompt, batched per
// commit (further split by row-count to avoid output truncation on large
// commits).
//
// Reads the UNLABELED blind-adjudication.csv — must NEVER read .blind-map.json
// (the unblind key; leaking it would invalidate the judge's independence).
// Writes a SEPARATE file (default blind-adjudication-gpt.csv) — never touches
// the Claude-judge sheet.

/** A blind sheet as RFC 4180 records (see lib/solo-control/csv.mjs): `rows` are the identity columns by name, `records` the raw cells in sheet order. */
export function readBlindSheet(csvPath) {
  const [header = [], ...records] = parseCsv(fs.readFileSync(csvPath, 'utf8'));
  // a sheet missing a column would index cells[-1] (a property csvLine never serialises) and grade rows into nowhere
  const absent = ['blind_id', 'commit', 'severity', 'category', 'file', 'detail', 'label', 'proof', 'cluster', 'matches', 'pattern'].filter((n) => !header.includes(n));
  if (absent.length) throw new Error(`blind sheet ${path.basename(csvPath)} is missing column(s): ${absent.join(', ')}`);
  const col = (n) => header.indexOf(n);
  const iId = col('blind_id'), iCommit = col('commit'), iSev = col('severity'), iCat = col('category'), iFile = col('file'), iDetail = col('detail');
  const rows = records.map((c) => ({ blindId: c[iId], commit: c[iCommit], severity: c[iSev], category: c[iCat], file: c[iFile], detail: c[iDetail] }));
  return { header, rows, records };
}

export async function cmdJudgeGpt() {
  const srcPath = argOption('csv') ? path.resolve(argOption('csv')) : BLIND_CSV;
  const outPath = path.join(OUT_DIR, argOption('out', 'blind-adjudication-gpt.csv'));
  const rowBatchSize = optOrDie(positiveInt, 'batch-size', '40'); // 0 would re-send the SAME paid batch forever
  const maxDiffChars = optOrDie(positiveInt, 'max-diff-chars', '600000');
  const force = hasFlag('force');
  if (!fs.existsSync(srcPath)) { log(`No blind sheet at ${path.relative(process.cwd(), srcPath)} — run merge first.`); process.exit(1); }
  // the checkpoint REPLACES outPath after every commit: it must never be the input sheet NOR the canonical human-labelled sheet / private map
  // (a copied input with --out blind-adjudication.csv overwrote the labels)
  // --out names a file INSIDE the solo-control output dir: `--out ../../.env` used to resolve anywhere on disk
  // compared by REAL path: a link inside the output dir that points elsewhere is not inside it
  const relOut = path.relative(realPath(OUT_DIR), realPath(outPath));
  if (relOut.startsWith('..') || path.isAbsolute(relOut)) { log(`FATAL: --out must stay inside ${path.relative(process.cwd(), OUT_DIR)}`); process.exit(2); }
  { const why = protectedOutputProblem(outPath, [srcPath, BLIND_CSV, BLIND_MAP], realPath); if (why) { log(`FATAL: ${path.relative(process.cwd(), outPath)} ${why} — the checkpoint would overwrite it`); process.exit(2); } }
  const recipientPolicy = policyOrDie(); // the full diff of every sheet commit goes to GPT

  const { header, rows, records } = readBlindSheet(srcPath);
  const iLabel = header.indexOf('label'), iProof = header.indexOf('proof'), iCluster = header.indexOf('cluster'), iMatches = header.indexOf('matches'), iPattern = header.indexOf('pattern');

  // RESUME (crash/interruption safety — found live: a session restart killed
  // this process mid-run and the ONLY-write-at-the-end version lost 12 fully-
  // graded commits' worth of real spend). Seed gradingByBlindId from any prior
  // partial output at outPath; every commit checkpoints as it finishes below,
  // so a killed process never loses more than its in-flight commit.
  const { createOpenAIClient } = await import('../openai-client.mjs');
  const { zodTextFormat } = await import('openai/helpers/zod');
  try { const mr = await import('../model-resolver.mjs'); await mr.refreshModelCatalog?.(); } catch { /* offline */ }
  const gptModel = resolveModel(argOption('model', 'latest-gpt'));
  const client = await createOpenAIClient({ purpose: 'gpt' });

  const kdPath = path.join('docs/experiments/audit-effectiveness/known-defects.json');
  const kdText = fs.existsSync(kdPath) ? fs.readFileSync(kdPath, 'utf8') : '';
  const knownDefects = kdText ? (JSON.parse(kdText).defects || []) : [];

  // A grade depends on the judge MODEL and the known-defect rubric it was shown, neither of which is in the row content
  // seedResumedGrades fingerprints. The identity is written INTO each graded row (a judge_identity column), so it is replaced
  // atomically with the grade it describes — a sidecar was a second file and an interrupted pair could not be told from a healthy one.
  const judgeIdentity = `${gptModel}|${sha256hex(kdText).slice(0, 16)}`;
  const hasIdent = header.includes('judge_identity');
  const iIdent = hasIdent ? header.indexOf('judge_identity') : header.length;
  const gradingByBlindId = new Map();
  let backupNeeded = force; // any run that is about to REPLACE grades with fewer/other ones keeps the old output first
  if (fs.existsSync(outPath) && !force) {
    const [priorHeader = [], ...priorRecords] = parseCsv(fs.readFileSync(outPath, 'utf8'));
    const pc = Object.fromEntries(['blind_id', 'commit', 'severity', 'category', 'file', 'detail', 'label', 'proof', 'cluster', 'matches', 'pattern', 'judge_identity'].map((n) => [n, priorHeader.indexOf(n)])); const priorAll = priorRecords.map((c) => ({ blindId: c[pc.blind_id], commit: c[pc.commit], severity: c[pc.severity], category: c[pc.category], file: c[pc.file], detail: c[pc.detail], label: c[pc.label], proof: c[pc.proof], cluster: c[pc.cluster], matches: c[pc.matches], pattern: c[pc.pattern], identity: c[pc.judge_identity] }));
    const verdict = (p) => judgeGradeVerdict({ hasColumn: pc.judge_identity >= 0, rowIdentity: p.identity, current: judgeIdentity });
    const priorRows = priorAll.filter((p) => !p.label || verdict(p) !== 'discard');
    const wrongJudge = priorAll.filter((p) => p.label && verdict(p) === 'discard').length;
    if (wrongJudge) backupNeeded = true;
    if (wrongJudge) log(`  ⚠ ${wrongJudge} prior grade(s) discarded — made by a different judge model or known-defect rubric; re-grading.`);
    if (priorAll.some((p) => p.label && (pc.judge_identity < 0 || p.identity === LEGACY_JUDGE_IDENTITY))) log('  ⚠ some prior grades predate the judge identity — they are unverifiable (legacy-unverified) but kept');
    // each kept grade keeps ITS identity: a column-less (legacy) grade stays legacy-unverified when re-written, it is never stamped with the current judge
    const identOf = new Map(priorAll.map((p) => [p.blindId, pc.judge_identity >= 0 && p.identity ? p.identity : LEGACY_JUDGE_IDENTITY]));
    const seeded = seedResumedGrades(priorRows, rows); for (const [k, v] of seeded.grades) gradingByBlindId.set(k, { ...v, identity: identOf.get(k) }); // blind ids renumber on re-merge: keep a grade only for the SAME row content
    if (seeded.discarded) backupNeeded = true;
    if (seeded.discarded) log(`  ⚠ ${seeded.discarded} prior grade(s) discarded — their blind_id now names different content (re-merge renumbered); re-grading.`);
    if (gradingByBlindId.size) log(`Resuming — ${gradingByBlindId.size} row(s) already graded in ${path.relative(process.cwd(), outPath)} (use --force to re-grade everything)`);
  }

  // --force re-grades from an empty map; if the provider then fails the final checkpoint would replace a graded output with ungraded rows
  // each forced run keeps its OWN timestamped copy: a fixed name let a second failed --force replace the only backup of the original grades
  if (backupNeeded && fs.existsSync(outPath)) fs.copyFileSync(outPath, `${outPath}.prev-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const byCommit = new Map();
  for (const r of rows) { if (!byCommit.has(r.commit)) byCommit.set(r.commit, []); byCommit.get(r.commit).push(r); }
  log(`GPT judge — model=${gptModel} · ${rows.length} row(s) across ${byCommit.size} commit(s) → ${path.relative(process.cwd(), outPath)}`);

  /** Write the current gradingByBlindId state to outPath — called after EVERY
   * commit so a kill/restart never loses more than the in-flight commit. */
  const writeCheckpoint = () => {
    const lines = [csvLine(hasIdent ? header : [...header, 'judge_identity'])];
    let ungradedNow = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const g = gradingByBlindId.get(r.blindId);
      const cells = [...records[i]];
      if (g) {
        cells[iLabel] = g.label || ''; cells[iProof] = g.proof || ''; cells[iCluster] = g.cluster || `${r.commit}:${r.blindId}`;
        cells[iMatches] = g.matches || ''; cells[iPattern] = g.pattern || '';
      } else { cells[iLabel] = ''; cells[iProof] = ''; cells[iPattern] = ''; ungradedNow++; } // an ungraded row carries NO label from the source sheet into the GPT output
      cells[iIdent] = g ? (g.identity ?? judgeIdentity) : '';
      lines.push(csvLine(cells));
    }
    atomicWriteFileSync(outPath, lines.join('\n') + '\n'); // ONE file: grade and identity are replaced together
    return ungradedNow;
  };

  const failedCommits = [];
  for (const [shortSha, commitRows] of byCommit) {
    if (!force && commitRows.every((r) => gradingByBlindId.has(r.blindId))) {
      log(`  ${shortSha}: already graded (${commitRows.length} row(s)) — skipping (resume)`);
      continue;
    }
    const root = locateCommit(shortSha);
    if (!root) { log(`  ${shortSha}: NOT FOUND in any repo root — ${commitRows.length} row(s) left ungraded`); failedCommits.push(shortSha); continue; }
    const refused = refusedFor([gptModel], root, recipientPolicy);
    if (refused) { log(`  ${shortSha}: POLICY REFUSED (${refused}) — ${commitRows.length} row(s) left ungraded, diff not sent`); failedCommits.push(shortSha); continue; }
    let ext;
    try { ext = extractDiff(root, shortSha); }
    catch (err) {
      if (String(err?.message).includes('[egress-gate]')) log(`  ${shortSha}: EGRESS REFUSAL — ${commitRows.length} row(s) left ungraded`);
      else log(`  ${shortSha}: diff extraction failed (${err.message}) — ${commitRows.length} row(s) left ungraded`);
      failedCommits.push(shortSha); continue;
    }
    if (!ext.diff || ext.diff.length > maxDiffChars) {
      log(`  ${shortSha}: diff ${ext.diff ? ext.diff.length : 0} chars unusable (empty or > --max-diff-chars ${maxDiffChars}) — ${commitRows.length} row(s) left ungraded`);
      failedCommits.push(shortSha); continue;
    }
    const kdMatches = knownDefects.filter((d) => (d.buggyCommit || '').slice(0, 8) === shortSha || (d.fixCommit || '').slice(0, 8) === shortSha);
    const kdBlock = kdMatches.map((d) => `- ${d.id} (${d.severity}) files=[${(d.files || []).join(', ')}]: ${d.expectedFindingRubric}`).join('\n');

    // A resume pays only for the rows it lacks; --force grades them all again. New batches are numbered past every
    // cluster tag this commit already holds, so a new `c1` cannot join an old one.
    const todo = force ? commitRows : commitRows.filter((r) => !gradingByBlindId.has(r.blindId));
    const firstBatch = force ? 0 : nextBatchIndex(commitRows.map((r) => gradingByBlindId.get(r.blindId)?.cluster), shortSha);
    let graded = 0;
    for (let i = 0; i < todo.length; i += rowBatchSize) {
      const rowsBatch = todo.slice(i, i + rowBatchSize);
      try {
        const { gradings } = await runGptJudgeBatch(client, zodTextFormat, gptModel, { shortSha, diff: ext.diff, kdBlock, rowsBatch, reasoning: 'high' });
        const { valid, rejected } = validateGradings(gradings, rowsBatch.map((r) => r.blindId));
        if (rejected.length) log(`      ! judge returned ${rejected.length} grading(s) for ids outside this batch or repeated (${rejected.slice(0, 4).join(', ')}) — ignored`);
        for (const g of valid) gradingByBlindId.set(g.blind_id, qualifyBatchCluster(g, shortSha, firstBatch + i / rowBatchSize));
        graded += valid.length;
      } catch (err) {
        log(`      ! judge batch failed for ${shortSha} rows ${i}-${i + rowsBatch.length}: ${String(err?.message).slice(0, 160)}`);
      }
    }
    log(`  ${shortSha}: ${commitRows.length} row(s), ${ext.diff.length} diff chars, ${kdMatches.length} KD hint(s) → ${graded} graded`);
    writeCheckpoint(); // persist after EVERY commit — the whole point of this fix
  }

  const ungraded = writeCheckpoint();
  log(`\nWrote ${rows.length - ungraded}/${rows.length} graded row(s) → ${path.relative(process.cwd(), outPath)}`);
  if (ungraded) log(`⚠ ${ungraded} row(s) ungraded (failed commits: ${failedCommits.join(', ') || 'none — batch call failures'}) — re-run this command (it will resume) or fill in by hand before scoring.`);
  log('This is a SEPARATE sheet from the Claude-judge pass — do not overwrite blind-adjudication.csv with it.');
  log(`To score it: copy over the canonical path then run score, e.g. cp ${path.relative(process.cwd(), outPath)} ${path.relative(process.cwd(), BLIND_CSV)} && node scripts/solo-control-audit.mjs score`);
}

/**
 * Pull A/B/C findings (with text) for the covered commits from the ledger.
 * Reads the `model_ab_finding_scores` VIEW for CORRECT arm attribution — arm A is
 * the baseline production audit whose findings carry `arm=NULL`; the view's
 * `model_ab_attribute_arms(stage, arm)` + `unnest` maps them to A (and a shared
 * oss-gen finding to BOTH B and C). A raw `audit_findings.arm IN ('A','B','C')`
 * filter would silently drop every baseline-A finding. Joined to audit_findings
 * for the detail text (the view has no snapshot), deduped by (arm, canonical_id)
 * so re-audits of the same commit don't inflate an arm's count.
 */

/** The repository a commit's external rows must come from, or null when it cannot be told. */
function targetRepoFor(commit) {
  const root = locateCommit(commit);
  return root ? repoSlugFor(root) : null;
}

export async function cmdMerge() {
  // Re-running merge REPLACES the canonical sheet: hours of human labels, proofs and cluster edits vanish. Refuse before any (paid) clustering.
  if (!hasFlag('overwrite-labeled') && fs.existsSync(BLIND_CSV)) {
    const prior = fs.existsSync(BLIND_MAP) ? JSON.parse(fs.readFileSync(BLIND_MAP, 'utf8')).map : null;
    const { worked, unverifiable } = sheetHumanWork(parseCsv(fs.readFileSync(BLIND_CSV, 'utf8')), prior);
    if (worked || unverifiable) {
      const why = worked ? `holds ${worked} row(s) with adjudication work` : 'cannot be shown to be untouched (no map, or one written before it recorded the prefilled cells)';
      log(`REFUSING: ${path.relative(process.cwd(), BLIND_CSV)} ${why}; a merge would discard it. Move the sheet aside, or pass --overwrite-labeled.`);
      process.exit(4);
    }
  }
  const mergeId = crypto.randomUUID(); // rides in the sheet (merge_id column) AND the map: a pair from different merges is refused by score
  const sFiles = listSFindings();
  if (sFiles.length === 0) { log('No S-findings-*.json — run `solo-control-audit.mjs run` (per author model) first.'); process.exit(1); }
  const soloRuns = sFiles.map((f) => JSON.parse(fs.readFileSync(path.join(OUT_DIR, f), 'utf8')));
  // Union of covered commits across all solo runs (normally identical). `--commits`
  // narrows to an explicit subset — e.g. the curated known-defects.json commits,
  // excluding older/unrelated backfill commits that accumulated in the same
  // S-findings files (a real ~26% dilution found live: 447 unrelated rows / 207
  // clusters with zero known-defect ground truth, pure adjudication overhead).
  const commitsFilterArg = argOption('commits');
  const allCommits = [...new Set(soloRuns.flatMap((r) => r.generatedFor))];
  const commitsFilter = commitsFilterArg ? new Set(commitsFilterArg.split(',').map((s) => s.trim())) : null;
  const matched = commitsFilter ? allCommits.filter((c) => [...commitsFilter].some((f) => c.startsWith(f) || f.startsWith(c))) : allCommits;
  if (commitsFilter && matched.length !== commitsFilter.size) {
    log(`⚠ --commits requested ${commitsFilter.size} commit(s), matched ${matched.length} in the solo-run data.`);
  }
  // A review stage that never ran would reach the sheet as "found nothing" — refuse, or drop the commit from EVERY arm.
  const unmeasured = unmeasuredCommits(soloRuns, matched);
  if (unmeasured.length && !hasFlag('allow-unmeasured')) {
    log(`REFUSING: ${unmeasured.length} (arm, commit) review(s) never ran — re-run that subcommand for them (resume retries), or pass --allow-unmeasured to drop those commits from every arm:\n${unmeasured.slice(0, 14).map((u) => `  ${u.arm} ${u.commit.slice(0, 12)} — ${u.error}`).join('\n')}`);
    process.exit(4);
  }
  let commits = matched.filter((c) => !unmeasured.some((u) => u.commit === c));
  const seed = Number.parseInt(argOption('seed', '20260704'), 10);
  // Severity scope — applied UNIFORMLY to S and A/B/C so it can't bias the
  // comparison. Default HIGH only: the auto-include tier. Two ADDITIVE, opt-in
  // tiers extend this without changing default behaviour (backward compatible —
  // both default off):
  //   --kd-candidates     any-severity findings whose (commit,file) plausibly
  //                       match one of the curated known-defects.json rubrics.
  //                       RECALL-BIASED (path-overlap only, no text/category
  //                       matching) so a severity cutoff can't silently corrupt
  //                       the one metric with real ground truth.
  //   --medium-sample <N> a stratified, capped, seeded sample of N MEDIUM-only
  //                       clusters (commit x multi-arm strata), Horvitz-Thompson-
  //                       weightable in `score`.
  // Converged design from /brainstorm --with-gemini (2026-07-06): HIGH-only was found structurally biased by both external
  // models (solo arms emit ~2.3x the apparatus's MEDIUM volume, hiding the tier where arm discipline differs most), but
  // full HIGH+MEDIUM was ~3.2x the adjudication volume (899 clusters short of ~1930). This is the middle design.
  const sevSet = new Set((argOption('severity', 'high').split(',').map((x) => x.trim().toUpperCase())));
  const inScope = (sev) => sevSet.has(String(sev || '').toUpperCase());
  const wantKdCandidates = hasFlag('kd-candidates');
  const mediumSampleTarget = Number.parseInt(argOption('medium-sample', '0'), 10) || 0;

  // Known-defect commits (if curated) — needed now (not just for the `matches`
  // column) because the kd-candidate tier match is computed here.
  const kdPath = path.join('docs/experiments/audit-effectiveness/known-defects.json');
  const knownDefects = fs.existsSync(kdPath) ? (JSON.parse(fs.readFileSync(kdPath, 'utf8')).defects || []) : [];
  const { matchesKnownDefect, stratifiedMediumSample } = await import('./stratified-sample.mjs');

  // Uniform blind rows. `detail` is truncated to ONE length for every arm so
  // verbosity/style can't leak arm identity (brainstorm: finding-style mismatch).
  const DETAIL_CAP = 220;
  const unitScoped = scopeExternalToUnits(await fetchExternalFindings(commits, STAGE_TYPE), soloRuns, { allowConflation: hasFlag('allow-unit-conflation'), targetFor: targetRepoFor }); // commit_sha is shared by rounds on one HEAD: scope to the audited unit, refuse conflation
  unitScoped.logs.forEach((l) => log(l)); if (unitScoped.refuse) process.exit(4);
  const ext = unitScoped.rows;
  const extACommits = new Set(ext.filter((e) => e.arm === 'A').map((e) => e.commit_sha));

  // Coverage preflight (§12.4 / R2-H1): a covered commit with NO apparatus (arm A)
  // findings can't be compared — it would read as "solo won" against an empty
  // apparatus. Coverage can come from EITHER the ledger view (live shadow runs) OR
  // the local retro file S-findings-A.json (the `apparatus` subcommand). Refuse on
  // real gaps; the fix is `solo-control-audit.mjs apparatus --commits <gaps>`.
  const viewACommits = extACommits;
  const localA = soloRuns.find((r) => (r.armLabel || '') === 'A');
  const localACommits = new Set(localA ? localA.perCommit.filter((c) => c.state === 'ran').map((c) => c.sha) : []);
  const { gaps, covered } = splitApparatusGaps(commits, viewACommits, localACommits);
  if (gaps.length && !hasFlag('allow-apparatus-gaps')) {
    log(`REFUSING: ${gaps.length}/${commits.length} commit(s) have NO apparatus (arm A) findings (ledger view OR local retro) — an empty apparatus arm would falsely read as "solo won":`);
    for (const g of gaps.slice(0, 14)) log(`  ${g.slice(0, 12)} — run: node scripts/solo-control-audit.mjs apparatus --commits ${g.slice(0, 12)}`);
    log('Or pass --allow-apparatus-gaps to score only the covered commits (documented lower coverage).');
    process.exit(4);
  }
  if (gaps.length) { log(`  --allow-apparatus-gaps: dropping ${gaps.length} gap commit(s) from every arm.`); commits = covered; }
  const commitsSet = new Set(commits);
  // Collect ALL severities (not just in-scope) so the kd-candidate + medium-pool
  // tiers and the free LOW-volume stat all have the data they need; `tier` decides
  // what actually reaches the sheet. Every row still gets a dupHash-derived `_i`-
  // independent `dup` key (used as the cluster-column fallback + LOW-stat scoping).
  const allRows = [];
  const lowVolumeByArm = {};
  for (const run of soloRuns) {
    const isLocalApparatus = (run.armLabel || '') === 'A';
    const arm = run.armLabel || 'S';
    for (const f of run.findings) {
      if (!commitsSet.has(f.commit)) continue;
      if (isLocalApparatus && extACommits.has(f.commit)) continue; // double-count guard
      if (String(f.severity || '').toUpperCase() === 'LOW') lowVolumeByArm[arm] = (lowVolumeByArm[arm] || 0) + 1;
      allRows.push({ arm, commit: f.commit, severity: f.severity, category: f.category, file: f.section, detail: (f.detail || '').slice(0, DETAIL_CAP), dup: f._dup ?? dupHash(f.category, f.section, f.detail), fingerprint: null });
    }
  }
  for (const e of ext) {
    if (!commitsSet.has(e.commit_sha)) continue;
    if (String(e.severity || '').toUpperCase() === 'LOW') lowVolumeByArm[e.arm] = (lowVolumeByArm[e.arm] || 0) + 1;
    allRows.push({ arm: e.arm, commit: e.commit_sha, severity: e.severity, category: e.category, file: e.primary_file, detail: (e.detail || '').slice(0, DETAIL_CAP), dup: dupHash(e.category, e.primary_file, e.detail), fingerprint: e.finding_fingerprint });
  }

  // kdHint is computed for EVERY row (independent of tier/--kd-candidates) — a
  // HIGH (auto-tier) row that happens to be the ACTUAL known-defect match is the
  // single most valuable hint on the whole sheet; it must not be reserved for the
  // kd-candidate tier only. --kd-candidates instead controls whether a match on a
  // row that ISN'T already auto-included ADDS it to the sheet as a new tier.
  for (const r of allRows) r.kdHint = matchesKnownDefect(r, knownDefects);

  // Tier each row: auto (in --severity scope) > kd-candidate (any severity, opt-in,
  // recall-biased path match) > medium-pool (severity=MEDIUM, sampling candidate)
  // > excluded (mostly LOW; never reaches the sheet, but already counted above).
  for (const r of allRows) {
    if (inScope(r.severity)) { r.tier = 'auto'; continue; }
    if (wantKdCandidates && r.kdHint) { r.tier = 'kd-candidate'; continue; }
    r.tier = String(r.severity || '').toUpperCase() === 'MEDIUM' ? 'medium-pool' : 'excluded';
  }
  const rows = allRows.filter((r) => r.tier !== 'excluded');
  // Cluster-PROPOSE pre-pass (offline aggregation aid): the LLM suggests duplicate
  // groups (bias to over-split), the human overrides. Sensitive rows never sent;
  // any failure → deterministic dupHash fallback. Proposals seed the `cluster` col.
  //
  // BATCHED PER COMMIT — two independent reasons, not just one: (1) a finding in
  // commit X can never be "the same underlying defect" as one in commit Y, so a
  // global cross-commit cluster call is semantically meaningless; (2) it's also
  // technically infeasible at scale — 1612 rows in one call blew both the input
  // context and the ~4000-token output budget (a full index-partition of 1612 items
  // doesn't fit), so every call silently degraded to the dupHash fallback. Batching
  // by commit fixes both: each batch is small (a few hundred rows at most) AND the
  // only grouping that could ever be correct.
  const { proposeClusters } = await import('./cluster-propose.mjs');
  const CLUSTER_MODEL = 'claude-sonnet-5'; // proposeClusters' own default, named so the policy check and the call cannot disagree
  const recipientPolicy = policyOrDie();
  const clusterOf = new Map();
  const clusterModesUsed = new Set();
  // Force sdk explicitly rather than the ambient CLAUDE_BACKEND — same lever
  // AGENTS.md documents for the gate calls, applied here for a different
  // reason: under a local `cli` backend this loop is ~1 subprocess spin-up per
  // ≤50-row batch (35 commits here → dozens of sequential `claude -p` calls),
  // each able to run to its own 120s per-call ceiling with NOTHING printed in
  // between. Measured 2026-09-22: a real run against exp5's ~2.5k HIGH-tier
  // rows was silent — zero stdout, near-zero parent CPU, no parent-owned
  // sockets (the cli backend delegates the actual network I/O to a child
  // `claude` process, invisible to a process-level liveness check) — for
  // 2.5 hours before being killed as presumed-hung. The per-call arithmetic
  // (dozens of calls × up to 120s) matches that wall-clock almost exactly, so
  // the kill was very likely premature. `backend:'sdk'` removes the
  // subprocess-spawn overhead entirely (a real HTTPS call per batch, no CLI
  // process startup), and the progress line below removes the silence — the
  // two together are the fix, not either alone.
  // `.catch(() => null)` DISCARDED THE REASON, so a broken sdk credential and
  // a deliberate no-Claude run produced the same silent degradation: clustering
  // just stopped being model-assisted and nothing said why. Still degrades —
  // clustering is advisory — but the reason is reported. The pin itself stays:
  // this call passes `system`, which the cli backend cannot honour.
  const client = await createAnthropicClient({ backend: 'sdk' }).catch((err) => {
    log(`  clustering will run unassisted — the sdk client could not be built: ${err?.message || err}`);
    return null;
  });
  const rowsByCommit = new Map();
  rows.forEach((r, i) => {
    if (!rowsByCommit.has(r.commit)) rowsByCommit.set(r.commit, []);
    rowsByCommit.get(r.commit).push(i);
  });
  let clusteredCommits = 0;
  const totalCommitsToCluster = rowsByCommit.size;
  for (const [commitSha, idxs] of rowsByCommit) {
    const batch = idxs.map((i) => ({ category: rows[i].category, file: rows[i].file, detail: rows[i].detail }));
    let prop;
    // The batch (category, file path, detail of real findings) goes to the clustering model: consult the policy for the repo
    // that holds this commit first. Unlocatable or refused ⇒ the deterministic dup-hash fallback, nothing sent.
    const cRoot = locateCommit(commitSha);
    const cRefused = cRoot ? refusedFor([CLUSTER_MODEL], cRoot, recipientPolicy) : 'commit not locatable — repo identity unknown';
    if (cRefused) { log(`  cluster ${commitSha.slice(0, 8)}: POLICY REFUSED (${cRefused}) — unassisted, nothing sent`); prop = { clusters: {}, mode: 'policy-refused' }; }
    else try { prop = await proposeClusters(batch, { client, model: CLUSTER_MODEL }); }
    catch (err) { log(`  cluster ${commitSha.slice(0, 8)}: model clustering failed (${String(err?.message || err).slice(0, 120)}) — dup-hash fallback`); prop = { clusters: {}, mode: 'duphash-degraded' }; }
    clusteredCommits++;
    log(`  cluster ${clusteredCommits}/${totalCommitsToCluster}: ${commitSha.slice(0, 8)} · ${idxs.length} row(s) · mode=${prop.mode}`);
    clusterModesUsed.add(prop.mode);
    for (const [cid, localIdxs] of Object.entries(prop.clusters)) {
      const globalCid = `${commitSha.slice(0, 8)}:${cid}`;
      for (const li of localIdxs) clusterOf.set(idxs[li], globalCid);
    }
  }
  const clusterMode = clusterModesUsed.size === 1 ? [...clusterModesUsed][0] : [...clusterModesUsed].join('+');

  // Cluster-level tier + sampling: a cluster reaches the sheet automatically if
  // ANY member row is tier='auto' or 'kd-candidate'; a PURE medium-pool cluster
  // (every member tier='medium-pool') is only a CANDIDATE — it's included iff the
  // stratified sampler picks it. This is why clustering ran over the tier UNION
  // above (not each tier separately): a HIGH row and a MEDIUM row describing the
  // same underlying defect must land in one cluster so the medium-pool row rides
  // in "for free" via auto-inclusion, rather than being independently sampled.
  const clusterKeyOf = (i) => clusterOf.get(i) || `solo:${rows[i].commit.slice(0, 8)}:${rows[i].dup}`; // commit-scoped: the same text on two commits is not one defect
  const clusterRowIdxs = new Map(); // clusterKey -> [row idx,...]
  rows.forEach((_, i) => {
    const ck = clusterKeyOf(i);
    if (!clusterRowIdxs.has(ck)) clusterRowIdxs.set(ck, []);
    clusterRowIdxs.get(ck).push(i);
  });
  const autoIncludeClusters = new Set();
  const mediumPoolClusters = []; // → stratifiedMediumSample input shape
  for (const [ck, idxs] of clusterRowIdxs) {
    const memberTiers = idxs.map((i) => rows[i].tier);
    if (memberTiers.some((t) => t === 'auto' || t === 'kd-candidate')) { autoIncludeClusters.add(ck); continue; }
    // Pure medium-pool cluster — a sampling candidate.
    mediumPoolClusters.push({ clusterKey: ck, commit: rows[idxs[0]].commit, arms: new Set(idxs.map((i) => rows[i].arm)) });
  }
  const mediumSample = mediumSampleTarget > 0
    ? stratifiedMediumSample(mediumPoolClusters, { targetSize: mediumSampleTarget, seed: seed + 1 })
    : new Map();
  const includedClusters = new Set([...autoIncludeClusters, ...mediumSample.keys()]);
  const includedIdxs = [...clusterRowIdxs.entries()].filter(([ck]) => includedClusters.has(ck)).flatMap(([, idxs]) => idxs);

  // Assign blind ids over the INCLUDED rows only, then shuffle deterministically
  // (seededShuffle — replayable).
  const order = seededShuffle(includedIdxs.slice(), seed);
  const blind = order.map((origIdx, pos) => {
    const ck = clusterKeyOf(origIdx);
    const sampleInfo = mediumSample.get(ck);
    return {
      blindId: `F${String(pos + 1).padStart(3, '0')}`,
      proposedCluster: ck,
      inclusionProb: sampleInfo ? sampleInfo.inclusionProb : 1, // auto-include ⇒ certain (prob 1)
      sheetTier: sampleInfo ? 'medium-sample' : rows[origIdx].tier,
      ...rows[origIdx],
    };
  });

  // Public sheet — NO arm/fingerprint columns. 4-LABEL proof protocol (§12.1/§12.2):
  // `label` = proven|actionable|plausible|false; `proof` = file:line/repro for
  // high-severity; `cluster` = the proposed group (human overrides — merge/split
  // veto); `matches` = the known-defect id this finding proves, if any; `pattern` =
  // OPTIONAL — fill only if you judge this cluster is part of a broader systemic
  // issue (pre-declared criteria: same file/module OR same violated invariant as
  // another labeled cluster — not free-form narrative). Give it a short shared tag
  // (e.g. "reconcile-null-checks") so `score` can group by it later.
  const header = ['blind_id', 'commit', 'severity', 'category', 'file', 'detail', 'label', 'proof', 'cluster', 'matches', 'pattern', 'merge_id'];
  const lines = [header.join(',')];
  for (const b of blind) {
    lines.push(csvLine([b.blindId, b.commit.slice(0, 8), b.severity, b.category, b.file, b.detail, '', '', b.proposedCluster, b.kdHint || '', '', mergeId]));
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  atomicWriteFileSync(BLIND_CSV, lines.join('\n') + '\n');

  // Private mapping (blindId → real arm + severity/category for scoreArms, PLUS
  // sheetTier + inclusionProb so `score` knows which rows are exhaustive
  // (auto/kd-candidate — scoreArms) vs a weighted sample (medium-sample —
  // scoreMediumSampleWeighted) for `score`.
  const map = {};
  for (const b of blind) map[b.blindId] = { arm: b.arm, commit: b.commit, severity: b.severity, category: b.category, fingerprint: b.fingerprint, dup: b.dup, sig: rowSig(b.file, b.detail), cluster: b.proposedCluster, matches: b.kdHint || '', sheetTier: b.sheetTier, inclusionProb: b.inclusionProb };
  // Underpowered/degenerate solo arms → carried so scoring can mark them ineligible.
  const armMeta = {};
  for (const run of soloRuns) armMeta[run.armLabel || 'S'] = { samplingDegenerate: !!run.samplingDegenerate, repeats: run.provenance?.repeats ?? 1 };
  atomicWriteFileSync(BLIND_MAP, JSON.stringify({
    seed, detailCap: DETAIL_CAP, mergeId, commits, clusterMode, armMeta, map,
    knownDefects: knownDefects.map((d) => ({ id: d.id, buggyCommit: d.buggyCommit })),
    lowVolumeByArm, // free descriptive stat — LOW-severity raw finding volume per arm, never graded
    mediumSampleMeta: mediumSampleTarget > 0 ? { targetSize: mediumSampleTarget, poolSize: mediumPoolClusters.length, sampledSize: mediumSample.size } : null,
  }, null, 2));

  const byArm = blind.reduce((a, b) => ((a[b.arm] = (a[b.arm] || 0) + 1), a), {});
  const byTier = blind.reduce((a, b) => ((a[b.sheetTier] = (a[b.sheetTier] || 0) + 1), a), {});
  log(`Blind sheet: ${blind.length} findings (${Object.entries(byArm).map(([k, v]) => `${k}:${v}`).join(' ')}) · tiers(${Object.entries(byTier).map(([k, v]) => `${k}:${v}`).join(' ')}) · clustering=${clusterMode}${knownDefects.length ? ` · ${knownDefects.length} known-defect(s)` : ''} → ${path.relative(process.cwd(), BLIND_CSV)}`);
  if (mediumSampleTarget > 0) log(`  medium-sample: ${mediumSample.size}/${mediumSampleTarget} requested, drawn from a pool of ${mediumPoolClusters.length} pure-MEDIUM clusters.`);
  log(`  LOW-volume per arm (free, unlabeled review-burden stat): ${JSON.stringify(lowVolumeByArm)}`);
  log('Label `label` (proven|actionable|plausible|false); add `proof` (file:line/repro) for high-severity; fix `cluster` (merge/split); confirm/clear `matches` (pre-filled where a known-defect file+commit match was found); optionally set `pattern` for systemic-issue clusters.');
  log('Do NOT open .blind-map.json while labeling. Then: node scripts/solo-control-audit.mjs score');
}

export async function cmdScore() {
  if (!fs.existsSync(BLIND_CSV) || !fs.existsSync(BLIND_MAP)) { log('Run `merge` and label the CSV first.'); process.exit(1); }
  const { map, mergeId: mapMergeId = null, commits, knownDefects = [], armMeta = {}, lowVolumeByArm = {}, mediumSampleMeta = null } = JSON.parse(fs.readFileSync(BLIND_MAP, 'utf8'));
  const [header = [], ...csvRecords] = parseCsv(fs.readFileSync(BLIND_CSV, 'utf8'));
  const col = (n) => header.indexOf(n);
  const iId = col('blind_id'), iLabel = col('label'), iCluster = col('cluster'), iMatches = col('matches'), iProof = col('proof'), iPattern = col('pattern');
  // The sheet and the private map are only meaningful as a PAIR — refuse before reading a single label if they are not.
  const pairing = sheetPairingProblems(map, csvRecords.map((c) => ({ blindId: c[iId], commit: c[col('commit')], severity: c[col('severity')], category: c[col('category')], file: c[col('file')], detail: c[col('detail')] })), { mapMergeId, sheetMergeIds: col('merge_id') >= 0 ? csvRecords.map((c) => c[col('merge_id')]) : [] });
  if (pairing.length) { log(`REFUSING to score: the blind sheet and .blind-map.json are not a pair:\n  ${pairing.join('\n  ')}\n  (re-run merge, or restore the deleted rows — an unfinished sheet must not score as complete)`); process.exit(4); }

  const VALID = new Set(['proven', 'actionable', 'plausible', 'false']);
  // Split by sheetTier: 'auto'/'kd-candidate' are EXHAUSTIVE (every cluster on the
  // sheet is counted directly → scoreArms); 'medium-sample' is a STRATIFIED SAMPLE
  // with a known inclusion probability → scoreMediumSampleWeighted (Horvitz-
  // Thompson). Mixing them into one scoreArms call would silently treat sampled
  // rows as if they were the whole population — wrong denominator, wrong precision.
  const exhaustiveRows = [];
  const sampleRows = [];
  const patternGroups = new Map(); // pattern tag -> [{blindId, commit, arm}]
  let unlabeled = 0, invalid = 0, dataRows = 0;
  const highNeedingProof = [];
  for (const cols of csvRecords) {
    const blindId = cols[iId];
    const m = map[blindId];
    if (!m) continue;
    dataRows++;
    const label = (cols[iLabel] || '').trim().toLowerCase();
    if (!label) { unlabeled++; continue; }
    if (!VALID.has(label)) { invalid++; log(`  ⚠ ${blindId}: invalid label "${label}" (expected proven|actionable|plausible|false) — excluded`); continue; }
    const humanCluster = (cols[iCluster] || m.dup || blindId).trim() || blindId;
    const matches = iMatches >= 0 ? (cols[iMatches] || '').trim() || null : null;
    const pattern = iPattern >= 0 ? (cols[iPattern] || '').trim() || null : null;
    if (pattern) { if (!patternGroups.has(pattern)) patternGroups.set(pattern, []); patternGroups.get(pattern).push({ blindId, commit: m.commit, arm: m.arm }); }
    if ((m.severity || '').toUpperCase() === 'HIGH' && (label === 'proven' || label === 'actionable') && !(iProof >= 0 && (cols[iProof] || '').trim())) {
      highNeedingProof.push(blindId);
    }
    if (m.sheetTier === 'medium-sample') {
      sampleRows.push({ arm: m.arm, label, inclusionProb: m.inclusionProb ?? 1 });
    } else {
      exhaustiveRows.push({ arm: m.arm, commit: m.commit, severity: m.severity, category: m.category, label, humanCluster, matches });
    }
  }

  const coverage = labelCoverage({ dataRows, unlabeled, invalid });
  if (unlabeled + invalid > 0) log(`⚠ ${unlabeled + invalid}/${dataRows} row(s) unlabeled or invalid (coverage ${(coverage * 100).toFixed(0)}%).`);

  const underpowered = Object.entries(armMeta).filter(([, v]) => v.samplingDegenerate).map(([k]) => k);
  const { scoreArms, scoreMediumSampleWeighted } = await import('./scoring.mjs');
  const result = scoreArms(exhaustiveRows, { knownDefects, underpowered, apparatusArm: 'A' });
  const mediumEstimate = sampleRows.length > 0 ? scoreMediumSampleWeighted(sampleRows) : null;

  // Pattern report: a pre-declared "part of a broader systemic issue" tag the
  // adjudicator applied — reported as its OWN metric (systemic-issue detection),
  // never folded into ordinary per-finding precision (brainstorm: avoid post-hoc
  // stacking narratives — only pre-declared, human-applied tags count).
  const patternReport = [...patternGroups.entries()].map(([tag, members]) => ({
    tag, count: members.length, arms: [...new Set(members.map((x) => x.arm))], commits: [...new Set(members.map((x) => x.commit.slice(0, 8)))],
  }));

  const soloMeta = {};
  const armFiles = {};
  for (const f of listSFindings()) {
    const r = JSON.parse(fs.readFileSync(path.join(OUT_DIR, f), 'utf8'));
    const arm = r.armLabel || 'S';
    soloMeta[arm] = { model: r.model, repeats: r.provenance?.repeats ?? 1, samplingDegenerate: !!r.samplingDegenerate };
    armFiles[arm] = r;
  }

  // exp-5 `--decide` (plan §3 H5): the decision function over the call ledger.
  // Two things the plain score does not do: (1) drop any commit that is partial
  // for ANY arm from EVERY arm before scoring, so arms are compared on identical
  // commits (plan §3 "Execution contract"), and (2) hand decide() $/diff per arm
  // from the ledger, null-honest when any contributing row is unpriced.
  const decisionStatus = decisionStatusFor({ coverage, invalid, highNeedingProof });
  let decision = null;
  if (hasFlag('decide')) {
    const rows = readLedger(CALL_LEDGER_PATH);
    const arms = decisionArms(result.arms, armMeta); // every arm in the merged sheet, including a completed arm that found nothing
    const expectedCellsFor = (commit, arm) => (unit) => armFiles[arm]?.perCommit
      ?.findLast((c) => c.sha === commit && c.state === 'ran' && (!unit || c.unitKey === unit))?.expectedCells ?? null;
    // Every audited unit any arm recorded for the commit (discovered units only, `sha:tree`): all arms owe each one.
    const unitsFor = (commit) => [...new Set(Object.values(armFiles).flatMap((f) => f.perCommit || [])
      .filter((c) => c.sha === commit && String(c.unitKey || '').includes(':')).map((c) => c.unitKey))];
    const { kept, dropped } = commitsCompleteForAllArms(rows, arms, commits, expectedCellsFor, unitsFor);
    const keptSet = new Set(kept);
    const rowsKept = rows.filter((r) => keptSet.has(r.commit));
    const scoredKept = kept.length > 0
      ? scoreArms(exhaustiveRows.filter((r) => keptSet.has(r.commit)), { knownDefects, underpowered, apparatusArm: 'A' })
      : result;
    const ledger = { incumbentArm: 'A', costPerDiff: {}, costComplete: {}, recipients: {}, repeats: {} };
    for (const arm of arms) {
      const agg = aggregateCostForArm(rowsKept, arm);
      ledger.costPerDiff[arm] = agg.complete && kept.length > 0 ? +(agg.costUsd / kept.length).toFixed(4) : null;
      ledger.costComplete[arm] = agg.complete;
      ledger.recipients[arm] = new Set(rowsKept.filter((r) => r.arm === arm || (r.sharedBy || []).includes(arm)).map((r) => r.recipient)).size;
      ledger.repeats[arm] = soloMeta[arm]?.repeats ?? 1;
    }
    const { decide } = await import('./scoring.mjs');
    const verdict = decide(scoredKept, ledger);
    // Plan §3: "A verdict may not change the default while any arm in the
    // deciding cohort has > 10% partial cells" — reported, never silently applied.
    const partialFraction = Object.fromEntries(arms.map((arm) => [arm, +(dropped.filter((d) => d.causes.some((c) => c.arm === arm)).length / Math.max(1, commits.length)).toFixed(3)]));
    const worstPartial = Math.max(0, ...Object.values(partialFraction));
    decision = {
      ...verdict, ledger,
      cohort: { commitsScored: commits.length, kept: kept.length, dropped },
      partialFraction,
      verdictBlocked: blockVerdictUnlessFinal(worstPartial > 0.10 ? `INCOMPLETE — ${(worstPartial * 100).toFixed(0)}% partial in at least one arm exceeds the 10% rule; the default may not change on this run` : null, decisionStatus),
    };
  }

  const report = {
    commitsCovered: commits.length,
    labelCoverage: +coverage.toFixed(2),
    decisionStatus,
    ...result,
    mediumSample: mediumSampleMeta ? { ...mediumSampleMeta, labeled: sampleRows.length, estimate: mediumEstimate } : null,
    lowVolumeByArm,
    systemicPatterns: patternReport.length ? patternReport : null,
    soloArmModels: soloMeta,
    ...(decision ? { decision } : {}),
    notes: {
      proofGap: highNeedingProof.length ? `${highNeedingProof.length} HIGH accepted finding(s) lack a proof cell → directional-only (§12.3 P4 gate)` : null,
      invalidLabels: invalid || null,
      caveat: 'Parallel frozen-diff — apparatus-unique value is an UPPER BOUND on external marginal value (in prod, a solo review would fix bugs before the apparatus saw the diff).',
    },
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n'); // main() drains stdout before it exits — a piped report must not truncate
  log('\nInterpretation (§12.2): an eligible solo arm with `matchesApparatus:true` at lower cost puts the apparatus on notice; '
    + 'ineligible (FP/noise ceiling) or under-recall on known defects → the apparatus earns its keep. Compare S-fable vs S-sonnet for the cost frontier.');
}
