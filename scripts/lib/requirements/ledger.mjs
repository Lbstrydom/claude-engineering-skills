/**
 * @fileoverview Requirements ledger — load / reconcile / write / derive-index.
 * Plan: docs/plans/requirements-layer.md — Plan-Phase A.
 *
 * `reconcile` is a PURE function (inputs → ledger object) so it is fully
 * unit-testable; the CLI wraps load→reconcile→write in a repo-scoped lock.
 * The ledger is the SINGLE persisted artefact — the index is derived
 * in-memory, never a separate file (audit R2-H3).
 *
 * @module scripts/lib/requirements/ledger
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '../file-io.mjs';
import { jaccardSimilarity } from '../ledger.mjs';
import { RequirementsLedgerSchema, withAssertion, isDegradedGapAssessment } from './schema.mjs';

export const LEDGER_PATH = '.requirements/ledger.json';
const ALIAS_SIM_THRESHOLD = 0.6;
const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 };
/** The gap classes that hold a rule at `needs-review`. */
const REVIEW_GAPS = ['contradictory', 'observed-but-unintended'];

const norm = (a) => String(a).toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.;,]+$/, '').trim();

/**
 * Load the ledger, or an empty one when absent/unreadable. Never throws — that is
 * the READ contract (`getRequirementsContext`, index, render: an unusable ledger
 * degrades the audit, never aborts it).
 *
 * `strict` is for callers that go on to WRITE the ledger: only an ABSENT file is
 * an empty prior. A file that exists but cannot be read, parsed or validated
 * throws, because reconciling against an empty prior would overwrite the
 * committed ledger with fresh candidates alone — the same reason `overrides.json`
 * fails closed in this CLI.
 */
export function loadLedger({ baseDir = process.cwd(), strict = false } = {}) {
  const empty = {
    generatedAt: new Date(0).toISOString(), commitSha: null, extractionSourceSha: null,
    coveredFiles: [], requirements: [], identityAliases: {},
  };
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(baseDir, LEDGER_PATH), 'utf-8'));
    const parsed = RequirementsLedgerSchema.safeParse(raw);
    if (!parsed.success && strict) throw new Error(`schema validation failed: ${parsed.error.issues[0]?.path.join('.') || '(root)'}: ${parsed.error.issues[0]?.message}`);
    return parsed.success ? parsed.data : empty;
  } catch (err) {
    if (strict && err?.code !== 'ENOENT') {
      throw new Error(`${LEDGER_PATH} exists but cannot be loaded (${err.message}) — fix or restore it; reconciling against an empty ledger would overwrite it`, { cause: err });
    }
    return empty;
  }
}

/** Atomic write — validates against the schema at the boundary first. */
export function writeLedger(ledger, { baseDir = process.cwd() } = {}) {
  const parsed = RequirementsLedgerSchema.safeParse(ledger);
  if (!parsed.success) {
    const e = new Error('writeLedger: ledger failed schema validation');
    e.issues = parsed.error.issues;
    throw e;
  }
  const dir = path.join(baseDir, '.requirements');
  fs.mkdirSync(dir, { recursive: true });
  atomicWriteFileSync(path.join(baseDir, LEDGER_PATH), JSON.stringify(parsed.data, null, 2) + '\n');
  return path.join(baseDir, LEDGER_PATH);
}

/** Derived in-memory index — the always-loaded tier. Pure projection. */
export function deriveIndex(ledger) {
  return (ledger.requirements || []).map((r) => ({
    id: r.id, assertion: r.assertion, kind: r.kind, status: r.status,
  }));
}

