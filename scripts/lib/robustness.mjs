/**
 * @fileoverview Pure robustness utilities for the audit pipeline.
 * Error classification, payload truncation, finding normalization, ledger path resolution.
 * All functions are side-effect-free and testable in isolation.
 */

import fs from 'node:fs';
import path from 'node:path';
import { openaiConfig } from './config.mjs';
import { isTelemetryWriter } from './durable-write.mjs';

// ── Constants ────────────────────────────────────────────────────────────────
export const MAX_REDUCE_JSON_CHARS = 120_000;
export const MAP_FAILURE_THRESHOLD = 0.5;
export const RETRY_MAX_ATTEMPTS = 1;
export const RETRY_BASE_DELAY_MS = 2000;
/**
 * Rate-limit / capacity retries are budgeted SEPARATELY from generic transient
 * ones, because they mean a different thing.
 *
 * A 5xx or a socket reset is "that attempt broke, try again" — one quick retry
 * is the right shape and a second mostly buys cost. A 429 saying *"the system
 * is currently experiencing high demand"* is the provider telling you to come
 * back LATER; retrying once, at most 8 seconds later, is a retry policy that
 * cannot succeed against the condition it is for.
 *
 * Measured in a consumer 2026-09-04: under Azure OpenAI peak load, **every**
 * pass in a round exhausted its single 8s-capped retry, and the round rendered
 * `Verdict: INCOMPLETE | H:0 M:0 L:0` — indistinguishable from a clean audit.
 * (Their contention was partly self-inflicted: a concurrent `arch:refresh` was
 * saturating the same deployment. The skills' own refresh and audit compete for
 * one quota, which is a reason to back off further, not less.)
 *
 * The ceiling is deliberately in TENS of seconds, and the delay is exponential
 * with full jitter so N passes retrying together do not re-collide in lockstep.
 */
export const RETRY_429_MAX_ATTEMPTS = 4;
export const RETRY_429_BASE_DELAY_MS = 5000;
export const RETRY_429_MAX_DELAY_MS = 60_000;
export const SEV_ORDER = { HIGH: 0, MEDIUM: 1, LOW: 2 };

/** Stable directory for all local audit state. */
export const AUDIT_DIR = '.audit';
/** Canonical session ledger filename (always in AUDIT_DIR). */
export const SESSION_LEDGER_FILE = 'session-ledger.json';
/** Prefix for SID-scoped session manifest files. */
export const SESSION_MANIFEST_PREFIX = 'session-';

// ── LLM Error Classification ─────────────────────────────────────────────────

/**
 * Structured LLM error — carries usage and category for retry/accounting.
 */
export class LlmError extends Error {
  constructor(message, { category, usage = null, retryable = false } = {}) {
    super(message);
    this.name = 'LlmError';
    this.llmCategory = category;
    this.llmUsage = usage;
    this.llmRetryable = retryable;
  }
}

/**
 * Classify an LLM API error into retryable vs permanent categories.
 * Uses structured fields where available, avoids message-string matching.
 */
export function classifyLlmError(err) {
  if (err.llmCategory) return { retryable: err.llmRetryable, category: err.llmCategory };
  if (err.status) {
    if ([429, 500, 502, 503, 504].includes(err.status)) return { retryable: true, category: `http-${err.status}` };
    if (err.status >= 400 && err.status < 500) return { retryable: false, category: `http-${err.status}` };
  }
  if (err.name === 'AbortError' || err.code === 'ABORT_ERR') return { retryable: true, category: 'timeout' };
  if (err.cause?.code === 'ECONNRESET' || err.cause?.code === 'ENOTFOUND') return { retryable: true, category: 'network' };
  return { retryable: false, category: 'permanent' };
}

/** Is this a rate-limit / capacity refusal rather than a generic transient? */
export function isRateLimitCategory(category) {
  return category === 'http-429';
}

/** How many retries a category is allowed. */
export function retryAttemptsFor(category) {
  return isRateLimitCategory(category) ? RETRY_429_MAX_ATTEMPTS : RETRY_MAX_ATTEMPTS;
}

/**
 * The provider's own `Retry-After`, in ms, when it supplied one.
 *
 * This is the only authoritative answer to "when should I come back" — every
 * backoff curve below it is a guess. Both header shapes are accepted: a
 * `Headers` object (what the OpenAI SDK attaches) and a plain object. Both RFC
 * forms are accepted too: delta-seconds, and an HTTP-date.
 *
 * Returns `null` when absent or unparseable — never 0, which would read as
 * "retry immediately" and is the opposite of what a missing header means.
 *
 * @param {any} err
 * @returns {number|null}
 */
export function retryAfterMs(err) {
  const headers = err?.headers ?? err?.response?.headers ?? null;
  if (!headers) return null;
  let raw = null;
  try {
    raw = typeof headers.get === 'function'
      ? headers.get('retry-after')
      : (headers['retry-after'] ?? headers['Retry-After'] ?? null);
  } catch { return null; }
  if (raw == null || raw === '') return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return seconds >= 0 ? Math.round(seconds * 1000) : null;
  const at = Date.parse(String(raw));
  if (!Number.isFinite(at)) return null;
  // A date already in the past means "now", which is a real answer — clamp to
  // 0 rather than discarding the header.
  return Math.max(0, at - Date.now());
}

/**
 * How long to wait before retry `attempt` (0-based: 0 = before the 1st retry).
 *
 * Pure — `random` and `retryAfter` are injected — because the whole point is a
 * policy that can be asserted without provoking a real 429, and because a
 * jittered delay is otherwise untestable.
 *
 * Precedence: the provider's `Retry-After` wins over any curve we invent, but
 * is still clamped to the category ceiling so a hostile or mistaken header
 * cannot wedge a run for an hour.
 *
 * @param {{category: string, attempt: number, retryAfter?: number|null,
 *          random?: () => number}} input
 * @returns {number} milliseconds
 */
