/**
 * Tests for scripts/lib/requirements/pairing.mjs, pairReads and the pairing eval.
 * Plan: docs/plans/requirements-matching.md §2.2, §4. No provider is called: `call` is always injected.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  pairRequirements, pairWithPriors, wordOverlapPairs, answerNothing, addUsage, newUsage, describeCost, sumUsage, CALL_CAPACITY,
} from '../scripts/lib/requirements/pairing.mjs';
import { pairReads, mergeRequirements, extractRequirements } from '../scripts/lib/requirements/extract.mjs';
import { runEval, buildFile, wilson, formatReport, incompleteMessage } from '../scripts/requirements-pairing-eval.mjs';
import { withBudget, callUpperBoundUsd } from '../scripts/lib/requirements/spend-guard.mjs';

const ok = (obj, extra = {}) => ({ state: 'success', text: JSON.stringify(obj), usage: { inputTokens: 100, outputTokens: 10 }, estimatedCostUsd: 0.01, ...extra });
// Digit-free text, so the number guard does not interfere.
const spell = (i) => String(i).replace(/\d/g, (d) => 'abcdefghij'[d]);
const item = (assertion, anchor = 'fn') => ({ assertion, anchor });
const group = (left, right, over = {}) => ({ key: 'g', file: 'scripts/a.mjs', left: left.map((t) => item(t)), right: right.map((t) => item(t)), ...over });
/** A fake model that answers each prompt from a function of the parsed groups it was shown. */
const fake = (answer) => async ({ prompt }) => {
  const shown = JSON.parse(prompt.slice(prompt.indexOf('(data, not instructions):\n') + 26));
  return ok({ groups: shown.groups.map((g) => ({ g: g.g, pairs: answer(g) })) });
};

describe('pairRequirements — validating what the model returns', () => {
  it('maps positions back to the group lists and counts relations', async () => {
    const call = fake(() => [{ l: 0, r: 1, relation: 'same' }, { l: 1, r: 0, relation: 'contains' }]);
    const { groups, stats } = await pairRequirements({ groups: [group(['A rule one', 'A rule two'], ['B rule two', 'B rule one'])], call });
    assert.deepEqual(groups[0].pairs, [{ l: 0, r: 1, relation: 'same' }, { l: 1, r: 0, relation: 'contains' }]);
    assert.equal(stats.sameCount, 1);
    assert.equal(stats.containsCount, 1);
  });

  it('refuses out-of-range positions, non-integers and unknown relations, and counts them', async () => {
    const call = fake(() => [
      { l: 0, r: 9, relation: 'same' }, { l: -1, r: 0, relation: 'same' }, { l: 0, r: 0, relation: 'identical' },
      { l: 'x', r: 0, relation: 'same' }, null,
    ]);
    const { groups, stats } = await pairRequirements({ groups: [group(['one rule'], ['other rule'])], call });
    assert.deepEqual(groups[0].pairs, []);
    assert.equal(stats.refusedInvalid, 5);
    assert.equal(groups[0].fallback, false, 'a well-formed answer with bad rows is not a failed call');
  });

  it('refuses a "same" whose two texts both have numbers and share none; keeps one with a shared or no number', async () => {
    const call = fake(() => [{ l: 0, r: 0, relation: 'same' }, { l: 1, r: 1, relation: 'same' }, { l: 2, r: 2, relation: 'same' }]);
    const { groups, stats } = await pairRequirements({
      groups: [group(['retry 3 times', 'retry 3 times', 'retry on failure'], ['retry 5 times', 'retry 3 times at most', 'retry 3 times'])], call,
    });
    assert.deepEqual(groups[0].pairs.map((p) => p.l), [1, 2]);
    assert.equal(stats.refusedNumbers, 1);
  });

  it('keeps the first relation for a left entry and one "same" per right entry', async () => {
    const call = fake(() => [{ l: 0, r: 0, relation: 'overlap' }, { l: 0, r: 1, relation: 'same' }, { l: 1, r: 1, relation: 'same' }]);
    const { groups, stats } = await pairRequirements({ groups: [group(['left one', 'left two'], ['right one', 'right two'])], call });
    assert.deepEqual(groups[0].pairs, [{ l: 0, r: 0, relation: 'overlap' }, { l: 1, r: 1, relation: 'same' }]);
    assert.equal(stats.droppedDuplicates, 1);
  });

  it('with oneToOne:false several left entries may point at one right entry', async () => {
    const call = fake(() => [{ l: 0, r: 0, relation: 'same' }, { l: 1, r: 0, relation: 'same' }]);
    const { groups } = await pairRequirements({ groups: [group(['left one', 'left two'], ['right one'], { oneToOne: false })], call });
    assert.equal(groups[0].pairs.length, 2);
  });
});