/**
 * Was this entry's CURRENT `needs-review` status caused by identity ambiguity
 * (a split/merge/reword collision detected during a prior `reconcile`), as
 * opposed to gap severity?
 *
 * **Why this has to be inferred rather than read.** `ambiguous` is a
 * transient input to `statusFor` — computed fresh from the candidate-matching
 * pass inside `reconcile`, fed straight into `statusFor`, and never persisted
 * on the entry. Only its EFFECT (the resulting `status`) survives. But
 * `statusFor`'s branches are exhaustive and mutually exclusive: `needs-review`
 * comes from EXACTLY `ambiguous` OR a `contradictory`/`observed-but-unintended`
 * gap — never both, never neither (an override-accept always wins to
 * `active` first). So if an entry is already `needs-review` and its gap is
 * NOT one of those two classes, ambiguity is the only remaining branch that
 * could have produced it, and that inference is sound and complete — not a
 * heuristic.
 *
 * **Why it matters.** A standalone pass that re-assesses only the GAP half of
 * an entry (`requirements.mjs reassess-gaps`) must not silently drop this: a
 * naive `ambiguous: false` recompute would demote every ambiguity-driven
 * `needs-review` entry the moment its (unrelated, degraded) gap got
 * reassessed — discarding a real split/merge-identity warning under the guise
 * of fixing a different pass. Found live 2026-08-12: 7 of 14 current
 * `needs-review` entries carried `gap:'none', <degraded-placeholder-rationale>`
 * — exactly this shape.
 *
 * @param {{status: string, gap: {gap?: string}|null}} req
 * @returns {boolean}
 */
export function inferAmbiguousFromStatus(req) {
  return req.status === 'needs-review'
    && !REVIEW_GAPS.includes(req.gap?.gap);
}

/**
 * Exported so a standalone gap-reassessment pass (`requirements.mjs
 * reassess-gaps`) can recompute a ledger entry's status through the SAME rule
 * `reconcile` uses, rather than re-deriving it — two copies of this precedence
 * chain is exactly the two-oracle defect AGENTS.md's single-oracle rule exists
 * to prevent.
 */
export function statusFor({ req, gap, override, ambiguous }) {
  if (override?.decision === 'accept') return 'active';
  if (ambiguous) return 'needs-review';            // split/merge/ambiguous identity (audit R2-M3)
  if (REVIEW_GAPS.includes(gap?.gap)) {
    return 'needs-review';                          // a suspected bug never becomes an enforced invariant (audit G1)
  }
  if ((req.seenInRuns || 1) < 2) return 'inferred-only';
  return 'active';
}

/** The prior a candidate reaches by exact id or alias, or null. The one oracle for both `reconcile` and the pairing. */
export function matchesByIdentity(cand, priorById, aliases) {
  if (priorById.has(cand.id)) return cand.id;
  const target = aliases[cand.id];
  return target && priorById.has(target) ? target : null;
}

const STATUS_PREFERENCE = { active: 0, 'needs-review': 1 };
const byPreference = (a, b) => (STATUS_PREFERENCE[a.status] ?? 2) - (STATUS_PREFERENCE[b.status] ?? 2) || a.id.localeCompare(b.id);

/**
 * Map every override key through the final aliases to its frozen id. Keys that land on one id merge when they
 * agree or set different fields; accept against reject, or two edited texts, throws naming the ids.
 */
function resolveOverrides(overrides, aliases, liveIds) {
  const out = {}; const keys = {};
  for (const [key, o] of Object.entries(overrides)) {
    const id = !liveIds.has(key) && aliases[key] ? aliases[key] : key;
    const prev = out[id];
    (keys[id] ||= []).push(key);
    if (!prev) { out[id] = o; continue; }
    if ((prev.decision && o.decision && prev.decision !== o.decision) || (prev.assertion && o.assertion && prev.assertion !== o.assertion)) {
      throw new Error(`conflicting overrides for ${id}: keys ${keys[id].join(', ')} disagree (accept vs reject, or different edited text) — keep one`);
    }
    out[id] = { decision: prev.decision ?? o.decision, assertion: prev.assertion ?? o.assertion };
  }
  return out;
}