export function nextRetryDelayMs({ category, attempt, retryAfter = null, random = Math.random }) {
  const rateLimited = isRateLimitCategory(category);
  const ceiling = rateLimited ? RETRY_429_MAX_DELAY_MS : RETRY_BASE_DELAY_MS * (attempt + 1);
  if (Number.isFinite(retryAfter) && retryAfter >= 0) {
    return Math.min(ceiling, Math.round(retryAfter));
  }
  if (!rateLimited) return RETRY_BASE_DELAY_MS * (attempt + 1);
  // Exponential with FULL jitter (`random() * window`, not `base + jitter`):
  // several passes rate-limited by the same deployment at the same instant
  // would otherwise wake together and re-collide, which is how one saturated
  // deployment takes out a whole round rather than half of it.
  const window = Math.min(RETRY_429_MAX_DELAY_MS, RETRY_429_BASE_DELAY_MS * (2 ** attempt));
  // Never below the base delay: full jitter alone can return ~0, which is a
  // retry the provider has just told us is too soon.
  return Math.round(RETRY_429_BASE_DELAY_MS + random() * Math.max(0, window - RETRY_429_BASE_DELAY_MS));
}

// ── Reduce Payload Builder ──────────────────────────────────────────────────

/**
 * Marker appended to a REDUCE *view* `detail` that had to be cut to fit the
 * budget. It only ever appears in what REDUCE is shown — never in an output
 * finding, which is always rebuilt from the full MAP object.
 */
export const REDUCE_VIEW_TRUNCATION_MARKER = '…[truncated for REDUCE input]';

/**
 * Every MAP unit that reported this finding: its own `_mapUnit` plus those of
 * anything already merged into it (`_reduce.mergedFrom`). After the lossless
 * identity collapse a survivor speaks for its twins, so a systemic finding's
 * "spans units" rule must count their units too (aa0298f2 audit R5).
 */
export function contributingUnits(f) {
  const units = new Set();
  const add = (x) => {
    if (x === undefined || x === null) return;
    units.add(x);
  };
  add(f._mapUnit);
  for (const m of f._reduce?.mergedFrom ?? []) {
    if (m.finding) for (const u of contributingUnits(m.finding)) add(u);
  }
  return [...units].sort((a, b) => (a > b ? 1 : a < b ? -1 : 0));
}

const bySeverityThenId = (a, b) => {
  const sd = (SEV_ORDER[a.severity] ?? 2) - (SEV_ORDER[b.severity] ?? 2);
  return sd !== 0 ? sd : (a.id ?? '').localeCompare(b.id ?? '');
};

/** Stable HIGH > MEDIUM > LOW sort, tie-break by id. Returns a new array; inputs are not mutated. */
export function sortFindingsForOutput(findings) {
  return [...findings].sort(bySeverityThenId);
}

/**
 * Build the REDUCE input: a budget-safe VIEW of the MAP findings, each under an
 * opaque per-run reference (`F1`, `F2`, … in severity order).
 *
 * REDUCE answers with decisions about refs, never with finding text, and
 * `applyReduceDecisions` rebuilds the output from `refToFinding` — so nothing
 * in this view (its field choice, a budget cut) can reach an output finding.
 * Refs exist because MAP ids are unit-local: `H1` from unit 0 and `H1` from
 * unit 3 are different findings, so `id` cannot key a rehydration.
 *
 * Upstream aa0298f2: this used to BE the output — an 11-field whitelist with
 * `detail` cut to 200 characters and no marker, which REDUCE then regenerated.
 *
 * Budget, measured on the exact string sent: tail findings are left out of the
 * view first (they come back as `excludedFindings`, still passed through to the
 * output, marked); a lone finding still over budget has its view `detail` cut
 * with `REDUCE_VIEW_TRUNCATION_MARKER`; if even that cannot fit, `degraded`.
 *
 * @returns {{json:string, includedCount:number, totalCount:number, degraded:boolean,
 *   refToFinding: Map<string, object>, excludedFindings: object[], truncatedViewRefs: string[]}}
 */
export function buildReducePayload(findings, budget = MAX_REDUCE_JSON_CHARS) {
  const sorted = sortFindingsForOutput(findings);
  const views = sorted.map((f, i) => ({
    ref: `F${i + 1}`, id: f.id, severity: f.severity, category: f.category,
    section: f.section, detail: f.detail, recommendation: f.recommendation, principle: f.principle, _mapUnits: contributingUnits(f),
  }));
  const serialize = (v) => JSON.stringify(v, null, 2);

  // The longest severity-ordered prefix whose serialized view fits — binary
  // search, so an oversized set costs O(log n) serializations, not O(n).
  let subset = views;
  let json = serialize(subset);
  if (json.length > budget && subset.length > 1) {
    let lo = 1; let hi = views.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (serialize(views.slice(0, mid)).length <= budget) lo = mid; else hi = mid - 1;
    }
    subset = views.slice(0, lo);
    json = serialize(subset);
  }

  const truncatedViewRefs = [];
  if (json.length > budget && subset.length === 1 && typeof subset[0].detail === 'string') {
    // The longest detail prefix whose SERIALIZED view fits. Searched on the
    // serialized length, never estimated from the character count: JSON
    // escaping can double a string (every `"` or newline is two characters).
    const original = subset[0].detail;
    const cut = (k) => [{ ...subset[0], detail: original.slice(0, k) + REDUCE_VIEW_TRUNCATION_MARKER }];
    const fits = (k) => serialize(cut(k)).length <= budget;
    if (fits(0)) {
      let lo = 0; let hi = original.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (fits(mid)) lo = mid; else hi = mid - 1;
      }
      subset = cut(lo);
      json = serialize(subset);
      truncatedViewRefs.push(subset[0].ref);
    }
  }

  if (json.length > budget) {
    return { json: '[]', includedCount: 0, totalCount: findings.length, degraded: true,
      refToFinding: new Map(), excludedFindings: sorted, truncatedViewRefs: [] };
  }

  const refToFinding = new Map(subset.map((v, i) => [v.ref, sorted[i]]));
  return {
    json, includedCount: subset.length, totalCount: findings.length, degraded: false,
    refToFinding, excludedFindings: sorted.slice(subset.length), truncatedViewRefs,
  };
}

