/**
 * @fileoverview The pure decision for affected-only pre-push tests: given the facts the CLI gathered (declaration, push
 * metadata, checkout state, the pushed change list), which tests run, and why. No I/O, so every row is testable.
 *
 * The rule throughout (the CES tier's guard 4, docs/plans/prepush-affected-tests.md): a failure of the cheap path costs
 * time, never coverage. Every outcome other than `affected` names its reason, and the ONLY outcome that runs no tests
 * (`none`) is reached by successfully classifying every changed path as test-inert; it reports `unmeasured`, never
 * `pass`.
 *
 * @module scripts/lib/prepush-affected/decide
 */
import { matchFileKind } from '../file-taxonomy.mjs';
import { globMatch } from '../glob-match.mjs';

export const SUMMARY_PREFIX = 'prepush-tests/v1';

/** Every reason id the CLI can print. Frozen: a test pins the set, so a new one is a deliberate change. */
export const REASONS = Object.freeze({
  FORCED_FULL: 'forced-full',
  NOT_DECLARED: 'not-declared-same-host',
  NO_PUSH_RANGE: 'no-push-range',
  UNKNOWN_TARGET_REF: 'unknown-target-ref',
  PUSHES_DEFAULT: 'pushes-default-branch',
  REF_COUNT: 'ref-count-not-one',
  HEAD_NOT_CHECKED_OUT: 'head-not-checked-out',
  DIRTY: 'dirty-worktree',
  DIFF_FAILED: 'diff-failed',
  FORCE_FULL_PATH: 'force-full-path',
  DELETED_CODE: 'deleted-code',
  NO_CODE_CHANGED: 'no-code-changed',
  LINT_DIRTIED: 'lint-dirtied-tree',
  SELECTOR_FAILED: 'selector-failed',
  NOTHING_SELECTED: 'nothing-selected',
  SELECTION_TOO_LARGE: 'selection-too-large',
  NO_TESTS_EXECUTED: 'no-tests-executed',
});