/**
 * Reconcile a fresh extraction into the active ledger. PURE.
 *
 * Scoped partial merge (audit G1): prior requirements OUTSIDE the new
 * `coveredFiles` are retained untouched; only in-scope ones are replaced.
 * Identity is frozen (audit H1/R2-M1): a candidate matches a prior
 * requirement by exact id → alias → `rewords` (priors the pairing step called the same rule)
 * → unambiguous 1:1 word-overlap reword, reusing the prior's frozen id. Several priors
 * folded into one candidate keep the preferred one (an exact/alias match, then active,
 * then needs-review, then lowest id); the rest become aliases of it. `seenInRuns`/`confidence`
 * merge as high-water marks over every matched prior (audit G2), so duplicates never add up.
 * Overrides are looked up by frozen id, through the updated aliases. Status per `statusFor`.
 * A prior rule a person accepted or reworded in overrides.json stays even when this read did not produce it: an
 * extraction may not undo a human decision. It is named in `report.kept`, so the person can check it still holds.
 *
 * @param {object} args
 * @param {string[]} [args.judgedFiles] files whose refresh pairing got a real answer: no word-overlap reword there
 * @param {Record<string, string>} [args.fileHashes] content hash of each file this run covered (`freshness.mjs`). They are merged
 *   over the prior ones; a covered file with none (an old candidates file) loses its prior hash, so a stale hash can never
 *   vouch for rules read from other content.
 * @param {{warnings: string[], folds: object[], kept?: string[]}} [args.report] filled with ignored rewords, every fold and every rule kept only by its override
 * @returns {object} a `RequirementsLedger`
 */
