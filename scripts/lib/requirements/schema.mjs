/**
 * @fileoverview Zod schemas for the requirements layer.
 * Plan: docs/plans/requirements-layer.md.
 *
 * Three distinct contracts (audit H2 — a *candidate* is by definition
 * observed-in-code, so the gap classes are not all candidate properties):
 *   RequirementCandidateSchema — what extraction emits (a hypothesis)
 *   GapAssessmentSchema        — what gap-challenge emits, keyed by candidate
 *   RequirementSchema          — the reconciled active requirement
 *   RequirementsLedgerSchema   — the persisted .requirements/ledger.json
 *   OverridesSchema            — the hand-curated .requirements/overrides.json
 *
 * @module scripts/lib/requirements/schema
 */
import { z } from 'zod';

export const REQUIREMENT_KINDS = ['security', 'safety', 'correctness', 'behavioural', 'persistence'];
export const GAP_CLASSES = ['none', 'observed-but-unintended', 'untested', 'contradictory'];
export const REQUIREMENT_STATUSES = ['active', 'needs-review', 'superseded', 'inferred-only'];

/**
 * The canonical requirement-id shape — `REQ-<kind>-<hash8>`. SINGLE source of
 * truth (audit M5/M6): every id-bearing field reuses this, so `requirementId`
 * and `conflictsWith` get the same constraint as the minting `id`. The kind
 * segment is bound to `REQUIREMENT_KINDS` — the regex cannot drift from the
 * enum (audit M6).
 */
export const RequirementIdSchema = z.string().regex(
  new RegExp(`^REQ-(?:${REQUIREMENT_KINDS.join('|')})-[0-9a-f]{8}$`),
);

/** WHERE a requirement is declared/evidenced — multi-valued (audit H3). */
const ProvenanceSchema = z.object({
  file: z.string().min(1).max(300),
  anchor: z.string().max(200),
});

/**
 * What `extract` emits — a DE-FACTO observation, a hypothesis, not yet a
 * confirmed requirement. `id` is content-seeded then frozen (see ledger).
 */
export const RequirementCandidateSchema = z.object({
  id: RequirementIdSchema,
  assertion: z.string().min(8).max(200),
  kind: z.enum(REQUIREMENT_KINDS),
  checkable: z.boolean(),
  checkableIfWhole: z.boolean().optional(),   // set only while the assertion is clipped
  provenance: z.array(ProvenanceSchema).min(1),
  appliesTo: z.array(z.string().max(300)),       // files/globs the invariant GOVERNS
  evidence: z.object({
    code: z.array(z.string().max(300)),
    tests: z.array(z.string().max(300)),
  }),
  seenInRuns: z.number().int().min(1),
  confidence: z.enum(['high', 'medium', 'low']),
});

/**
 * A raw extraction item — what the LLM emits BEFORE id-assignment + merge.
 * Validated per-item at the extraction boundary (audit M4/M12/H1) so a
 * malformed item is dropped, not allowed to poison the whole batch. Every
 * field `mergeRequirements` later reads is typed here — the structural
 * fields are NOT `passthrough`-ignored, because a string where an array is
 * expected would crash the merge (audit H1). Unknown extra keys are
 * stripped. Optional fields are tolerated absent; `mergeRequirements`
 * defaults them.
 */
export const RawExtractionItemSchema = z.object({
  // `min(8)` is aligned with RequirementCandidateSchema.assertion — a too-short
  // assertion must be DROPPED here as malformed, not pass the batch and then
  // abort the whole `CandidatesFileSchema.parse` write (Gemini new-finding).
  // `max(500)` stays lenient — `mergeRequirements` truncates to 200.
  assertion: z.string().min(8).max(500),
  kind: z.enum(REQUIREMENT_KINDS),
  checkable: z.boolean().optional(),
  provenance: z.array(z.object({
    file: z.string(),
    anchor: z.string().optional(),
  })).optional(),
  appliesTo: z.array(z.string()).optional(),
  evidence: z.object({
    code: z.array(z.string()).optional(),
    tests: z.array(z.string()).optional(),
  }).optional(),
});

/**
 * What `gap-challenge` emits — a separate assessment keyed by candidate id.
 * The refine encodes the state invariant (audit M7): a `contradictory` gap is
 * meaningless without the ids it contradicts, so it MUST name `conflictsWith`.
 * `classifyGaps` coerces a contradictory-but-empty LLM response to `none`, so
 * this refinement never rejects our own writer — it guards hand-edits + drift.
 */
