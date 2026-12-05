/**
 * @fileoverview What the consumer pre-push hook may conclude from its code-audit step (hook v12; Tier 3 consumer-hook seam).
 *
 * Three decisions, all pure so both directions are testable without a model, a store or a push:
 *
 *  1. {@link classifyAuditOutcome} - did the audit MEASURE anything? An audit that crashed, could not authenticate, or came back
 *     INCOMPLETE produced no evidence about the change, and the hook used to print "config/key error -> noise" and let the push
 *     through (storyline #427, 2026-10-23). The audit's own contract is the oracle, never its prose: `openai-audit.mjs` exits 0 for a
 *     completed run WHATEVER it found (findings are in the `--out` envelope's `verdict`, never in the exit code), 3 for INCOMPLETE,
 *     1/2 for "the CLI itself errored / refused". So a non-zero exit is "did not run" by construction, and exit 0 only counts as a
 *     measurement when the envelope carries a verdict the hook recognises.
 *  2. {@link decideAuditGate} - unmeasured REFUSES unless the one named override is set (and then says so, loudly); findings stay
 *     advisory unless AUDIT_PREPUSH_BLOCK=1; clean passes.
 *  3. {@link decideAuditReuse} - a completed, CONVERGED audit run whose audited tree IS the pushed commit's tree is already the
 *     evidence; re-running it only burns the budget (a ~60-file storyline push timed out at 600s after 3 GPT rounds + Gemini had
 *     passed). Keyed on tree identity - never branch name, never recency. A tree that differs by one byte re-runs UNLESS the
 *     branch's own patches are range-diff-equivalent to the audited commits (lib/patch-equivalence.mjs, hook v13): a rebase or a
 *     cherry-pick recovery moves the tree, not the branch's diff, and is reported as such, never as "the same tree".
 *     {@link auditBudgetSec} scales the budget with the diff when there is nothing to reuse.
 *  4. {@link classifyNoPlanPush} - a push the plan selector resolved NO plan for (hook v13): docs-only and sync-bookkeeping-only
 *     pushes have nothing to audit; anything else would have passed with nothing measured, so it is UNMEASURED.
 *
 * Control-state markers (`ADJACENCY_INCOMPLETE`, lib/audit/control-markers.mjs) are a wave's notice about its OWN execution, never a
 * defect in the change: they are partitioned out of the H/M/L counts and returned as `tooling` lines (consumer report 1d, 2026-11-11 - a
 * PASS whose only entry was the marker read as "found things to address"). They never move an outcome between measured and unmeasured.
 *
 * @module scripts/lib/prepush-audit-gate
 */
import { isControlMarkerFinding, isMeasurementDegradingDetail } from './audit/control-markers.mjs';
import { isPreExisting } from './finding-scope.mjs';

/** The one named override for an audit that did not run. Recorded in the hook's output whenever it is used. */
export const UNMEASURED_OVERRIDE_ENV = 'AUDIT_PREPUSH_ALLOW_UNMEASURED';

/** Verdicts `computeAuditVerdict` can emit for a run that completed (findings-pipeline.mjs). INCOMPLETE is handled apart. */
const CLEAN_VERDICTS = Object.freeze(['PASS']);
const FINDING_VERDICTS = Object.freeze(['NEEDS_FIXES', 'SIGNIFICANT_ISSUES']);

/** A git tree/commit object id (sha-1 or sha-256), the same shape the evidence marker's reader accepts. */
const OBJECT_ID_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** How much of a marker's own `detail` a tooling line carries. The marker text is the message: no per-prefix template exists to drift. */
const TOOLING_DETAIL_CHARS = 200;

/**
 * Count findings by severity, or null when the collection is not readable evidence: a missing/non-array `findings`, or an entry whose
 * severity is not one of the three the audit emits. Substituting zero for an unreadable envelope would read as a clean run.
 * Control markers are not counted; their `detail` is returned in `tooling` instead.
 */
const countBySeverity = (findings) => {
  if (!Array.isArray(findings)) return null;
  const c = { high: 0, medium: 0, low: 0, tooling: [], preExisting: 0 };
  for (const f of findings) {
    const sev = typeof f?.severity === 'string' ? f.severity.toUpperCase() : '';
    // Shape first, for every entry: a marker is still an entry the audit emitted, and one with no readable severity is a malformed
    // envelope - it must not be partitioned out and read as clean (audit-code Cluster A R1 H2).
    if (sev !== 'HIGH' && sev !== 'MEDIUM' && sev !== 'LOW') return null;
    if (isControlMarkerFinding(f)) { c.tooling.push(f.detail.slice(0, TOOLING_DETAIL_CHARS)); continue; }
    // A finding about code the change did not touch (finding-scope.mjs, 8a): stored and listed, but not the author's to fix, so it
    // never reaches the tally the gate decides on.
    if (isPreExisting(f)) { c.preExisting += 1; continue; }
    if (sev === 'HIGH') c.high += 1; else if (sev === 'MEDIUM') c.medium += 1; else c.low += 1;
  }
  return c;
};