export function reconcile({
  candidates = [], coveredFiles = [], gapAssessments = [], overrides = {}, rewords = [], judgedFiles = [], fileHashes = {},
  priorLedger = null, commitSha = null, extractionSourceSha = null, report = { warnings: [], folds: [], kept: [] },
}) {
  const prior = priorLedger || { requirements: [], coveredFiles: [], identityAliases: {} };
  const gapById = new Map(gapAssessments.map((g) => [g.requirementId, g]));
  const newCovered = new Set(coveredFiles);
  const inNewScope = (req) => (req.provenance || []).some((p) => newCovered.has(p.file));
  const priorInScope = prior.requirements.filter((r) => inNewScope(r));
  const priorById = new Map(priorInScope.map((r) => [r.id, r]));
  const aliases = { ...(prior.identityAliases || {}) };

  // (2) Match each candidate to a prior in-scope requirement.
  const matchedPriorIds = new Set();
  const exactMatched = [];     // { cand, priorId }
  let unmatched = [];          // candidates with no exact/alias match
  for (const cand of candidates) {
    const priorId = matchesByIdentity(cand, priorById, aliases);
    if (priorId) { exactMatched.push({ cand, priorId }); matchedPriorIds.add(priorId); } else unmatched.push(cand);
  }
  const ambiguousIds = new Set();
  // Two candidates reaching one prior (one by id, one by alias) must not make two entries with its id:
  // the one whose own id it is wins, else the first; the other keeps its own id and goes to review.
  for (const priorId of new Set(exactMatched.map((m) => m.priorId))) {
    const rivals = exactMatched.filter((m) => m.priorId === priorId);
    if (rivals.length < 2) continue;
    const winner = rivals.find((m) => m.cand.id === priorId) ?? rivals[0];
    for (const m of rivals) {
      if (m === winner) continue;
      exactMatched.splice(exactMatched.indexOf(m), 1);
      if (m.cand.id !== priorId) delete aliases[m.cand.id];
      ambiguousIds.add(m.cand.id);
      report.warnings.push(`candidate ${m.cand.id} also resolved to ${priorId}, which ${winner.cand.id} keeps — kept under its own id, needs-review`);
    }
  }
  const exactOf = new Map(exactMatched.map((m) => [m.cand, m]));

  // (2b) Rewords: priors the pairing step called the same rule as a candidate.
  const aliasResolved = []; // { cand, priorId }
  const foldedPriors = new Map(); // cand -> the other priors folded into its frozen one
  const claimed = new Set();
  const foldedIds = new Set();
  const rewordOf = new Map();
  for (const w of rewords) if (!rewordOf.has(w.candidateId)) rewordOf.set(w.candidateId, w);
  for (const cand of candidates) {
    const w = rewordOf.get(cand.id);
    if (!w) continue;
    const primary = exactOf.get(cand);
    const usable = [];
    for (const p of w.priors) {
      const cur = priorById.get(p.id);
      if (p.id === primary?.priorId) continue;
      if (!cur || cur.assertion !== p.assertion) { report.warnings.push(`reword ${cand.id}: ${p.id} is gone or its text changed since pairing — ignored`); continue; }
      if (claimed.has(p.id)) { ambiguousIds.add(cand.id); report.warnings.push(`reword ${cand.id}: ${p.id} already taken by another candidate — needs-review`); continue; }
      if (matchedPriorIds.has(p.id)) { report.warnings.push(`reword ${cand.id}: ${p.id} is matched by id or alias — ignored`); continue; }
      usable.push(cur);
    }
    if (usable.length === 0) continue;
    const group = primary ? [priorById.get(primary.priorId), ...usable] : usable;
    const frozen = primary ? priorById.get(primary.priorId) : [...usable].sort(byPreference)[0];
    const others = group.filter((p) => p.id !== frozen.id);
    for (const p of usable) { claimed.add(p.id); matchedPriorIds.add(p.id); }
    for (const o of others) {
      aliases[o.id] = frozen.id; foldedIds.add(o.id);
      for (const k of Object.keys(aliases)) if (aliases[k] === o.id) aliases[k] = frozen.id;
    }
    if (!primary) {
      if (cand.id !== frozen.id) aliases[cand.id] = frozen.id;
      aliasResolved.push({ cand, priorId: frozen.id });
      unmatched = unmatched.filter((c) => c !== cand);
    }
    foldedPriors.set(cand, others);
    report.folds.push({
      candidateId: cand.id, frozenId: frozen.id, keptAssertion: frozen.assertion,
      folded: others.map((o) => ({ id: o.id, assertion: o.assertion })),
    });
  }

  // (3) Unambiguous 1:1 reword aliasing for the leftovers.
  const vanished = priorInScope.filter((r) => !matchedPriorIds.has(r.id));
  const judged = new Set(judgedFiles);
  const answered = (c) => { const own = (c.provenance || []).map((p) => p.file).filter((f) => newCovered.has(f)); return own.length > 0 && own.every((f) => judged.has(f)); };
  for (const cand of unmatched) {
    if (answered(cand)) continue;   // the model compared this file's rules: "different" stands, word overlap does not override it
    const sims = vanished
      .map((v) => ({ v, s: jaccardSimilarity(norm(cand.assertion), norm(v.assertion)) }))
      .filter((x) => x.s >= ALIAS_SIM_THRESHOLD && x.v.kind === cand.kind)
      .sort((a, b) => b.s - a.s);
    if (sims.length === 1) {
      const v = sims[0].v;
      // mutual-best check: is `cand` also v's best among unmatched candidates?
      const vBest = unmatched
        .map((c) => ({ c, s: jaccardSimilarity(norm(v.assertion), norm(c.assertion)) }))
        .filter((x) => x.s >= ALIAS_SIM_THRESHOLD).sort((a, b) => b.s - a.s);
      if (vBest.length === 1 && vBest[0].c === cand) {
        aliasResolved.push({ cand, priorId: v.id });
        matchedPriorIds.add(v.id);
        if (cand.id !== v.id) aliases[cand.id] = v.id;
        continue;
      }
    }
    if (sims.length >= 1) ambiguousIds.add(cand.id); // split/merge/ambiguous → needs-review
  }

  // Overrides by FROZEN id, through the final aliases; a conflict throws before anything is built.
  const ov = resolveOverrides(overrides, aliases, new Set(prior.requirements.map((r) => r.id).filter((id) => !foldedIds.has(id))));

  // (1) Prior requirements outside the new extraction scope — retained, with
  // the CURRENT overrides applied. Applying them only to fresh candidates left
  // a retained requirement's correction unreachable until its file happened to
  // be re-extracted: the committed REQ-persistence-7bc1224d correction never
  // reached ledger.json, and /audit-code kept auditing against the stale text.
  const heldByHand = (r) => !matchedPriorIds.has(r.id) && Boolean(ov[r.id]?.decision === 'accept' || ov[r.id]?.assertion);
  for (const r of priorInScope) {
    if (!heldByHand(r) || ov[r.id].decision === 'reject') continue;
    (report.kept ||= []).push(r.id);
    report.warnings.push(`${r.id} was accepted or reworded by hand and this read did not produce it — kept; check it still holds, or reject it in overrides.json`);
  }
  const retained = prior.requirements
    .filter((r) => !inNewScope(r) || heldByHand(r))
    .filter((r) => ov[r.id]?.decision !== 'reject')
    .map((r) => {
      const override = ov[r.id];
      if (!override) return r;
      const req = withAssertion(r, override.assertion || r.assertion);
      req.status = override.decision === 'accept' ? 'active' : r.status;
      return req;
    });

  // (4) Build the reconciled in-scope set.
  const matchOf = new Map([...exactMatched, ...aliasResolved].map((m) => [m.cand, m]));
  const reconciledInScope = [];
  for (const cand of candidates) {
    const match = matchOf.get(cand);
    const priorReq = match ? priorById.get(match.priorId) : null;
    const frozenId = priorReq ? priorReq.id : cand.id;       // frozen-at-birth identity
    const override = ov[frozenId];
    if (override?.decision === 'reject') continue;          // dropped from the ledger
    const group = [priorReq, ...(foldedPriors.get(cand) || [])].filter(Boolean);

    // High-water-mark merge of seenInRuns / confidence over every matched prior (audit G2).
    const seenInRuns = Math.max(cand.seenInRuns || 1, ...group.map((p) => p.seenInRuns || 0));
    const confidence = group.reduce((best, p) => (CONFIDENCE_RANK[p.confidence] > CONFIDENCE_RANK[best] ? p.confidence : best), cand.confidence);

    // A placeholder is not a verdict: record "not assessed" (null), except that it never clears a recorded review verdict.
    const fresh = gapById.get(cand.id);
    const gap = !isDegradedGapAssessment(fresh) ? fresh
      : group.map((p) => p.gap).find((g) => REVIEW_GAPS.includes(g?.gap)) ?? null;
    const req = {
      ...withAssertion(cand, override?.assertion || cand.assertion),
      id: frozenId,
      seenInRuns,
      confidence,
      gap: gap ? { ...gap, requirementId: frozenId } : null,
    };
    req.status = statusFor({ req, gap, override, ambiguous: ambiguousIds.has(cand.id) });
    reconciledInScope.push(req);
  }

  const requirements = [...retained, ...reconciledInScope]
    .sort((a, b) => a.id.localeCompare(b.id));

  // One hash per file is enough: a prior rule is kept only when NONE of its files is in this run (`inNewScope`), so a rule
  // naming A and B is replaced or dropped when either is read again, and no rule can be older than the hashes of its files.
  // The one exception is a rule held by hand: a person vouches for it, not the read.
  const hashes = Object.fromEntries(Object.entries(prior.fileHashes || {}).filter(([f]) => !newCovered.has(f)));
  for (const f of newCovered) if (fileHashes[f]) hashes[f] = fileHashes[f];

  return {
    generatedAt: new Date().toISOString(),
    commitSha,
    extractionSourceSha,
    coveredFiles: [...new Set([...(prior.coveredFiles || []), ...coveredFiles])].sort(),
    fileHashes: Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    requirements,
    identityAliases: aliases,
  };
}

