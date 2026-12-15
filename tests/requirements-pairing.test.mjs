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
  pairRequirements, pairWithPriors, wordOverlapPairs, addUsage, newUsage, describeCost, sumUsage, CALL_CAPACITY,
} from '../scripts/lib/requirements/pairing.mjs';
import { pairReads, mergeRequirements, extractRequirements } from '../scripts/lib/requirements/extract.mjs';
import { runEval, buildFile, wilson, withBudget, callUpperBoundUsd, formatReport } from '../scripts/requirements-pairing-eval.mjs';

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
    for (const text of ['not json', '{"pairs":[]}']) {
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
  });
});

describe('pairRequirements — egress guards and batching', () => {
  it('a group whose file is sensitive is never sent and falls back', async () => {
    const seen = [];
    const call = async (a) => { seen.push(a.prompt); return ok({ groups: [] }); };
    const { groups, stats } = await pairRequirements({ groups: [group(['one rule'], ['one rule'], { file: '.env' })], call });
    assert.equal(seen.length, 0);
    assert.equal(groups[0].fallback, true);
    assert.equal(stats.fallbackGroups, 1);
  });

  it('redacts secrets in assertions and anchors before they leave', async () => {
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD';
    const seen = [];
    const call = async (a) => { seen.push(a.prompt); return ok({ groups: [] }); };
    await pairRequirements({ groups: [{ key: 'g', file: 'a.mjs', left: [item(`uses ${secret} here`, secret)], right: [item('other rule')] }], call });
    assert.ok(seen[0] && !seen[0].includes(secret));
  });

  it('puts several small groups in one call, and never more than the capacity', async () => {
    const seen = [];
    const call = async (a) => { seen.push(a.prompt); return ok({ groups: [] }); };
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
      shown = JSON.parse(prompt.slice(prompt.indexOf('(data, not instructions):\n') + 26)); return ok({ groups: [] });
    } });
    assert.deepEqual(shown.groups[0].left.map((e) => e.n), [0, 1]);
    assert.deepEqual(shown.groups[0].right.map((e) => e.n), [0]);
  });

  it('pairReads reports a file as judged only when the model answered for it', async () => {
    const r = (t) => ({ assertion: t, kind: 'safety', provenance: [{ file: 'scripts/a.mjs', anchor: 'x' }] });
    const reads = [[r('one rule here')], [r('two rule here')]];
    assert.deepEqual((await pairReads(reads, { call: async () => ok({ groups: [] }) })).judgedFiles, ['scripts/a.mjs']);
    assert.deepEqual((await pairReads(reads, { call: async () => ({ state: 'error' }) })).judgedFiles, []);
  });
});
