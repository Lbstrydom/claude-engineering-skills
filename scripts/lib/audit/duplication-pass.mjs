/**
 * @fileoverview Duplication audit pass (Wave 5): the detector finds look-alike pairs in the working tree, the review stage
 * has the model judge them, and the report turns the outcome into findings and a wave state.
 *
 * Reviewer calls and tokens are summed over every batch, failed ones included: a failed call still spends tokens, and
 * dropping them would under-report spend (tests/audit-wave-usage-accounting.test.mjs guards the consequence).
 *
 * @module scripts/lib/audit/duplication-pass
 */

import { DuplicationBouncerResponseSchema } from '../schemas.mjs';
import { gitDiffWithWorkingTree } from '../vcs.mjs';
import { normalizePath } from '../file-io.mjs';
import { computePassLimits } from '../robustness.mjs';
import { getPassPrompt, safeCallGPT } from './llm-helpers.mjs';
import { runDuplicationAnalysis, isEligibleChange } from './duplication-detector.mjs';
import { redactSecrets } from '../sensitive-egress-gate.mjs';
import { reviewPairs } from './duplication-review.mjs';
import { renderDiagnosticValue, SKIP_FILE_REL } from './duplication-skip.mjs';
import { waveEligibility, ineligibleReason, eligibilityNote, waveRecord } from './wave-eligibility.mjs';
import {
  MAX_SHOWN_MATCHES, fallbackMatches, selectShown, buildReviewFindings, buildReviewerFailedFinding,
  buildDetectorFailedFinding, finalizeDeterministicFindings, describePair,
} from './duplication-report.mjs';

const CLEAN_LINE = 'Duplication: clean — no candidates over threshold';

/** What the search could not cover, as counts: the gap behind an `unmeasured` wave. */
function coverageGapText(coverage) {
  if (!coverage?.unmeasured) return '';
  const o = coverage.omitted || {};
  return [
    coverage.gaps > 0 && `${coverage.gaps} file(s) could not be read or parsed`,
    o.probes > 0 && `${o.probes} changed function(s) not compared (over the limit)`,
    o.pairs > 0 && `${o.pairs} pair(s) past the review limit`,
    o.strongMatches > 0 && `${o.strongMatches} further strong match(es) not shown`,
  ].filter(Boolean).join('; ');
}

const MAX_NAMES_SHOWN = 5;
const SCOPE_NOTE = { 'changed-files': 'changed files only', 'repo-degraded': 'walk degraded' };
const GIT_STATE_LINE = {
  'differs-from-HEAD': 'skip list differs from the last commit: these rules are not committed yet',
  'not-in-HEAD': 'skip list is not in the last commit: these rules are not committed yet',
  unknown: 'skip list commit state could not be checked',
};

/** The summary's skip note: how many files the repo's own list took out, and what that count covers. */
function skipNote(coverage) {
  const n = coverage?.skipped ?? 0;
  if (n === 0) return '';
  const scope = SCOPE_NOTE[coverage.skipScope];
  return ` (${n} file${n === 1 ? '' : 's'} skipped by ${SKIP_FILE_REL}${scope ? `; ${scope}` : ''})`;
}

/** One stderr line per rule, per problem and per commit state. Values go through one renderer; nothing here fails the wave. */
function writeSkipDiagnostics(coverage) {
  if (!coverage || coverage.skipScope === undefined) return;
  const say = (line) => process.stderr.write(`  ${line}\n`);
  const scope = SCOPE_NOTE[coverage.skipScope];
  for (const problem of coverage.skipProblems || []) say(`Duplication: skip list — ${problem}`);
  for (const rule of coverage.skipRules || []) {
    const files = rule.files || [];
    const count = rule.fileCount ?? files.length;
    if (count === 0) {
      if (coverage.staleChecked) say(`skip rule ${renderDiagnosticValue(rule.path)} matched no source file`);
      continue;
    }
    const shown = files.slice(0, MAX_NAMES_SHOWN).map(renderDiagnosticValue).join(', ');
    const listNote = rule.truncated ? `first ${files.length} in the result JSON` : 'full list in the result JSON';
    const more = count > MAX_NAMES_SHOWN ? `… and ${count - MAX_NAMES_SHOWN} more (${listNote})` : '';
    say(`skip rule ${renderDiagnosticValue(rule.path)}: ${count} file(s) — ${shown}${more}${scope ? ` (${scope})` : ''}`);
  }
  const stateLine = GIT_STATE_LINE[coverage.skipConfig?.gitState];
  if (stateLine) say(stateLine);
}

