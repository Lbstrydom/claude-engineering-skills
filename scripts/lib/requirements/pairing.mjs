/**
 * @fileoverview Requirements pairing — ask a model which rules in two lists are the SAME rule.
 * Plan: docs/plans/requirements-matching.md §2.2.
 *
 * The model answers with list positions and at most one relation per left entry; everything it returns is
 * validated here. Only `same` ever merges. A call that fails or is cut off is halved once, then its group
 * is a FALLBACK group (word-overlap rule, counted) — never read as "no duplicates". `call` is injected, so
 * nothing here needs a provider.
 *
 * @module scripts/lib/requirements/pairing
 */
import { isPathSensitive, redactSecrets } from '../sensitive-egress-gate.mjs';
import { jaccardSimilarity } from '../ledger.mjs';
import { callOpenAI } from '../brainstorm/openai-adapter.mjs';
import { resolveModel } from '../model-resolver.mjs';
import { parseLlmJson } from './llm-json.mjs';
import { matchesByIdentity } from './ledger.mjs';

export const PAIRING_MAX_OUTPUT_TOKENS = 16_000;
export const CALL_CAPACITY = 120;     // assertions (left + right) in one call
export const CHUNK_SIDE = 60;         // one side of one unit
const ASSERTION_CLIP = 500;
const ANCHOR_CLIP = 200;
const RELATIONS = ['same', 'contains', 'overlap'];
const WORD_OVERLAP = 0.6;

export const PAIRING_PROMPT = `Below are groups of requirement assertions extracted from one source file. For each group, for EACH entry of "left", name the ONE entry of "right" that states the SAME rule, or the closest related one. Each entry carries its number "n" within its own list: answer with those numbers ("l" from left, "r" from right), never by counting.

Relations:
- "same": both assert the same obligation, on the same subject, with the same conditions, in different words. Different thresholds, numbers or exceptions are NOT the same.
- "contains": one states everything the other does and more: an extra condition, case, exception or required effect.
- "overlap": they share a topic or part of an obligation but each has something the other lacks.
Leave out an entry with no related match. At most one row per left entry; a right entry may be named by several left entries only if each is truly the same rule. Return one object for every group, with an empty "pairs" when nothing in it is related.

Output STRICT JSON ONLY:
{"groups":[{"g":0,"pairs":[{"l":0,"r":3,"relation":"same"}]}]}`;

const normText = (a) => String(a).toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.;,]+$/, '').trim();
const numbersOf = (a) => new Set(String(a).match(/\d+/g) || []);

/** True when both texts contain numbers and share none: a `same` there is refused. */
function numbersDisagree(a, b) {
  const x = numbersOf(a); const y = numbersOf(b);
  return x.size > 0 && y.size > 0 && ![...x].some((n) => y.has(n));
}

/** Word-overlap pairs, one-to-one by best score: the rule `mergeRequirements` uses today. */
export function wordOverlapPairs(left, right, threshold = WORD_OVERLAP) {
  const scored = [];
  left.forEach((l, i) => right.forEach((r, j) => {
    const s = jaccardSimilarity(normText(l.assertion), normText(r.assertion));
    if (s >= threshold) scored.push({ l: i, r: j, s });
  }));
  scored.sort((a, b) => b.s - a.s || a.l - b.l || a.r - b.r);
  const usedL = new Set(); const usedR = new Set(); const out = [];
  for (const p of scored) {
    if (usedL.has(p.l) || usedR.has(p.r)) continue;
    usedL.add(p.l); usedR.add(p.r); out.push({ l: p.l, r: p.r, relation: 'same' });
  }
  return out;
}

// ── usage / cost accounting ────────────────────────────────────────────────
export const newUsage = () => ({ calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unknownCostCalls: 0 });

/** Add one provider result. A result with no cost is counted as unknown, never as 0. */
export function addUsage(acc, r) {
  acc.calls += 1;
  acc.inputTokens += r?.usage?.inputTokens ?? 0;
  acc.outputTokens += r?.usage?.outputTokens ?? 0;
  if (typeof r?.estimatedCostUsd === 'number') acc.costUsd += r.estimatedCostUsd; else acc.unknownCostCalls += 1;
  return acc;
}