const EFFORT_ORDER = ['TRIVIAL', 'EASY', 'MEDIUM', 'MAJOR', 'CRITICAL'];

/**
 * The one merge rule for the GATING tags a survivor inherits from what was
 * merged into it — the conservative direction for each: `importance` is
 * `important` if any member is, `is_quick_fix` is `true` if any member is.
 * Severity needs no rule here: both merge paths already keep the highest.
 * Shared by REDUCE merges, the identical-identity collapse and systemic
 * sources, so a merge can never hide a finding from the convergence gate.
 * Changed tags are recorded on `_reduce` as `<tag>From`; the merged members
 * themselves stay whole on `_reduce.mergedFrom`.
 *
 * @returns {{importance?: string, is_quick_fix?: boolean}} only the tags that change
 */
function mergedGateTags(survivor, merged) {
  const all = [survivor, ...merged];
  const changed = {};
  if (survivor.importance !== 'important' && all.some(f => f.importance === 'important')) changed.importance = 'important';
  if (survivor.is_quick_fix !== true && all.some(f => f.is_quick_fix === true)) changed.is_quick_fix = true;
  return changed;
}
const tagProvenance = (survivor, changed) =>
  Object.fromEntries(Object.keys(changed).map(k => [`${k === 'is_quick_fix' ? 'quickFix' : k}From`, survivor[k] ?? null]));
const higherSeverity = (a, b) => ((SEV_ORDER[b] ?? 2) < (SEV_ORDER[a] ?? 2) ? b : a);

/**
 * Apply REDUCE's decisions to the full MAP findings (upstream aa0298f2).
 *
 * Pure. Every output finding is either a MAP object untouched (same reference),
 * a MAP object copied with only `severity` raised and a `_reduce` provenance
 * block added, or a code-built systemic finding whose prose alone came from
 * REDUCE. A ref REDUCE never mentions passes through; a budget-excluded finding
 * passes through marked `_reduce.excluded: 'budget'`.
 *
 * All-or-nothing: any unknown ref, reuse of a ref across decisions, empty merge,
 * lowering, or a systemic finding that is not genuinely cross-unit returns
 * `{ok:false, violations}` and applies NOTHING — a partly-trusted answer mixed
 * into the output would be silent in exactly the way this exists to prevent.
 *
 * @param {{merge_groups?:object[], severity_elevations?:object[], systemic_findings?:object[]}} decisions
 * @param {{refToFinding: Map<string, object>, excludedFindings?: object[]}} payload  from buildReducePayload
 * @param {{reducerName?: string|null}} [opts]  the model that served REDUCE — the systemic findings' producer
 * @returns {{ok:true, findings:object[], stats:object} | {ok:false, violations:string[]}}
 */
