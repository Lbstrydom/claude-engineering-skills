/**
 * @fileoverview The honest delta audit: what may extend a finished (often capped) code audit to a slightly newer
 * head, what it must refuse, and what record it leaves. Pure — no git, no spawn, no clock unless injected.
 *
 * **Why (upstream report 7a73f3f4).** Five wine PRs reached a round cap and then took 1-3 small, tested fixes. The
 * only options were `--past-cap` (a full round) or a human call, and every one needed Louis. A delta audit audits
 * ONLY the commits after the audited sha, is NOT a round, and prints a line the PR body can cite.
 *
 * **What it must NEVER let through** (each is a refusal code with a test; the list is the contract):
 *  1. A delta with no parent audit evidence for exactly the `from` sha (`DELTA_PARENT_UNAUDITED`): a delta extends an
 *     audit, it can never be the first one.
 *  2. A rewritten history (`DELTA_NOT_ANCESTOR`) or a merge commit in the range (`DELTA_HAS_MERGE`): both put code in
 *     the head that the delta diff does not show.
 *  3. A big change in small steps: per-delta caps (files, lines), a cumulative cap and a chain-depth cap across
 *     deltas. Over a cap the answer is a full round. No option lifts a cap. Unknown line counts (binary) are over.
 *  4. A file outside the original audit scope (`DELTA_OUT_OF_SCOPE`), unless `allowNewFiles` carries a stated reason;
 *     such a file still counts toward every size cap.
 *  5. Anything that can disable, weaken or rewrite the audit, its gates or the merge path, or that needs a different
 *     kind of review (`DELTA_GOVERNANCE_PATH`), and anything sensitive (`DELTA_SENSITIVE_PATH`). Never overridable.
 *  6. An unmeasured delta read as a pass: only `PASS` yields a record, and `PASS` needs a measured, clean result.
 *  7. A delta that claims a parent verdict. It records WHICH run it extends and nothing about whether that run
 *     converged: it widens the audited head, it never upgrades an unconverged audit.
 *
 * @module scripts/lib/audit/delta-verify
 */
import { classifyPath } from '../sensitive-paths.mjs';

export const DELTA_LIMITS = Object.freeze({
  maxFiles: 3,
  maxChangedLines: 60,
  maxCumulativeLines: 150,
  maxChainDepth: 2,
  maxPatchBytes: 200_000,
});

export const MIN_ALLOW_REASON_CHARS = 15;

/** Paths whose change must go through a full round (see NEVER 5). Matched on the repo-relative, forward-slash path. */
export const GOVERNANCE_PATTERNS = Object.freeze([
  /^scripts\/(?:lib\/)?audit\//,
  /^scripts\/(?:openai-audit|gemini-review|audit-loop|audit-delta|ci-merge|ship-[\w-]+|prepush-check|install-git-hooks)\.mjs$/,
  // The verifier's own imports: a change to one is a change to the judge (docs/plans/audit-delta-verify.md §3.5).
  /^scripts\/lib\/(?:ci-merge|commit-trailers|sensitive-paths|worktree-hydration|cli-io|cli-entry|file-io|vcs|subprocess)\.mjs$/,
  /^\.githooks\//,
  /^\.github\//,
  /(?:^|\/)CODEOWNERS$/,
  /(?:^|\/)(?:package(?:-lock)?|npm-shrinkwrap)\.json$/,
  /(?:^|\/)[\w.-]*\.lockb?$/,
  /(?:^|\/)(?:pnpm-lock\.yaml|Pipfile\.lock|go\.sum|packages\.lock\.json)$/,
  /(?:^|\/)\.[\w.-]*baseline[\w.-]*\.json$/,
  /^\.audit-loop\//,
  /^\.test-tiers\.json$/,
  /^skills\/audit-[\w-]+\//,
  /(?:^|\/)gate-contract\.json$/,
  /^supabase\/migrations\//,
]);

const toPosix = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
const isGovernance = (p) => GOVERNANCE_PATTERNS.some((re) => re.test(toPosix(p)));

/**
 * @param {{parent: null|{auditedSha: string, runId: string, auditedFiles: string[], depth?: number, cumulativeLines?: number},
 *   range: {from: string, isAncestor: boolean, mergeCommits: number, files: Array<{path: string, oldPath?: string, added: number|null, deleted: number|null}>},
 *   options?: {allowNewFiles?: string|null}}} input
 * @returns {{eligible: boolean, refusals: Array<{code: string, detail: string, paths?: string[]}>,
 *   summary: {files: number, changedLines: number, allowedNewFiles: boolean}}}
 */