/** The cause named for a non-zero audit exit. Closed over the audit CLI's documented exits; anything else is reported as itself. */
function causeForExit(exitCode) {
  if (exitCode === 75) return 'the audit did NOT RUN: the machine was busy (exit 75) - it waited for host capacity, called no provider and wrote no result; push again when the host is free';
  if (exitCode === 3) return 'the audit came back INCOMPLETE (exit 3): it measured less than the change, so it is not evidence about it';
  if (exitCode === 2) return 'the audit refused its arguments (exit 2) before reading anything';
  if (exitCode === 1) return 'the audit CLI errored before producing a verdict (exit 1): a crash, missing provider credentials, or a refused scope - see the output above';
  if (exitCode === null || exitCode === undefined || !Number.isInteger(exitCode)) return 'the audit produced no exit status (it was killed or could not start)';
  if (exitCode > 128) return `the audit was killed by a signal (exit ${exitCode})`;
  return `the audit exited ${exitCode}, which is not a completed run`;
}

/**
 * @typedef {{kind: 'clean'|'findings'|'unmeasured', cause: string|null, verdict: string|null, counts: {high: number, medium: number, low: number}, tooling: string[], preExisting?: number}} AuditOutcome
 *   `tooling`: the control-state markers the envelope carried (each a marker's own detail), excluded from `counts`
 */

/**
 * Classify what the audit step measured, from its exit status and its `--out` envelope.
 * @param {{exitCode: number|null, report: object|null}} input `report` is the parsed envelope, or null when absent/unparseable
 * @returns {AuditOutcome}
 */
export function classifyAuditOutcome({ exitCode, report } = {}) {
  const outcome = classifyMeasurement({ exitCode, report });
  // A plan-less run (hook v17) says so in its own envelope; its verdict line is labelled, so it is never read as plan-keyed evidence.
  return report && typeof report === 'object' && report.planless === true ? { ...outcome, planless: true } : outcome;
}

function classifyMeasurement({ exitCode, report }) {
  const none = { high: 0, medium: 0, low: 0 };
  if (exitCode !== 0) return { kind: 'unmeasured', cause: causeForExit(exitCode), verdict: null, counts: none, tooling: [] };
  if (!report || typeof report !== 'object') {
    return { kind: 'unmeasured', cause: 'the audit exited 0 but left no result envelope (--out file missing or unparseable), so nothing it concluded can be read', verdict: null, counts: none, tooling: [] };
  }
  const verdict = typeof report.verdict === 'string' ? report.verdict : null;
  const tallied = countBySeverity(report.findings);
  if (tallied === null) {
    return { kind: 'unmeasured', cause: `the audit's envelope (verdict ${verdict ?? 'none'}) has no readable findings list, so the hook cannot tell what it found`, verdict, counts: none, tooling: [] };
  }
  const { tooling, preExisting, ...counts } = tallied;
  if (verdict === 'INCOMPLETE') {
    return { kind: 'unmeasured', cause: 'the audit reported verdict INCOMPLETE: it measured less than the change, so it is not evidence about it', verdict, counts, tooling, ...(preExisting > 0 ? { preExisting } : {}) };
  }
  // A marker saying part of the audit's INPUT went unverified (hook v18, wine #1336: an ownership scan git could not answer) makes the run
  // not-a-measurement whatever verdict word it carries - a PASS over an unverified file set is the clean-looking round this gate refuses.
  const degrading = tooling.filter(isMeasurementDegradingDetail);
  if (degrading.length > 0) {
    return { kind: 'unmeasured', cause: `the audit ran on an UNVERIFIED input (${degrading[0]}), so its ${verdict ?? 'verdict'} is not evidence about the change`, verdict, counts, tooling, ...(preExisting > 0 ? { preExisting } : {}) };
  }
  if (CLEAN_VERDICTS.includes(verdict)) {
    // POLICY: "clean" means the audit's own PASS with nothing at HIGH or MEDIUM. PASS tolerates up to two MEDIUMs (NEEDS_FIXES starts
    // above that), which are still findings to surface; LOW-only is below the audit's own convergence bar, so it neither gates under
    // AUDIT_PREPUSH_BLOCK=1 nor reads as findings - the counts are printed either way.
    return counts.high + counts.medium > 0
      ? { kind: 'findings', cause: null, verdict, counts, tooling, ...(preExisting > 0 ? { preExisting } : {}) }
      : { kind: 'clean', cause: null, verdict, counts, tooling, ...(preExisting > 0 ? { preExisting } : {}) };
  }
  if (FINDING_VERDICTS.includes(verdict)) {
    // The audit's verdict is a pure function of its HIGH/MEDIUM count (computeAuditVerdict), and it counts the MEDIUM markers. A
    // NEEDS_FIXES whose every HIGH/MEDIUM entry was a marker was produced by tooling notices alone: clean, with the notices named
    // (audit-code Cluster A R2 M1). With no marker present the verdict word is trusted exactly as before.
    if ((tooling.length > 0 || preExisting > 0) && counts.high + counts.medium === 0) return { kind: 'clean', cause: null, verdict, counts, tooling, ...(preExisting > 0 ? { preExisting } : {}) };
    return { kind: 'findings', cause: null, verdict, counts, tooling, ...(preExisting > 0 ? { preExisting } : {}) };
  }
  return { kind: 'unmeasured', cause: `the audit's envelope carries ${verdict === null ? 'no verdict' : `an unrecognised verdict "${verdict}"`}, so the hook cannot tell what it found`, verdict, counts, tooling, ...(preExisting > 0 ? { preExisting } : {}) };
}