export function applyReduceDecisions(decisions, { refToFinding, excludedFindings = [] }, { reducerName = null } = {}) {
  const violations = [];
  const refOf = new Map([...refToFinding].map(([ref, f]) => [f, ref]));
  const provenance = (f) => ({ ref: refOf.get(f), id: f.id, section: f.section, _mapUnit: f._mapUnit });
  const known = (ref, where) => {
    if (refToFinding.has(ref)) return true;
    violations.push(`${where}: unknown ref ${JSON.stringify(ref)}`);
    return false;
  };

  // Merge groups — every ref belongs to at most one group.
  const claimedBy = new Map();
  const claim = (ref, where) => {
    if (claimedBy.has(ref)) violations.push(`${where}: ref ${ref} is already used by ${claimedBy.get(ref)}`);
    else claimedBy.set(ref, where);
  };
  const removed = new Set();
  const mergedInto = new Map();
  (decisions.merge_groups ?? []).forEach((g, i) => {
    const where = `merge_groups[${i}]`;
    const dupRefs = Array.isArray(g.duplicate_refs) ? g.duplicate_refs : [];
    if (dupRefs.length === 0) violations.push(`${where}: duplicate_refs is empty`);
    if (known(g.keep_ref, where)) claim(g.keep_ref, where);
    const dups = [];
    for (const d of dupRefs) {
      if (d === g.keep_ref) { violations.push(`${where}: keep_ref ${d} is also listed as its own duplicate`); continue; }
      if (!known(d, where)) continue;
      claim(d, where);
      dups.push(d);
      removed.add(d);
    }
    mergedInto.set(g.keep_ref, [...(mergedInto.get(g.keep_ref) ?? []), ...dups]);
  });

  // Severity elevations — raise only, once per ref, never a merged-away ref.
  const elevated = new Map();
  (decisions.severity_elevations ?? []).forEach((e, i) => {
    const where = `severity_elevations[${i}]`;
    if (!known(e.ref, where)) return;
    if (!(e.severity in SEV_ORDER)) { violations.push(`${where}: invalid severity ${JSON.stringify(e.severity)}`); return; }
    if (removed.has(e.ref)) { violations.push(`${where}: ${e.ref} was merged away`); return; }
    if (elevated.has(e.ref)) { violations.push(`${where}: ${e.ref} is elevated twice`); return; }
    const base = refToFinding.get(e.ref).severity;
    if ((SEV_ORDER[e.severity] ?? 2) > (SEV_ORDER[base] ?? 2)) {
      violations.push(`${where}: ${e.ref} lowered ${base} -> ${e.severity}; REDUCE may only raise`);
      return;
    }
    elevated.set(e.ref, { severity: e.severity, reason: e.reason });
  });

  // A systemic source's EFFECTIVE group — the one derivation its unit check,
  // gating tags and classification all read: the source itself, everything
  // already merged into it (collapsed twins, recursively), and whatever THIS
  // answer merges into it. Each member is paired with the ref of the visible
  // source it belongs to, for provenance.
  const flattenMerged = (f) => [f, ...(f._reduce?.mergedFrom ?? []).flatMap(m => (m.finding ? flattenMerged(m.finding) : []))];
  const effectiveGroup = (source) => {
    const ref = refOf.get(source);
    return [source, ...(mergedInto.get(ref) ?? []).map(d => refToFinding.get(d))]
      .flatMap(flattenMerged)
      .map(member => ({ ref, member }));
  };

  // Systemic findings — validated here, built below once nothing failed.
  const payloadOrder = [...refToFinding.keys()];
  const systemicSources = [];
  (decisions.systemic_findings ?? []).forEach((s, i) => {
    const where = `systemic_findings[${i}]`;
    const refs = Array.isArray(s.source_refs) ? s.source_refs : [];
    const distinct = new Set(refs);
    if (distinct.size !== refs.length) violations.push(`${where}: source_refs repeats a ref`);
    const allKnown = refs.map(r => known(r, where)).every(Boolean);
    if (!(s.severity in SEV_ORDER)) violations.push(`${where}: invalid severity ${JSON.stringify(s.severity)}`);
    if (distinct.size < 2) { violations.push(`${where}: needs at least 2 distinct source_refs`); return; }
    if (!allKnown) return;
    const sources = payloadOrder.filter(r => distinct.has(r)).map(r => refToFinding.get(r));
    const mergedAway = refs.filter(r => removed.has(r));
    if (mergedAway.length > 0) {
      violations.push(`${where}: source(s) ${mergedAway.join(', ')} are merged away; a systemic finding's instances must stay`);
      return;
    }
    const units = new Set(sources.flatMap(effectiveGroup).map(({ member }) => member._mapUnit).filter(u => u !== undefined && u !== null));
    if (units.size < 2) {
      violations.push(`${where}: every source is from one MAP unit; a systemic finding must span units`);
      return;
    }
    systemicSources[i] = sources;
  });

  if (violations.length > 0) return { ok: false, violations };

  const out = [];
  for (const [ref, f] of refToFinding) {
    if (removed.has(ref)) continue;
    const dups = mergedInto.get(ref) ?? [];
    let severity = f.severity;
    for (const d of dups) severity = higherSeverity(severity, refToFinding.get(d).severity);
    const elevation = elevated.get(ref);
    if (elevation) severity = higherSeverity(severity, elevation.severity);
    if (dups.length === 0 && severity === f.severity) { out.push(f); continue; }
    const tags = mergedGateTags(f, dups.map(d => refToFinding.get(d)));
    const reduce = { ...(f._reduce ?? {}) };
    // The duplicates leave the output but are kept WHOLE here, so a merge never
    // loses a remedy, line quote or classification REDUCE could not weigh.
    // APPEND: a survivor may already carry identical-identity twins from the
    // pre-REDUCE collapse; replacing the list would discard them.
    if (dups.length > 0) reduce.mergedFrom = [...(reduce.mergedFrom ?? []), ...dups.map(d => ({ ref: d, reason: 'reduce-merge', finding: refToFinding.get(d) }))];
    if (severity !== f.severity) reduce.severityFrom = f.severity;
    if (elevation?.reason) reduce.elevationReason = elevation.reason;
    Object.assign(reduce, tagProvenance(f, tags));
    out.push({ ...f, severity, ...tags, _reduce: reduce });
  }
  for (const f of excludedFindings) out.push({ ...f, _reduce: { ...(f._reduce ?? {}), excluded: 'budget' } });

  const usedIds = new Set([...refToFinding.values(), ...excludedFindings].map(f => f.id));
  let n = 0;
  const nextSystemicId = () => {
    let id;
    do { id = `S${++n}`; } while (usedIds.has(id));
    usedIds.add(id);
    return id;
  };
  (decisions.systemic_findings ?? []).forEach((s, i) => {
    const sources = systemicSources[i];
    const groups = sources.flatMap(effectiveGroup); // payload order, each source followed by its members
    const effective = groups.map(({ member }) => member);
    const classified = groups.filter(({ member }) => member.classification);
    let classification = null;
    let classificationDerivedFrom = null;
    if (classified.length > 0) {
      // Strict `<` keeps the first of equal severity: ties go to payload order.
      const primary = classified.reduce((best, g) => ((SEV_ORDER[g.member.severity] ?? 2) < (SEV_ORDER[best.member.severity] ?? 2) ? g : best));
      const effort = classified.map(({ member }) => member.classification.effort)
        .reduce((a, b) => (EFFORT_ORDER.indexOf(b) > EFFORT_ORDER.indexOf(a) ? b : a));
      // The PRODUCER is the REDUCE model (sourceKind/sourceName); only sonarType
      // and effort are inherited, and _reduce.classificationDerivedFrom says from
      // which contributing finding (it may be a merged member, not the visible source).
      classification = { sonarType: primary.member.classification.sonarType, effort, sourceKind: 'MODEL', sourceName: String(reducerName ?? 'reduce').slice(0, 64) };
      classificationDerivedFrom = { ref: primary.ref, id: primary.member.id, _mapUnit: primary.member._mapUnit };
    }
    out.push({
      id: nextSystemicId(),
      severity: s.severity,
      category: String(s.category ?? '').startsWith('[SYSTEMIC]') ? s.category : `[SYSTEMIC] ${s.category ?? ''}`,
      section: s.section, detail: s.detail, risk: s.risk, recommendation: s.recommendation,
      // REDUCE judges its own recommendation (s.is_quick_fix), but may only RAISE the
      // flag: a pattern whose instances include a band-aid stays flagged, so a
      // model answer can never clear the quickFix gate. A cross-unit fix is never mechanical.
      is_quick_fix: s.is_quick_fix === true || effective.some(f => f.is_quick_fix === true), is_mechanical: false, principle: s.principle, classification, is_reopened: false,
      // Tags: pre-existing findings never enter REDUCE; importance is the strongest of the sources'.
      importance: effective.some(f => f.importance === 'important') ? 'important' : 'nit', pre_existing: false, newly_reachable: false,
      _reduce: { systemic: true, sourceRefs: sources.map(provenance), classificationDerivedFrom },
    });
  });

  return {
    ok: true,
    findings: out,
    stats: {
      merged: removed.size, elevated: elevated.size,
      systemic: (decisions.systemic_findings ?? []).length, excluded: excludedFindings.length,
    },
  };
}