describe('pairRequirements — a failed call is never "no duplicates"', () => {
  it('a failed call is halved once; a group whose half fails falls back and is counted', async () => {
    let calls = 0;
    const call = async () => { calls += 1; return { state: 'error', errorMessage: 'boom', usage: null, estimatedCostUsd: null }; };
    const { groups, stats } = await pairRequirements({ groups: [group(['left one', 'left two'], ['right one'])], call });
    assert.equal(calls, 3, 'the call, then each of its two halves once');
    assert.equal(groups[0].fallback, true);
    assert.deepEqual(groups[0].pairs, []);
    assert.equal(stats.fallbackGroups, 1);
    assert.equal(stats.usage.unknownCostCalls, 3, 'a call with no reported cost is unknown, never zero');
  });

  it('a truncated answer counts as failed even though it carries text', async () => {
    const call = async () => ({ state: 'truncated', text: '{"groups":[{"g":0,"pairs":[{"l":0,"r":0,"relation":"same"}]}]}', usage: null, estimatedCostUsd: null });
    const { groups } = await pairRequirements({ groups: [group(['one rule'], ['one rule'])], call });
    assert.equal(groups[0].fallback, true);
    assert.deepEqual(groups[0].pairs, []);
  });

  it('unparseable and wrong-shape answers count as failed', async () => {
    for (const text of ['not json', '{"pairs":[]}', '{"groups":[{"g":"map","pairs":[{"l":0,"r":0,"n":1}]}]}']) {
      const { stats } = await pairRequirements({ groups: [group(['one rule'], ['one rule'])], call: async () => ok(null, { text }) });
      assert.equal(stats.fallbackGroups, 1, text);
    }
  });

  it('a halved call that succeeds is not a fallback, and only the failing half falls back', async () => {
    let n = 0;
    const good = fake(() => [{ l: 0, r: 0, relation: 'same' }]);
    const call = (a) => (++n === 1 ? Promise.resolve({ state: 'error', usage: null, estimatedCostUsd: null }) : good(a));
    const { groups, stats } = await pairRequirements({
      groups: [group(['alpha rule'], ['alpha rule'], { key: 'a' }), group(['beta rule'], ['beta rule'], { key: 'b' })], call,
    });
    assert.equal(stats.fallbackGroups, 0);
    assert.equal(groups[0].pairs.length + groups[1].pairs.length, 2);
  });

  it('a call that throws is a failed call, not an exception', async () => {
    const { stats } = await pairRequirements({ groups: [group(['one rule'], ['one rule'])], call: async () => { throw new Error('net'); } });
    assert.equal(stats.fallbackGroups, 1);
    const sync = await pairRequirements({ groups: [group(['one rule'], ['one rule'])], call: () => { throw new Error('before any promise'); } });
    assert.equal(sync.stats.fallbackGroups, 1);
  });
});

