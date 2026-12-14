/**
 * @fileoverview Fix-lifecycle transitions (pending / fixed / regressed) a round
 * implies. Pure: the caller applies the plan with `applyLifecycleUpdates`.
 * Design: docs/plans/remediation-state-fix-lifecycle.md.
 */

import { normalizePath } from './file-io.mjs';
import { semanticId } from './findings.mjs';
import { matchesLedgerEntry } from './ledger.mjs';

/** Build the immutable-identity transition payload (§Decision B). */
function buildLifecycleUpdate(action, e, round) {
  return {
    action,                                      // 'mark-fixed' | 'mark-regressed'
    topicId: e.topicId,                          // ledger addressing (apply side)
    findingFingerprint: e.semanticHash || semanticId(e), // DB addressing (audit_findings.finding_fingerprint)
    pass: e.pass ?? null,
    primaryFile: (Array.isArray(e.affectedFiles) && e.affectedFiles[0]) || null,
    resolvedRound: round,
  };
}

/**
 * PURE. Compute the fix-lifecycle transitions a round-diff implies — mirrors
 * `finalizeLedgerOutcomes`'s "return a plan the caller applies" contract, but
 * keyed on the (ledger × current findings × changedFiles) round-diff rather
 * than a Stage-2 adjudication result.
 *
 * Two evidence-gated transitions, both requiring the entry be a `session` entry
 * whose scope actually changed this round (the "work happened" guard against a
 * flaky non-re-emission):
 *   - **A1 `pending|regressed → fixed`**: adjudicationOutcome ∈ {accepted,
 *     severity_adjusted}, and NO current finding still matches the entry.
 *   - **A2 `fixed|verified → regressed`**: SOME current finding still matches.
 *
 * **Three-way verdict.** "Not re-raised" is absence of evidence, so with
 * `coverage` given, A1 also needs the entry's pass to have re-read every
 * affected file, whole, this round. A missing line, a closed ticket or an
 * unrelated passing test is never proof. An `inconclusive` entry gets NO
 * transition and stays open.
 *
 * "Still raised?" uses `matchesLedgerEntry` — the SAME matcher suppression uses
 * — so the lifecycle can never disagree with what the audit report shows.
 *
 * @param {object} ledger - parsed adjudication ledger
 * @param {object[]} currentFindings - this round's findings (post-suppression)
 * @param {string[]} changedFiles - files changed since the prior round
 * @param {number} round - current round number → resolvedRound
 * @param {object} [opts]
 * @param {{fileCovered: (pass: string, file: string) => 'covered'|'not-covered'|'unknown'}} [opts.coverage]
 *   omitted: today's behaviour (not re-raised on a changed scope means fixed)
 * @param {(entry: object) => ({evidence: string}|null)} [opts.recheck] names where moved code went
 * @returns {{updates: Array<object>, verdicts: Array<{topicId: string, verdict: 'fixed'|'still_broken'|'inconclusive', reason: string}>}}
 */
export function computeFixLifecycleUpdates(ledger, currentFindings, changedFiles = [], round, { coverage = null, recheck = null } = {}) {
  const threshold = parseFloat(process.env.SUPPRESS_SIMILARITY_THRESHOLD || '0.35');
  const changedSet = new Set((changedFiles || []).map(normalizePath));
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  const findings = Array.isArray(currentFindings) ? currentFindings : [];
  const updates = [];
  const verdicts = [];
  const say = (e, verdict, reason) => verdicts.push({ topicId: e.topicId, verdict, reason });
  /** Why the pass's silence about this entry proves nothing, or null when it does. */
  const unexamined = (e) => {
    if (!coverage) return null;
    const states = e.affectedFiles.map((af) => coverage.fileCovered(e.pass ?? '', af));
    // Moved code is followed, not assumed fixed, even when the old file was re-read whole.
    const moved = recheck?.(e)?.evidence;
    if (moved?.startsWith('moved: ')) return `code ${moved}`;
    // A search that did not finish cannot rule a move out.
    if (/^recheck (incomplete|budget)/.test(moved ?? '')) return moved;
    if (states.every((s) => s === 'covered')) return null;
    return states.includes('not-covered') ? 'file not re-examined' : 'coverage unknown';
  };

  for (const e of entries) {
    if ((e.source || 'session') !== 'session') continue;          // A1.3 — session only
    const scopeChanged = Array.isArray(e.affectedFiles) &&
      e.affectedFiles.some(af => changedSet.has(normalizePath(af)));
    if (!scopeChanged) continue;                                   // both transitions need work evidence

    const stillRaised = findings.some(f => matchesLedgerEntry(f, e, { threshold }));

    const realOpen = e.adjudicationOutcome === 'accepted' || e.adjudicationOutcome === 'severity_adjusted';
    const a1Eligible = e.remediationState === 'pending' || e.remediationState === 'regressed';
    if (realOpen && a1Eligible) {
      if (stillRaised) { say(e, 'still_broken', 're-raised this round'); continue; }
      const gap = unexamined(e);
      if (gap) { say(e, 'inconclusive', gap); continue; }
      updates.push(buildLifecycleUpdate('mark-fixed', e, round));  // A1: → fixed
      say(e, 'fixed', 'not re-raised over re-examined files');
      continue;
    }

    const a2Eligible = e.remediationState === 'fixed' || e.remediationState === 'verified';
    if (a2Eligible && stillRaised) {                               // A2: → regressed
      updates.push(buildLifecycleUpdate('mark-regressed', e, round));
      say(e, 'still_broken', 're-raised after a fix');
    }
  }
  return { updates, verdicts };
}

/** Display prefixes a ledger `pass` can carry that differ from the pass name. */
const PASS_ALIASES = { orphan: 'orphan-introduced', eventwiring: 'event-wiring-symmetry' };

/**
 * Coverage evidence from the round's file-coverage recorder: a file counts only
 * when a COMPLETED pass was handed it whole (`stats.full`), never a cut or a
 * window. A pass with no recorded reads answers `unknown`.
 * @param {{passes: Map<string, {completed: boolean, stats: object[]}>}|null} recorder
 */
export function coverageFromRecorder(recorder) {
  return {
    fileCovered(passName, file) {
      const name = String(passName).toLowerCase();
      const pass = recorder?.passes.get(PASS_ALIASES[name] ?? name);
      if (!pass) return 'unknown';
      const key = normalizePath(file);
      const whole = pass.completed && pass.stats.some((st) => (st.full || []).some((f) => normalizePath(f) === key));
      return whole ? 'covered' : 'not-covered';
    },
  };
}

/** One banner line for the round's verdicts. */
export function formatVerdictBanner(verdicts) {
  const n = (v) => verdicts.filter((x) => x.verdict === v).length;
  return `${n('fixed')} fixed · ${n('still_broken')} still broken · ${n('inconclusive')} inconclusive`;
}
