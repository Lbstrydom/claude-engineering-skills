/**
 * @fileoverview Duplication wave, mechanical stage: which changed functions have a look-alike elsewhere in the repo.
 *
 * Changed functions come from git (the working tree against the audit's base commit); the look-alikes are searched in the
 * working tree itself, parsed on the spot, so code that was moved is never matched to its former location. No store,
 * embedding or subprocess is involved. The LLM review is a separate stage (`duplication-review.mjs`).
 *
 * @module scripts/lib/audit/duplication-detector
 */

import { gitShowFileAtRevision, isSafeGitRevision } from '../vcs.mjs';
import { noteDegradedScan } from '../disowned-paths.mjs';
import { isDriftPathExempt } from '../symbol-index/drift-path-exemptions.mjs';
import { loadSymbols, loadFileSymbols, parseSymbols, findNameInFile, SOURCE_EXT_RE } from '../symbol-index/lookalike-corpus.mjs';
import { buildWeights, findLookalikes, scorePair, symbolKey } from '../symbol-index/lookalike-search.mjs';
import { isDuplicationQueryExcluded, DETECTOR_FAILURE_CODES } from './duplication-report.mjs';
import { isTestFile } from './path-classifiers.mjs';
import { classifyPath } from '../sensitive-paths.mjs';
import { normalizePath } from '../file-io.mjs';
import { redactSecrets } from '../sensitive-egress-gate.mjs';
import { loadDuplicationSkipRules, createSkipMatcher } from './duplication-skip.mjs';

/** An identical pair with at least one production file must carry at least this many tokens on each side (shorter ones were type guards and path helpers). */
export const IDENTICAL_MIN_TOKENS = 45;
/** Two test files: an identical pair needs this many lines instead. */
export const IDENTICAL_MIN_LINES_TESTS = 6;
/** A copy edited since the base: the base scored at least this against the match and the new one scores lower. */
export const DIVERGED_BASE_OVERLAP = 0.85;

function log(msg) { process.stderr.write(redactSecrets(`  [duplication-detector] ${msg}\n`)); }

const includePath = (p) => !isDuplicationQueryExcluded(p) && !isDriftPathExempt(p);
const lineCount = (s) => s.endLine - s.startLine + 1;

function defaultAdapters() {
  return {
    loadSymbols, loadFileSymbols, parseSymbols, findNameInFile,
    loadSkipRules: (repoRoot) => loadDuplicationSkipRules(repoRoot),
    gitShowAtRevision: (repoRoot, revision, filePath) => gitShowFileAtRevision(repoRoot, revision, filePath),
  };
}

/** The one eligibility predicate: a non-deleted JS/TS file that neither the query exclusions nor the drift exemptions rule out. */
export function isEligibleChange(entry) {
  if (entry.status === 'deleted') return false;
  const p = entry.currentPath;
  return SOURCE_EXT_RE.test(p) && includePath(p);
}

/** `test-copies-production` (one side is a test), `test-helper` (both), `production` (neither). */
export function pairClassOf(a, b) {
  const tests = Number(isTestFile(a.path)) + Number(isTestFile(b.path));
  return tests === 2 ? 'test-helper' : tests === 1 ? 'test-copies-production' : 'production';
}

/**
 * May this pair be reported at all? The one size/kind rule, shared with measurement.
 * Two test files: only an identical copy of 6+ lines (similar test pairs were not worth acting on, even when one was just
 * edited). Anything with a production side: an identical pair needs 45+ tokens each; a similar pair has no size rule here.
 * @param {{path:string, tokenCount:number, startLine:number, endLine:number}} a
 * @param {{path:string, tokenCount:number, startLine:number, endLine:number}} b
 * @param {{identical:boolean}} score
 * @returns {boolean}
 */
export function isReportablePair(a, b, { identical }) {
  if (isTestFile(a.path) && isTestFile(b.path)) return identical && Math.min(lineCount(a), lineCount(b)) >= IDENTICAL_MIN_LINES_TESTS;
  return !identical || Math.min(a.tokenCount, b.tokenCount) >= IDENTICAL_MIN_TOKENS;
}

class DetectorError extends Error {
  constructor(code, cause) { super(code, { cause }); this.code = code; }
}