/**
 * Write fresh gap assessments onto exactly the entries they were made for and
 * recompute their status through the same `statusFor` `reconcile` uses
 * (`ambiguous` is read from the entry's OLD gap, before it is overwritten).
 * Mutates ONLY the entries in `targets`: context peers sent to the classifier
 * are never touched.
 *
 * @param {object[]} targets - ledger entries to update, in place
 * @param {object[]} assessments - one per target, matched by `requirementId`
 * @param {Record<string, unknown>} overrides
 * @param {{conservativeAmbiguity?: boolean, assumeUnambiguous?: boolean}} [opts] - `ambiguous` is never persisted, so
 *   for an entry already `needs-review` because of a `contradictory` /
 *   `observed-but-unintended` gap, ambiguity cannot be ruled out from the ledger
 *   (both reasons look identical). With `conservativeAmbiguity` such an entry is
 *   treated as ambiguous, so clearing its gap does not promote it to `active`.
 *   `assumeUnambiguous` is the operator's confirmation that there is none: it
 *   wins, so a second run can promote an entry the conservative run held (a held
 *   entry's gap is clean by then, which `inferAmbiguousFromStatus` would read as
 *   ambiguity).
 */
export function applyGapAssessments(targets, assessments, overrides = {}, { conservativeAmbiguity = false, assumeUnambiguous = false } = {}) {
  const byId = new Map(assessments.map((a) => [a.requirementId, a]));
  for (const req of targets) {
    const a = byId.get(req.id);
    if (!a) throw new Error(`no assessment for ${req.id} — contract violation`);
    if (isDegradedGapAssessment(a)) continue;   // nothing was judged: leave the entry as it is
    const reviewGap = REVIEW_GAPS.includes(req.gap?.gap);
    const wasAmbiguous = !assumeUnambiguous && (inferAmbiguousFromStatus(req)
      || (conservativeAmbiguity && req.status === 'needs-review' && reviewGap));
    req.gap = { ...a, requirementId: req.id };
    req.status = statusFor({ req, gap: req.gap, override: overrides[req.id], ambiguous: wasAmbiguous });
  }
}