/**
 * Turn an outcome into the hook's decision. `lines` are for stderr, in order.
 * @param {{outcome: AuditOutcome, env?: Record<string, string|undefined>}} input
 * @returns {{allow: boolean, lines: string[]}}
 */
export function decideAuditGate({ outcome, env = {} }) {
  const { kind, cause, verdict, counts } = outcome;
  const tooling = Array.isArray(outcome.tooling) ? outcome.tooling : [];
  const preExisting = Number.isInteger(outcome.preExisting) ? outcome.preExisting : 0;
  const tally = `H:${counts.high} M:${counts.medium} L:${counts.low}`;
  // Listed, never counted: findings about code this change did not touch.
  const preExistingLines = preExisting > 0 ? [`[prepush-hook] ${preExisting} pre-existing finding(s) about code this change did not touch - kept in the report, NOT counted above`] : [];
  const label = outcome.planless === true ? 'code audit (plan-less)' : 'code audit';
  // One line per marker, so each names what part of the audit measured nothing. Never folded into the tally.
  const toolingLines = tooling.map((t) => `[prepush-hook] tooling: ${t} - that part of the audit measured nothing (a notice, not a finding)`);
  if (kind === 'clean') {
    const counted = verdict === 'PASS' ? '' : ` (its ${verdict} verdict counted only these notices)`;
    const head = tooling.length > 0
      ? `[prepush-hook] ${label}: ${verdict} (${tally}) - ran clean, except: ${tooling.length} tooling notice(s) below${counted}`
      : `[prepush-hook] ${label}: ${verdict} (${tally}) - ran clean`;
    return { allow: true, lines: [head, ...toolingLines, ...preExistingLines] };
  }
  if (kind === 'findings') {
    const block = env.AUDIT_PREPUSH_BLOCK === '1';
    return {
      allow: !block,
      lines: [
        `[prepush-hook] ${label}: ${verdict} (${tally}) - the audit RAN and found things to address`,
        ...toolingLines,
        ...preExistingLines,
        block ? '[prepush-hook] push BLOCKED: AUDIT_PREPUSH_BLOCK=1 gates on findings' : '[prepush-hook] advisory (set AUDIT_PREPUSH_BLOCK=1 to gate on findings)',
      ],
    };
  }
  // unmeasured
  const head = `UNMEASURED: the code audit did NOT run to a verdict - ${cause}.`;
  // Notices the run carried stay visible on a refusal too (the degraded-scan marker IS the cause of one).
  const noticeLines = toolingLines.map((l) => `   ${l}`);
  if (env[UNMEASURED_OVERRIDE_ENV] === '1') {
    return {
      allow: true,
      lines: [
        `⚠  [prepush-hook] ${head}`,
        `⚠  [prepush-hook] push ALLOWED UNMEASURED because ${UNMEASURED_OVERRIDE_ENV}=1 is set - nothing about this change was checked by the audit.`,
        ...noticeLines,
      ],
    };
  }
  return {
    allow: false,
    lines: [
      '',
      `✗  [prepush-hook] ${head}`,
      ...noticeLines,
      '   This is NOT a finding about your change and NOT a clean run: no evidence was produced. A gate that did not run is not a pass.',
      // v17 (audit B R1 M3): the recorded override is the one way out named here. \`--no-verify\` leaves no trace in the invocation log, and
      // a refusal that advertises it teaches the bypass the consumer feedback was about.
      `   Fix the cause above and push again, or push this one UNMEASURED on purpose: ${UNMEASURED_OVERRIDE_ENV}=1 git push (recorded in the output).`,
      '',
    ],
  };
}