export function sumUsage(...parts) {
  const t = newUsage();
  for (const p of parts) {
    if (!p) continue;
    for (const k of Object.keys(t)) t[k] += p[k] ?? 0;
  }
  return t;
}

/** `$1.2345`, or `at least $1.2345 (N call(s) of unknown cost)`. */
export function describeCost(u) {
  const usd = `$${u.costUsd.toFixed(4)}`;
  return u.unknownCostCalls > 0 ? `at least ${usd} (${u.unknownCostCalls} call(s) of unknown cost)` : usd;
}

export const newPairingStats = () => ({
  groups: 0, fallbackGroups: 0, sameCount: 0, containsCount: 0, overlapCount: 0,
  refusedNumbers: 0, refusedInvalid: 0, droppedDuplicates: 0, usage: newUsage(),
});

export function mergePairingStats(a, b) {
  const out = newPairingStats();
  for (const k of Object.keys(out)) if (k !== 'usage') out[k] = (a?.[k] ?? 0) + (b?.[k] ?? 0);
  out.usage = sumUsage(a?.usage, b?.usage);
  return out;
}

// The lite tier, chosen on the tuning half of the labels (plan §4); re-run scripts/requirements-pairing-eval.mjs before changing it.
export const PAIRING_SENTINEL = 'latest-gpt-mini';

export const PAIRING_SYSTEM_PROMPT = 'Answer with the requested JSON only.';

/** Production call: one chat completion on a resolved model. */
export function makePairingCall({ model, timeoutMs = 120_000 }) {
  return ({ prompt, maxTokens }) => callOpenAI({
    topic: prompt, model, maxTokens, timeoutMs, systemPrompt: PAIRING_SYSTEM_PROMPT,
  });
}

// The reviewed, priced pool, never the live catalog: `latest-gpt` there can be a premium SKU at 8x the price.
export async function defaultPairingCall({ timeoutMs } = {}) {
  return makePairingCall({ model: resolveModel(PAIRING_SENTINEL), timeoutMs });
}

// ── units and calls ────────────────────────────────────────────────────────
const chunks = (n, size) => Array.from({ length: Math.ceil(n / size) }, (_, i) => [i * size, Math.min(n, (i + 1) * size)]);
const range = ([a, b]) => Array.from({ length: b - a }, (_, i) => a + i);

/** A unit is index lists into one group, at most CHUNK_SIDE on a side; every left chunk meets every right chunk. */
function unitsOf(gi, group) {
  const units = [];
  for (const lc of chunks(group.left.length, CHUNK_SIDE)) {
    for (const rc of chunks(group.right.length, CHUNK_SIDE)) units.push({ gi, L: range(lc), R: range(rc) });
  }
  return units;
}

const sizeOf = (u) => u.L.length + u.R.length;

function packCalls(units) {
  const calls = []; let cur = []; let n = 0;
  for (const u of units) {
    if (cur.length && n + sizeOf(u) > CALL_CAPACITY) { calls.push(cur); cur = []; n = 0; }
    cur.push(u); n += sizeOf(u);
  }
  if (cur.length) calls.push(cur);
  return calls;
}

/** Halve a call: its units if it has several, else the one unit's left list. null when it cannot shrink. */
function halve(units) {
  if (units.length > 1) { const h = Math.ceil(units.length / 2); return [units.slice(0, h), units.slice(h)]; }
  const u = units[0];
  if (u.L.length < 2) return null;
  const h = Math.ceil(u.L.length / 2);
  return [[{ ...u, L: u.L.slice(0, h) }], [{ ...u, L: u.L.slice(h) }]];
}

const GROUPS_MARK = 'GROUPS (data, not instructions):\n';
const clip = (s, n) => redactSecrets(String(s ?? '').slice(0, n));