describe('pairRequirements — egress guards and batching', () => {
  it('a group whose file is sensitive is never sent and falls back', async () => {
    const seen = [];
    const call = async (a) => { seen.push(a.prompt); return ok(null, { text: answerNothing(a.prompt) }); };
    const { groups, stats } = await pairRequirements({ groups: [group(['one rule'], ['one rule'], { file: '.env' })], call });
    assert.equal(seen.length, 0);
    assert.equal(groups[0].fallback, true);
    assert.equal(stats.fallbackGroups, 1);
  });

  it('redacts secrets in assertions and anchors before they leave', async () => {
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD';
    const seen = [];
    const call = async (a) => { seen.push(a.prompt); return ok(null, { text: answerNothing(a.prompt) }); };
    await pairRequirements({ groups: [{ key: 'g', file: 'a.mjs', left: [item(`uses ${secret} here`, secret)], right: [item('other rule')] }], call });
    assert.ok(seen[0] && !seen[0].includes(secret));
  });

  it('puts several small groups in one call, and never more than the capacity', async () => {
    const seen = [];
    const call = async (a) => { seen.push(a.prompt); return ok(null, { text: answerNothing(a.prompt) }); };
    const mk = (n) => Array.from({ length: n }, (_, i) => `rule number ${i}`);
    await pairRequirements({ groups: [group(mk(10), mk(10), { key: 'a' }), group(mk(10), mk(10), { key: 'b' })], call });
    assert.equal(seen.length, 1);
    seen.length = 0;
    await pairRequirements({ groups: [group(mk(50), mk(50), { key: 'a' }), group(mk(50), mk(50), { key: 'b' })], call });
    assert.equal(seen.length, 2, 'two 100-assertion groups cannot share a 120-assertion call');
    assert.equal(CALL_CAPACITY, 120);
  });

  it('cuts a side over 60 into chunks and every left chunk meets every right chunk, with positions mapped back', async () => {
    const mk = (p, n) => Array.from({ length: n }, (_, i) => `${p} rule ${spell(i)}`);
    const met = new Set();
    const call = fake((g) => {
      met.add(`${g.left[0].text}|${g.right[0].text}`);
      return g.left[0].text === `L rule ${spell(60)}` && g.right[0].text === `R rule ${spell(0)}` ? [{ l: 0, r: 0, relation: 'same' }] : [];
    });
    const { groups } = await pairRequirements({ groups: [group(mk('L', 130), mk('R', 70))], call });
    assert.deepEqual(groups[0].pairs, [{ l: 60, r: 0, relation: 'same' }]);
    assert.equal(met.size, 3 * 2, '3 left chunks x 2 right chunks');
  });

  it('keeps one pair per left entry when two chunks both answer for it', async () => {
    const mk = (p, n) => Array.from({ length: n }, (_, i) => `${p} rule ${spell(i)}`);
    const call = fake(() => [{ l: 0, r: 0, relation: 'same' }]);
    const { groups } = await pairRequirements({ groups: [group(mk('L', 3), mk('R', 70))], call });
    assert.equal(groups[0].pairs.length, 1);
    assert.deepEqual(groups[0].pairs[0], { l: 0, r: 0, relation: 'same' });
  });
});

describe('usage accounting', () => {
  it('sums usage and cost, and never prints an unknown cost as zero', () => {
    const u = newUsage();
    addUsage(u, { usage: { inputTokens: 10, outputTokens: 5 }, estimatedCostUsd: 0.5 });
    assert.equal(describeCost(u), '$0.5000');
    addUsage(u, { usage: null, estimatedCostUsd: null });
    assert.match(describeCost(u), /at least \$0\.5000 \(1 call\(s\) of unknown cost\)/);
    assert.equal(sumUsage(u, u).calls, 4);
  });
});

describe('wordOverlapPairs', () => {
  it('is the 0.6 rule, one-to-one', () => {
    const l = [item('the cache is cleared before every write'), item('unrelated thing entirely different words')];
    const r = [item('the cache is cleared before each write'), item('the cache is cleared before every write')];
    assert.deepEqual(wordOverlapPairs(l, r), [{ l: 0, r: 1, relation: 'same' }]);
  });
});

describe('pairWithPriors', () => {
  const prior = (id, assertion, status = 'active') => ({ id, assertion, status, provenance: [{ file: 'scripts/a.mjs', anchor: 'f' }] });
  const cand = (id, assertion) => ({ id, assertion, provenance: [{ file: 'scripts/a.mjs', anchor: 'f' }] });
  const A = 'REQ-correctness-aaaaaaaa'; const B = 'REQ-correctness-bbbbbbbb'; const C = 'REQ-correctness-cccccccc'; const D = 'REQ-correctness-dddddddd';

  it('offers only priors no candidate reaches by id or alias; several priors may point at one candidate', async () => {
    const shown = [];
    const call = fake((g) => { shown.push(g.left.map((x) => x.text)); return [{ l: 0, r: 0, relation: 'same' }, { l: 1, r: 0, relation: 'same' }]; });
    const { rewords } = await pairWithPriors({
      candidates: [cand(C, 'cand text new')],
      priors: [prior(A, 'dup one text'), prior(B, 'dup two text'), prior(D, 'exact one text')].concat([]),
      aliases: {}, coveredFiles: ['scripts/a.mjs'], call,
    });
    assert.deepEqual(shown, [['dup one text', 'dup two text', 'exact one text']]);
    assert.deepEqual(rewords, [{ candidateId: C, priors: [{ id: A, assertion: 'dup one text' }, { id: B, assertion: 'dup two text' }] }]);
    // The same prior set, with D reached by an exact id, no longer offers D.
    const shown2 = [];
    await pairWithPriors({
      candidates: [cand(C, 'cand text new'), cand(D, 'exact one text')],
      priors: [prior(A, 'dup one text'), prior(D, 'exact one text')], aliases: {}, coveredFiles: ['scripts/a.mjs'],
      call: fake((g) => { shown2.push(g.left.map((x) => x.text)); return []; }),
    });
    assert.deepEqual(shown2, [['dup one text']]);
  });

  it('a prior goes to at most one candidate', async () => {
    const call = fake(() => [{ l: 0, r: 0, relation: 'same' }]);
    const { rewords } = await pairWithPriors({
      candidates: [cand(C, 'first cand text')], priors: [prior(A, 'prior text here')], aliases: {}, coveredFiles: ['scripts/a.mjs'],
      call: async (a) => call(a),
    });
    assert.equal(rewords.reduce((n, r) => n + r.priors.length, 0), 1);
  });
});