export function evaluateDelta({ parent, range, options = {} }) {
  const refusals = [];
  const refuse = (code, detail, paths) => refusals.push(paths ? { code, detail, paths } : { code, detail });
  const files = range?.files ?? [];
  const unknownLines = files.some((f) => !Number.isFinite(f.added) || !Number.isFinite(f.deleted));
  // Bytes bound what the audit must read; lines cannot (one 10 MiB line is one line). Unknown is over, never zero.
  const overBytes = !Number.isFinite(range?.patchBytes) || range.patchBytes > DELTA_LIMITS.maxPatchBytes;
  const changedLines = files.reduce((n, f) => n + (Number.isFinite(f.added) ? f.added : 0) + (Number.isFinite(f.deleted) ? f.deleted : 0), 0);
  const summary = { files: files.length, changedLines, allowedNewFiles: false };

  if (!parent || parent.auditedSha !== range?.from) {
    refuse('DELTA_PARENT_UNAUDITED', 'no audit evidence for exactly this sha: a delta extends an audit, it cannot be the first one. The evidence is the ONE shared .audit/last-audit-run.json, which any other audit in this working tree overwrites: run one audit at a time per working tree and run audit-delta right after the audit it extends (or from a delta record of it)');
    return { eligible: false, refusals, summary };
  }
  if (!range.isAncestor) refuse('DELTA_NOT_ANCESTOR', 'the audited sha is not an ancestor of the head (history was rewritten): a full round is required');
  if (range.mergeCommits > 0) refuse('DELTA_HAS_MERGE', `${range.mergeCommits} merge commit(s) in the range bring in code the delta diff does not show: a full round is required`);
  if (!range.isAncestor || range.mergeCommits > 0) return { eligible: false, refusals, summary };
  if (files.length === 0) { refuse('DELTA_EMPTY', 'nothing changed since the audited sha; there is nothing to audit'); return { eligible: false, refusals, summary }; }

  const depth = parent.depth ?? 0;
  const cumulative = (parent.cumulativeLines ?? 0) + changedLines;
  if (depth >= DELTA_LIMITS.maxChainDepth) refuse('DELTA_CHAIN_TOO_LONG', `${depth} delta(s) already extend this audit (max ${DELTA_LIMITS.maxChainDepth}): a full round is required`);
  if (files.length > DELTA_LIMITS.maxFiles || changedLines > DELTA_LIMITS.maxChangedLines || unknownLines || overBytes) {
    refuse('DELTA_OVER_SIZE', overBytes ? `the patch is over ${DELTA_LIMITS.maxPatchBytes} bytes (or its size is unknown): a full round is required` : unknownLines
      ? 'a file has no line count (binary): size cannot be bounded, a full round is required'
      : `${files.length} file(s) / ${changedLines} changed line(s) exceeds ${DELTA_LIMITS.maxFiles} / ${DELTA_LIMITS.maxChangedLines}: a full round is required`);
  }
  if (cumulative > DELTA_LIMITS.maxCumulativeLines) refuse('DELTA_CUMULATIVE_OVER', `${cumulative} cumulative delta line(s) exceeds ${DELTA_LIMITS.maxCumulativeLines}: a full round is required`);

  const touched = files.flatMap((f) => [f.path, f.oldPath].filter(Boolean)).map(toPosix);
  const governance = touched.filter(isGovernance);
  if (governance.length) refuse('DELTA_GOVERNANCE_PATH', 'touches the audit, its gates or the merge path (or lockfiles/migrations): needs a full round', governance);
  const sensitive = touched.filter((p) => classifyPath(p) === 'sensitive');
  if (sensitive.length) refuse('DELTA_SENSITIVE_PATH', 'touches a sensitive path: needs a full round', sensitive);

  const scope = new Set((parent.auditedFiles ?? []).map(toPosix));
  const outside = files.flatMap((f) => [f.path, f.oldPath].filter(Boolean)).map(toPosix).filter((p) => !scope.has(p));
  if (outside.length) {
    const reason = String(options.allowNewFiles ?? '').trim();
    // One line only: the reason is quoted into the one-line PR note, so a line break makes it no reason at all.
    if (reason.length >= MIN_ALLOW_REASON_CHARS && !/[\r\n\u2028\u2029]/.test(reason)) { summary.allowedNewFiles = true; summary.allowReason = reason; }
    else refuse('DELTA_OUT_OF_SCOPE', `file(s) outside the original audit scope; pass --allow-new-files "<reason, ${MIN_ALLOW_REASON_CHARS}+ chars>" or run a full round`, [...new Set(outside)]);
  }
  return { eligible: refusals.length === 0, refusals, summary };
}

