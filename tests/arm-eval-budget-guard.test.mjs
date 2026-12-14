/**
 * Arm-eval spend cap (docs/plans/drift-backlog-burndown.md Phase 5): validated, reserved before each call, reconciled after.
 * Fake producers/judge with stated token counts; no network, no store.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBudgetGuard, validateBudgetCap, BudgetStop, estimateInputTokens } from '../scripts/lib/arm-eval/budget-guard.mjs';
import { callModelFreeText } from '../scripts/lib/arm-eval/producers/model-call.mjs';
import { runArmEvalSession } from '../scripts/lib/arm-eval/run.mjs';
import { costForBudget, toEur } from '../scripts/lib/model-pricing.mjs';

const PRICED = 'gpt-5.5';
const eurFor = (i, o) => toEur(costForBudget({ input_tokens: i, output_tokens: o }, PRICED).totalUsd);

describe('validateBudgetCap', () => {
  const circular = {}; circular.self = circular;
  for (const bad of [0, -1, NaN, Infinity, '5', {}, [], 1n, circular]) {
    it(`refuses ${typeof bad === 'bigint' ? 'a BigInt' : (bad === circular ? 'a circular object' : (JSON.stringify(bad) ?? String(bad)))}`, () => assert.equal(validateBudgetCap(bad).ok, false));
  }
  it('accepts a finite positive number', () => assert.equal(validateBudgetCap(0.5).ok, true));
});

describe('createBudgetGuard', () => {
  it('reserves a conservative upper bound and stops BEFORE the call that would cross the cap', () => {
    const one = eurFor(1000, 1000);
    const g = createBudgetGuard({ capEur: one * 1.5 });
    assert.equal(g.reserve({ model: PRICED, inputTokens: 1000, maxTokens: 1000 }).ok, true);
    const r2 = g.reserve({ model: PRICED, inputTokens: 1000, maxTokens: 1000 });
    assert.deepEqual([r2.ok, r2.state], [false, 'budget-exhausted']);
  });
  it('once stopped it stays stopped, even for a call that would fit', () => {
    const g = createBudgetGuard({ capEur: eurFor(1000, 1000) * 0.5 });
    assert.equal(g.reserve({ model: PRICED, inputTokens: 1000, maxTokens: 1000 }).ok, false);
    assert.equal(g.reserve({ model: PRICED, inputTokens: 1, maxTokens: 1 }).ok, false);
  });
  it('reconciles down to the reported cost, freeing headroom', () => {
    const g = createBudgetGuard({ capEur: eurFor(1000, 1000) * 1.2 });
    const a = g.reserve({ model: PRICED, inputTokens: 1000, maxTokens: 1000 });
    g.reconcile(a.reservationId, { input_tokens: 10, output_tokens: 10 });
    assert.ok(g.spentEur() < eurFor(1000, 1000) * 0.1, `spent ${g.spentEur()}`);
    assert.equal(g.reserve({ model: PRICED, inputTokens: 1000, maxTokens: 1000 }).ok, true);
  });
  it('missing or unmeterable usage keeps the FULL reservation charged, never zero', () => {
    const g = createBudgetGuard({ capEur: 10 });
    const a = g.reserve({ model: PRICED, inputTokens: 1000, maxTokens: 1000 });
    g.reconcile(a.reservationId, null);
    assert.ok(Math.abs(g.spentEur() - eurFor(1000, 1000)) < 1e-9);
    const b = g.reserve({ model: PRICED, inputTokens: 1000, maxTokens: 1000 });
    g.reconcile(b.reservationId, { input_tokens: 1, output_tokens: 1, usageMissing: true });
    assert.ok(Math.abs(g.spentEur() - 2 * eurFor(1000, 1000)) < 1e-9);
  });
  it('two concurrent reservations cannot both pass the same headroom (reserve is synchronous)', async () => {
    const g = createBudgetGuard({ capEur: eurFor(1000, 1000) * 1.5 });
    const [a, b] = await Promise.all([Promise.resolve().then(() => g.reserve({ model: PRICED, inputTokens: 1000, maxTokens: 1000 })), Promise.resolve().then(() => g.reserve({ model: PRICED, inputTokens: 1000, maxTokens: 1000 }))]);
    assert.equal([a, b].filter((x) => x.ok).length, 1);
  });
  for (const [name, args, why] of [
    ['an unpriced model', { model: 'totally-unknown', inputTokens: 1, maxTokens: 1 }, /no price entry/],
    ['no max_tokens', { model: PRICED, inputTokens: 1 }, /max_tokens/],
    ['the cli backend', { model: PRICED, inputTokens: 1, maxTokens: 1, backend: 'cli' }, /cli backend/],
    ['an unknown input size', { model: PRICED, maxTokens: 1 }, /input size/],
  ]) {
    it(`${name} refuses as budget-unenforceable, never guesses`, () => {
      const r = createBudgetGuard({ capEur: 100 }).reserve(args);
      assert.deepEqual([r.ok, r.state], [false, 'budget-unenforceable']);
      assert.match(r.reason, why);
    });
  }
});

describe('callModelFreeText with a guard', () => {
  it('a refused reservation throws BudgetStop BEFORE any provider is reached', async () => {
    const g = createBudgetGuard({ capEur: 1e-9 });
    await assert.rejects(() => callModelFreeText({ model: PRICED, system: 's', userPrompt: 'u', budgetGuard: g }), (e) => e instanceof BudgetStop && e.state === 'budget-exhausted');
  });
});

describe('reserveBatch', () => {
  it('is all-or-nothing: a cap that fits one item holds nothing and stops the session', () => {
    const g = createBudgetGuard({ capEur: eurFor(1000, 1000) * 1.5 });
    const r = g.reserveBatch([{ model: PRICED, inputTokens: 1000, maxTokens: 1000 }, { model: PRICED, inputTokens: 1000, maxTokens: 1000 }]);
    assert.equal(r.ok, false); assert.equal(g.spentEur(), 0, 'the first item was released');
    assert.equal(g.reserve({ model: PRICED, inputTokens: 1, maxTokens: 1 }).ok, false, 'stays stopped');
  });
  it('brainstorm with a cap that fits one leg makes NO paid call', async () => {
    const { produceBrainstorm } = await import('../scripts/lib/arm-eval/producers/brainstorm.mjs');
    let called = 0;
    const g = createBudgetGuard({ capEur: eurFor(600, 8000) * 1.2 });
    await assert.rejects(() => produceBrainstorm({ topic: 't', arm: { id: 'X', models: [PRICED, PRICED] }, deps: { callModel: async () => { called += 1; return { text: 't' }; }, budgetGuard: g } }), (e) => e.budgetStop === 'budget-exhausted');
    assert.equal(called, 0);
  });
});

describe('callModelFreeText — what the reservation cannot bound', () => {
  it('brainstorm preflights both legs: a Gemini leg stops the arm before the sibling spends', async () => {
    const { produceBrainstorm } = await import('../scripts/lib/arm-eval/producers/brainstorm.mjs');
    let called = 0;
    await assert.rejects(() => produceBrainstorm({ topic: 't', arm: { id: 'X', models: [PRICED, 'gemini-3.1-pro-preview'] }, deps: { callModel: async () => { called += 1; return { text: 't' }; }, budgetGuard: createBudgetGuard({ capEur: 100 }) } }), (e) => e.budgetStop === 'budget-unenforceable');
    assert.equal(called, 0);
  });
  it('the judge reservation counts the system prompt the call actually sends', async () => {
    const { JUDGE_SYSTEM, JUDGE_MAX_TOKENS } = await import('../scripts/lib/arm-eval/judge.mjs');
    const { resolveModel } = await import('../scripts/lib/model-resolver.mjs');
    const judgeModel = resolveModel('latest-opus', { silent: true });
    const eur = (inTok) => toEur(costForBudget({ input_tokens: inTok, output_tokens: JUDGE_MAX_TOKENS }, judgeModel).totalUsd);
    const prompt = 'p'.repeat(200);
    const withSystem = eur(estimateInputTokens(JUDGE_SYSTEM, prompt, ''));
    const promptOnly = eur(estimateInputTokens(prompt, ''));
    assert.ok(withSystem > promptOnly, 'the system prompt must change the reservation for this test to discriminate');
    const cap = (withSystem + promptOnly) / 2;   // fits the prompt alone, NOT the prompt plus the system prompt
    const st = { armEvalSchemaReady: async () => ({ ready: true, cloud: true, missing: [] }), recordSession: async () => {}, recordRun: async () => {}, recordOutput: async () => {}, recordJudgment: async () => {}, recordCrossCheck: async () => {} };
    const r = await runArmEvalSession({ experimentType: 'plan-authoring', task: 't', repoId: 'r', seed: 1, budgetCapEur: cap, deps: {
      store: st, buildIntentContext: () => ({ present: true, pack: 'P', intentScorable: true }), runCrossChecks: async () => [],
      producePlan: async ({ arm }) => ({ output: 'x', outputHash: `h${arm.id}`, conformant: true, resolvedModel: arm.models[0], usage: { input_tokens: 1, output_tokens: 1 } }),
      judgeSession: async ({ deps: jd }) => jd.callJudge({ prompt, schema: undefined }),
    } });
    assert.equal(r.state, 'budget-exhausted');
  });
  it('refuses a Gemini model as budget-unenforceable (thinking tokens are billed beyond maxOutputTokens)', async () => {
    const g = createBudgetGuard({ capEur: 100 });
    await assert.rejects(() => callModelFreeText({ model: 'gemini-3.1-pro-preview', system: 's', userPrompt: 'u', budgetGuard: g }), (e) => e.budgetStop === 'budget-unenforceable' && /thinking/.test(e.reason));
    assert.equal(g.spentEur(), 0, 'nothing reserved');
  });
});

describe('runArmEvalSession — cap validation and enforcement', () => {
  const store = { armEvalSchemaReady: async () => ({ ready: true, cloud: true, missing: [] }), recordSession: async () => {}, recordRun: async () => {}, recordOutput: async () => {}, recordJudgment: async () => {}, recordCrossCheck: async () => {} };
  const base = { experimentType: 'plan-authoring', task: 'build a widget', repoId: 'r', seed: 1 };
  const deps = (over = {}) => ({
    store, buildIntentContext: () => ({ present: true, pack: 'P', intentScorable: true }), runCrossChecks: async () => [],
    producePlan: async ({ arm }) => ({ output: 'x'.repeat(300), outputHash: `h-${arm.id}`, conformant: true, resolvedModel: arm.models[0], usage: {} }),
    ...over,
  });
  it('refuses a non-finite or non-positive cap before any producer is built', async () => {
    let built = 0;
    for (const cap of [0, -5, NaN, Infinity]) {
      const r = await runArmEvalSession({ ...base, budgetCapEur: cap, deps: deps({ producePlan: async () => { built += 1; } }) });
      assert.equal(r.state, 'refused-invalid-budget', String(cap));
    }
    assert.equal(built, 0);
  });
  it('a producer stopped by the guard yields a structured stop, NOT a conformant:false model failure', async () => {
    const r = await runArmEvalSession({ ...base, budgetCapEur: 1, deps: deps({
      producePlan: async ({ deps: pd }) => { const x = pd.budgetGuard.reserve({ model: PRICED, inputTokens: 1e9, maxTokens: 1e6 }); if (!x.ok) throw new BudgetStop(x.state, x.reason); return {}; },
    }) });
    assert.equal(r.state, 'budget-exhausted');
    assert.ok(r.sessionId && typeof r.spentEur === 'number');
  });
  it('an arm with a Gemini model refuses the whole session before any session is recorded or producer runs', async () => {
    let built = 0; let recorded = 0;
    const r = await runArmEvalSession({ experimentType: 'brainstorm', task: 'a topic', repoId: 'r', seed: 1, budgetCapEur: 50, deps: { store: { ...store, recordSession: async () => { recorded += 1; } }, buildIntentContext: () => { built += 1; return { present: true, pack: 'P', intentScorable: true }; }, runCrossChecks: async () => [] } });   // no injected producer: the real ones would run
    assert.equal(r.state, 'refused-budget-unenforceable'); assert.equal(recorded, 0, 'no session recorded'); assert.equal(built, 0, 'nothing built');
    const off = await runArmEvalSession({ experimentType: 'brainstorm', task: 'a topic', repoId: 'r', seed: 1, budgetCapEur: 50, deps: { store: { ...store, armEvalSchemaReady: async () => ({ ready: false, cloud: false, missing: [] }) } } });
    assert.equal(off.state, 'skipped-cloud-off', 'cloud-off is reported before a model refusal');
  });
  it('the judge is metered through the same accumulator and stops the session', async () => {
    const r = await runArmEvalSession({ ...base, budgetCapEur: 1e-9, deps: deps({ judgeSession: async ({ deps: jd }) => jd.callJudge({ prompt: 'p'.repeat(30) }) }) });
    assert.equal(r.state, 'budget-exhausted');
  });
  it('a normal run under the cap completes and reports what it spent', async () => {
    const r = await runArmEvalSession({ ...base, budgetCapEur: 50, deps: deps({ judgeSession: async () => ({ conformant: false }) }) });
    assert.equal(r.state, 'ran');
    assert.equal(typeof r.spentEur, 'number');
  });
});

describe('estimateInputTokens', () => {
  it('is a byte-length upper bound plus framing: multi-byte text never under-counts one token per character', () => {
    for (const s of ['a'.repeat(400), '日本語のテキスト'.repeat(50), '{}[]();,.'.repeat(60), '🙂'.repeat(100)]) {
      assert.ok(estimateInputTokens(s) >= [...s].length + 512, s.slice(0, 8));
    }
  });
});

describe('brainstorm legs settle together', () => {
  it('a refused second leg does not return until the first leg has been reconciled', async () => {
    const { produceBrainstorm } = await import('../scripts/lib/arm-eval/producers/brainstorm.mjs');
    let firstDone = false;
    const callModel = async ({ model }) => {
      if (model === 'm2') throw new BudgetStop('budget-exhausted', 'x');
      await new Promise((r) => setTimeout(r, 30)); firstDone = true; return { text: 't', usage: null };
    };
    await assert.rejects(() => produceBrainstorm({ topic: 't', arm: { id: 'X', models: ['m1', 'm2'], synth: null }, deps: { callModel, budgetGuard: null } }), (e) => e.budgetStop === 'budget-exhausted');
    assert.equal(firstDone, true);
  });
});
