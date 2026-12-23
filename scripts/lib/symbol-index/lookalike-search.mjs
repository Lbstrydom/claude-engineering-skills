/**
 * @fileoverview Look-alike search over parsed symbols: which functions or classes in a corpus resemble a given one, picked
 * by code overlap plus name. Pure — no I/O, no parser, no store.
 *
 * Two symbols of the same kind are scored three ways:
 *   - shape: Jaccard over the set of 4-token runs;
 *   - words: Jaccard over identifying leaves (non-local names, short strings, numbers, regexes), each weighted
 *     ln(1 + symbols / symbols containing it);
 *   - name: 1 when equal, else the same weighted Jaccard over lower-cased name parts.
 * overlap = max(shape, words). Two symbols whose token runs are equal once local names are neutral are `identical` and score 1.
 *
 * The cutoffs below were measured on four repos; they are defaults, not settings of any caller.
 *
 * @module scripts/lib/symbol-index/lookalike-search
 */

import crypto from 'node:crypto';

export const LOOKALIKE_DEFAULTS = Object.freeze({
  overlapCutoff: 0.5,        // overlap alone selects a pair
  nameCutoff: 0.5,           // a similar name selects a pair ...
  nameOverlapCutoff: 0.15,   // ... when overlap is at least this
  maxNameHolders: 15,        // an equal name selects a pair when at most this many symbols carry it
  minTokens: 0,              // symbols below this size are not compared
  minLinesSimilar: 6,        // a similar (not identical) pair needs this many lines on each side
  minTokensIdentical: 25,    // an identical pair needs this many tokens on each side
  maxProbes: 300,
  maxPairs: 60,
  maxPerProbe: 3,
});

const SIZE_SLACK = 1e-9;

/** Identity of a symbol within one corpus. */
export function symbolKey(s) { return `${s.path}\0${s.name}\0${s.kind}`; }

/** Lower-cased camelCase/snake_case parts of a name, a plain plural/-ed/-ing ending removed. */
export function splitName(name) {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase()
    .split(/[^a-z0-9]+/).filter(Boolean).map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w));
}

function intern(map, key) {
  let id = map.get(key);
  if (id === undefined) { id = map.size; map.set(key, id); }
  return id;
}
const sortedUnique = (arr) => Int32Array.from(new Set(arr)).sort();

function countShared(a, b) {
  let i = 0, j = 0, n = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { n++; i++; j++; } else if (a[i] < b[j]) i++; else j++;
  }
  return n;
}
function sharedWeight(a, b, weightOf) {
  let i = 0, j = 0, sum = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { sum += weightOf(a[i]); i++; j++; } else if (a[i] < b[j]) i++; else j++;
  }
  return sum;
}
const sumWeights = (ids, weightOf) => { let s = 0; for (const id of ids) s += weightOf(id); return s; };

/**
 * Interned, comparable form of every symbol, plus the corpus-wide weights (a word's weight falls with how many symbols
 * carry it). Symbols outside the corpus (a base version) can be scored too: unseen words get the weight of a unique one.
 *
 * @param {object[]} symbols the corpus
 */
export function buildWeights(symbols) {
  const tokenIds = new Map(), pairIds = new Map(), runIds = new Map(), wordIds = new Map(), partIds = new Map();
  const cache = new WeakMap();
  const N = symbols.length;
  let wordW = new Float64Array(0), partW = new Float64Array(0);
  let ready = false;
  const wordWeight = (id) => (id < wordW.length ? wordW[id] : Math.log(1 + N));
  const partWeight = (id) => (id < partW.length ? partW[id] : Math.log(1 + N));

  const build = (s) => {
    const t = s.tokens.map((k) => intern(tokenIds, k));
    const pairs = [];
    for (let i = 0; i + 1 < t.length; i++) pairs.push(intern(pairIds, t[i] * 16777216 + t[i + 1]));
    const runs = [];
    for (let i = 0; i + 2 < pairs.length; i++) runs.push(intern(runIds, pairs[i] * 67108864 + pairs[i + 2]));
    const p = {
      runs: sortedUnique(runs),
      words: sortedUnique(s.words.map((w) => intern(wordIds, w))),
      parts: sortedUnique(splitName(s.name).map((w) => intern(partIds, w))),
      calls: new Set(s.calls),
      wsum: 0, psum: 0,
    };
    if (ready) { p.wsum = sumWeights(p.words, wordWeight); p.psum = sumWeights(p.parts, partWeight); }
    cache.set(s, p);
    return p;
  };
  const prepare = (s) => cache.get(s) ?? build(s);

  const prepared = symbols.map(prepare);
  const wordDf = new Int32Array(wordIds.size), partDf = new Int32Array(partIds.size);
  for (const p of prepared) { for (const id of p.words) wordDf[id]++; for (const id of p.parts) partDf[id]++; }
  wordW = Float64Array.from(wordDf, (df) => Math.log(1 + N / (df || 1)));
  partW = Float64Array.from(partDf, (df) => Math.log(1 + N / (df || 1)));
  ready = true;
  for (const p of prepared) { p.wsum = sumWeights(p.words, wordWeight); p.psum = sumWeights(p.parts, partWeight); }
  return { prepare, wordWeight, partWeight };
}