/** A remote ref this CLI will judge: a branch, shaped as git allows. Anything else (a tag, a note, garbage) is unknown. */
const BRANCH_REF = /^refs\/heads\/[^\x00-\x20~^:?*[\\]+$/;
const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/**
 * Can a change to this path not affect a test result, as far as this CLI is willing to assume? `non-code` by the one
 * taxonomy, plus Markdown (which `matchFileKind` classes `declarative`). Every other declarative file (json, yml, sql,
 * html, css, mdx) and every `uncovered` path counts as test-affecting.
 * @param {string} p repo-relative path
 */
export function isTestInert(p) {
  const k = matchFileKind(p);
  return k.kind === 'non-code' || (k.kind === 'declarative' && (k.extension === 'md' || k.extension === 'markdown'));
}

/**
 * `git diff -z --name-status --no-renames` output → entries. Strict: an odd field count, an empty path or a status
 * outside A/M/D/T (with `--no-renames` there is no R or C) is a parse failure, never a partial list.
 * @param {string} text
 * @returns {{ok: true, entries: Array<{status: string, path: string}>} | {ok: false, reason: string}}
 */
export function parseNameStatusZ(text) {
  if (typeof text !== 'string') return { ok: false, reason: 'no output' };
  if (text === '') return { ok: true, entries: [] };
  const fields = text.endsWith('\0') ? text.slice(0, -1).split('\0') : text.split('\0');
  if (fields.length % 2 !== 0) return { ok: false, reason: `odd field count (${fields.length})` };
  const entries = [];
  for (let i = 0; i < fields.length; i += 2) {
    const status = fields[i];
    const p = fields[i + 1];
    if (!/^[AMDT]$/.test(status)) return { ok: false, reason: `unexpected status ${JSON.stringify(status)}` };
    if (!p) return { ok: false, reason: 'empty path' };
    entries.push({ status, path: p });
  }
  return { ok: true, entries };
}

/**
 * The decision before any selector runs. First match wins.
 *
 * @param {object} f facts
 * @param {{ciSameHost: boolean, forceFullOn: string[], defaultBranches: string[]}} f.config
 * @param {boolean} f.forcedFull `PREPUSH_TESTS_FULL=1`
 * @param {{ok: boolean, base?: string, head?: string, trusted?: boolean}} f.range from resolvePushRange (requireExplicit)
 * @param {string|undefined} f.remoteRef `AUDIT_PUSH_REMOTE_REF`
 * @param {string|undefined} f.publishedRefs `AUDIT_PUSH_PUBLISHED_REFS`
 * @param {string|null} f.checkoutHead `git rev-parse HEAD`, null when it failed
 * @param {boolean|null} f.clean working tree clean; null when the status call failed
 * @param {{ok: boolean, entries?: Array<{status: string, path: string}>}|null} f.changes null when not computed
 * @returns {{mode: 'full'|'none'|'affected', reason: string|null}}
 */
export function decide(f) {
  const full = (reason) => ({ mode: 'full', reason });
  if (f.forcedFull) return full(REASONS.FORCED_FULL);
  if (f.config.ciSameHost !== true) return full(REASONS.NOT_DECLARED);
  if (!pushHeadOf(f)) return full(REASONS.NO_PUSH_RANGE);
  if (typeof f.remoteRef !== 'string' || !BRANCH_REF.test(f.remoteRef)) return full(REASONS.UNKNOWN_TARGET_REF);
  const branch = f.remoteRef.slice('refs/heads/'.length);
  if (f.config.defaultBranches.includes(branch)) return full(REASONS.PUSHES_DEFAULT);
  if (f.publishedRefs !== '1') return full(REASONS.REF_COUNT);
  if (f.checkoutHead !== f.range.head) return full(REASONS.HEAD_NOT_CHECKED_OUT);
  if (f.clean !== true) return full(REASONS.DIRTY);
  if (!f.changes?.ok || !Array.isArray(f.changes.entries)) return full(REASONS.DIFF_FAILED);
  const entries = f.changes.entries;
  if (entries.some((e) => f.config.forceFullOn.some((g) => globMatch(g, e.path)))) return full(REASONS.FORCE_FULL_PATH);
  if (entries.some((e) => e.status === 'D' && !isTestInert(e.path))) return full(REASONS.DELETED_CODE);
  if (entries.every((e) => isTestInert(e.path))) return { mode: 'none', reason: REASONS.NO_CODE_CHANGED };
  return { mode: 'affected', reason: null };
}

/** The pushed head when an explicit, trusted, well-formed range resolved; otherwise null. */
function pushHeadOf(f) {
  const r = f.range;
  return r?.ok && r.trusted === true && FULL_SHA.test(String(r.head ?? '')) && FULL_SHA.test(String(r.base ?? '')) ? r.head : null;
}

/**
 * What the tests ran against, derived independently of which row decided the mode: `head` only when an explicit
 * single-branch push head resolved, equals the checkout, and the tree was clean before AND after lint.
 * @param {object} f the same facts as {@link decide}
 * @param {boolean|null} cleanAfterLint null when lint did not run (dry-run) or the re-check failed
 * @param {string|null} checkoutHeadAfterLint
 * @returns {'head'|'checkout'}
 */
export function targetOf(f, cleanAfterLint, checkoutHeadAfterLint) {
  const head = pushHeadOf(f);
  const refOk = typeof f.remoteRef === 'string' && BRANCH_REF.test(f.remoteRef) && f.publishedRefs === '1';
  return head && refOk && f.checkoutHead === head && f.clean === true && cleanAfterLint === true && checkoutHeadAfterLint === head
    ? 'head' : 'checkout';
}

/** `head=` field: the pushed head's short form when one resolved, else `-`. */
export const headField = (f) => (pushHeadOf(f) ? pushHeadOf(f).slice(0, 8) : '-');

/**
 * After lint (which may rewrite files), an `affected` decision stands only if HEAD and the clean tree survived.
 * @returns {{mode: string, reason: string|null}}
 */
export function recheckAfterLint(decision, { pushHead, checkoutHeadAfterLint, cleanAfterLint }) {
  if (decision.mode !== 'affected') return decision;
  if (cleanAfterLint !== true || checkoutHeadAfterLint !== pushHead) return { mode: 'full', reason: REASONS.LINT_DIRTIED };
  return decision;
}

/** Longest argv (characters) a selection may add before the run falls back to full: Windows caps a command line at 32,767. */
export const MAX_SELECTION_CHARS = 24000;

/**
 * Turn the selector's answer into the run. A selector that failed in any way, or selected nothing for a code change,
 * is the full suite: a silent zero would cost coverage.
 * @param {{ok: true, files: string[]} | {ok: false, reason: string}} selector
 * @returns {{mode: 'affected', reason: null, files: string[]} | {mode: 'full', reason: string, detail?: string}}
 */
export function resolveSelection(selector) {
  if (!selector?.ok) return { mode: 'full', reason: REASONS.SELECTOR_FAILED, detail: selector?.reason ?? 'no answer' };
  if (selector.files.length === 0) return { mode: 'full', reason: REASONS.NOTHING_SELECTED };
  if (selector.files.reduce((n, p) => n + p.length + 1, 0) > MAX_SELECTION_CHARS) return { mode: 'full', reason: REASONS.SELECTION_TOO_LARGE };
  return { mode: 'affected', reason: null, files: [...selector.files] };
}

/**
 * Did the run prove tests executed? Exit 0 is necessary, never sufficient.
 * @param {{status: number|null, report: {ok: true, total: number, passed: number, files: string[]} | {ok: false, reason: string}}} run
 * @param {string[]|null} expectedFiles the selection (affected mode); null for full
 * @returns {{verdict: 'pass'|'fail', reason: string|null, detail?: string}}
 */
export function judgeRun({ status, report }, expectedFiles) {
  if (status !== 0) return { verdict: 'fail', reason: null };
  if (!report?.ok) return { verdict: 'fail', reason: REASONS.NO_TESTS_EXECUTED, detail: report?.reason ?? 'no report' };
  if (!(report.total >= 1) || !(report.passed >= 1)) return { verdict: 'fail', reason: REASONS.NO_TESTS_EXECUTED, detail: `total=${report.total} passed=${report.passed}` };
  if (expectedFiles) {
    const ran = new Set(report.files);
    const missing = expectedFiles.filter((p) => !ran.has(p));
    const extra = report.files.filter((p) => !expectedFiles.includes(p));
    if (missing.length || extra.length) {
      return { verdict: 'fail', reason: REASONS.NO_TESTS_EXECUTED, detail: `executed files differ from the selection (missing ${missing.length}, extra ${extra.length})` };
    }
  }
  return { verdict: 'pass', reason: null };
}

/**
 * The one summary line, printed last on stderr.
 * @param {{mode: string, reason: string|null, selected: number|null, verdict: 'pass'|'fail'|'unmeasured', target: string, head: string}} s
 */
export function summaryLine(s) {
  if (s.mode === 'none' && s.verdict === 'pass') throw new Error('summaryLine: mode none cannot be a pass');
  return `${SUMMARY_PREFIX} mode=${s.mode} reason=${s.reason ?? '-'} selected=${s.selected ?? '-'} verdict=${s.verdict} target=${s.target} head=${s.head}`;
}