/**
 * Collapse findings that share a content identity WITHOUT losing any of them,
 * then sort. The first in output order survives; every other is kept WHOLE on
 * the survivor's `_reduce.mergedFrom` (`reason: 'identical-identity'`).
 *
 * Why not `normalizeFindingsForOutput`: that DISCARDS the later duplicate, and
 * the identity (`semanticId` = category|section|detail) ignores
 * `recommendation`, `classification` and `lineQuote`, so a dropped
 * "duplicate" can carry a different remedy (aa0298f2 audit, R1 H2). Keeping two
 * findings with one `_hash` instead would collide in every consumer keyed on it.
 *
 * @param {object[]} findings
 * @param {(f: object) => string} semanticIdFn
 */
export function collapseIdenticalFindings(findings, semanticIdFn) {
  const byHash = new Map();
  const out = [];
  for (const f of sortFindingsForOutput(findings)) {
    const hash = f._hash || semanticIdFn(f);
    const survivor = byHash.get(hash);
    if (!survivor) {
      const kept = { ...f, _hash: hash };
      byHash.set(hash, kept);
      out.push(kept);
      continue;
    }
    const tags = mergedGateTags(survivor, [f]);
    if (Object.keys(tags).length > 0) {
      // A first change wins the `<tag>From` record: it names the survivor's ORIGINAL value.
      survivor._reduce = { ...tagProvenance(survivor, tags), ...(survivor._reduce ?? {}) };
      Object.assign(survivor, tags);
    }
    survivor._reduce = {
      ...(survivor._reduce ?? {}),
      mergedFrom: [...(survivor._reduce?.mergedFrom ?? []), { reason: 'identical-identity', finding: f }],
    };
  }
  return out;
}

/**
 * Normalize findings for output: semantic dedup, stable sort.
 * Used by both REDUCE output and raw MAP survivors for consistent downstream behavior.
 * @param {Array} findings
 * @param {Function} [semanticIdFn] - Hash function for dedup (defaults to JSON.stringify)
 */
export function normalizeFindingsForOutput(findings, semanticIdFn) {
  const seen = new Set();
  const deduped = [];
  for (const f of findings) {
    const hash = f._hash || (semanticIdFn ? semanticIdFn(f) : JSON.stringify(f));
    if (seen.has(hash)) continue;
    seen.add(hash);
    deduped.push({ ...f, _hash: hash });
  }
  return sortFindingsForOutput(deduped);
}

/**
 * Add one `safeCallGPT` usage envelope into an accumulator, treating a null
 * accumulator as "nothing measured yet".
 *
 * Shared primitive (legacy-production-audit-decomposition Phase 2) — used by
 * both `map-reduce-scheduler.mjs`'s `runMapReducePass` and `adjacency-pass.mjs`'s
 * bouncer-usage accumulation; neither may import from the other, so this lives
 * in the pre-existing shared robustness module rather than being duplicated or
 * given its own new file.
 *
 * `cost_usd` is summed too: see `usageCostUsd`.
 *
 * @param {object|null} acc
 * @param {{input_tokens?:number, cached_tokens?:number, output_tokens?:number, reasoning_tokens?:number, latency_ms?:number, cost_usd?:number|null}} next
 */
export function addUsage(acc, next) {
  const base = acc ?? { input_tokens: 0, cached_tokens: 0, output_tokens: 0, reasoning_tokens: 0, latency_ms: 0, cost_usd: 0 };
  return {
    input_tokens: base.input_tokens + (next.input_tokens ?? 0),
    cached_tokens: base.cached_tokens + (next.cached_tokens ?? 0),
    output_tokens: base.output_tokens + (next.output_tokens ?? 0),
    reasoning_tokens: base.reasoning_tokens + (next.reasoning_tokens ?? 0),
    latency_ms: base.latency_ms + (next.latency_ms ?? 0),
    cost_usd: sumUsageCost(base, next),
  };
}

/**
 * The priced cost a usage envelope carries, or null when it carries none it can vouch for.
 *
 * A usage envelope's `cost_usd` is the SUM OF PER-REQUEST PRICES of everything folded into it. It exists because a
 * tiered model's price depends on each request's own prompt size: pricing a summed token total picks the tier the SUM
 * falls in, so a map-reduce pass of 100 sub-threshold calls (1M tokens in all) was priced at the long-context rate and
 * `audit_runs.total_cost_estimate` read ~2x the per-call `llm_call_provenance.cost_usd` on 126 of 608 map-reduce runs
 * (measured 2026-12-02 over 7 days). An envelope with no tokens costs a real 0; one with tokens and no `cost_usd` is
 * UNKNOWN (null), so a caller falls back rather than reading an unpriced call as free.
 * @param {object|null|undefined} u
 * @returns {number|null}
 */
export function usageCostUsd(u) {
  if (!u) return 0;
  if (Number.isFinite(u.cost_usd)) return u.cost_usd;
  const tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cached_tokens ?? 0) + (u.reasoning_tokens ?? 0);
  return tokens === 0 ? 0 : null;
}

/** `a.cost_usd + b.cost_usd` by `usageCostUsd`, null as soon as either side is unknown. */
export function sumUsageCost(a, b) {
  const x = usageCostUsd(a);
  const y = usageCostUsd(b);
  return x == null || y == null ? null : x + y;
}