/**
 * Remove files that no longer exist from the ledger. PURE: the input is not changed.
 *
 * A rule whose provenance files are ALL gone is removed. A rule that also names live files loses the gone ones, and the
 * recorded hashes of those live files are removed too, so the next refresh reads them again (the rule was written from a
 * version of the gone file as well, so no hash vouches for it any more). The gone files leave `coveredFiles` and
 * `fileHashes`; an alias whose target was removed is dropped.
 *
 * @param {object} ledger a `RequirementsLedger`
 * @param {string[]} goneFiles
 * @returns {{ledger: object, removed: string[], trimmed: string[], readAgain: string[]}} ids removed, ids trimmed, files to read again
 */
export function dropGoneFiles(ledger, goneFiles) {
  const gone = new Set(goneFiles);
  const removed = []; const trimmed = []; const readAgain = new Set();
  const requirements = [];
  for (const r of ledger.requirements || []) {
    const files = (r.provenance || []).map((p) => p.file);
    if (!files.some((f) => gone.has(f))) { requirements.push(r); continue; }
    const live = (r.provenance || []).filter((p) => !gone.has(p.file));
    if (live.length === 0) { removed.push(r.id); continue; }
    trimmed.push(r.id);
    for (const p of live) readAgain.add(p.file);
    requirements.push({ ...r, provenance: live });
  }
  // A kept rule must not point at a removed one. A contradiction whose every other side is gone is no contradiction: its gap goes
  // and its status is worked out again without it (an accepted override keeps its status).
  const removedIds = new Set(removed);
  const repaired = [];
  const consistent = requirements.map((r) => {
    const cw = r.gap?.conflictsWith;
    if (!cw || !cw.some((id) => removedIds.has(id))) return r;
    repaired.push(r.id);
    const left = cw.filter((id) => !removedIds.has(id));
    if (left.length > 0) return { ...r, gap: { ...r.gap, conflictsWith: left } };
    return { ...r, gap: null, status: r.status === 'needs-review' ? statusFor({ req: r, gap: null, override: null, ambiguous: inferAmbiguousFromStatus(r) }) : r.status };
  });
  const unvouched = (f) => gone.has(f) || readAgain.has(f);
  const next = {
    ...ledger,
    coveredFiles: (ledger.coveredFiles || []).filter((f) => !gone.has(f)),
    requirements: consistent,
    identityAliases: Object.fromEntries(Object.entries(ledger.identityAliases || {}).filter(([, target]) => !removedIds.has(target))),
  };
  if (ledger.fileHashes) next.fileHashes = Object.fromEntries(Object.entries(ledger.fileHashes).filter(([f]) => !unvouched(f)));
  return { ledger: next, removed, trimmed, readAgain: [...readAgain].sort(), repaired };
}