/** How many HIGH/MEDIUM finding titles the push output lists; the rest are counted, not shown. */
export const FINDING_TITLES_CAP = 10;
const TITLE_CHARS = 150;

/**
 * The HIGH and MEDIUM findings of a completed audit as one line each, HIGH first, capped at {@link FINDING_TITLES_CAP}. A 12-minute plan
 * audit returned SIGNIFICANT_ISSUES (H:1 M:3) into a report file and the push printed only the path, so nobody read it (STO, 2026-11-12).
 * Control markers are not findings (they are the `tooling:` lines) and LOW is below the gate's bar. Pure; display only - nothing decides from it.
 * @param {unknown} findings the envelope's `findings`
 * @returns {string[]} lines (empty when there is nothing to show)
 */
export function formatFindingTitles(findings, { cap = FINDING_TITLES_CAP } = {}) {
  if (!Array.isArray(findings)) return [];
  // Control characters (ESC, CSI, BEL ...) are model- and file-name-controlled text bound for a terminal: they become spaces.
  const one = (v) => String(v ?? '').replaceAll(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim();
  const rows = [];
  for (const f of findings) {
    const sev = typeof f?.severity === 'string' ? f.severity.toUpperCase() : '';
    if ((sev !== 'HIGH' && sev !== 'MEDIUM') || isControlMarkerFinding(f) || isPreExisting(f)) continue;
    const where = one(Array.isArray(f.affectedFiles) && f.affectedFiles.length > 0 ? f.affectedFiles[0] : f.section);
    const title = one(f.category) || one(f.detail);
    const detail = one(f.category) && one(f.detail) ? ` - ${one(f.detail)}` : '';
    const text = `${title}${detail}`;
    rows.push({ rank: sev === 'HIGH' ? 0 : 1, line: `   ${sev === 'HIGH' ? 'H' : 'M'}  ${text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS - 3)}...` : text}${where ? `  [${where}]` : ''}` });
  }
  rows.sort((a, b) => a.rank - b.rank); // stable: audit order within a severity
  const shown = rows.slice(0, cap).map((r) => r.line);
  if (rows.length > cap) shown.push(`   ... and ${rows.length - cap} more HIGH/MEDIUM finding(s) in the kept report`);
  return shown;
}

/**
 * Decide whether a recorded audit run already covers the pushed commit.
 *
 * Identity is the TREE, or - when the tree differs - the branch's own PATCHES: the marker's `auditedTree` must equal the pushed
 * commit's tree object id, or `equivalence` must say the pushed branch's own commits have exactly the audited commits' content fingerprints
 * (`patchRangesEquivalent`; the caller only asks when the marker names an `auditedSha`). The marker alone proves an audit RAN (its
 * own header says so), so a reuse additionally needs the store's row for that run to say it CONVERGED - and when that cannot be
 * read (cloud off, query failed, no row) the answer is "re-run", never "assume it passed".
 *
 * @param {{marker: {runId?: string, auditedTree?: string|null}|null, pushedTree: string|null, convergence: {roundConvergedAfter: number|null}|null, convergenceWhy?: string|null, equivalence?: {equivalent: boolean, commits?: number, reason?: string}|null}} input
 * @returns {{reuse: boolean, runId?: string, round?: number, auditedTree?: string, equivalence?: 'range-diff', commits?: number, reason?: string}}
 */
export function decideAuditReuse({ marker, pushedTree, convergence, convergenceWhy = null, equivalence = null }) {
  if (!marker || typeof marker.runId !== 'string' || marker.runId === '') return { reuse: false, reason: 'no recorded audit run (.audit/last-audit-run.json absent or unreadable)' };
  if (!OBJECT_ID_RE.test(String(pushedTree ?? ''))) return { reuse: false, reason: 'the pushed commit\'s tree could not be resolved' };
  if (!OBJECT_ID_RE.test(String(marker.auditedTree ?? ''))) return { reuse: false, reason: `run ${marker.runId} recorded no audited-tree identity` };
  const sameTree = marker.auditedTree === pushedTree;
  const byPatches = !sameTree && equivalence?.equivalent === true;
  if (!sameTree && !byPatches) {
    const base = `the last audited tree (${marker.auditedTree.slice(0, 12)}) is not the pushed tree (${pushedTree.slice(0, 12)})`;
    return { reuse: false, reason: equivalence && equivalence.equivalent === false ? `${base}, and the branch's patches are not range-diff-equivalent to the audited commits (${equivalence.reason})` : base };
  }
  const what = sameTree ? 'this exact tree' : 'the same patches';
  if (!convergence) return { reuse: false, reason: `run ${marker.runId} audited ${what}, but whether it passed cannot be verified (${convergenceWhy ?? 'store unavailable'})` };
  if (!Number.isInteger(convergence.roundConvergedAfter)) return { reuse: false, reason: `run ${marker.runId} audited ${what} but did not converge` };
  return sameTree
    ? { reuse: true, runId: marker.runId, round: convergence.roundConvergedAfter, auditedTree: marker.auditedTree }
    : { reuse: true, runId: marker.runId, round: convergence.roundConvergedAfter, auditedTree: marker.auditedTree, equivalence: 'range-diff', commits: equivalence.commits };
}

/**
 * Budget scaling, in seconds: `baseSec + perFileSec * files`, never below `floorSec` (the unknown-size answer), capped.
 *
 * REFIT 2026-10-24 from MEASURED wall times, not a guess. Source: the store's `audit_runs` (mode=code, one row per audit
 * invocation, `total_duration_ms` against `diff_files_changed`), 3000 most recent rows 2026-09-14..2026-10-24 across three repos;
 * the 610 ROUND-1 rows are the population that matches a pre-push audit (a hook audit is a fresh invocation, no ledger - later
 * rounds are several times faster: p50 313s round 1 vs 133s round 2). Round-1 p50/p90/p95 by files changed: 3-6 -> 121/240/349s,
 * 6-10 -> 274/512/559s, 16-25 -> 459/716/837s, 25-40 -> 551/807/855s, 40-80 -> 655/965/1167s; max 1823s (125 files).
 * `600 + 30*files` covers 100% of the 610 round-1 rows and 99.3% with 25% headroom for the hook's own startup and preflight (the
 * wall the hook enforces is longer than the audit's own `total_duration_ms`). The v12 formula `300 + 20*files + 0.1*lines` covered
 * 94.4%: storyline (23 files, 1208 lines) was given 881s and took 882s.
 *
 * Lines are NOT in the formula: `diff_lines_changed` is populated on only 122 of the 610 round-1 rows, and where it is it
 * explains less than the file count does (corr(sec, lines) 0.10 vs corr(sec, files) 0.27). The audit's cost is dominated by
 * per-file passes, and it saturates; a line term added a guess, not a measurement. The cap bounds a runaway.
 * Re-fit by re-running the same query when the pass set or the models change - a budget that refuses every big push gets overridden.
 */
export const BUDGET = Object.freeze({ floorSec: 600, baseSec: 600, perFileSec: 30, capSec: 2700 });

/**
 * The code-audit budget for a diff of this size. The previous flat 600s refused a ~60-file push whose audit had already passed;
 * the cap keeps a runaway audit bounded (a step that exceeds even this still REFUSES - it is never a skip).
 * @param {{files: number|null, lines?: number|null}} size `files: null` = the size is unknown, which keeps the old floor; `lines` is informational
 * @returns {{budgetSec: number, basis: string}}
 */
export function auditBudgetSec({ files, lines } = {}) {
  const { floorSec, baseSec, perFileSec, capSec } = BUDGET;
  // Only the file count is an input; `lines` is shown when known, and its absence or garbage never costs the file-based answer.
  if (!Number.isFinite(files) || files < 0) return { budgetSec: floorSec, basis: 'diff size unknown' };
  const raw = Math.round(baseSec + perFileSec * files);
  const budgetSec = Math.min(capSec, Math.max(floorSec, raw));
  const shownLines = Number.isFinite(lines) && lines >= 0 ? `, ${lines} changed line(s)` : '';
  return { budgetSec, basis: `${files} file(s)${shownLines}${budgetSec === capSec && raw > capSec ? ` (capped at ${capSec}s)` : ''}` };
}

/**
 * Sum `git diff --numstat -z` output into a file and changed-line count. A binary entry (`-\t-\tpath`) counts as a file, not lines.
 * Renames/copies under -z carry an extra NUL-separated path pair; they are counted once.
 * @param {string} numstatZ
 * @returns {{files: number, lines: number}}
 */
export function parseNumstatZ(numstatZ) {
  let files = 0; let lines = 0;
  const parts = String(numstatZ ?? '').split('\0');
  for (let i = 0; i < parts.length; i += 1) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(parts[i]);
    if (!m) continue;
    files += 1;
    if (m[1] !== '-') lines += Number(m[1]) + Number(m[2]);
    if (m[3] === '') i += 2; // rename/copy: the old and new paths follow as their own NUL-terminated fields
  }
  return { files, lines };
}

/** The files only a machine writes about a sync (hook v7's short-circuit lists the same two; a test pins the two spellings together). */
export const SYNC_BOOKKEEPING_FILES = Object.freeze(['.sync-receipt.json', 'scripts/.sync-owned.json']);
/** Prose, never executed: nothing for a CODE audit to read. By extension only - a `docs/` JSON or script is still code. */
const DOCS_EXTENSION_RE = /\.(md|mdx|markdown|txt|rst)$/i;
/** `.txt` files that are build or dependency input, not prose: never documentation (audit B R1 H5 - since v17 "exempt" skips an audit). */
const NOT_DOCS_RE = /(^|\/)(CMakeLists\.txt|(requirements|constraints)[^/]*\.txt)$|(^|\/)(requirements|constraints)\/(.+\/)?[^/]+\.txt$/i;
const isDocs = (f) => DOCS_EXTENSION_RE.test(f) && !NOT_DOCS_RE.test(f);

/**
 * A push for which the plan selector resolved NO plan (none touched among >1 active, or none active). The hook used to `finish`
 * there with only "[plan-status] no active plan to audit": a code push passed with nothing measured and was never reported
 * UNMEASURED (storyline #431, 2026-10-24). Hook v13-v16 refused such a code push as UNMEASURED; hook v17 audits it WITHOUT a plan
 * (`openai-audit.mjs code --planless <intent>`, {@link decideNoPlanGate}). Pushes that carry nothing a code audit reads are exempt.
 *
 * @param {{files: string[]|null}} input `null` = the pushed file list could not be established (an unknown range is never "nothing changed")
 * @returns {{exempt: true, why: string} | {exempt: false, codeFiles: string[]|null}}
 */
export function classifyNoPlanPush({ files } = {}) {
  if (!Array.isArray(files)) return { exempt: false, codeFiles: null };
  if (files.length === 0) return { exempt: true, why: 'the push changes no files' };
  if (files.every((f) => SYNC_BOOKKEEPING_FILES.includes(f))) return { exempt: true, why: `only sync bookkeeping (${files.join(', ')})` };
  const codeFiles = files.filter((f) => !SYNC_BOOKKEEPING_FILES.includes(f) && !isDocs(f));
  if (codeFiles.length === 0) return { exempt: true, why: `only documentation and sync bookkeeping (${files.length} file(s))` };
  return { exempt: false, codeFiles };
}

/** The named plan override. Resolved by the selector (check-plan-status.mjs --select), never by this module. */
export const PLAN_OVERRIDE_ENV = 'AUDIT_PREPUSH_PLAN';

/**
 * The hook's decision for a push the plan selector resolved NO plan for, as `{allow, lines, kind}` (same shape as {@link decideAuditGate}).
 *
 * `kind` (hook v17, docs/plans/prepush-gate-consumer-feedback-theme1.md D1):
 *  - `exempt` - the push carries nothing a code audit reads (docs / sync bookkeeping only).
 *  - `planless` - code files, a TRUSTED range, a selection that SUCCEEDED with no match, and no override: audit it without a plan.
 *    Only when the caller asked (`planlessAllowed`): an older hook reads exit 0 as "done", so it must keep getting v16's answer.
 *  - `refuse` - UNMEASURED: the range is unknown, the selector FAILED (it has not established that no plan applies), or the override
 *    names a file that does not exist (a typo must not quietly become a plan-less audit).
 *  - `allowed-unmeasured` - a refusal the one named override let through, loudly.
 *
 * @param {{files: string[]|null, env?: Record<string, string|undefined>, selectorFailed?: boolean, exists?: (p: string) => boolean,
 *   planlessAllowed?: boolean}} input
 * @returns {{allow: boolean, lines: string[], kind: 'exempt'|'planless'|'refuse'|'allowed-unmeasured', codeFiles?: string[]}}
 */
export function decideNoPlanGate({ files, env = {}, selectorFailed = false, exists = () => true, planlessAllowed = false }) {
  const c = classifyNoPlanPush({ files });
  if (c.exempt) return { allow: true, kind: 'exempt', lines: [`[prepush-hook] no plan to audit, and the push carries nothing a code audit reads: ${c.why} - code audit skipped`] };
  const override = String(env[PLAN_OVERRIDE_ENV] ?? '').trim();
  // A plan-less audit replaces a refusal only when nothing is in doubt: git handed over the range, the selector ran and matched nothing,
  // and no override was named. A failed selector has not shown that no plan applies, so it never downgrades to plan-less.
  if (planlessAllowed && c.codeFiles !== null && !selectorFailed && !override) {
    return { allow: true, kind: 'planless', lines: [], codeFiles: c.codeFiles };
  }
  const shown = c.codeFiles === null
    ? 'the pushed file list could not be established (no push range from git), so it cannot be shown to be docs or bookkeeping'
    : `${c.codeFiles.length} code file(s) in the push (${c.codeFiles.slice(0, 5).join(', ')}${c.codeFiles.length > 5 ? ', ...' : ''})`;
  // The override is read in exactly one place (check-plan-status.mjs --select) and a missing file selects NOTHING, so name that
  // case: telling the operator "none changed among several active" when they HAD set the override sends them hunting.
  const why = selectorFailed ? 'the plan selector failed (its error is above)'
    : override && !exists(override) ? `${PLAN_OVERRIDE_ENV}=${override} does not exist`
      : 'no single active plan could be chosen: none is active, or several are and the push does not single one out';
  const head = `UNMEASURED: no plan was selected for this push (${why}), so no code audit ran - ${shown}.`;
  if (env[UNMEASURED_OVERRIDE_ENV] === '1') {
    return {
      allow: true,
      kind: 'allowed-unmeasured',
      lines: [
        `⚠  [prepush-hook] ${head}`,
        `⚠  [prepush-hook] push ALLOWED UNMEASURED because ${UNMEASURED_OVERRIDE_ENV}=1 is set - nothing about this change was checked by the audit.`,
      ],
    };
  }
  return {
    allow: false,
    kind: 'refuse',
    lines: [
      '',
      `✗  [prepush-hook] ${head}`,
      planlessAllowed
        ? '   A plan-less audit needs a push range from git and a plan selection that succeeded; this push has not established both. A gate that did not run is not a pass.'
        : '   The code audit is keyed to a plan in docs/plans/. A gate that did not run is not a pass.',
      `   Name the plan this work belongs to - an explicit override always wins: ${PLAN_OVERRIDE_ENV}=docs/plans/<plan>.md git push`,
      '   or touch that plan in the push (or leave exactly one plan with an active Status), so the selector can pick it,',
      `   or push this one UNMEASURED on purpose: ${UNMEASURED_OVERRIDE_ENV}=1 git push (recorded in the output).`,
      '',
    ],
  };
}

// ── NO_CODE_IN_SCOPE (hook v15; fleet 70b5, docs/plans/prepush-convergence-cluster-a.md) ────────────────────────────────────────────────
// The dependencies are INJECTED so this module stays light (it is loaded by every hook CLI call); the CLI passes the real ones and a test
// proves they agree with the audit's own refusal.

/** The outcome token a push with no implementation file is recorded as. It is a MEASURED fact about the push, not a verdict. */
export const NO_CODE_OUTCOME = 'NO_CODE_IN_SCOPE';

/**
 * Does the pushed file list contain nothing the code audit would take as a subject? The oracle is the audit's OWN bucketing
 * (`classifyFiles`: `shared` = context, not subject; `auditSubjectFileGuard` counts only backend+frontend), NOT the coverage taxonomy -
 * the taxonomy calls `package.json` "declarative" and the audit admits it, yet a package.json-only diff aborts because it is `shared`.
 * Anything this cannot positively place is CODE (the audit runs, or refuses, exactly as in v14): an unknown list, an unrecognised type,
 * an audit-infra path, a classifier that throws.
 *
 * @param {{files: string[]|null,
 *   isInfra: (p: string) => boolean, taxonomyClass: (p: string) => string, bucketOf: (p: string) => 'backend'|'frontend'|'shared'}} input
 * @returns {{noCode: true, files: string[]} | {noCode: false, reason: string}}
 */
export function classifyNoCodePush({ files, isInfra, taxonomyClass, bucketOf } = {}) {
  if (!Array.isArray(files)) return { noCode: false, reason: 'the pushed file list could not be established' };
  if (files.length === 0) return { noCode: false, reason: 'the push lists no files' };
  // Pure sync bookkeeping is already its own, earlier-handled case (the v7 short-circuit; the no-plan exemption). It is not re-labelled here.
  if (files.every((f) => SYNC_BOOKKEEPING_FILES.includes(f))) return { noCode: false, reason: 'only sync bookkeeping, which has its own handling' };
  try {
    for (const f of files) {
      if (typeof f !== 'string' || f === '') return { noCode: false, reason: 'an unreadable path in the pushed file list' };
      if (SYNC_BOOKKEEPING_FILES.includes(f)) continue;
      if (isInfra(f)) return { noCode: false, reason: `${f} is audit infrastructure` };
      const cls = taxonomyClass(f);
      if (cls === 'non-code') continue;
      if (cls === 'uncovered') return { noCode: false, reason: `${f} is of a type the audit does not recognise` };
      // The `shared` bucket is a PROMPT-CONTEXT grouping, not an exemption: `/config/ /schemas/ /types/ /shared/` hold real code. Only DATA
      // (declarative: *.json, yaml, ...) in that bucket is a non-subject; source there is code, and the audit will refuse or read it as in v14.
      if (cls === 'declarative' && bucketOf(f) === 'shared') continue;
      return { noCode: false, reason: `${f} is an implementation file the audit reads` };
    }
  } catch (e) {
    return { noCode: false, reason: `the classifier failed (${e?.message || 'error'})` };
  }
  return { noCode: true, files: [...files] };
}

/** The record a no-code bypass leaves, bound to the pushed tree. `files` is capped: the count is the evidence, the list is a convenience. */
export function buildNoCodeRecord({ tree, base, head, files, now = () => new Date().toISOString() }) {
  return { outcome: NO_CODE_OUTCOME, tree, base: base ?? null, head: head ?? null, fileCount: files.length, files: files.slice(0, 200), classifiedAt: now() };
}

/** The single protocol line `prepush-step.mjs no-code` prints: `no-code <N> <record-path>` | `code <reason>`. */
export const noCodeLine = (n, recordPath) => `no-code ${n} ${recordPath}`;
export const codeLine = (reason) => `code ${String(reason).replace(/[\r\n]+/g, ' ')}`;

// ── Recurrence (informational only; never suppresses, never gates) ───────────────────────────────────────────────────────────────────────

/** Similarity above which two findings on the same file read as one concern - the threshold `suppressReRaises` calibrated for paraphrased re-raises. */
export const RECURRENCE_SIMILARITY = 0.35;

/**
 * How much of this push's findings sit where the previous push's findings sat. Two tiers because the diagnosis measured 0/32 exact
 * category+file overlap between consecutive pushes while the SAME files came back reworded: `sameFile` (a robust lower bound on "again")
 * and `alsoSimilar` (same file AND textually close). Count-only: a wrong match is a wrong sentence, never a wrong verdict.
 *
 * @param {{previous: object[], current: object[], filesOf: (f: object) => Set<string>, similarity: (a: object, b: object) => number}} input
 * @returns {{total: number, sameFile: number, alsoSimilar: number}}
 */
export function summariseRecurrence({ previous, current, filesOf, similarity }) {
  const prev = Array.isArray(previous) ? previous : [];
  const cur = Array.isArray(current) ? current : [];
  const prevFiles = prev.map((p) => ({ p, files: filesOf(p) }));
  let sameFile = 0; let alsoSimilar = 0;
  for (const f of cur) {
    const files = filesOf(f);
    const hits = prevFiles.filter((x) => [...files].some((file) => x.files.has(file)));
    if (hits.length === 0) continue;
    sameFile += 1;
    if (hits.some((x) => similarity(f, x.p) > RECURRENCE_SIMILARITY)) alsoSimilar += 1;
  }
  return { total: cur.length, sameFile, alsoSimilar };
}

/** The operator-facing sentence. */
export function formatRecurrenceLine({ prevTree, total, sameFile, alsoSimilar }) {
  return `recurrence vs ${String(prevTree).slice(0, 12)}: ${sameFile} of ${total} finding(s) are on files already flagged in the previous push (${alsoSimilar} also textually similar)`;
}