/**
 * A run's cost as the sum of its passes' per-request prices.
 * - number: every pass vouched for (or provably had no) cost.
 * - null: at least one pass carries a per-request price, and another cannot be priced. An honest unknown: repricing
 *   the gap at one model's rate would fabricate a figure for a call that could not be priced.
 * - undefined: NO pass carries a per-request price (results from tooling older than the field). The caller may fall
 *   back to aggregate pricing, the pre-2026-12-02 figure.
 * @param {Array<{usage?: object}>} results
 * @returns {number|null|undefined}
 */
export function runCostUsd(results) {
  const list = results ?? [];
  if (!list.some((r) => r?.usage != null && Object.hasOwn(r.usage, 'cost_usd'))) return undefined;
  return list.reduce((s, r) => { const c = usageCostUsd(r?.usage); return s == null || c == null ? null : s + c; }, 0);
}

/**
 * The choke point for the audit pipeline's `if (learningWritesAllowed)` /
 * `if (X && learningWritesAllowed)` convention used to gate ad hoc (bandit
 * flush + sync, FP-pattern sync, the outcomes.jsonl append loop, and the
 * orphan-metrics emits) — nothing stopped a future write from skipping the
 * check entirely (audit fb7cec72, 2026-07-17). `grep "writeLearningState("`
 * enumerates those call sites in one shot instead of requiring a full-file read.
 *
 * Relocated here from `legacy-production-audit.mjs` (legacy-production-audit-
 * decomposition Phase 3), earlier than its ultimate Phase 4d destination
 * (`run-telemetry.mjs`): Phase 3's orphan-pass.mjs needs it now, and — per
 * this plan's dependency direction — a pass module may import only
 * established shared primitives, never back into legacy-production-audit.mjs.
 * Trivial and dependency-free, so an early move costs nothing; run-telemetry.mjs
 * will import it from here too when Phase 4d lands, exactly as
 * pass-result-cache.mjs/map-reduce-scheduler.mjs already do for `addUsage`.
 *
 * **NOT exhaustive over every persistence-capable call in the audit
 * pipeline** — a later audit (H1-H4, 2026-07-24) correctly found OTHER
 * cloud-write/telemetry sites this wrapper does not cover: debt-memory
 * writes, ledger writes, and session writes. See
 * docs/plans/audit-backlog-triage-hardening.md item 1's "Explicitly NOT in
 * scope" framing (item 5's God-orchestrator decomposition — this plan —
 * covers the eventual real fix). Full lint-level enforcement of even the
 * sites this wrapper DOES cover (forbidding a raw store call outside it) is
 * also out of scope here.
 *
 * **THIS PARAGRAPH HAS BEEN WRONG TWICE — 2026-08-13.** It first claimed
 * those sites "silently discard failures (`.catch(() => {})`)" long after
 * they had been fixed to check and log; the file contains zero such
 * swallows. Then, corrected, it still listed `recordDiffComplexity` and
 * `backfillLearningOutcome` as uncovered — and within the hour both were
 * routed through `durableWrite`, along with `recordConvergenceState`.
 *
 * That is the reason it is worth writing down rather than just editing: the
 * FIRST stale version was cited by `docs/plans/god-module-and-layering-debt.md`
 * as the authority for a whole cluster of work, and that cluster had to be
 * re-cut on contact with the code. A docstring enumerating call sites decays
 * every time somebody moves one, and a decayed one is not a cosmetic defect —
 * it is a false premise other plans build on. **Prefer `grep durableWrite(` /
 * `grep writeLearningState(` over trusting this list.**
 *
 * The distinction the list existed to draw is still the right one, and now
 * has a mechanical answer instead of prose: a logged failure is not a
 * REPRESENTED one. A write reaches `writeOutcomes` only through
 * `durableWrite`, and `tests/audit-store-durability-call-site.test.mjs`
 * checks BOTH directions — store exports registered-or-exempted, and
 * orchestrator imports likewise. `reconcileRemediationProjection` and
 * `markFindingsRemediation` stay outside the seam deliberately (the on-disk
 * ledger is their durable copy) and instead return enough for their caller
 * to report a failure or a shortfall.
 *
 * @param {boolean} allowed
 * @param {() => any} fn
 */
export function writeLearningState(allowed, fn) {
  if (!allowed) return;
  return fn();
}

// ── Durable-write outcome tally ─────────────────────────────────────────────

/**
 * Fold `durableWrite` results into the run's write-outcome tally.
 *
 * Kept as a named helper rather than an inline reduce because the SHAPE is the
 * contract: `{written, spilled, lost}` reaches `audit_runs.write_outcomes`, and
 * `lost > 0` is what makes a run `incomplete`. `byWriter` is carried too — a
 * bare total says a write was lost, not WHICH, and the operator's next question
 * is always which.
 *
 * `skipped` is counted but is NOT a failure: it means the store declined the
 * write (cloud off), which is a supported mode. Only `lost` makes a run
 * incomplete — conflating the two would mark every local-only run as broken.
 *
 * A failure of a writer registered `telemetry: true` goes to `telemetryLost`,
 * not `lost`/`spilled`: field report 2026-09-26, where a consumer store's
 * missing `bandit_arms` key marked every completed audit `incomplete`. Its
 * `byWriter` row is kept (flagged `telemetry: true`) so the loss is still named.
 *
 * Lives here (not in legacy-production-audit.mjs) because the tally is created
 * early in the orchestration spine — before the finalization coordinator's
 * three stage modules exist — and threads through both: the spine's own
 * pre-wave writes (`audit.planLink`, `audit.diffComplexity`) and
 * `run-telemetry.mjs`/`run-persistence.mjs`'s post-wave writes all fold into
 * the SAME accumulating object, so one exported definition is the only way to
 * avoid three independently-drifting copies of a bug-shaped reduce.
 *
 * @param {{written:number, spilled:number, lost:number, skipped:number, byWriter:Record<string,object>}} tally
 * @param {Array<{outcome:string, writerId:string, error?:string}>} results
 */
