#!/usr/bin/env node
import './lib/help-guard-run.mjs';
/**
 * @fileoverview Score `pairRequirements` against the labelled duplicates in
 * tests/fixtures/requirements-pairing/labels.json (plan: docs/plans/requirements-matching.md §4).
 *
 * Fixture: {"files":[{"file","batch","rows":[[id,assertion,anchor],...],"pairs":[[a,b,"same|contains|overlap|conflict"],...]}]}.
 * Batches 0-4 are the tuning split, 5-9 the held-out split (run once, on the frozen prompt and model).
 * Each `same` pair is put on opposite sides; every other row gets a side from a seeded hash. Three rows that are all
 * the same rule cannot all be apart, so one of their pairs is not scored; the report counts those.
 * Prints found/total and correct/returned with 95% intervals, the word-overlap baseline on the same
 * split, spend, and every returned `same` the labels call something else, with both texts.
 *
 * Usage:
 *   node scripts/requirements-pairing-eval.mjs --split tune --max-usd 2 [--model latest-gpt] [--out result.json]
 *   node scripts/requirements-pairing-eval.mjs --split holdout --dry-run     (prints calls and the cost upper bound; no provider call)
 *
 * Before each call it reserves an upper bound (estimated input plus the full output cap at the model's
 * price) and stops when spend plus that bound would pass --max-usd. An unpriced model is refused.
 * Exit codes: 0 done · 1 stopped by the budget or failed · 2 usage error.
 *
 * @module scripts/requirements-pairing-eval
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assertKnownFlags, ArgvError } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { resolveModel } from './lib/model-resolver.mjs';
import { isPriced, costFromUsage } from './lib/model-pricing.mjs';
import { estimateTokens } from './lib/repo-context.mjs';
import {
  pairRequirements, wordOverlapPairs, makePairingCall, answerNothing, PAIRING_SYSTEM_PROMPT, PAIRING_MAX_OUTPUT_TOKENS, PAIRING_SENTINEL, describeCost,
} from './lib/requirements/pairing.mjs';

const KNOWN_FLAGS = ['--split', '--model', '--max-usd', '--out', '--fixture', '--seed', '--dry-run', '--help'];
export const SPLITS = { tune: [0, 4], holdout: [5, 9] };
const DEFAULT_FIXTURE = 'tests/fixtures/requirements-pairing/labels.json';

/** Wilson 95% interval for k of n. */
export function wilson(k, n) {
  if (n === 0) return { rate: null, lo: null, hi: null };
  const z = 1.96; const p = k / n; const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n); const m = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n);
  return { rate: p, lo: Math.max(0, (c - m) / d), hi: Math.min(1, (c + m) / d) };
}

const pairKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** Split one fixture file into left/right row lists and its labelled cross-list `same` pairs. */
export function buildFile(f, seed) {
  const side = new Array(f.rows.length).fill(null);
  const adj = f.rows.map(() => []);
  for (const [a, b, rel] of f.pairs) if (rel === 'same') { adj[a].push(b); adj[b].push(a); }
  for (let i = 0; i < side.length; i++) {
    if (side[i] || adj[i].length === 0) continue;
    side[i] = 'L'; const queue = [i];
    while (queue.length) {
      const x = queue.shift();
      for (const y of adj[x]) if (!side[y]) { side[y] = side[x] === 'L' ? 'R' : 'L'; queue.push(y); }
    }
  }
  side.forEach((s, i) => {
    if (!s) side[i] = crypto.createHash('sha256').update(`${seed}|${f.file}|${i}`).digest()[0] % 2 ? 'L' : 'R';
  });
  const L = side.flatMap((s, i) => (s === 'L' ? [i] : []));
  const R = side.flatMap((s, i) => (s === 'R' ? [i] : []));
  const labels = new Map(f.pairs.map(([a, b, rel]) => [pairKey(a, b), rel]));
  const truth = f.pairs.filter(([a, b, rel]) => rel === 'same' && side[a] !== side[b]).map(([a, b]) => pairKey(a, b));
  const same = new Set(f.pairs.filter(([, , rel]) => rel === 'same').map(([a, b]) => pairKey(a, b)));
  return { file: f.file, rows: f.rows, L, R, labels, truth: new Set(truth), unscored: same.size - new Set(truth).size };
}