/**
 * Duplication audit pass (Wave 5).
 *
 * @returns {Promise<{result: object, usage: object, latencyMs: number}>}
 */
export async function runDuplicationPass({
  openai, ctx, passPrompt, changedFiles, auditBaseCommit,
  focusBlock, planContent, historyBlock, ledgerFile, impactSet, isR2Plus,
}) {
  const dupStart = Date.now();
  let reviewCalls = 0;
  let reviewUsage = null;
  let dupFindings = [];
  let dupSummary = '';
  // How much of the change this wave could read at all (JS/TS only) — see wave-eligibility.mjs.
  let eligibility = null;
  let dupChangedPaths = null; // the change set the detector was actually handed (git diff ∩ scope)
  let waveRan = 'completed';
  let waveReason = null;
  let dropped = [];
  let cut = [];
  let skipRecord = null;
  try {
    let report = { state: 'unavailable', reason: 'no auditBaseCommit resolved for this audit run', deterministicFindings: [], pairs: [] };
    // Test-only injection point: a hermetic harness can exercise the findings → review path with a synthetic report.
    if (ctx.__runDuplicationAnalysis) {
      report = await ctx.__runDuplicationAnalysis({ repoRoot: process.cwd(), changedFiles: changedFiles || [], auditBaseCommit });
    } else if (auditBaseCommit) {
      const diff = gitDiffWithWorkingTree(process.cwd(), auditBaseCommit);
      if (diff.ok) {
        // `changedFiles == null` is a full-scope audit (unbounded); an EMPTY array means admission rejected everything, i.e. nothing.
        const scopeSet = new Set((changedFiles || []).map(normalizePath));
        const inScope = (p) => changedFiles == null || scopeSet.has(normalizePath(p));
        const richChangedFiles = [
          ...diff.files.added.filter(inScope).map((p) => ({ status: 'added', currentPath: p })),
          ...diff.files.modified.filter(inScope).map((p) => ({ status: 'modified', currentPath: p })),
          ...diff.files.untracked.filter(inScope).map((p) => ({ status: 'added', currentPath: p })),
          ...diff.files.renamed.filter((r) => inScope(r.to)).map((r) => ({ status: 'renamed', currentPath: r.to, previousPath: r.from })),
        ];
        dupChangedPaths = richChangedFiles.map((e) => e.currentPath);
        report = await runDuplicationAnalysis({ repoRoot: process.cwd(), changedFiles: richChangedFiles, auditBaseCommit });
      } else {
        report = { state: 'unavailable', reason: `git diff failed: ${diff.error.message}`, deterministicFindings: [], pairs: [] };
      }
    }

    // Eligibility is measured on the change set the detector was actually handed (its own predicate), never assumed.
    eligibility = waveEligibility(
      dupChangedPaths ?? (changedFiles || []),
      (p) => isEligibleChange({ status: 'modified', currentPath: p }),
    );
    const gapText = coverageGapText(report.coverage);
    const skipText = skipNote(report.coverage);
    writeSkipDiagnostics(report.coverage);
    if (report.coverage?.skipScope !== undefined) {
      const { skipped, skipRules, skipProblems, staleChecked, skipScope, skipConfig } = report.coverage;
      skipRecord = { skipped, skipRules, skipProblems, staleChecked, skipScope, skipConfig };
    }
    if (report.state === 'clean' && eligibility.state === 'ineligible') {
      // "clean" would be a lie: the detector reads JS/TS only and every changed file was something else.
      dupSummary = `Duplication: INELIGIBLE — ${ineligibleReason(eligibility, 'js/ts')}`;
      process.stderr.write(`  ${dupSummary}\n`);
    } else if (report.state === 'clean' && gapText) {
      waveRan = 'unmeasured';
      waveReason = gapText;
      dupSummary = `Duplication: UNMEASURED — no candidates found, but ${gapText}${skipText}.`;
      process.stderr.write(`  ${dupSummary}\n`);
    } else if (report.state === 'clean') {
      const note = eligibilityNote(eligibility, 'js/ts');
      dupSummary = `${CLEAN_LINE}${note ? ` (${note})` : ''}${skipText}.`;
    } else if (report.state === 'unavailable') {
      waveRan = 'unavailable';
      waveReason = report.reason;
      process.stderr.write(redactSecrets(`  Duplication: SKIPPED (unavailable — ${report.reason})\n`));
      dupSummary = `Duplication: SKIPPED (unavailable — ${report.reason})`;
    } else if (report.state === 'failed') {
      waveRan = 'errored';
      waveReason = report.code || 'INTERNAL';
      process.stderr.write(`  Duplication: FAILED — ${waveReason}\n`);
      dupFindings = [buildDetectorFailedFinding(report.code)];
      dupSummary = 'Duplication: detector failed — see finding.';
    } else {
      // 'findings' — deterministic findings always land; look-alike pairs go through the review.
      const deterministic = finalizeDeterministicFindings(report.deterministicFindings);
      const pairs = report.pairs || [];
      const review = pairs.length === 0 ? null : await reviewPairs(pairs, {
        repoRoot: process.cwd(),
        callReviewer: async (prompt, count) => {
          const res = await safeCallGPT(openai, {
            ...passPrompt({
              rubric: getPassPrompt('duplication'),
              focusBlock,
              passName: 'duplication',
              planContent,
              ledgerFile: isR2Plus ? ledgerFile : null,
              impactSet,
              isR2Plus,
              historyBlock,
              codeHeader: `## Pairs (${count})`,
              code: prompt,
            }),
            schema: DuplicationBouncerResponseSchema,
            schemaName: 'duplication_bouncer',
            reasoning: 'low',
            ...computePassLimits(prompt.length, 'low'),
            passName: 'duplication',
          }, null);
          return { decisions: res?.result?.decisions ?? null, usage: res?.usage ?? null };
        },
      });
      let reviewFindings = [];
      let notReviewed = 0;
      let heldBack = 0;
      if (review) {
        reviewCalls = review.calls;
        reviewUsage = review.calls > 0 ? review.usage : null;
        notReviewed = review.unreviewed.length;
        const split = selectShown([...review.kept, ...fallbackMatches(review.unreviewed)]);
        cut = split.cut.map((m) => describePair(m.pair));
        dropped = review.dropped.map((d) => describePair(d.pair, d.rationale));
        reviewFindings = buildReviewFindings(split.shown);
        if (notReviewed > 0) reviewFindings.push(buildReviewerFailedFinding(notReviewed));
        heldBack = review.refused.length;
      }
      dupFindings = [...deterministic, ...reviewFindings];
      const reasons = [
        notReviewed > 0 && `REVIEWER_FAILED: ${notReviewed} pair(s) not reviewed`,
        heldBack > 0 && `${heldBack} pair(s) held back by the secret check, not reviewed`,
        gapText,
      ].filter(Boolean);
      if (notReviewed > 0) waveRan = 'errored';
      else if (gapText || heldBack > 0) waveRan = 'unmeasured';
      waveReason = reasons.length > 0 ? reasons.join('; ') : null;
      dupSummary = `Duplication: ${dupFindings.length} finding(s) (${deterministic.length} deterministic, ${reviewFindings.length - (notReviewed > 0 ? 1 : 0)} look-alike)`
        + (cut.length > 0 ? `; ${cut.length} further match(es) cut at ${MAX_SHOWN_MATCHES}, listed in the result JSON` : '')
        + (reasons.length > 0 ? `; ${reasons.join('; ')}` : '') + skipText + '.';
    }
  } catch (err) {
    // Still fail-open — a wave must never abort the audit. Name and stack go to stderr; only a code leaves this function.
    process.stderr.write(redactSecrets(`  Duplication: unexpected ${err?.name || 'Error'} — ${err?.message}\n${err?.stack ? `${err.stack}\n` : ''}`));
    dupFindings = [buildDetectorFailedFinding('INTERNAL')];
    dupSummary = 'Duplication: unexpected error — see finding.';
    waveRan = 'errored';
    waveReason = 'INTERNAL';
  }
  return {
    result: { pass_name: 'duplication', findings: dupFindings, summary: dupSummary },
    _wave: waveRecord(eligibility, 'js/ts', waveRan, waveReason),
    // Pairs the reviewer dropped, and matches cut by the display limit: paths and names only, so wrong calls can be measured.
    _dropped: dropped,
    _cut: cut,
    // The repo skip list's full account (every rule with its complete file list), so the structured record is as complete as its scope says.
    _skip: skipRecord,
    callCount: reviewCalls,
    usage: reviewUsage ?? { input_tokens: 0, cached_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0 },
    latencyMs: Date.now() - dupStart,
  };
}