/**
 * The delta's own verdict from the audit result JSON. Counts every HIGH/MEDIUM the audit reported: a model tag
 * ("pre-existing", "out of scope") never excuses a finding in a diff this small. FAIL CLOSED: only a result that
 * positively shows a COMPLETE run over THIS head is a PASS. `{}`, a missing findings list, an unknown run state, partial
 * coverage, or a result for another sha/tree are all UNMEASURED, never clean.
 * @param {object|null} result
 * @param {{headSha: string, headTree: string}} expect the subject the audit must have read
 * @returns {{verdict: 'PASS'|'FAIL'|'UNMEASURED', high: number, medium: number, low: number, reason?: string}}
 */
export function deltaVerdict(result, expect) {
  const unmeasured = (reason, c = {}) => ({ verdict: 'UNMEASURED', high: c.high ?? 0, medium: c.medium ?? 0, low: c.low ?? 0, reason });
  if (!result || typeof result !== 'object') return unmeasured('no audit result');
  if (!Array.isArray(result.findings)) return unmeasured('the result has no findings list');
  if (result.findings.some((f) => !['HIGH', 'MEDIUM', 'LOW'].includes(f?.severity))) return unmeasured('a finding has a missing or unknown severity: the result cannot be counted');
  const count = (sev) => result.findings.filter((f) => f.severity === sev).length;
  const c = { high: count('HIGH'), medium: count('MEDIUM'), low: count('LOW') };
  if (c.high + c.medium > 0) return { verdict: 'FAIL', ...c };
  // The pipeline's only clean verdict with zero HIGH/MEDIUM is 'PASS' (findings-pipeline); anything else is not evidence.
  if (result.verdict !== 'PASS' || result.runStatus !== 'complete') return unmeasured(`audit not complete (verdict ${result.verdict}, runStatus ${result.runStatus}): its zero counts are not a clean result`, c);
  if (result._coverage?.status !== 'complete' || result._coverage?.gate !== 'pass') return unmeasured(`coverage ${result._coverage?.status ?? 'absent'}/${result._coverage?.gate ?? 'absent'}: not every changed line was read`, c);
  if (!expect?.headSha || !expect?.headTree) return unmeasured('no expected subject to bind the result to', c);
  if (result._auditedSha !== expect.headSha || result._auditedTree !== expect.headTree) return unmeasured('the audit read a different sha/tree than the head being recorded', c);
  return { verdict: 'PASS', ...c };
}

/**
 * The durable record. Throws unless the delta was eligible AND passed: a record can only exist for a pass.
 * @returns {object}
 */
export function buildDeltaRecord({ parent, headSha, headTree, evaluation, verdict, nowIso, sid, scope }) {
  if (!evaluation?.eligible) throw new Error('buildDeltaRecord: delta is not eligible; no record may be written');
  if (verdict?.verdict !== 'PASS') throw new Error(`buildDeltaRecord: only a PASS delta may be recorded (got ${verdict?.verdict})`);
  return {
    kind: 'audit-delta/v1',
    countsAsRound: false,
    sid: sid ?? null,
    parent: { auditedSha: parent.auditedSha, runId: parent.runId },
    headSha,
    headTree: headTree ?? null,
    files: evaluation.summary.files,
    changedLines: evaluation.summary.changedLines,
    allowedNewFiles: evaluation.summary.allowedNewFiles,
    allowReason: evaluation.summary.allowReason ?? null,
    scope: scope ?? null,
    depth: (parent.depth ?? 0) + 1,
    cumulativeLines: (parent.cumulativeLines ?? 0) + evaluation.summary.changedLines,
    auditedFiles: [...new Set([...(parent.auditedFiles ?? [])])],
    verdict: { verdict: 'PASS', high: verdict.high ?? 0, medium: verdict.medium ?? 0, low: verdict.low ?? 0 },
    ts: nowIso ?? new Date().toISOString(),
  };
}

/** The one line a PR body or merge record cites. @param {object} rec @returns {string} */
export function formatDeltaNote(rec) {
  return `Audit-Delta: ${rec.verdict.verdict} ${rec.parent.auditedSha.slice(0, 12)}..${rec.headSha.slice(0, 12)} `
    + `${rec.files} file(s), ${rec.changedLines} lines, depth ${rec.depth}, extends run ${rec.parent.runId} `
    + `(delta audit, not a full round${rec.allowedNewFiles ? `; out-of-scope file allowed: ${String(rec.allowReason).replace(/\s+/g, ' ')}` : ''}`
    + `${rec.scope?.source === 'caller-base' ? `; scope base ${String(rec.scope.base).slice(0, 12)} attested by caller` : ''})`;
}