const WRITE_OUTCOMES = new Set(['written', 'spilled', 'lost', 'skipped']);

export function tallyWriteOutcomes(tally, results) {
  for (const r of results) {
    if (!r || typeof r.outcome !== 'string') continue;
    // An unrecognised outcome is counted as `lost`, never dropped. Silently
    // ignoring it would let a future outcome name read as a clean run — the
    // false-zero shape this whole mechanism exists to remove.
    const bucket = WRITE_OUTCOMES.has(r.outcome) ? r.outcome : 'lost';
    const telemetry = isTelemetryWriter(r.writerId);
    if (telemetry && (bucket === 'lost' || bucket === 'spilled')) {
      tally.telemetryLost = (tally.telemetryLost ?? 0) + 1;
    } else {
      tally[bucket]++;
    }
    const w = tally.byWriter[r.writerId] ?? (tally.byWriter[r.writerId] = { written: 0, spilled: 0, lost: 0, skipped: 0 });
    if (telemetry) w.telemetry = true;
    w[bucket]++;
    if (bucket !== 'written' && r.error && !w.lastError) w.lastError = String(r.error).slice(0, 300);
  }
  return tally;
}

/**
 * Postgres error text that means the STORE'S SCHEMA is behind the code, not
 * that the write was unlucky. Two shapes, with DIFFERENT remedies — collapsing
 * them into one message sent an operator down a dead end (consumer report,
 * 2026-09-04):
 *
 *   - A relation/column is missing outright ('does not exist', 42P01/42703) —
 *     a real migration was never applied. `--check-drift` genuinely answers
 *     this: it compares the applied-migrations ledger to source files.
 *   - The ON CONFLICT target has no matching unique constraint (42P10) — this
 *     can ALSO mean a constraint was replaced out-of-band with no
 *     corresponding migration, which a LEDGER comparison cannot see: the
 *     consumer's ledger showed zero pending migrations while the live
 *     `bandit_arms` constraint had four columns against the three the
 *     migrations declare. `--check-drift` reported clean having checked
 *     nothing about the constraint's actual shape.
 *
 * Matched on the message rather than `err.code` because `lastError` is already
 * stringified by the time the summary is rendered — the code is gone. Each
 * phrase is the fixed part of a PostgreSQL error message, not a paraphrase.
 */
const MISSING_OBJECT_SIGNS = Object.freeze(['does not exist']); // 42P01 relation / 42703 column
const CONFLICT_TARGET_SIGN = 'no unique or exclusion constraint matching the on conflict specification'; // 42P10

/**
 * Turn the `byWriter` tally into lines an operator can act on.
 *
 * The summary line this supplements read `18 written, 0 spilled, 1 lost` on
 * EVERY audit in a consumer repo (2026-09-04) — a standing, silent data loss
 * whose cause (`syncBanditArms`: `no unique or exclusion constraint matching
 * the ON CONFLICT specification`) was only visible if you happened to scroll
 * the stderr above it, and whose REMEDY was nowhere. A count of losses that
 * does not name the loser is a metric, not a diagnosis.
 *
 * Pure, so the wording is testable without a database.
 *
 * @param {Record<string, {written:number, spilled:number, lost:number, skipped:number, lastError?:string}>} byWriter
 * @returns {string[]} zero lines when nothing was lost
 */
export function describeLostWrites(byWriter) {
  const lines = [];
  let missingObject = false;
  let conflictTarget = false;
  for (const [writerId, w] of Object.entries(byWriter || {})) {
    if (!w || !(w.lost > 0)) continue;
    const err = w.lastError ? `: ${w.lastError}` : ' (no error recorded)';
    lines.push(`      ${writerId} — ${w.lost} lost${err}`);
    const lower = String(w.lastError || '').toLowerCase();
    if (MISSING_OBJECT_SIGNS.some((s) => lower.includes(s))) missingObject = true;
    if (lower.includes(CONFLICT_TARGET_SIGN)) conflictTarget = true;
  }
  if (missingObject) {
    // Named as drift, not as a bug in the writer: the writer is correct against
    // the migrations in this repo, and the store it is talking to is behind
    // them. `--check-drift` is the command that says so; `--migrate` is the fix.
    lines.push('      ^ this reads as STORE SCHEMA DRIFT, not a transient failure — the write '
      + 'targets a table or column this database does not have, so it will be lost again on '
      + 'every run until the schema catches up. Diagnose: `node scripts/setup-postgres.mjs '
      + '--check-drift`; fix: `node scripts/setup-postgres.mjs --migrate`.');
  }
  if (conflictTarget) {
    // The LEDGER check (`--check-drift`) is NOT the diagnosis here — a ledger
    // with zero pending migrations says nothing about whether a constraint
    // those migrations created still exists. `--check-drift --live` (added
    // 2026-09-27) compares the live `pg_constraint`/`pg_indexes` rows against
    // the expected schema and prints the exact repair statement.
    lines.push('      ^ the ON CONFLICT target above has no matching unique constraint. '
      + 'The ledger check (`--check-drift`) cannot see this — it checks which migrations are applied, '
      + 'not whether a constraint was later dropped or replaced outside a migration. Diagnose: '
      + '`node scripts/setup-postgres.mjs --check-drift --live` — compares live pg_constraint / '
      + 'pg_indexes against the expected schema and prints the exact ALTER TABLE ... ADD CONSTRAINT '
      + 'repair (never applied for you).');
  }
  return lines;
}

// ── JSON Repair ──────────────────────────────────────────────────────────────