export const GapAssessmentSchema = z.object({
  requirementId: RequirementIdSchema,
  gap: z.enum(GAP_CLASSES),
  conflictsWith: z.array(RequirementIdSchema),   // requirement ids (gap=contradictory)
  rationale: z.string().max(400),
}).refine(
  (g) => g.gap !== 'contradictory' || g.conflictsWith.length > 0,
  { message: "a 'contradictory' gap must name at least one id in conflictsWith", path: ['conflictsWith'] },
);

/** The failure rationales `classifyGaps` emits (the last form is an older one). Whole strings: a model sentence that opens the same way is a verdict. */
const PLACEHOLDER_FAILURE = /^gap-challenge (LLM [a-z_-]+|errored|malformed response|response missing an 'assessments' array — degraded)$/i;

/**
 * True when a persisted `gap` assessment is a DEGRADED placeholder, never a
 * genuine LLM judgement — i.e. it came from one of `classifyGaps`'s `benign()`
 * fallbacks, not from a parsed response.
 *
 * **Why this exists.** `classifyGaps` makes ONE unbatched LLM call over every
 * candidate handed to it, and the module's own comment already named the
 * ceiling: "~50-70 output tokens per assessment; 16k comfortably covers a few
 * hundred candidates... an over-large set degrades loudly to all-`none`."
 * Measured against the 2026-08-12 whole-repo extract: 8 of 10 tranches (up to
 * 1,460 candidates each) exceeded that ceiling, and `gap:'none'` — the SAME
 * value a genuinely sound, LLM-assessed invariant gets — is indistinguishable
 * from "never assessed" without reading `rationale`. Of 4,051 ledger entries,
 * 2,083 (51%) carried exactly this placeholder. `needs-review` in the ledger
 * (14 entries) was therefore drawn from the ~2,000 candidates small enough to
 * actually get assessed, not from the whole ledger — a believable false zero
 * hiding behind a real-looking status count.
 *
 * Matched on RATIONALE, not on `gap: 'none'` alone, because `'none'` is also
 * the correct, genuine verdict for a sound invariant — collapsing the two
 * would either flag every clean requirement for re-review (false positives
 * drowning the real signal) or, read the other way round, do nothing at all.
 * The degraded markers are exact strings `classifyGaps` itself emits — no
 * genuine LLM rationale can collide with them, since the prompt's own example
 * output never uses the literal phrase "gap-challenge" and the code coerces
 * every other malformed case to one of these same fixed strings.
 *
 * @param {{gap?: string, rationale?: string}|null|undefined} gap
 * @returns {boolean}
 */
export function isDegradedGapAssessment(gap) {
  if (!gap) return true; // no assessment at all — never ran
  if (gap.gap && gap.gap !== 'none') return false; // every placeholder is 'none', so a review verdict is never one
  const r = String(gap.rationale ?? '');
  return r === 'not assessed'
    || r === 'coerced — malformed assessment'
    || PLACEHOLDER_FAILURE.test(r);
}

/** The reconciled active requirement (candidate + gap + override applied). */
export const RequirementSchema = RequirementCandidateSchema.extend({
  status: z.enum(REQUIREMENT_STATUSES),
  gap: GapAssessmentSchema.nullable(),
});

/** Reject collections that carry a duplicate requirement id (audit M7). */
const uniqueIds = (key) => (arr) => new Set(arr.map(key)).size === arr.length;

/**
 * `{ "<repo-relative path>": "<sha256 of the file's bytes with LF endings>" }`: which version of each covered file the
 * rules were read from (`freshness.mjs`). Optional: a ledger written before it, or by an older tool, has none.
 */
export const FileHashesSchema = z.record(z.string().min(1), z.string().regex(/^[0-9a-f]{64}$/));

/** The persisted ledger — the SINGLE source of truth (the index is derived). */
export const RequirementsLedgerSchema = z.object({
  generatedAt: z.string().min(1),
  commitSha: z.string().nullable(),
  extractionSourceSha: z.string().nullable(),
  coveredFiles: z.array(z.string()),
  fileHashes: FileHashesSchema.optional(),
  requirements: z.array(RequirementSchema)
    .refine(uniqueIds((r) => r.id), { message: 'duplicate requirement id in ledger' }),
  // reworded-candidate-id → frozen-ledger-id (audit G3 — keyed by what
  // extraction produces, routing to the frozen id). Both sides are
  // requirement ids — enforce that (Gemini new-finding).
  identityAliases: z.record(RequirementIdSchema, RequirementIdSchema),
});

/**
 * `.requirements/overrides.json` — hand-curated, keyed by frozen requirement
 * id. `accept` → force active; `reject` → drop; `assertion` → an edited text.
 */
