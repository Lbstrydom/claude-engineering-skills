/**
 * Tests for scripts/lib/requirements/gap-challenge.mjs — the pure parts:
 * degraded-assessment detection and batching arithmetic. Per testing doctrine
 * (Tier 2 — LLM-orchestration seams): assert INVARIANTS, never mock the whole
 * provider (`classifyGaps` itself is exercised by a live run, not a fake
 * `callOpenAI`).
 *
 * **Why these two functions exist.** `classifyGaps` makes ONE unbatched LLM
 * call over every candidate handed to it, capped at 16K output tokens
 * (~50-70 tokens per assessment ⇒ realistically a few hundred candidates).
 * Measured against the 2026-08-12 whole-repo extract: 8 of 10 tranches (up to
 * 1,460 candidates each) exceeded that ceiling and silently degraded to
 * `gap:'none', rationale:'not assessed'` for every candidate in the batch —
 * 2,083 of 4,051 ledger entries (51%) carried that placeholder, and it is
 * indistinguishable from a genuine "sound invariant" verdict without reading
 * `rationale`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isDegradedGapAssessment, chunkForGapChallenge, GAP_BATCH_SIZE,
  GAP_PROMPT, selectGapReassessTargets, pickTargetAssessments, forcedGapReassessment, MAX_FORCED_REASSESS_IDS,
  classifyGaps, classifyGapsBatched,
} from '../scripts/lib/requirements/gap-challenge.mjs';

describe('isDegradedGapAssessment', () => {
  it('no assessment at all — never ran', () => {
    assert.equal(isDegradedGapAssessment(null), true);
    assert.equal(isDegradedGapAssessment(undefined), true);
  });

  it('the exact placeholder strings classifyGaps emits are all degraded', () => {
    assert.equal(isDegradedGapAssessment({ gap: 'none', rationale: 'not assessed' }), true);
    assert.equal(isDegradedGapAssessment({ gap: 'none', rationale: 'coerced — malformed assessment' }), true);
    // The dynamic `gap-challenge LLM ${state}` family — every possible
    // callOpenAI state (`empty`, `blocked`, `truncated`, `timeout`,
    // `http_error`, `malformed`), plus the two hardcoded WARN paths.
    for (const state of ['empty', 'blocked', 'truncated', 'timeout', 'http_error', 'malformed']) {
      assert.equal(isDegradedGapAssessment({ gap: 'none', rationale: `gap-challenge LLM ${state}` }), true, state);
    }
    assert.equal(isDegradedGapAssessment({ gap: 'none', rationale: 'gap-challenge errored' }), true);
    assert.equal(isDegradedGapAssessment({ gap: 'none', rationale: "gap-challenge response missing an 'assessments' array — degraded" }), true);
  });

  it('a GENUINE gap:"none" verdict is NOT degraded — this is the whole point', () => {
    // The two readings this function exists to keep apart: 'none' meaning
    // "sound invariant" (real, must survive) vs 'none' meaning "never
    // assessed" (degraded, must be re-run). Collapsing them either drowns
    // every clean requirement in false re-review, or silently does nothing.
    assert.equal(isDegradedGapAssessment({ gap: 'none', rationale: 'A well-formed, intentional invariant with no conflicting requirement.' }), false);
  });

  it('a genuine non-"none" verdict is never degraded, whatever its rationale text', () => {
    assert.equal(isDegradedGapAssessment({ gap: 'untested', rationale: 'No linked test evidence.' }), false);
    assert.equal(isDegradedGapAssessment({ gap: 'contradictory', rationale: 'Conflicts with REQ-x.' }), false);
  });

  it('a real rationale that merely CONTAINS the word "gap-challenge" mid-sentence is not a false positive', () => {
    // The detector matches on STARTS-WITH, not "contains" — an LLM rationale
    // that happens to reference the pass by name partway through must not be
    // swept into "degraded" by accident.
    assert.equal(isDegradedGapAssessment({ gap: 'none', rationale: 'This invariant predates the gap-challenge pass and remains sound.' }), false);
  });
});

describe('chunkForGapChallenge', () => {
  it('splits into groups no larger than the batch size', () => {
    const items = Array.from({ length: 425 }, (_, i) => ({ id: i }));
    const batches = chunkForGapChallenge(items, 180);
    assert.equal(batches.length, 3);
    assert.deepEqual(batches.map((b) => b.length), [180, 180, 65]);
  });

  it('is LOSSLESS and ORDER-PRESERVING — every item appears exactly once, in order', () => {
    const items = Array.from({ length: 425 }, (_, i) => ({ id: i }));
    const flat = chunkForGapChallenge(items, 180).flat();
    assert.deepEqual(flat.map((i) => i.id), items.map((i) => i.id));
  });

  it('an empty input produces zero batches, not one empty batch', () => {
    assert.deepEqual(chunkForGapChallenge([], 180), []);
  });

  it('input smaller than the batch size is exactly one batch', () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ id: i }));
    assert.deepEqual(chunkForGapChallenge(items, 180).length, 1);
  });

  it('GAP_BATCH_SIZE is comfortably under the documented ~228-320 output-token ceiling', () => {
    // 16,000 output tokens / ~70 tokens per assessment (the module's own
    // stated upper estimate) ≈ 228. The constant must sit BELOW that with
    // real margin, or a batch could reproduce the exact degradation this
    // module exists to fix.
    assert.ok(GAP_BATCH_SIZE < 228, `GAP_BATCH_SIZE (${GAP_BATCH_SIZE}) has no safety margin below the ~228-token ceiling`);
    assert.ok(GAP_BATCH_SIZE > 0);
  });
});

describe('GAP_PROMPT — a requirement that leaves something out is not a contradiction', () => {
  // Live case (debt a79c6f7a6ad0): REQ-safety-35fd325f was labelled
  // "contradictory" because it omits another requirement's trimming and
  // case-normalisation. Omission is not incompatibility.
  const contradictory = GAP_PROMPT.slice(GAP_PROMPT.indexOf('"contradictory"'));

  it('defines contradictory as obligations that cannot both hold', () => {
    assert.match(contradictory, /cannot both hold|incompatible/i);
  });

  it('says outright that omitting or not mentioning a behaviour is NOT a contradiction', () => {
    assert.match(contradictory, /omit|leav\w* out|not mention/i);
    assert.match(contradictory, /\bnot a contradiction\b|\bis NOT\b/i);
  });

  it('still keeps the other three classes and the strict-JSON contract', () => {
    for (const c of ['"none"', '"observed-but-unintended"', '"untested"']) assert.ok(GAP_PROMPT.includes(c), c);
    assert.ok(GAP_PROMPT.includes('STRICT JSON ONLY'));
  });
});

describe('selectGapReassessTargets — a forced re-check of NAMED requirements', () => {
  const req = (id, conflictsWith = [], gap = 'contradictory') => ({
    id, assertion: `a ${id}`, kind: 'safety', evidence: { tests: [] },
    gap: { requirementId: id, gap, conflictsWith, rationale: 'genuine verdict' },
  });
  const ledger = [req('A', ['B']), req('B', ['A']), req('C', [], 'none'), req('D', ['A'])];

  it('selects the named ids even though their gap is NOT degraded (the reason this exists)', () => {
    assert.equal(isDegradedGapAssessment(ledger[0].gap), false);
    const { targets } = selectGapReassessTargets(ledger, ['A']);
    assert.deepEqual(targets.map((r) => r.id), ['A']);
  });

  it('adds the recorded conflict peers as CONTEXT only, so a real contradiction stays detectable', () => {
    const { targets, context } = selectGapReassessTargets(ledger, ['A']);
    assert.deepEqual(targets.map((r) => r.id), ['A']);
    assert.deepEqual(context.map((r) => r.id), ['B', 'D']);   // B: A names it; D: names A
  });

  it('finds a ONE-SIDED conflict: B records conflictsWith A, A records nothing', () => {
    // A forced re-check updates only the target, so this state is normal.
    const asym = [req('A', [], 'none'), req('B', ['A'])];
    const { context } = selectGapReassessTargets(asym, ['A']);
    assert.deepEqual(context.map((r) => r.id), ['B']);
  });

  it('refuses a target whose peers cannot fit in ONE call, rather than splitting them', () => {
    const peers = Array.from({ length: GAP_BATCH_SIZE }, (_, i) => req(`P${i}`, ['A']));
    assert.throws(() => selectGapReassessTargets([req('A', peers.map((p) => p.id)), ...peers], ['A']), /one-call limit/);
  });

  it('a target plus peers exactly at the limit is accepted', () => {
    const peers = Array.from({ length: GAP_BATCH_SIZE - 1 }, (_, i) => req(`P${i}`, ['A']));
    const { targets, context } = selectGapReassessTargets([req('A', peers.map((p) => p.id)), ...peers], ['A']);
    assert.equal(targets.length + context.length, GAP_BATCH_SIZE);
  });

  it('--with adds a read-only peer with no recorded conflict, and an unknown --with id is refused', () => {
    const { context } = selectGapReassessTargets(ledger, ['C'], ['B']);
    assert.deepEqual(context.map((r) => r.id), ['B']);
    assert.throws(() => selectGapReassessTargets(ledger, ['C'], ['NOPE']), /--with names unknown/);
  });

  it('REFUSES a recorded peer id that is no longer in the ledger (a verdict without it would overwrite the record)', () => {
    assert.throws(() => selectGapReassessTargets([req('A', ['GONE'])], ['A']), /no longer in the ledger: GONE/);
  });

  it('a peer that is itself named is a target, never also context', () => {
    const { targets, context } = selectGapReassessTargets(ledger, ['A', 'B']);
    assert.deepEqual(targets.map((r) => r.id).sort(), ['A', 'B']);
    assert.deepEqual(context.map((r) => r.id), ['D']);   // B is a target, so never also context
  });

  it('reports unknown ids instead of silently dropping them', () => {
    const { targets, unknown } = selectGapReassessTargets(ledger, ['A', 'NOPE']);
    assert.deepEqual(unknown, ['NOPE']);
    assert.deepEqual(targets.map((r) => r.id), ['A']);
  });

  it('an entry with no gap record has no peers and is still a valid target', () => {
    const bare = [{ id: 'X', assertion: 'x', kind: 'safety', evidence: { tests: [] } }];
    const { targets, context } = selectGapReassessTargets(bare, ['X']);
    assert.equal(targets.length, 1);
    assert.deepEqual(context, []);
  });

  it('de-duplicates repeated ids and trims blanks', () => {
    const { targets } = selectGapReassessTargets(ledger, ['A', ' A ', '']);
    assert.deepEqual(targets.map((r) => r.id), ['A']);
  });

  it('refuses a request over MAX_FORCED_REASSESS_IDS: this is a surgical tool, not a re-run of the ledger', () => {
    const many = Array.from({ length: MAX_FORCED_REASSESS_IDS + 1 }, (_, i) => `R${i}`);
    assert.throws(() => selectGapReassessTargets(ledger, many), /at most/i);
  });

  it('refuses an empty id list rather than falling back to "everything"', () => {
    assert.throws(() => selectGapReassessTargets(ledger, []), /at least one/i);
  });
});

describe('pickTargetAssessments — context verdicts are never written back', () => {
  const a = (id, gap) => ({ requirementId: id, gap, conflictsWith: [], rationale: 'r' });
  it('returns the targets\' assessments in target order and drops the peers\'', () => {
    const out = pickTargetAssessments([a('B', 'untested'), a('A', 'none')], [{ id: 'A' }]);
    assert.deepEqual(out.map((x) => x.requirementId), ['A']);
  });
  it('refuses a PLACEHOLDER for a target, which would overwrite a genuine recorded verdict', () => {
    const placeholder = { requirementId: 'A', gap: 'none', conflictsWith: [], rationale: 'not assessed' };
    assert.throws(() => pickTargetAssessments([placeholder], [{ id: 'A' }]), /not genuinely assessed/);
  });
  it('throws when a target has no assessment instead of skipping it', () => {
    assert.throws(() => pickTargetAssessments([a('B', 'none')], [{ id: 'A' }]), /A/);
  });
});

describe('forcedGapReassessment — orchestration with an injected classifier', () => {
  const req = (id, conflictsWith = [], gap = 'contradictory') => ({
    id, assertion: id, kind: 'safety', evidence: { tests: [] },
    gap: { requirementId: id, gap, conflictsWith, rationale: 'genuine' },
  });
  const ok = (id, gap = 'none') => ({ requirementId: id, gap, conflictsWith: [], rationale: 'fresh verdict' });
  const ledger = [req('A', ['B']), req('B', ['A']), req('Z', [], 'none')];

  it('sends targets and peers in ONE call, never an unrelated requirement, and returns targets only', async () => {
    const calls = [];
    const r = await forcedGapReassessment(ledger, ['A'], async (c) => { calls.push(c.map((x) => x.id)); return c.map((x) => ok(x.id)); });
    assert.deepEqual(calls, [['A', 'B']]);
    assert.deepEqual(r.assessments.map((a) => a.requirementId), ['A']);
    assert.deepEqual(r.targets.map((t) => t.id), ['A']);
  });

  it('an unknown id throws BEFORE the classifier is called', async () => {
    let called = false;
    await assert.rejects(forcedGapReassessment(ledger, ['A', 'NOPE'], async () => { called = true; return []; }), /unknown requirement id/);
    assert.equal(called, false);
  });

  it('a placeholder for a target aborts the run (nothing to persist)', async () => {
    await assert.rejects(
      forcedGapReassessment(ledger, ['A'], async (c) => c.map((x) => ({ requirementId: x.id, gap: 'none', conflictsWith: [], rationale: 'not assessed' }))),
      /not genuinely assessed/);
  });

  it('does not mutate the ledger entries it reads', async () => {
    const snapshot = JSON.stringify(ledger);
    await forcedGapReassessment(ledger, ['A'], async (c) => c.map((x) => ok(x.id)));
    assert.equal(JSON.stringify(ledger), snapshot);
  });
});

describe('forcedGapReassessment — a stale recorded peer stops the run before the classifier', () => {
  it('does not call the classifier', async () => {
    let called = false;
    const stale = [{ id: 'A', assertion: 'a', kind: 'safety', evidence: { tests: [] }, gap: { requirementId: 'A', gap: 'contradictory', conflictsWith: ['GONE'], rationale: 'genuine' } }];
    await assert.rejects(forcedGapReassessment(stale, ['A'], async () => { called = true; return []; }), /no longer in the ledger/);
    assert.equal(called, false);
  });
});

// ── the provider call is injectable, so the refresh can put one spend limit over it (plan: rules-in-audits §2.4 step 6) ──
describe('classifyGaps / classifyGapsBatched — injectable call', () => {
  const cand = (n) => ({ id: `REQ-correctness-${String(n).padStart(8, '0')}`, assertion: `Rule number ${n} holds for all inputs.`, kind: 'correctness', evidence: { tests: [] } });
  const answerAll = (topic) => {
    const ids = [...topic.matchAll(/"id": "(REQ-[a-z]+-[0-9a-f]{8})"/g)].map((m) => m[1]);
    return { assessments: ids.map((id) => ({ requirementId: id, gap: 'none', conflictsWith: [], rationale: 'stub verdict' })) };
  };

  it('classifyGaps sends its request through the given call, with the model and the output cap', async () => {
    const seen = [];
    const call = async (a) => { seen.push(a); return { state: 'success', text: JSON.stringify(answerAll(a.topic)), estimatedCostUsd: 0 }; };
    const out = await classifyGaps([cand(1), cand(2)], { call });
    assert.deepEqual(out.map((o) => o.rationale), ['stub verdict', 'stub verdict']);
    assert.equal(seen.length, 1);
    assert.equal(typeof seen[0].model, 'string');
    assert.equal(seen[0].maxTokens, 16000);
    assert.match(seen[0].topic, /gap-analysing/);
  });

  it('classifyGapsBatched hands the same call to every batch', async () => {
    let n = 0;
    const call = async (a) => { n += 1; return { state: 'success', text: JSON.stringify(answerAll(a.topic)), estimatedCostUsd: 0 }; };
    const out = await classifyGapsBatched([cand(1), cand(2), cand(3)], { call, batchSize: 2 });
    assert.equal(n, 2);
    assert.equal(out.length, 3);
  });

  it('a refused call degrades to the placeholder (so the refresh, which sees the refusal, throws the batch away)', async () => {
    const out = await classifyGaps([cand(1)], { call: async () => ({ state: 'error', errorMessage: 'budget reached' }) });
    assert.equal(out[0].rationale, 'gap-challenge LLM error');
  });
});