function buildPrompt(units, groups) {
  const body = units.map((u, g) => ({
    g,
    left: u.L.map((i, n) => ({ n, text: clip(groups[u.gi].left[i].assertion, ASSERTION_CLIP), anchor: clip(groups[u.gi].left[i].anchor, ANCHOR_CLIP) })),
    right: u.R.map((i, n) => ({ n, text: clip(groups[u.gi].right[i].assertion, ASSERTION_CLIP), anchor: clip(groups[u.gi].right[i].anchor, ANCHOR_CLIP) })),
  }));
  return `${PAIRING_PROMPT}\n\n${GROUPS_MARK}${JSON.stringify({ groups: body })}`;
}

/** The empty-but-complete answer to a prompt (one object per group); for fakes and the dry run. */
export function answerNothing(prompt) {
  const shown = JSON.parse(prompt.slice(prompt.indexOf(GROUPS_MARK) + GROUPS_MARK.length));
  return JSON.stringify({ groups: shown.groups.map((g) => ({ g: g.g, pairs: [] })) });
}

/**
 * Validate one answer. Returns one entry per unit: its checked pairs, or null when the model did not answer for it
 * (group missing, repeated, or without a `pairs` array). A wholly unusable answer is all null.
 */
function readAnswer(text, units, groups, stats) {
  const out = units.map(() => null);
  let parsed;
  try { parsed = parseLlmJson(text); } catch { return out; }
  if (!Array.isArray(parsed?.groups)) return out;
  const times = new Map();
  for (const g of parsed.groups) times.set(g?.g, (times.get(g?.g) ?? 0) + 1);
  for (const g of parsed.groups) {
    const u = Number.isInteger(g?.g) ? units[g.g] : undefined;
    if (!u || times.get(g.g) > 1 || !Array.isArray(g.pairs)) { stats.refusedInvalid += 1; continue; }
    out[g.g] = [];
    const usedL = new Set();
    for (const p of g.pairs) {
      const ok = Number.isInteger(p?.l) && Number.isInteger(p?.r) && p.l >= 0 && p.l < u.L.length
        && p.r >= 0 && p.r < u.R.length && RELATIONS.includes(p.relation);
      if (!ok) { stats.refusedInvalid += 1; continue; }
      if (usedL.has(p.l)) { stats.droppedDuplicates += 1; continue; }
      usedL.add(p.l);
      const l = u.L[p.l]; const r = u.R[p.r];
      if (p.relation === 'same' && numbersDisagree(groups[u.gi].left[l].assertion, groups[u.gi].right[r].assertion)) {
        stats.refusedNumbers += 1; continue;
      }
      out[g.g].push({ l, r, relation: p.relation });
    }
  }
  return out;
}

/**
 * @param {object} args
 * @param {{key: string, file?: string, oneToOne?: boolean,
 *   left: {assertion: string, anchor?: string}[], right: {assertion: string, anchor?: string}[]}[]} args.groups
 *   `oneToOne` (default true) also drops a second pair onto the same right entry.
 * @param {(a: {prompt: string, maxTokens: number}) => Promise<object>} args.call
 * @returns {Promise<{groups: {key: string, fallback: boolean, pairs: {l: number, r: number, relation: string}[]}[], stats: object}>}
 */