export const OverrideEntrySchema = z.object({
  decision: z.enum(['accept', 'reject']).optional(),
  assertion: z.string().min(8).max(200).optional(),
  note: z.string().max(400).optional(),
}).refine(
  // A note-only / empty entry expresses no delta — reject it as a no-op so a
  // mistyped override surfaces instead of silently doing nothing (audit L4).
  (o) => o.decision !== undefined || o.assertion !== undefined,
  { message: 'an override entry must set `decision` or `assertion` (a note alone is a no-op)' },
);
// Keyed by the FROZEN requirement id (audit M5) — a stale or mistyped key
// is rejected so it surfaces rather than silently overriding nothing.
export const OverridesSchema = z.record(RequirementIdSchema, OverrideEntrySchema);

/** Priors the pairing step called the same rule as one candidate (`reconcile` folds them into one id). */
export const RewordSchema = z.object({
  candidateId: RequirementIdSchema,
  priors: z.array(z.object({ id: RequirementIdSchema, assertion: z.string() })).min(1),
});

/** What the pairing steps counted; `usage.costUsd` is a lower bound while `unknownCostCalls` > 0. */
export const PairingStatsSchema = z.object({
  groups: z.number().int().min(0),
  fallbackGroups: z.number().int().min(0),
  sameCount: z.number().int().min(0),
  containsCount: z.number().int().min(0),
  overlapCount: z.number().int().min(0),
  refusedNumbers: z.number().int().min(0),
  refusedInvalid: z.number().int().min(0),
  droppedDuplicates: z.number().int().min(0),
  usage: z.object({
    calls: z.number().int().min(0), inputTokens: z.number().min(0), outputTokens: z.number().min(0),
    costUsd: z.number().min(0), unknownCostCalls: z.number().int().min(0),
  }),
});

/** Candidates file = extraction output before reconcile. `rewords`, `judgedFiles` and `pairing` are absent in an older file. */
export const CandidatesFileSchema = z.object({
  generatedAt: z.string().min(1),
  extractionSourceSha: z.string().nullable(),
  coveredFiles: z.array(z.string()),
  fileHashes: FileHashesSchema.optional(),   // absent in an older file
  candidates: z.array(RequirementCandidateSchema)
    .refine(uniqueIds((c) => c.id), { message: 'duplicate requirement id in candidates' }),
  rewords: z.array(RewordSchema).optional(),
  judgedFiles: z.array(z.string()).optional(),   // files whose refresh pairing got a real answer
  pairing: PairingStatsSchema.optional(),
});

/** Gaps file = gap-challenge output (one assessment per candidate id). */
export const GapsFileSchema = z.object({
  generatedAt: z.string().min(1),
  assessments: z.array(GapAssessmentSchema)
    .refine(uniqueIds((g) => g.requirementId), { message: 'duplicate requirementId in assessments' }),
});

/** The stored assertion's length limit (`RequirementSchema.assertion`). */
export const ASSERTION_MAX = 200;
const ASSERTION_MIN = 8;
const CLIP_MARK = '…';

/**
 * Fit an assertion into the ledger without presenting a fragment as the whole rule: cut at a word boundary and mark it.
 * A clipped assertion has lost a condition (a threshold, an exception), so a ledger row carrying the mark is not
 * checkable.
 * @param {string} text
 * @returns {{assertion: string, clipped: boolean}} a text within the limit is returned unchanged
 */
export function clipAssertion(text) {
  const whole = String(text);
  if (whole.length <= ASSERTION_MAX) return { assertion: whole, clipped: whole.endsWith(CLIP_MARK) };
  const head = whole.slice(0, ASSERTION_MAX - 1);
  const space = head.search(/\s\S*$/);
  // The last word boundary wherever it is; cut inside the next token only when stopping there would leave less than
  // the schema's minimum.
  const atWord = head.slice(0, Math.max(space, 0)).trimEnd();
  return { assertion: `${atWord.length >= ASSERTION_MIN ? atWord : head.trimEnd()}${CLIP_MARK}`, clipped: true };
}

/**
 * The one writer of `assertion` + `checkable`. A clipped row is not checkable; `checkableIfWhole` remembers that it
 * would be, so a later complete override restores it.
 * @param {{checkable?: boolean, checkableIfWhole?: boolean}} row
 * @param {string} text - the assertion to store
 */
export function withAssertion(row, text) {
  const { assertion, clipped } = clipAssertion(text);
  const wouldBe = Boolean(row.checkable || row.checkableIfWhole);
  const { checkableIfWhole: _previous, ...rest } = row;
  return { ...rest, assertion, checkable: !clipped && wouldBe, ...(clipped && wouldBe ? { checkableIfWhole: true } : {}) };
}