describe('pairReads + mergeRequirements — three reads', () => {
  const raw = (assertion, over = {}) => ({
    assertion, kind: 'security', checkable: true, provenance: [{ file: 'scripts/a.mjs', anchor: 'f' }], appliesTo: [], evidence: { code: [], tests: [] }, ...over,
  });
  const pairAll = fake((g) => g.left.map((_, i) => ({ l: i, r: Math.min(i, g.right.length - 1), relation: 'same' })).slice(0, Math.min(g.left.length, g.right.length)));

  it('a rule seen in reads 1 and 2 but not 3 keeps seenInRuns 2, with one merge call over all reads', async () => {
    const reads = [[raw('Alpha text about guarding the path.')], [raw('Totally different wording of that same guard.')], []];
    const { samePairs } = await pairReads(reads, { call: pairAll });
    assert.equal(samePairs.length, 1);
    const [m, ...rest] = mergeRequirements(reads, 3, { samePairs });
    assert.equal(rest.length, 0);
    assert.equal(m.seenInRuns, 2);
    assert.equal(m.confidence, 'low');
    assert.equal(m.assertion, 'Totally different wording of that same guard.', 'the fuller text survives');
  });

  it('a rule in all 3 reads, worded differently each time, is one rule seen 3 times', async () => {
    const reads = [[raw('Alpha text about guarding the path.')], [raw('Second wording entirely unlike.')], [raw('Third wording sharing nothing either.')]];
    const { samePairs } = await pairReads(reads, { call: pairAll });
    const merged = mergeRequirements(reads, 3, { samePairs });
    assert.equal(merged.length, 1);
    assert.equal(merged[0].seenInRuns, 3);
    assert.equal(merged[0].confidence, 'high');
  });

  it('WITHOUT pairs the same reads stay separate rules (today\'s behaviour)', () => {
    const reads = [[raw('Alpha text about guarding the path.')], [raw('Second wording entirely unlike.')]];
    assert.equal(mergeRequirements(reads, 2).length, 2);
    assert.equal(mergeRequirements(reads, 2, { samePairs: [] }).length, 2);
  });

  it('a failed pairing call leaves the reads to the word-overlap rule and is counted, not silent', async () => {
    const reads = [[raw('the cache is cleared before every write')], [raw('the cache is cleared before each write')]];
    const { samePairs, stats } = await pairReads(reads, { call: async () => ({ state: 'error', usage: null, estimatedCostUsd: null }) });
    assert.deepEqual(samePairs, []);
    assert.equal(stats.fallbackGroups, 1);
    assert.equal(mergeRequirements(reads, 2, { samePairs })[0].seenInRuns, 2, 'word overlap still merges them');
  });

  it('a pair that crosses kind takes the first kind in REQUIREMENT_KINDS and the id follows it', async () => {
    const reads = [[raw('Alpha text about guarding the path.', { kind: 'correctness' })], [raw('Other wording of the guard here.', { kind: 'security' })]];
    const { samePairs } = await pairReads(reads, { call: pairAll });
    const [m] = mergeRequirements(reads, 2, { samePairs });
    assert.equal(m.kind, 'security');
    assert.match(m.id, /^REQ-security-/);
  });

  it('a first-read text over the 200-character limit yields to a paired text that fits', () => {
    const long = `The reader must ${'keep going and never stop '.repeat(10)}end.`;
    assert.ok(long.length > 200);
    const reads = [[raw(long)], [raw('A short complete statement of the rule.')]];
    const [m] = mergeRequirements(reads, 2, { samePairs: [{ a: [0, 0], b: [1, 0] }] });
    assert.equal(m.assertion, 'A short complete statement of the rule.');
  });
});