const asItem = (row) => ({ assertion: row[1], anchor: row[2] ?? '' });
export const groupOf = (b) => ({ key: b.file, file: b.file, left: b.L.map((i) => asItem(b.rows[i])), right: b.R.map((i) => asItem(b.rows[i])) });

/** Score returned `same` pairs (as [l, r] list positions) against the labels. */
function score(builds, returned) {
  let found = 0; let total = 0; let correct = 0; let count = 0;
  const wrong = [];
  builds.forEach((b, bi) => {
    total += b.truth.size;
    const got = new Set();
    for (const [l, r] of returned[bi]) {
      const x = b.L[l]; const y = b.R[r]; const key = pairKey(x, y);
      count += 1;
      if (b.labels.get(key) === 'same') { correct += 1; got.add(key); continue; }
      wrong.push({ file: b.file, label: b.labels.get(key) ?? 'unrelated', left: b.rows[x], right: b.rows[y] });
    }
    found += got.size;
  });
  return { found, total, correct, returned: count, foundCI: wilson(found, total), correctCI: wilson(correct, count), wrong };
}

/**
 * Run the production matcher and the word-overlap baseline over one split.
 * @param {{fixture: object, split: 'tune'|'holdout', call: Function, seed?: string}} args
 */
export async function runEval({ fixture, split, call, seed = 'pairing-v1' }) {
  const [lo, hi] = SPLITS[split];
  const builds = fixture.files.filter((f) => f.batch >= lo && f.batch <= hi).map((f) => buildFile(f, seed));
  const out = await pairRequirements({ groups: builds.map(groupOf), call });
  const sames = (pairs) => pairs.filter((p) => p.relation === 'same').map((p) => [p.l, p.r]);
  const matcher = score(builds, out.groups.map((g) => sames(g.pairs)));
  const baseline = score(builds, builds.map((b) => sames(wordOverlapPairs(groupOf(b).left, groupOf(b).right))));
  const unscored = builds.reduce((t, b) => t + b.unscored, 0);
  return { split, files: builds.length, unscored, matcher, baseline, stats: out.stats, fallbackGroups: out.stats.fallbackGroups };
}

/** Upper bound of one call in USD: estimated input plus the full output cap; null when the model is unpriced. */
export function callUpperBoundUsd(prompt, model) {
  return costFromUsage({ input_tokens: estimateTokens(PAIRING_SYSTEM_PROMPT + prompt), output_tokens: PAIRING_MAX_OUTPUT_TOKENS }, model).totalUsd;
}

/**
 * Wrap `call` so no call starts unless spend plus its upper bound fits `maxUsd`. The bound is reserved BEFORE the
 * call and kept when the call throws or reports no cost; it is corrected only when a cost comes back.
 */
export function withBudget(call, { model, maxUsd, state }) {
  return async (a) => {
    const bound = callUpperBoundUsd(a.prompt, model);
    if (bound === null || state.spent + bound > maxUsd) { state.stopped = true; return { state: 'error', errorMessage: 'budget reached' }; }
    state.spent += bound;
    const r = await call(a);
    state.calls += 1;
    if (typeof r?.estimatedCostUsd === 'number') state.spent += r.estimatedCostUsd - bound;
    return r;
  };
}

/** Why a finished run is not a full measurement of the model, or null. */
export function incompleteMessage(result, state, maxUsd) {
  if (state.stopped) return `INCOMPLETE: the next call would pass --max-usd ${maxUsd}; the figures above are NOT a full run`;
  if (result.fallbackGroups > 0) return `INCOMPLETE: ${result.fallbackGroups} group(s) fell back to word overlap; the figures above do not measure the model`;
  return null;
}

