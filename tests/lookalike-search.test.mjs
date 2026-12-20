/**
 * @fileoverview Look-alike search: scores, the selection rule and its limits, on symbols parsed from real source text.
 * Every positive has a control that would fail if the check were inert.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseSymbols } from '../scripts/lib/symbol-index/lookalike-corpus.mjs';
import { buildWeights, findLookalikes, scorePair, LOOKALIKE_DEFAULTS } from '../scripts/lib/symbol-index/lookalike-search.mjs';
import * as S from './fixtures/lookalike-sources.mjs';

async function corpusOf(files) {
  const out = [];
  for (const [p, text] of Object.entries(files)) out.push(...await parseSymbols(p, text));
  return out;
}
const named = (symbols, path) => symbols.find((s) => s.path === path);
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-9, `${x} != ${y}`);

describe('scorePair — the measured scores', () => {
  // Expected values were computed by the measuring prototype over exactly these five files.
  const FILES = { 'a.mjs': S.PARSE_ROWS, 'b.mjs': S.READ_TABLE, 'c.mjs': S.PARSE_ROWS_RENAMED, 'd.mjs': S.SUM_PRICES, 'e.mjs': S.FORMAT_DATE };

  it('equals the prototype on fixed pairs', async () => {
    const c = await corpusOf(FILES);
    const w = buildWeights(c);
    const s = (x, y) => scorePair(named(c, x), named(c, y), w);
    const ab = s('a.mjs', 'b.mjs');
    near(ab.shape, 0.8133333333333334); near(ab.words, 0.6590488678315866); near(ab.name, 0);
    const ad = s('a.mjs', 'd.mjs');
    near(ad.shape, 0.06542056074766354); near(ad.words, 0); near(ad.overlap, ad.shape);
    const ae = s('a.mjs', 'e.mjs');
    near(ae.shape, 0.10576923076923077); near(ae.words, 0);
    near(s('d.mjs', 'e.mjs').shape, 0.03);
  });

  it('an unrelated pair stays far below the cutoff (control: the related pair is above it)', async () => {
    const c = await corpusOf(FILES);
    const w = buildWeights(c);
    assert.ok(scorePair(named(c, 'a.mjs'), named(c, 'd.mjs'), w).overlap < LOOKALIKE_DEFAULTS.overlapCutoff);
    assert.ok(scorePair(named(c, 'a.mjs'), named(c, 'b.mjs'), w).overlap >= LOOKALIKE_DEFAULTS.overlapCutoff);
  });
});

describe('findLookalikes — copies are found, unrelated code is not', () => {
  const FILES = { 'a.mjs': S.PARSE_ROWS, 'b.mjs': S.READ_TABLE, 'c.mjs': S.PARSE_ROWS_RENAMED, 'd.mjs': S.SUM_PRICES, 'e.mjs': S.FORMAT_DATE };

  it('selects the renamed and the edited copy, in order, and none of the unrelated functions', async () => {
    const c = await corpusOf(FILES);
    const { pairs, omitted } = findLookalikes({ probes: [named(c, 'a.mjs')], corpus: c });
    assert.deepEqual(pairs.map((p) => p.b.path), ['c.mjs', 'b.mjs']);
    assert.equal(pairs[0].identical, true);
    assert.equal(pairs[0].overlap, 1);
    assert.ok(pairs[1].overlap < 1 && pairs[1].overlap >= 0.5);
    assert.deepEqual(omitted, { probes: 0, pairs: 0, strongMatches: 0 });
  });

  it('control: an unrelated probe selects nothing', async () => {
    const c = await corpusOf(FILES);
    assert.deepEqual(findLookalikes({ probes: [named(c, 'd.mjs')], corpus: c }).pairs, []);
  });

  it('never pairs a symbol with itself (the probe is in the corpus)', async () => {
    const c = await corpusOf(FILES);
    const { pairs } = findLookalikes({ probes: [named(c, 'a.mjs')], corpus: c });
    assert.ok(pairs.every((p) => p.b.path !== 'a.mjs'));
  });

  it('two functions of one file can pair', async () => {
    const c = await corpusOf({ 'x.mjs': `${S.PARSE_ROWS}\n${S.PARSE_ROWS_RENAMED.replace('parseRows', 'parseRowsAgain')}` });
    assert.equal(findLookalikes({ probes: [c[0]], corpus: c }).pairs.length, 1);
  });

  it('kinds must match: a class does not pair with a function of the same text shape', async () => {
    const asClass = S.PARSE_ROWS.replace('export function parseRows(text) {', 'export class ParseRows {\n  run(text) {').replace(/\}\n$/, '}\n}\n');
    const c = await corpusOf({ 'a.mjs': S.PARSE_ROWS, 'k.mjs': asClass });
    assert.ok(c.some((s) => s.kind === 'class'));
    assert.deepEqual(findLookalikes({ probes: [named(c, 'a.mjs')], corpus: c }).pairs, []);
  });
});

describe('findLookalikes — a wrapper is not a copy', () => {
  it('different names where one calls the other are not selected; the same pair without the call is', async () => {
    const withCall = await corpusOf({ 'a.mjs': S.PARSE_ROWS, 'w.mjs': S.PARSE_ROWS_TWICE(true) });
    assert.deepEqual(findLookalikes({ probes: [named(withCall, 'w.mjs')], corpus: withCall }).pairs, []);
    const without = await corpusOf({ 'a.mjs': S.PARSE_ROWS, 'w.mjs': S.PARSE_ROWS_TWICE(false) });
    assert.equal(findLookalikes({ probes: [named(without, 'w.mjs')], corpus: without }).pairs.length, 1);
  });
});

describe('identical copies', () => {
  const ONE_LINER = (name, body) => `export function ${name}(value) {\n  return ${body};\n}\n`;

  it('score 1 on every part even for a one-line body whose word set is empty', async () => {
    const c = await corpusOf({ 'a.mjs': ONE_LINER('same', 'value'), 'b.mjs': ONE_LINER('same', 'value') });
    const w = buildWeights(c);
    const s = scorePair(c[0], c[1], w);
    assert.deepEqual([s.shape, s.words, s.overlap, s.identical], [1, 1, 1, true]);
    // control: the word set really is empty, so only the identity rule explains the 1
    assert.equal(w.prepare(c[0]).words.length, 0);
  });

  it('a pair that differs only in a string, a number or a regex is not identical', async () => {
    const base = (lit) => `export function check(value) {\n  const seen = [];\n  for (const v of value) {\n    if (v.status === ${lit}) seen.push(v);\n  }\n  return seen;\n}\n`;
    const lits = ["'open'", "'closed'", '1', '2', '/ab+/', '/cd+/'];
    const c = await corpusOf(Object.fromEntries(lits.map((l, i) => [`f${i}.mjs`, base(l)])));
    const w = buildWeights(c);
    for (const [i, j] of [[0, 1], [2, 3], [4, 5]]) assert.equal(scorePair(c[i], c[j], w).identical, false, `${lits[i]} vs ${lits[j]}`);
    // control: equal literals are identical
    const same = await corpusOf({ 'p.mjs': base("'open'"), 'q.mjs': base("'open'") });
    assert.equal(scorePair(same[0], same[1], buildWeights(same)).identical, true);
  });

  it('local names are neutral but outside names are not', async () => {
    const f = (param, callee) => `export function run(${param}) {\n  const seen = [];\n  for (const v of ${param}) seen.push(${callee}(v));\n  return seen.length > 0 ? seen : null;\n}\n`;
    const c = await corpusOf({ 'a.mjs': f('items', 'transform'), 'b.mjs': f('rows', 'transform'), 'c.mjs': f('items', 'convert') });
    const w = buildWeights(c);
    assert.equal(scorePair(c[0], c[1], w).identical, true);
    assert.equal(scorePair(c[0], c[2], w).identical, false);
  });

  it('a small identical pair is not selected; with the floor lowered it is', async () => {
    const c = await corpusOf({ 'a.mjs': ONE_LINER('same', '1'), 'b.mjs': ONE_LINER('same', '1') });
    assert.deepEqual(findLookalikes({ probes: [c[0]], corpus: c }).pairs, []);
    assert.equal(findLookalikes({ probes: [c[0]], corpus: c, options: { minTokensIdentical: 0 } }).pairs.length, 1);
  });
});

describe('size: a similar pair needs 6 lines on each side', () => {
  const body = (extra) => `export function load(text) {\n  const rows = [];\n  for (const line of text.split('\\n')) {\n    rows.push(line.split(',').map((c) => c.trim()));\n${extra}  }\n  return rows;\n}\n`;
  const near = (x) => x.replace('rows.push(line', 'rows.push(line.trim() && line');

  it('5 lines is left out and 6 is kept', async () => {
    // 5 lines: the loop body on the `for` line. 6 lines: on its own line, without braces.
    const six = 'export function load(text) {\n  const rows = [];\n  for (const line of text.split(\'\\n\'))\n    rows.push(line.split(\',\').map((c) => c.trim()));\n  return rows;\n}\n';
    const five = 'export function load(text) {\n  const rows = [];\n  for (const line of text.split(\'\\n\')) rows.push(line.split(\',\').map((c) => c.trim()));\n  return rows;\n}\n';
    const sevenB = near(body('')).replace('function load', 'function loadAll');
    for (const [probe, lines] of [[five, 5], [six, 6]]) {
      const c = await corpusOf({ 'a.mjs': probe, 'b.mjs': sevenB });
      const got = findLookalikes({ probes: [c[0]], corpus: c, options: { minLinesSimilar: 6 } }).pairs.length;
      assert.equal(c[0].endLine - c[0].startLine + 1, lines);
      assert.equal(got, lines >= 6 ? 1 : 0, `${lines} lines`);
    }
    // control: the 5-line pair is a real look-alike once the size rule is lowered
    const c = await corpusOf({ 'a.mjs': five, 'b.mjs': sevenB });
    assert.equal(findLookalikes({ probes: [c[0]], corpus: c, options: { minLinesSimilar: 1 } }).pairs.length, 1);
  });
});

describe('names', () => {
  const fn = (name, extra) => `export function ${name}(a) {\n  const out = [];\n  for (const x of a) {\n    out.push(x);\n  }\n  ${extra}\n  return out;\n}\n`;

  it('an equal name selects a pair with little overlap while few symbols carry it; many holders do not', async () => {
    const few = await corpusOf({ 'a.mjs': fn('collect', 'out.reverse();'), 'b.mjs': fn('collect', 'out.sort(); out.length = 3;') });
    assert.ok(findLookalikes({ probes: [few[0]], corpus: few, options: { overlapCutoff: 0.99 } }).pairs.length >= 1);
    const files = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`m${i}.mjs`, fn('collect', `out.push(${i});`)]));
    const many = await corpusOf(files);
    const tight = { overlapCutoff: 2, nameCutoff: 2 };
    assert.equal(findLookalikes({ probes: [many[0]], corpus: many, options: tight }).pairs.length, 0);
    assert.equal(findLookalikes({ probes: [many[0]], corpus: many, options: { ...tight, maxNameHolders: 20 } }).pairs.length > 0, true);
  });
});

describe('limits and the whole repo against itself', () => {
  const variant = (i) => `export function load${'abcdefghij'[i % 10]}${i}(text) {\n  const rows = [];\n  for (const line of text.split('\\n')) {\n    rows.push(line.split(',').map((c) => c.trim()));\n    rows.push(${i});\n  }\n  return rows;\n}\n`;
  const files = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`f${i}.mjs`, variant(i)]));

  it('the corpus as probes gives each unordered pair once', async () => {
    const c = await corpusOf(files);
    const { pairs, omitted } = findLookalikes({ probes: c, corpus: c, options: { maxProbes: 1e9, maxPairs: 1e9, maxPerProbe: 1e9 } });
    assert.equal(pairs.length, (8 * 7) / 2);
    assert.equal(new Set(pairs.map((p) => p.id)).size, pairs.length);
    assert.deepEqual(omitted, { probes: 0, pairs: 0, strongMatches: 0 });
  });

  it('past the limits the counts say how much was left out', async () => {
    const c = await corpusOf(files);
    const { pairs, omitted } = findLookalikes({ probes: c, corpus: c, options: { maxProbes: 5, maxPerProbe: 2, maxPairs: 4 } });
    assert.equal(omitted.probes, 3);
    assert.equal(pairs.length, 4);
    assert.ok(omitted.pairs > 0, 'pairs past maxPairs are counted');
    assert.ok(omitted.strongMatches > 0, 'third and later strong matches are counted');
  });

  it('skipPair runs before the limits: a skipped pair is neither returned nor counted as omitted', async () => {
    const c = await corpusOf(files);
    const skipped = [];
    const { pairs, omitted } = findLookalikes({
      probes: c, corpus: c, options: { maxPerProbe: 100, maxPairs: 100 },
      skipPair: (a, b, score) => { skipped.push(score.overlap); return a.path === 'f0.mjs' || b.path === 'f0.mjs'; },
    });
    assert.ok(skipped.length > 0 && skipped.every((o) => o >= 0.5));
    assert.equal(pairs.length, (7 * 6) / 2);
    assert.deepEqual(omitted, { probes: 0, pairs: 0, strongMatches: 0 });
  });

  it('minTokens leaves small symbols out of both sides', async () => {
    const c = await corpusOf(files);
    const { pairs } = findLookalikes({ probes: c, corpus: c, options: { minTokens: 1e6 } });
    assert.deepEqual(pairs, []);
  });
});

describe('top-level symbols only', () => {
  it('functions declared inside an it()/test() callback are not read', async () => {
    const text = `describe('x', () => {\n  it('y', () => {\n    function helper(a) {\n      return a + 1;\n    }\n    const inner = () => helper(1);\n  });\n});\nexport function top() {\n  return 1;\n}\n`;
    const syms = await parseSymbols('t.test.mjs', text);
    assert.deepEqual(syms.map((s) => s.name), ['top']);
  });
});

describe('defaults', () => {
  it('carry the measured values', () => {
    assert.deepEqual(
      { ...LOOKALIKE_DEFAULTS },
      { overlapCutoff: 0.5, nameCutoff: 0.5, nameOverlapCutoff: 0.15, maxNameHolders: 15, minTokens: 0, minLinesSimilar: 6, minTokensIdentical: 25, maxProbes: 300, maxPairs: 60, maxPerProbe: 3 },
    );
  });
});

describe('equal-name shortcut and the omission count', () => {
  const body = (name, extra) => `export function ${name}(a) {\n  const out = [];\n  for (const x of a) {\n    out.push(x);\n  }\n  ${extra}\n  return out;\n}\n`;

  it('only a literally equal name selects without overlap: getFoo and get_foo take the overlap floor', async () => {
    const one = (name) => `export function ${name}(a) {\n  const q = new Map();\n  q.set(1, 2);\n  q.forEach((v, k) => console.log(k, v, a.length));\n  return q.size;\n}\n`;
    const two = (name) => `export function ${name}(a) {\n  for (let i = 0; i < 9; i++) {\n    if (i % 3 === 0) a.splice(i, 1);\n    else a.unshift(i * 7);\n  }\n  return a.sort((l, r) => r - l);\n}\n`;
    const near = await corpusOf({ 'a.mjs': one('getFoo'), 'b.mjs': two('get_foo') });
    const w = scorePair(near[0], near[1], buildWeights(near));
    assert.ok(w.overlap < 0.15, `fixture overlap is low (${w.overlap})`);
    assert.equal(w.name, 1, 'the name parts are equal');
    assert.equal(findLookalikes({ probes: [near[0]], corpus: near }).pairs.length, 0);
    // control: the literally equal name still selects the same bodies
    const same = await corpusOf({ 'a.mjs': one('getFoo'), 'b.mjs': two('getFoo') });
    assert.equal(findLookalikes({ probes: [same[0]], corpus: same }).pairs.length, 1);
  });

  it('a strong match cut by one probe but kept through the other is not omitted; one cut on both sides counts once', async () => {
    const files = Object.fromEntries(['p', 'q', 'r', 's'].map((n, i) => [`${n}.mjs`, body(`fn${n}`, `out.push(${i}); out.push(${i + 10});`)]));
    const c = await corpusOf(files);
    const everything = findLookalikes({ probes: c, corpus: c, options: { maxPerProbe: 99, maxPairs: 999 } });
    const total = everything.pairs.length;
    assert.ok(total >= 4, `fixture has several strong pairs (${total})`);
    const cut = findLookalikes({ probes: c, corpus: c, options: { maxPerProbe: 1, maxPairs: 999 } });
    assert.ok(cut.pairs.length < total, 'the per-probe limit really cut something');
    assert.equal(cut.omitted.strongMatches, total - cut.pairs.length, 'omitted = strong pairs no probe kept, each once');
  });
});