function partsScore(A, B, weights) {
  if (A.psum === 0 && B.psum === 0) return 0;
  const i = sharedWeight(A.parts, B.parts, weights.partWeight);
  const u = A.psum + B.psum - i;
  return u > 0 ? i / u : 0;
}
function runsScore(A, B) {
  if (!A.runs.length || !B.runs.length) return 0;
  const n = countShared(A.runs, B.runs);
  return n / (A.runs.length + B.runs.length - n);
}
function wordsScore(A, B, weights) {
  if (!A.words.length || !B.words.length) return 0;
  const i = sharedWeight(A.words, B.words, weights.wordWeight);
  const u = A.wsum + B.wsum - i;
  return u > 0 ? i / u : 0;
}

/**
 * Score two symbols of the same kind.
 * @returns {{shape:number, words:number, name:number, overlap:number, identical:boolean}}
 */
export function scorePair(a, b, weights) {
  const A = weights.prepare(a), B = weights.prepare(b);
  const identical = a.kind === b.kind && a.identity === b.identity;
  const shape = identical ? 1 : runsScore(A, B);
  const words = identical ? 1 : wordsScore(A, B, weights);
  const name = a.name === b.name ? 1 : partsScore(A, B, weights);
  return { shape, words, name, overlap: Math.max(shape, words), identical };
}

const lines = (s) => s.endLine - s.startLine + 1;

const byStrength = (x, y) => (y.overlap - x.overlap) || (y.name - x.name)
  || (x.a.path < y.a.path ? -1 : x.a.path > y.a.path ? 1 : 0) || (x.a.name < y.a.name ? -1 : x.a.name > y.a.name ? 1 : 0)
  || (x.b.path < y.b.path ? -1 : x.b.path > y.b.path ? 1 : 0) || (x.b.name < y.b.name ? -1 : x.b.name > y.b.name ? 1 : 0);

/** One id for an unordered pair of symbols. */
export function pairId(a, b) {
  const [k1, k2] = [symbolKey(a), symbolKey(b)].sort();
  return `dup-${crypto.createHash('sha1').update(`${k1}|${k2}`).digest('hex').slice(0, 10)}`;
}

/**
 * Find, for each probe, the corpus symbols that look like it. Passing the corpus as the probes compares the repo with
 * itself, each unordered pair once.
 *
 * A pair is selected when overlap >= overlapCutoff, or name >= nameCutoff and overlap >= nameOverlapCutoff, or the names are
 * equal and at most maxNameHolders symbols carry that name. A symbol never pairs with itself, and two symbols with different
 * names never pair when one calls the other (a wrapper is not a copy).
 *
 * Limits are counted, never silent: the first `maxProbes` probes are compared, each keeps its best `maxPerProbe` matches,
 * and the strongest `maxPairs` pairs overall are returned. `skipPair(a, b, score)` runs on every selected pair before the limits.
 * A similar pair needs `minLinesSimilar` lines on each side; an identical pair needs `minTokensIdentical` tokens on each side.
 *
 * @param {{probes: object[], corpus: object[]|{symbols: object[]}, options?: Partial<typeof LOOKALIKE_DEFAULTS>,
 *   skipPair?: (a: object, b: object, score: object) => boolean, weights?: ReturnType<typeof buildWeights>}} input
 * @returns {{pairs: Array<{id:string, a:object, b:object, shape:number, words:number, name:number, overlap:number, identical:boolean}>,
 *   omitted: {probes:number, pairs:number, strongMatches:number}}}
 */