const pct = (x) => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const line = (name, s) => `${name}: found ${s.found}/${s.total} ${pct(s.foundCI.rate)} [${pct(s.foundCI.lo)}-${pct(s.foundCI.hi)}]; `
  + `correct ${s.correct}/${s.returned} ${pct(s.correctCI.rate)} [${pct(s.correctCI.lo)}-${pct(s.correctCI.hi)}]`;

export function formatReport(r) {
  const lines = [`split ${r.split}: ${r.files} file(s), fallback groups ${r.fallbackGroups}, labelled pairs not scored ${r.unscored}`, line('model   ', r.matcher), line('baseline', r.baseline)];
  lines.push(`spend: ${r.spend === null ? 'n/a' : `$${r.spend.toFixed(4)} (reserved-bound accounting)`}; measured: ${describeCost(r.stats.usage)} over ${r.stats.usage.calls} call(s)`);
  lines.push(`returned "same" that the labels call something else: ${r.matcher.wrong.length}`);
  for (const w of r.matcher.wrong) lines.push(`  [${w.label}] ${w.file}\n    ${w.left[0]}: ${w.left[1]}\n    ${w.right[0]}: ${w.right[1]}`);
  return lines.join('\n');
}

function flagValue(argv, name) {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
}

async function main() {
  try { assertKnownFlags(process.argv, KNOWN_FLAGS, { cli: 'requirements-pairing-eval.mjs' }); } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); process.exitCode = 2; return; }
    throw err;
  }
  const argv = process.argv.slice(2);
  const fail = (msg, code = 2) => { process.stderr.write(`Error: ${msg}\n`); process.exitCode = code; };
  const split = flagValue(argv, '--split') ?? 'tune';
  if (!SPLITS[split]) return fail('--split must be tune or holdout');
  const dry = argv.includes('--dry-run');
  const maxUsd = Number(flagValue(argv, '--max-usd'));
  if (!dry && !(maxUsd > 0)) return fail('--max-usd <positive number> is required');
  const sentinel = flagValue(argv, '--model') ?? PAIRING_SENTINEL;
  const model = resolveModel(sentinel);
  if (!isPriced(model)) return fail(`model ${model} has no price in the pricing table — refusing to spend`);
  let fixture;
  try { fixture = JSON.parse(fs.readFileSync(path.resolve(flagValue(argv, '--fixture') ?? DEFAULT_FIXTURE), 'utf-8')); } catch (e) { return fail(`cannot read the fixture: ${e.message}`); }
  const seed = flagValue(argv, '--seed') ?? 'pairing-v1';

  if (dry) {
    const prompts = [];
    const recorder = async ({ prompt }) => { prompts.push(prompt); return { state: 'success', text: answerNothing(prompt), usage: { inputTokens: 0, outputTokens: 0 }, estimatedCostUsd: 0 }; };
    await runEval({ fixture, split, call: recorder, seed });
    const bound = prompts.reduce((t, p) => t + callUpperBoundUsd(p, model), 0);
    process.stdout.write(`dry run: ${prompts.length} call(s) on ${model}; cost upper bound $${bound.toFixed(4)} (no retries); nothing was sent\n`);
    return;
  }
  const state = { spent: 0, calls: 0, stopped: false };
  const call = withBudget(makePairingCall({ model }), { model, maxUsd, state });
  const result = { ...(await runEval({ fixture, split, call, seed })), modelId: model, spend: state.spent, stoppedByBudget: state.stopped };
  const outPath = flagValue(argv, '--out');
  if (outPath) fs.writeFileSync(path.resolve(outPath), `${JSON.stringify(result, null, 2)}\n`);
  if (outPath) {
    process.stderr.write(`${formatReport(result)}\n`);
    process.stdout.write(`${line(`${split} ${model}`, result.matcher)}; spend $${state.spent.toFixed(4)}\n`);
  } else process.stdout.write(`${formatReport(result)}\n`);
  const incomplete = incompleteMessage(result, state, maxUsd);
  if (incomplete) fail(incomplete, 1);
}

if (isInvokedAsScript(import.meta.url)) {
  main().catch((err) => { process.stderr.write(`FATAL: ${err.message}\n`); process.exitCode = 1; });
}