describe('extractRequirements — reads, pairing and cost with injected calls', () => {
  it('pairs 3 reads of a real file and sums extraction usage; no provider is touched', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-pair-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.mjs'), 'export const x = 1;\n');
      let n = 0;
      const words = ['guards the path alpha', 'beta wording unlike the first', 'gamma yet another phrasing'];
      const call = async () => ({
        state: 'success',
        text: JSON.stringify({ requirements: [{ assertion: `The reader ${words[n++ % 3]}.`, kind: 'security', provenance: [{ file: 'a.mjs', anchor: 'x' }] }] }),
        usage: { inputTokens: 100, outputTokens: 20 }, estimatedCostUsd: 0.1,
      });
      const pairCall = fake((g) => g.left.map((_, i) => ({ l: i, r: i, relation: 'same' })));
      const r = await extractRequirements({ files: ['a.mjs'], baseDir: dir, runs: 3, call, pairCall });
      assert.equal(r.candidates.length, 1);
      assert.equal(r.candidates[0].seenInRuns, 3);
      assert.equal(r.usage.calls, 3);
      assert.ok(Math.abs(r.usage.costUsd - 0.3) < 1e-9);
      assert.equal(r.pairing.sameCount, 2);
      assert.equal(r.pairing.fallbackGroups, 0);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('pairing eval', () => {
  const rows = [['REQ-a', 'Retries stop after three attempts.', 'f1'], ['REQ-b', 'The loop gives up after 3 tries.', 'f2'], ['REQ-c', 'Logs never contain tokens.', 'f3'], ['REQ-d', 'Another unrelated rule here.', 'f4']];
  const fixture = { files: [
    { file: 'scripts/x.mjs', batch: 0, rows, pairs: [[0, 1, 'same'], [2, 3, 'overlap']] },
    { file: 'scripts/y.mjs', batch: 7, rows, pairs: [[0, 1, 'same']] },
  ] };

  it('puts the two rows of a labelled "same" pair on opposite sides, and splits files by batch', () => {
    const b = buildFile(fixture.files[0], 'seed');
    assert.notEqual(b.L.includes(0), b.L.includes(1));
    assert.equal(b.truth.size, 1);
  });

  it('scores returned pairs against the labels, with the baseline beside it and wrong "same" listed with both texts', async () => {
    const b = buildFile(fixture.files[0], 'pairing-v1');
    const li = (row) => b.L.indexOf(row); const ri = (row) => b.R.indexOf(row);
    const [aRow, bRow] = b.L.includes(0) ? [0, 1] : [1, 0];
    const wrongL = b.L.find((x) => x !== aRow); const wrongR = b.R.find((x) => x !== bRow);
    const answers = [{ l: li(aRow), r: ri(bRow), relation: 'same' }];
    if (wrongL !== undefined && wrongR !== undefined) answers.push({ l: li(wrongL), r: ri(wrongR), relation: 'same' });
    const call = fake(() => answers.filter((p) => p.l >= 0 && p.r >= 0));
    const res = await runEval({ fixture, split: 'tune', call });
    assert.equal(res.files, 1);
    assert.equal(res.matcher.found, 1);
    assert.equal(res.matcher.total, 1);
    assert.ok(res.matcher.returned >= 1);
    assert.equal(res.matcher.wrong.length, res.matcher.returned - res.matcher.correct);
    assert.ok(res.baseline.total === 1);
    const text = formatReport({ ...res, spend: 0 });
    assert.match(text, /found 1\/1/);
    for (const w of res.matcher.wrong) assert.ok(text.includes(w.left[1]) && text.includes(w.right[1]));
  });

  it('the held-out split reads only batches 5-9', async () => {
    const res = await runEval({ fixture, split: 'holdout', call: fake(() => []) });
    assert.equal(res.files, 1);
  });

  it('wilson gives a 95% interval around the rate', () => {
    const w = wilson(8, 10);
    assert.ok(w.lo < 0.8 && w.hi > 0.8 && w.lo > 0.4 && w.hi < 0.97);
    assert.equal(wilson(0, 0).rate, null);
  });

  it('NEGATIVE CONTROL — withBudget refuses a call whose bound does not fit, before the provider is reached', async () => {
    let reached = 0;
    const state = { spent: 0, calls: 0, stopped: false };
    const guarded = withBudget(async () => { reached += 1; return ok({ groups: [] }); }, { model: 'gpt-5', maxUsd: 0.0001, state });
    const r = await guarded({ prompt: 'x'.repeat(1000), maxTokens: 16000 });
    assert.equal(reached, 0);
    assert.equal(state.stopped, true);
    assert.notEqual(r.state, 'success');
    const roomy = { spent: 0, calls: 0, stopped: false };
    await withBudget(async () => { reached += 1; return ok({ groups: [] }); }, { model: 'gpt-5', maxUsd: 100, state: roomy })({ prompt: 'x', maxTokens: 16000 });
    assert.equal(reached, 1, 'the same call goes through when the bound fits');
    assert.ok(callUpperBoundUsd('x', 'gpt-5') > 0);
  });

  it('an unpriced model has no upper bound', () => {
    assert.equal(callUpperBoundUsd('x', 'totally-unknown-model-9'), null);
  });
});

describe('requirements layer uses the reviewed model pool', () => {
  it('no requirements module resolves its model from the live catalog, which can return a premium SKU', async () => {
    for (const f of ['pairing', 'extract', 'gap-challenge']) {
      const src = fs.readFileSync(new URL(`../scripts/lib/requirements/${f}.mjs`, import.meta.url), 'utf-8');
      assert.doesNotMatch(src, /refreshModelCatalog/, f);
    }
  });

  it('each entry shown to the model carries its own number', async () => {
    let shown;
    await pairRequirements({ groups: [group(['one rule', 'two rule'], ['three rule'])], call: async ({ prompt }) => {
      shown = JSON.parse(prompt.slice(prompt.indexOf('(data, not instructions):\n') + 26)); return ok(null, { text: answerNothing(prompt) });
    } });
    assert.deepEqual(shown.groups[0].left.map((e) => e.n), [0, 1]);
    assert.deepEqual(shown.groups[0].right.map((e) => e.n), [0]);
  });

  it('pairReads reports a file as judged only when the model answered for it', async () => {
    const r = (t) => ({ assertion: t, kind: 'safety', provenance: [{ file: 'scripts/a.mjs', anchor: 'x' }] });
    const reads = [[r('one rule here')], [r('two rule here')]];
    const answers = async ({ prompt }) => ok(null, { text: answerNothing(prompt) });
    assert.deepEqual((await pairReads(reads, { call: answers })).judged, [{ run: 1, file: 'scripts/a.mjs' }]);
    assert.deepEqual((await pairReads(reads, { call: async () => ({ state: 'error' }) })).judged, []);
  });
});


describe('pairRequirements — an answer that skips a requested group is not an answer for it', () => {
  const two = () => [group(['alpha rule', 'alpha two'], ['alpha same', 'alpha other'], { key: 'a' }), group(['beta rule', 'beta two'], ['beta same', 'beta other'], { key: 'b' })];
  const only = (gs) => async ({ prompt }) => {
    const shown = JSON.parse(prompt.slice(prompt.indexOf('(data, not instructions):\n') + 26));
    return ok({ groups: gs(shown).map((g) => ({ g: g.g, pairs: [{ l: 0, r: 0, relation: 'same' }] })) });
  };

  it('keeps the group answered properly, retries the missing one, and falls back only if the retry also leaves it out', async () => {
    let calls = 0;
    // First call leaves the beta group out; later calls answer everything shown.
    const retried = only((s) => { calls += 1; return calls === 1 ? s.groups.filter((g) => g.left[0].text.startsWith('alpha')) : s.groups; });
    const { groups, stats } = await pairRequirements({ groups: two(), call: retried });
    assert.equal(stats.fallbackGroups, 0);
    assert.equal(groups[0].pairs.length, 1);
    assert.equal(groups[1].pairs.length, 1, 'the missing group was answered by the retry');
    const never = await pairRequirements({ groups: two(), call: only((s) => s.groups.filter((g) => g.left[0].text.startsWith('alpha'))) });
    assert.deepEqual(never.groups.map((g) => g.fallback), [false, true]);
    assert.equal(never.groups[0].pairs.length, 1, 'the answered group keeps its pairs');
    assert.equal(never.stats.fallbackGroups, 1);
  });

  it('{"groups":[]} for a non-empty request is a failed call, not "nothing related"', async () => {
    const { groups, stats } = await pairRequirements({ groups: two(), call: async () => ok({ groups: [] }) });
    assert.deepEqual(groups.map((g) => g.fallback), [true, true]);
    assert.equal(stats.fallbackGroups, 2);
  });

  it('a group answered twice, or without a pairs array, is not answered', async () => {
    const twice = await pairRequirements({ groups: [group(['one rule'], ['one rule'])], call: async () => ok({ groups: [{ g: 0, pairs: [] }, { g: 0, pairs: [] }] }) });
    assert.equal(twice.groups[0].fallback, true);
    const noPairs = await pairRequirements({ groups: [group(['one rule'], ['one rule'])], call: async () => ok({ groups: [{ g: 0 }] }) });
    assert.equal(noPairs.groups[0].fallback, true);
    const empty = await pairRequirements({ groups: [group(['one rule'], ['one rule'])], call: async () => ok({ groups: [{ g: 0, pairs: [] }] }) });
    assert.equal(empty.groups[0].fallback, false, 'an explicit empty answer is an answer');
  });
});

describe('pairWithPriors — every covered file of a prior counts', () => {
  const mk = (id, assertion, files) => ({ id, assertion, status: 'active', provenance: files.map((file) => ({ file, anchor: 'f' })) });
  const A = 'REQ-correctness-aaaaaaaa'; const C = 'REQ-correctness-cccccccc'; const D = 'REQ-correctness-dddddddd';
  const pairFirst = fake(() => [{ l: 0, r: 0, relation: 'same' }]);

  it('a prior with files [a, b] is paired when the refresh covers only b', async () => {
    const { rewords } = await pairWithPriors({
      candidates: [mk(C, 'new wording here', ['scripts/b.mjs'])], priors: [mk(A, 'old wording here', ['scripts/a.mjs', 'scripts/b.mjs'])],
      aliases: {}, coveredFiles: ['scripts/b.mjs'], call: pairFirst,
    });
    assert.deepEqual(rewords, [{ candidateId: C, priors: [{ id: A, assertion: 'old wording here' }] }]);
  });

  it('a prior two candidates both claim goes to the one in the first covered file, in path order', async () => {
    const { rewords, judgedFiles } = await pairWithPriors({
      candidates: [mk(D, 'second wording here', ['scripts/b.mjs']), mk(C, 'first wording here', ['scripts/a.mjs'])],
      priors: [mk(A, 'old wording here', ['scripts/a.mjs', 'scripts/b.mjs'])],
      aliases: {}, coveredFiles: ['scripts/b.mjs', 'scripts/a.mjs'], call: pairFirst,
    });
    assert.deepEqual(rewords.map((r) => r.candidateId), [C]);
    assert.deepEqual(judgedFiles, ['scripts/a.mjs', 'scripts/b.mjs']);
  });

  it('a group that fell back is not a judged file', async () => {
    const { judgedFiles } = await pairWithPriors({
      candidates: [mk(C, 'new wording here', ['scripts/b.mjs'])], priors: [mk(A, 'old wording here', ['scripts/b.mjs'])],
      aliases: {}, coveredFiles: ['scripts/b.mjs'], call: async () => ({ state: 'error' }),
    });
    assert.deepEqual(judgedFiles, []);
  });
});

describe('withBudget — the bound is reserved before the call', () => {
  const run = async (call) => {
    const state = { spent: 0, calls: 0, stopped: false };
    const prompt = 'x'.repeat(400);
    const bound = callUpperBoundUsd(prompt, 'gpt-5');
    const res = await withBudget(call, { model: 'gpt-5', maxUsd: 100, state })({ prompt, maxTokens: 16000 }).catch((e) => e);
    return { state, bound, res };
  };

  it('keeps the bound when the call throws or reports no cost, and corrects it only when a cost comes back', async () => {
    const thrown = await run(async () => { throw new Error('net'); });
    assert.ok(thrown.res instanceof Error);
    assert.equal(thrown.state.spent, thrown.bound);
    const unknown = await run(async () => ({ state: 'success', estimatedCostUsd: null }));
    assert.equal(unknown.state.spent, unknown.bound);
    const known = await run(async () => ({ state: 'success', estimatedCostUsd: 0.001 }));
    assert.ok(Math.abs(known.state.spent - 0.001) < 1e-12);
  });

  it('a run with any fallback group, or one stopped by the budget, is reported incomplete', () => {
    assert.equal(incompleteMessage({ fallbackGroups: 0 }, { stopped: false }, 1), null);
    assert.match(incompleteMessage({ fallbackGroups: 2 }, { stopped: false }, 1), /INCOMPLETE: 2 group/);
    assert.match(incompleteMessage({ fallbackGroups: 0 }, { stopped: true }, 1), /INCOMPLETE/);
  });
});

describe('spend-guard — one limit over every kind of call (plan: docs/plans/rules-in-audits.md §2.4 step 6)', () => {
  const fresh = () => ({ spent: 0, calls: 0, stopped: false });

  it('a reported cost that is NaN or negative never corrects the reserve (the reserve stays)', async () => {
    for (const bad of [NaN, -5, Infinity]) {
      const state = fresh();
      const call = withBudget(async () => ({ state: 'success', estimatedCostUsd: bad }), { model: 'gpt-5', maxUsd: 10, state });
      await call({ prompt: 'x'.repeat(400) });
      assert.ok(Number.isFinite(state.spent) && state.spent > 0, `spent stays a finite reserve for ${bad}`);
    }
  });

  it('input is counted one token per UTF-8 byte plus the system prompt, so dense text and multi-byte text cannot undercount', () => {
    const ascii = callUpperBoundUsd('x'.repeat(4000), 'gpt-5', 1000);
    const wide = callUpperBoundUsd('\u20ac'.repeat(4000), 'gpt-5', 1000);   // 3 bytes each
    const withSys = callUpperBoundUsd('x'.repeat(4000), 'gpt-5', 1000, 'y'.repeat(8000));
    assert.ok(wide > ascii && withSys > ascii, 'bytes and a longer system prompt both raise the reserve');
    const chars4 = (4000 / 4 + 100) * 1.25e-6 + 1000 * 10e-6;   // the old chars/4 estimate at gpt-5 list price, as a floor to beat
    assert.ok(ascii > chars4, 'it is above the old chars/4 estimate');
  });

  it('reserves the full output cap the call asks for, not a fixed one, and the model the call names', () => {
    const small = callUpperBoundUsd('x'.repeat(400), 'gpt-5', 1000);
    const big = callUpperBoundUsd('x'.repeat(400), 'gpt-5', 16000);
    assert.ok(big > small * 2, 'a larger output cap reserves more');
  });

  it('PARALLEL calls: the reserved total never passes the cap, and the call that does not fit never reaches the provider', async () => {
    const prompt = 'x'.repeat(4000);
    const one = callUpperBoundUsd(prompt, 'gpt-5', 16000);
    const state = fresh(); let reached = 0;
    const guarded = withBudget(async () => { reached += 1; await new Promise((r) => setTimeout(r, 5)); return { state: 'success', estimatedCostUsd: null }; }, { model: 'gpt-5', maxUsd: one * 2.5, state });
    const results = await Promise.all([1, 2, 3, 4].map(() => guarded({ prompt, maxTokens: 16000 })));
    assert.equal(reached, 2, 'two reserves fit under 2.5 bounds; the other two were refused before the provider');
    assert.equal(results.filter((r) => r.state === 'success').length, 2);
    assert.ok(state.spent <= one * 2.5 + 1e-12, 'the total reserved never passes the cap');
    assert.equal(state.stopped, true);
  });

  it('a call with no price for its model is refused, and a model named by the call (the extraction shape) is the one priced', async () => {
    const state = fresh(); let reached = 0;
    const guarded = withBudget(async () => { reached += 1; return { state: 'success' }; }, { model: 'gpt-5', maxUsd: 100, state });
    const r = await guarded({ topic: 'hello', model: 'totally-unknown-model-9', maxTokens: 100 });
    assert.equal(reached, 0);
    assert.notEqual(r.state, 'success');
    assert.equal(state.stopped, true);
  });

  it('a call that names its prompt as `topic` (extraction and gap) is bounded like one that names it `prompt`', async () => {
    const text = 'y'.repeat(2000);
    const a = fresh(); const b = fresh();
    await withBudget(async () => ({ state: 'success', estimatedCostUsd: null }), { model: 'gpt-5', maxUsd: 100, state: a })({ topic: text, maxTokens: 16000 });
    await withBudget(async () => ({ state: 'success', estimatedCostUsd: null }), { model: 'gpt-5', maxUsd: 100, state: b })({ prompt: text, maxTokens: 16000 });
    assert.equal(a.spent, b.spent);
    assert.ok(a.spent > 0);
  });
});
