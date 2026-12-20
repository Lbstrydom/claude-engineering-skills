/**
 * @fileoverview Report shaping for the duplication wave: the exclusion list, the display cap and order, and the findings
 * built from reviewed pairs, from a failed review and from a failed detector.
 *
 * @module scripts/lib/audit/duplication-report
 */

import { NON_LLM_FINDING_TAGS } from '../finding-tags.mjs';
import { isTestFile } from './path-classifiers.mjs';

/**
 * Test-fixture duplication noise — checked ONLY here (the duplication candidate/match filter), never in
 * `sensitive-paths.mjs`'s general indexing-skip predicate: these files are real test code other architecture-memory
 * consumers may legitimately want indexed.
 */
export const DUPLICATION_QUERY_EXCLUDE_GLOBS = Object.freeze([
  /(^|\/)tests\/arch-intent-adapter-(java|postgres|python)\.test\.mjs$/,
]);

/** True if `filePath` matches one of `DUPLICATION_QUERY_EXCLUDE_GLOBS`. */
export function isDuplicationQueryExcluded(filePath) {
  return DUPLICATION_QUERY_EXCLUDE_GLOBS.some((re) => re.test(String(filePath || '')));
}

/** `state === 'clean'` — NOT just an empty array (unavailable/failed also have none but are not "clean"). */
export function isDuplicationReportClean(report) {
  return report?.state === 'clean';
}

/** The closed list of reasons a detector run can fail with; nothing else reaches a finding or the wave record. */
export const DETECTOR_FAILURE_CODES = Object.freeze(['GIT_SHOW_FAILED', 'PARSER_UNAVAILABLE', 'ENUMERATION_FAILED', 'INTERNAL']);

/** At most this many matches are shown per review; the rest are counted and listed in the result JSON. */
export const MAX_SHOWN_MATCHES = 10;
/** A pair the reviewer could not judge is reported on its own only when it is this alike and this big. */
export const FALLBACK_MIN_OVERLAP = 0.85;
export const FALLBACK_MIN_TOKENS = 25;

const CLASS_RANK = Object.freeze({ 'test-copies-production': 0, production: 1, 'test-helper': 2 });

let _idCounter = 0;
/** Reset the D-id counter — test-only. */
export function _resetDuplicationIdCounter() { _idCounter = 0; }
function nextId() { return `D${++_idCounter}`; }

/** Cut `text` to `max` characters, ending in an ellipsis; the tail goes first. Caps mirror `FindingSchema` (scripts/lib/schemas.mjs). */
const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max - 1)}\u2026`);
const DETAIL_MAX = 600;
const RECOMMENDATION_MAX = 600;
const SECTION_MAX = 120;

const ref = (s) => `${s.path}:${s.name}`;
const probeKey = (p) => `${p.a.path}\0${p.a.name}\0${p.a.kind}`;

/** Pairs a failed review leaves as findings: near-identical and big enough to stand on their own. */
export function fallbackMatches(unreviewed) {
  return (unreviewed || [])
    .filter((p) => p.overlap >= FALLBACK_MIN_OVERLAP && Math.min(p.a.tokenCount, p.b.tokenCount) >= FALLBACK_MIN_TOKENS)
    .map((pair) => ({ pair, severity: 'MEDIUM', rationale: null, direct: false, fallback: true }));
}

const byDisplayOrder = (x, y) => (CLASS_RANK[x.pair.pairClass] - CLASS_RANK[y.pair.pairClass])
  || (Number(y.pair.identical) - Number(x.pair.identical)) || (y.pair.overlap - x.pair.overlap)
  || (x.pair.id < y.pair.id ? -1 : x.pair.id > y.pair.id ? 1 : 0);

/** Order matches for display and split off those past the cap. */
export function selectShown(matches, max = MAX_SHOWN_MATCHES) {
  const ordered = [...matches].sort(byDisplayOrder);
  return { shown: ordered.slice(0, max), cut: ordered.slice(max) };
}

function advice(pair) {
  const prod = isProductionSide(pair);
  if (pair.pairClass === 'test-copies-production') {
    return `Import ${ref(prod)} in the test instead of keeping a copy: the test now checks its own copy, not the code it is meant to test.`;
  }
  if (pair.pairClass === 'test-helper') {
    return `Move the helper to the repo's shared test helpers (one copy, imported by both tests) and give it its own test if it contains logic, `
      + `or add // @duplicate-justification: target=${ref(pair.b)} reason=<why this diverges> immediately above the declaration if the copy is intentional.`;
  }
  return `Import/reuse ${ref(pair.b)} instead of the new implementation, or add `
    + `// @duplicate-justification: target=${ref(pair.b)} reason=<why this diverges> immediately above the declaration if the duplication is intentional.`;
}
/** For a test-copies-production pair, the side that is production code (never a test path). */
function isProductionSide(pair) {
  return isTestFile(pair.a.path) ? pair.b : pair.a;
}