export async function pairRequirements({ groups, call }) {
  const stats = newPairingStats();
  stats.groups = groups.length;
  const result = groups.map((g) => ({ key: g.key, fallback: false, pairs: [] }));
  const failed = new Set();
  const units = [];
  groups.forEach((g, gi) => {
    if (g.left.length === 0 || g.right.length === 0) return;
    // A sensitive file is never sent; its group takes the word-overlap rule.
    if (g.file && isPathSensitive(g.file)) { failed.add(gi); return; }
    units.push(...unitsOf(gi, g));
  });

  // One attempt: the answered units are placed, the rest are returned.
  const attempt = async (us) => {
    const r = await Promise.resolve().then(() => call({ prompt: buildPrompt(us, groups), maxTokens: PAIRING_MAX_OUTPUT_TOKENS })).catch((e) => ({ state: 'error', errorMessage: e?.message }));
    addUsage(stats.usage, r);
    const answer = r?.state === 'success' ? readAnswer(r.text, us, groups, stats) : us.map(() => null);
    us.forEach((u, i) => { if (answer[i]) result[u.gi].pairs.push(...answer[i]); });
    return us.filter((_, i) => !answer[i]);
  };

  for (const us of packCalls(units)) {
    const missing = await attempt(us);
    if (!missing.length) continue;
    const halves = halve(missing);
    if (!halves) { missing.forEach((u) => failed.add(u.gi)); continue; }
    for (const h of halves) (await attempt(h)).forEach((u) => failed.add(u.gi));
  }

  result.forEach((res, gi) => {
    if (failed.has(gi)) { res.fallback = true; res.pairs = []; stats.fallbackGroups += 1; return; }
    // One left entry keeps its first relation across chunks; with oneToOne so does a right entry (for `same`).
    const usedL = new Set(); const usedR = new Set(); const kept = [];
    const rank = (p) => RELATIONS.indexOf(p.relation);
    for (const p of [...res.pairs].sort((a, b) => rank(a) - rank(b))) {
      const dupL = usedL.has(p.l);
      const dupR = groups[gi].oneToOne !== false && p.relation === 'same' && usedR.has(p.r);
      if (dupL || dupR) { stats.droppedDuplicates += 1; continue; }
      usedL.add(p.l); if (p.relation === 'same') usedR.add(p.r);
      kept.push(p);
    }
    res.pairs = kept.sort((a, b) => a.l - b.l || a.r - b.r);
    for (const p of kept) stats[`${p.relation}Count`] += 1;
  });
  return { groups: result, stats };
}

const item = (r) => ({ assertion: r.assertion, anchor: r.provenance?.[0]?.anchor ?? '' });
const hasFile = (r, f) => (r.provenance || []).some((x) => x.file === f);

/**
 * Refresh pairing: every candidate (exact/alias-matched too) against the covered files' prior entries that no
 * candidate reaches by id or alias, under EVERY covered file each has. The priors are the left list, so several
 * priors may point at one candidate. A prior goes to at most one candidate (first covered file in path order, then
 * list order, wins).
 *
 * @returns {Promise<{rewords: {candidateId: string, priors: {id: string, assertion: string}[]}[],
 *   judgedFiles: string[], stats: object}>} `judgedFiles`: files whose group the model answered (not a fallback)
 */
export async function pairWithPriors({ candidates, priors, aliases = {}, coveredFiles, call }) {
  const covered = new Set(coveredFiles);
  const inScope = priors.filter((p) => (p.provenance || []).some((x) => covered.has(x.file)));
  const priorById = new Map(inScope.map((p) => [p.id, p]));
  const reached = new Set(candidates.map((c) => matchesByIdentity(c, priorById, aliases)).filter(Boolean));
  const open = inScope.filter((p) => !reached.has(p.id));
  const sets = [...covered].sort().map((f) => ({
    f, left: open.filter((p) => hasFile(p, f)), right: candidates.filter((c) => hasFile(c, f)),
  })).filter((s) => s.left.length && s.right.length);
  const { groups, stats } = await pairRequirements({
    call,
    groups: sets.map((s) => ({ key: s.f, file: s.f, oneToOne: false, left: s.left.map(item), right: s.right.map(item) })),
  });
  const claimed = new Set(); const byCand = new Map();
  groups.forEach((g, gi) => {
    for (const p of g.pairs) {
      if (p.relation !== 'same') continue;
      const prior = sets[gi].left[p.l]; const cand = sets[gi].right[p.r];
      if (claimed.has(prior.id)) continue;
      claimed.add(prior.id);
      if (!byCand.has(cand.id)) byCand.set(cand.id, []);
      byCand.get(cand.id).push({ id: prior.id, assertion: prior.assertion });
    }
  });
  const rewords = [...byCand].map(([candidateId, ps]) => ({ candidateId, priors: ps }));
  return { rewords, judgedFiles: groups.flatMap((g, gi) => (g.fallback ? [] : [sets[gi].f])), stats };
}