/**
 * @param {object} opts
 * @param {string} opts.repoRoot
 * @param {{status:'added'|'modified'|'deleted'|'renamed'|'copied', currentPath:string, previousPath?:string}[]} opts.changedFiles
 * @param {string} opts.auditBaseCommit - git revision the diff is against; must pass isSafeGitRevision
 * @param {object} [opts.adapters] - injected for tests
 * @param {object} [opts.searchOptions] - overrides of the search defaults (tests)
 * @returns {Promise<{state:'clean'|'findings'|'unavailable'|'failed', pairs:object[], deterministicFindings:object[],
 *   coverage:{gaps:number, excluded:number, omitted:{probes:number, pairs:number, strongMatches:number}, unmeasured:boolean,
 *     skipped:number, skipRules:{path:string, reason:string, files:string[]}[], skipProblems:string[], staleChecked:boolean,
 *     skipScope:'repo'|'repo-degraded'|'changed-files', skipConfig:{path:string, sha256:string|null, gitState:string}|null}|null,
 *   reason?:string, code?:string}>}
 */
export async function runDuplicationAnalysis({ repoRoot, changedFiles, auditBaseCommit, adapters, searchOptions = {} }) {
  const a = { ...defaultAdapters(), ...(adapters || {}) };
  const none = { pairs: [], deterministicFindings: [], coverage: null };

  try {
    if (!isSafeGitRevision(auditBaseCommit)) {
      return { state: 'unavailable', reason: `refusing unsafe auditBaseCommit: ${JSON.stringify(String(auditBaseCommit)).slice(0, 80)}`, ...none };
    }
    const eligible = (changedFiles || []).filter(isEligibleChange);

    // The repo's own skip list, read once per run — before the no-eligible-change return, so a run that changes only the list
    // still reports its problems and its commit state. The matcher sees EVERY source path the walks offer (before the built-in filter
    // answers), which is what makes a stale rule detectable; `skippedPaths` is only what a rule took out of what the built-ins admit.
    const loaded = await a.loadSkipRules(repoRoot);
    const skipProblems = loaded?.problems ?? [];
    const skip = createSkipMatcher(skipProblems.length > 0 ? [] : (loaded?.rules ?? []));
    const skippedPaths = new Set();
    const ruledIncludePath = (p) => {
      const ruled = skip.matches(p);
      const admitted = includePath(p);
      if (ruled && admitted) skippedPaths.add(String(p).replace(/\\/g, '/'));
      return admitted && !ruled;
    };
    const skipCoverage = (scope) => ({
      skipped: skippedPaths.size,
      skipRules: skip.hits(),
      skipProblems,
      staleChecked: scope === 'repo',
      skipScope: scope,
      skipConfig: loaded?.config ?? null,
    });
    if (eligible.length === 0) {
      return { state: 'clean', pairs: [], deterministicFindings: [], coverage: { gaps: 0, excluded: 0, omitted: { probes: 0, pairs: 0, strongMatches: 0 }, unmeasured: false, ...skipCoverage('changed-files') } };
    }

    // ── Changed functions: the working tree against the base, both parsed in memory ──
    let gaps = 0;
    let excluded = 0;
    const candidates = [];
    const baseByKey = new Map();
    // A changed file that cannot be read is unreadable in the corpus walk too: it is one gap, not two.
    const changedGapKeys = new Set();
    for (const entry of eligible) {
      const cur = await a.loadFileSymbols(repoRoot, entry.currentPath, { includePath: ruledIncludePath });
      if (cur.status === 'excluded') { excluded++; continue; }
      if (cur.status === 'gap') { gaps++; changedGapKeys.add(normalizePath(entry.currentPath)); continue; }
      let baseSyms = [];
      if (entry.status === 'modified' || entry.status === 'renamed' || entry.status === 'copied') {
        const basePath = entry.previousPath || entry.currentPath;
        // The old path of a renamed file is not on disk, so only its NAME can be classified. A sensitive name is never handed to
        // git: the function is treated as having no base, and the file counts as a gap (the comparison is incomplete).
        if (typeof basePath !== 'string' || basePath === '' || classifyPath(basePath) === 'sensitive') {
          gaps++;
        } else {
          const shown = await a.gitShowAtRevision(repoRoot, auditBaseCommit, basePath);
          if (!shown.ok) {
            if (shown.error.code !== 'BAD_REVISION') throw new DetectorError('GIT_SHOW_FAILED', new Error(shown.error.message));
          } else {
            try { baseSyms = await a.parseSymbols(basePath, shown.content); } catch (err) {
              if (err?.code === 'PARSER_UNAVAILABLE') throw err;
              gaps++;
            }
          }
        }
      }
      for (const sym of cur.symbols) {
        const prior = baseSyms.find((b) => b.name === sym.name && b.kind === sym.kind) || null;
        if (prior && prior.signatureHash === sym.signatureHash) continue;
        candidates.push(sym);
        if (prior) baseByKey.set(symbolKey(sym), prior);
      }
    }
    const gapOnly = () => ({ gaps, excluded, omitted: { probes: 0, pairs: 0, strongMatches: 0 }, unmeasured: gaps > 0, ...skipCoverage('changed-files') });
    if (candidates.length === 0) return { state: 'clean', ...none, coverage: gapOnly() };

    // ── The corpus: the repo as it is now ──
    let corpus;
    try { corpus = await a.loadSymbols({ repoRoot, includePath: ruledIncludePath }); } catch (err) {
      throw err?.code === 'PARSER_UNAVAILABLE' ? err : new DetectorError('ENUMERATION_FAILED', err);
    }
    if (corpus.degraded) noteDegradedScan(corpus.degraded);
    gaps += corpus.gaps.filter((g) => !changedGapKeys.has(normalizePath(g.path))).length;
    excluded += corpus.excluded; // `excluded` = not read, by policy or by a repo skip rule
    const weights = buildWeights(corpus.symbols);

    const divergedMemo = new Map();
    const diverged = (x, y, score) => {
      const base = baseByKey.get(symbolKey(x));
      if (!base) return false;
      const k = `${symbolKey(x)}|${symbolKey(y)}`;
      if (!divergedMemo.has(k)) {
        const before = scorePair(base, y, weights).overlap;
        divergedMemo.set(k, before >= DIVERGED_BASE_OVERLAP && score.overlap < before);
      }
      return divergedMemo.get(k);
    };
    const names = (x, y) => (x.justification?.target.file === y.path && x.justification.target.symbolName === y.name);
    const skipPair = (x, y, score) => {
      if (!isReportablePair(x, y, score)) return true;
      return (names(x, y) || names(y, x)) && !diverged(x, y, score);
    };

    const found = findLookalikes({
      probes: candidates, corpus: corpus.symbols, weights, skipPair,
      options: { minTokensIdentical: 0, ...searchOptions },
    });
    const pairs = found.pairs.map((p) => ({ ...p, pairClass: pairClassOf(p.a, p.b), diverged: diverged(p.a, p.b, p) }));

    // Orphaned means the target is gone: its file is not in the working tree, or the file reads fine and never names the symbol.
    // The corpus holds parsed top-level functions and classes only, so a constant, method, thin delegate, excluded or non-JS
    // target is looked up as text instead, and anything refused or unreadable is "unknown", never orphaned.
    const isOrphan = (t) => {
      const inCorpus = corpus.symbols.some((s) => s.path === t.file && s.name === t.symbolName);
      if (inCorpus) return false;
      const { status } = a.findNameInFile(repoRoot, t.file, t.symbolName);
      return status === 'missing' || status === 'absent';
    };
    const deterministicFindings = candidates
      .filter((c) => c.justification && isOrphan(c.justification.target))
      .map((c) => ({ type: 'orphaned-pragma', filePath: c.path, symbolName: c.name, target: c.justification.target, reason: c.justification.reason }));

    const o = found.omitted;
    const coverage = {
      gaps, excluded, omitted: o, unmeasured: gaps > 0 || o.probes > 0 || o.pairs > 0 || o.strongMatches > 0,
      ...skipCoverage(corpus.degraded ? 'repo-degraded' : 'repo'),
    };
    if (pairs.length === 0 && deterministicFindings.length === 0) return { state: 'clean', pairs, deterministicFindings, coverage };
    return { state: 'findings', pairs, deterministicFindings, coverage };
  } catch (err) {
    log(`failed: ${err.stack || err.message}`);
    if (err?.code === 'PARSER_UNAVAILABLE') return { state: 'unavailable', reason: 'PARSER_UNAVAILABLE', code: 'PARSER_UNAVAILABLE', ...none };
    const code = DETECTOR_FAILURE_CODES.includes(err?.code) ? err.code : 'INTERNAL';
    return { state: 'failed', reason: code, code, ...none };
  }
}

export const _internals = { includePath };