/** One finding per changed function: its strongest shown match, the others named, the highest severity among them. */
export function buildReviewFindings(shown) {
  const groups = new Map();
  for (const m of shown) {
    const k = probeKey(m.pair);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(m);
  }
  return [...groups.values()].map((ms) => {
    const top = ms[0];
    const { pair } = top;
    const severity = ms.some((m) => m.severity === 'HIGH') ? 'HIGH' : 'MEDIUM';
    const others = ms.slice(1).map((m) => ref(m.pair.b)).join(', ');
    const kind = pair.identical ? 'is an identical copy of' : 'closely duplicates';
    const detail = [
      `${ref(pair.a)} ${kind} ${ref(pair.b)} (overlap ${pair.overlap.toFixed(2)}).`,
      top.rationale,
      pair.diverged ? 'The two were near-identical before this change and only this copy was edited: the other copy may need the same change.' : null,
      others ? `Also matches: ${others}.` : null,
    ].filter(Boolean).join(' ');
    return {
      id: nextId(),
      severity,
      category: '[Duplication] Near-duplicate of existing symbol',
      detail: clip(detail, DETAIL_MAX),
      risk: 'Shipping a duplicate instead of reusing the existing canonical symbol compounds with every future edit to either copy.',
      recommendation: clip(advice(pair), RECOMMENDATION_MAX),
      section: clip(pair.a.path, SECTION_MAX),
      affectedFiles: [...new Set(ms.flatMap((m) => [m.pair.a.path, m.pair.b.path]))],
      affectedPrinciples: ['#1 DRY', '#5 SSoT'],
      pairClass: pair.pairClass,
      is_mechanical: ms.every((m) => m.direct || m.fallback),
      is_quick_fix: true,
      is_reopened: false,   // mechanical wave — never reopens a prior ruling
      ...NON_LLM_FINDING_TAGS,
      principle: '#1 DRY',
    };
  });
}

/** One control finding when the reviewer failed on some pairs: the check is incomplete, and the gap still blocks. */
export function buildReviewerFailedFinding(count) {
  return {
    id: nextId(),
    severity: 'MEDIUM',
    category: '[Duplication] reviewer failed — audit incomplete for this control',
    detail: `REVIEWER_FAILED: ${count} look-alike pair(s) were not reviewed, so the duplication check is incomplete for them.`,
    risk: 'Pairs nobody judged are neither confirmed nor cleared; treating this as a pass would let real duplication ship unflagged.',
    recommendation: 'Re-run /audit-code. Near-identical pairs that could be judged without the reviewer are reported separately.',
    section: 'duplication-review',
    affectedFiles: [],
    affectedPrinciples: ['#15 Error Handling'],
    is_mechanical: true,
    is_quick_fix: true,
    is_reopened: false,
    ...NON_LLM_FINDING_TAGS,
    principle: '#15 Error Handling',
  };
}

/** Paths, names, class, overlap and (for a dropped pair) the reviewer's one-line reason; never code. */
export function describePair(pair, rationale = null) {
  return { id: pair.id, class: pair.pairClass, a: ref(pair.a), b: ref(pair.b), overlap: Number(pair.overlap.toFixed(3)), identical: pair.identical, ...(rationale ? { rationale } : {}) };
}

/** The 'failed'-state finding. Only a code from the closed list is ever written; the raw error stays in the log. */
export function buildDetectorFailedFinding(code) {
  const safe = DETECTOR_FAILURE_CODES.includes(code) ? code : 'INTERNAL';
  return {
    id: nextId(),
    severity: 'MEDIUM',
    category: '[Duplication] detector failed — audit incomplete for this control',
    detail: `DUPLICATION_DETECTOR_FAILED: ${safe} — see local logs for the redacted cause`,
    risk: 'The duplication control did not actually run for this audit; treating this as a silent pass would let real duplication ship unflagged.',
    recommendation: 'Re-run /audit-code. If this persists, check the duplication-detector stderr log for the underlying cause (never logged into this finding, to avoid leaking paths/credentials from the raw error).',
    section: 'duplication-detector',
    affectedFiles: [],
    affectedPrinciples: ['#15 Error Handling'],
    is_mechanical: true,
    is_quick_fix: true,
    is_reopened: false,
    ...NON_LLM_FINDING_TAGS,
    principle: '#15 Error Handling',
  };
}

/** Converts detector.mjs's raw `{type:'orphaned-pragma', ...}` records into findings with assigned D-ids. */
export function finalizeDeterministicFindings(rawRecords) {
  return (rawRecords || []).map((r) => {
    if (r.type === 'orphaned-pragma') {
      return {
        id: nextId(),
        severity: 'MEDIUM',
        category: '[Duplication] Orphaned suppression pragma',
        detail: clip(`${r.filePath}:${r.symbolName} carries a @duplicate-justification pragma targeting `
          + `${r.target.file}:${r.target.symbolName}, but that target no longer exists in the working tree (reason given: "${r.reason}").`, DETAIL_MAX),
        risk: 'A stale or mistargeted suppression pragma silently hides genuine duplication from this control.',
        recommendation: 'Update the pragma to name the symbol that now holds the shared code, or remove it if the duplication no longer applies.',
        section: clip(r.filePath, SECTION_MAX),
        affectedFiles: [r.filePath],
        affectedPrinciples: ['#1 DRY', '#5 SSoT'],
        is_mechanical: true,
        is_quick_fix: true,
        is_reopened: false,
        ...NON_LLM_FINDING_TAGS,
        principle: '#1 DRY',
      };
    }
    throw new Error(`finalizeDeterministicFindings: unknown record type ${r.type}`);
  });
}