/**
 * Attempt to repair truncated JSON using a deterministic bracket-balance algorithm.
 * Never fabricates content — only closes open brackets/quotes.
 * Handles common GPT truncation patterns: open arrays, objects, strings.
 *
 * @param {string} raw - Possibly truncated JSON string
 * @returns {{ ok: boolean, result?: object, repaired?: boolean, error?: string }}
 */
export function tryRepairJson(raw) {
  // Fast path — already valid
  try { return { ok: true, result: JSON.parse(raw) }; } catch {}

  // Strip trailing comma before closing (e.g. `[{"id":"1"},` → `[{"id":"1"}`)
  // and trailing whitespace before attempting repair
  let trimmed = raw.trimEnd().replace(/,\s*$/, '');

  // Balance-aware repair: track open structures and string state
  const stack = [];
  let inString = false;
  let escaped = false;

  for (const ch of trimmed) {
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && inString) { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
    else if (ch === '}' || ch === ']') stack.pop();
  }

  // Close open string (handle trailing backslash edge case — G4 fix)
  let repaired = trimmed;
  if (inString) {
    if (escaped) repaired = repaired.slice(0, -1); // remove trailing '\'
    repaired += '"';
  }
  // Close open structures in reverse order
  while (stack.length > 0) repaired += stack.pop();

  try {
    const result = JSON.parse(repaired);
    return { ok: true, result, repaired: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// ── Ledger Path Resolution ──────────────────────────────────────────────────

/**
 * Resolve canonical ledger path.
 * - Explicit --ledger always wins
 * - Round 2+ without explicit: tries SID-scoped manifest, then stable session ledger
 * - Round 1 without explicit: derive from --out, or default to .audit/session-ledger.json
 * - --no-ledger: null
 */
export function resolveLedgerPath({ explicitLedger, outFile, round, noLedger, sessionId }) {
  if (noLedger) return null;
  if (explicitLedger) return path.resolve(explicitLedger);

  if (round >= 2) {
    // R2+: try SID-scoped manifest first, then stable session ledger fallback
    const sid = sessionId || process.env.AUDIT_SESSION_ID;
    if (sid) {
      const manifestPath = path.resolve(AUDIT_DIR, `${SESSION_MANIFEST_PREFIX}${sid}.json`);
      if (fs.existsSync(manifestPath)) {
        try {
          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
          if (manifest.ledgerPath) return path.resolve(manifest.ledgerPath);
        } catch { /* fall through */ }
      }
    }
    // Fallback: stable session ledger
    return path.resolve(AUDIT_DIR, SESSION_LEDGER_FILE);
  }

  // Derive from --out when available
  if (outFile) {
    const parsed = path.parse(outFile);
    const baseName = parsed.name.replace(/-result$/, '');
    const ledgerName = `${baseName}-ledger${parsed.ext}`;
    return path.resolve(parsed.dir, ledgerName);
  }

  // Default to .audit/ in repo root
  return path.resolve(AUDIT_DIR, SESSION_LEDGER_FILE);
}

// ── Adaptive Sizing ──────────────────────────────────────────────────────────

/**
 * Compute per-pass token limits and timeouts based on actual file content size.
 * Moved here from openai-audit.mjs to give robustness.mjs single ownership of budget math.
 *
 * Heuristics (calibrated from live GPT-5.4 runs):
 *   - ~4 chars per token (input estimation)
 *   - reasoning: high uses ~40-60% of output tokens for thinking
 *   - GPT-5.4 generates ~150-250 tokens/sec depending on reasoning effort
 *   - Each finding in the schema is ~200-400 output tokens
 *
 * @param {number} contextChars - Total chars being sent as user prompt
 * @param {string} reasoning - 'low' | 'medium' | 'high'
 * @param {number} [minTokens=0] - Floor for maxTokens (prevents reduce starvation)
 * @returns {{ maxTokens: number, timeoutMs: number }}
 */
// Per-reasoning-level constants (lookup tables avoid nested ternaries)
const REASONING_MULTIPLIER  = { high: 0.4,   medium: 0.25,  low: 0.1  };
const REASONING_BASE_TOKENS = { high: 10000,  medium: 6000,  low: 4000 };
const REASONING_TOKENS_PER_SEC = { high: 100, medium: 150,   low: 250  };
const REASONING_FLOOR_SEC   = { high: 150,   medium: 60,    low: 30   };

export function computePassLimits(contextChars, reasoning = 'high', minTokens = 0) {
  const MAX_OUTPUT_TOKENS_CAP = openaiConfig.maxOutputTokensCap;
  const TIMEOUT_MS_CAP = openaiConfig.timeoutMsCap;

  const level = reasoning in REASONING_MULTIPLIER ? reasoning : 'low';
  const estimatedInputTokens = Math.ceil(contextChars / 4);

  // Output tokens: base for findings + proportional to input size for reasoning
  // High reasoning needs a higher base because ~60% of tokens go to internal thinking
  const baseOutputTokens = REASONING_BASE_TOKENS[level];
  const reasoningOverhead = Math.ceil(estimatedInputTokens * REASONING_MULTIPLIER[level]);
  const maxTokens = Math.min(
    MAX_OUTPUT_TOKENS_CAP,
    Math.max(minTokens, baseOutputTokens + reasoningOverhead)
  );

  // Timeout: based on expected generation speed + reasoning overhead
  // GPT-5.4 with reasoning: high spends 90-150s thinking BEFORE output starts
  const tokensPerSec = REASONING_TOKENS_PER_SEC[level];
  const reasoningFloorSec = REASONING_FLOOR_SEC[level];
  const estimatedGenerationSec = maxTokens / tokensPerSec;
  const minTimeoutMs = (reasoningFloorSec + 60) * 1000; // floor + generous network buffer
  const timeoutMs = Math.min(
    TIMEOUT_MS_CAP,
    Math.max(minTimeoutMs, Math.ceil((estimatedGenerationSec + reasoningFloorSec) * 1000))
  );

  return { maxTokens, timeoutMs };
}