export function findLookalikes({ probes, corpus, options = {}, skipPair = null, weights = null }) {
  const o = { ...LOOKALIKE_DEFAULTS, ...options };
  const symbols = Array.isArray(corpus) ? corpus : corpus.symbols;
  const W = weights ?? buildWeights(symbols);

  const entries = [];
  const holders = new Map();
  const byKind = new Map(), byIdentity = new Map(), byName = new Map(), byPart = new Map();
  const push = (m, k, e) => { const l = m.get(k); if (l) l.push(e); else m.set(k, [e]); };
  for (const s of symbols) holders.set(s.name, (holders.get(s.name) ?? 0) + 1);
  for (const s of symbols) {
    if (s.tokenCount < o.minTokens) continue;
    const e = { s, p: W.prepare(s), i: entries.length };
    entries.push(e);
    push(byKind, s.kind, e); push(byIdentity, `${s.kind}\0${s.identity}`, e); push(byName, `${s.kind}\0${s.name}`, e);
    for (const part of e.p.parts) push(byPart, `${s.kind}\0${part}`, e);
  }

  const eligible = probes.filter((s) => s.tokenCount >= o.minTokens);
  const used = eligible.slice(0, o.maxProbes);
  const omitted = { probes: eligible.length - used.length, pairs: 0, strongMatches: 0 };
  const sizeOk = (x, y) => Math.min(x, y) >= o.overlapCutoff * Math.max(x, y) - SIZE_SLACK && Math.max(x, y) > 0;
  const stamp = new Int32Array(entries.length).fill(-1);
  const merged = new Map();
  const cutStrong = new Set(); // ids of strong matches some probe cut; counted at the end, once each, and only if no probe kept them

  used.forEach((a, pi) => {
    const A = W.prepare(a);
    const found = [];
    const consider = (e) => {
      if (stamp[e.i] === pi) return;
      stamp[e.i] = pi;
      const b = e.s;
      if (b.path === a.path && b.name === a.name && b.kind === a.kind) return;
      if (a.name !== b.name && (A.calls.has(b.name) || e.p.calls.has(a.name))) return;
      const identical = a.identity === b.identity;
      if (identical ? Math.min(a.tokenCount, b.tokenCount) < o.minTokensIdentical : Math.min(lines(a), lines(b)) < o.minLinesSimilar) return;
      const name = a.name === b.name ? 1 : partsScore(A, e.p, W);
      // Only a literally equal name earns the shortcut; a near name (runRequest / runRequests) takes the normal overlap floor.
      const equalName = a.name === b.name && (holders.get(b.name) ?? 0) <= o.maxNameHolders;
      const full = identical || name >= o.nameCutoff || equalName;
      const runsOk = sizeOk(A.runs.length, e.p.runs.length), wordsOk = sizeOk(A.wsum, e.p.wsum);
      if (!full && !runsOk && !wordsOk) return;
      const shape = identical ? 1 : (full || runsOk) ? runsScore(A, e.p) : 0;
      const words = identical ? 1 : (full || wordsOk) ? wordsScore(A, e.p, W) : 0;
      const overlap = Math.max(shape, words);
      const selected = overlap >= o.overlapCutoff || (name >= o.nameCutoff && overlap >= o.nameOverlapCutoff) || equalName;
      if (!selected) return;
      if (skipPair?.(a, b, { shape, words, name, overlap, identical })) return;
      found.push({ id: pairId(a, b), a, b, shape, words, name, overlap, identical });
    };

    for (const e of byIdentity.get(`${a.kind}\0${a.identity}`) ?? []) consider(e);
    for (const e of byName.get(`${a.kind}\0${a.name}`) ?? []) consider(e);
    for (const part of A.parts) for (const e of byPart.get(`${a.kind}\0${part}`) ?? []) consider(e);
    for (const e of byKind.get(a.kind) ?? []) {
      if (stamp[e.i] === pi) continue;
      if (sizeOk(A.runs.length, e.p.runs.length) || sizeOk(A.wsum, e.p.wsum)) consider(e);
    }

    found.sort(byStrength);
    for (const f of found.slice(o.maxPerProbe)) if (f.overlap >= o.overlapCutoff) cutStrong.add(f.id);
    for (const f of found.slice(0, o.maxPerProbe)) if (!merged.has(f.id)) merged.set(f.id, f);
  });

  for (const id of cutStrong) if (!merged.has(id)) omitted.strongMatches++;
  const all = [...merged.values()].sort(byStrength);
  omitted.pairs = Math.max(0, all.length - o.maxPairs);
  return { pairs: all.slice(0, o.maxPairs), omitted };
}
