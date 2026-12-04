/**
 * @fileoverview The deterministic SHARD plan for the full suite (docs/plans/ci-full-suite-sharding.md). One pure function
 * from (the test files that exist, the committed heavy-file timings, a shard count) to a partition, so `run-tests.mjs
 * --shard i/n` and the aggregate check in `full-suite.yml` derive the SAME plan from the same checkout, and a new test file
 * is placed in exactly one shard without anyone editing a list.
 *
 * Weights: a heavy file (`.test-tiers.json`) weighs its recorded `measuredMs`; every other file weighs
 * `DEFAULT_WEIGHT_MS`. Placement is greedy longest-first onto the lightest shard (ties: lowest index), over files sorted by
 * (weight desc, name asc), so the plan is a function of committed content only, never of the clock or the machine.
 *
 * @module scripts/lib/test-shards
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

/** The default test set's directories: the one definition `run-tests.mjs` also uses. */
export const TEST_DIRS = Object.freeze(['tests', 'tests/claudemd', 'tests/install']);
/**
 * Weight of a file with no recorded timing. The 55 heavy files record 1263 s; the other 1310 files were ~43% of the suite's
 * test time when the heavy list was written (docs/plans/gate-cost-slice-2.md), about 0.7 s each. A relative figure: it only
 * has to be the right order of magnitude next to the heavy files, and the measured shard times (the PR that added this) say
 * whether it is.
 */
export const DEFAULT_WEIGHT_MS = 700;

/** Every `*.test.mjs` directly inside `TEST_DIRS`, repo-relative with forward slashes, sorted. Throws on an empty set. */
export function listTestFiles({ readdir = fs.readdirSync } = {}) {
  const out = [];
  for (const d of TEST_DIRS) {
    for (const name of readdir(d)) if (name.endsWith('.test.mjs')) out.push(`${d}/${name}`);
  }
  if (out.length === 0) throw new Error('no test files found in the default directories');
  return out.sort();
}

/** `"2/4"` -> `{index: 2, count: 4}` (1-based); anything else throws. */
export function parseShardSpec(spec) {
  const m = /^([1-9]\d{0,2})\/([1-9]\d{0,2})$/.exec(String(spec ?? ''));
  if (!m) throw new Error(`--shard takes <index>/<count> such as 2/4 (got ${JSON.stringify(spec)})`);
  const index = Number(m[1]); const count = Number(m[2]);
  if (index > count) throw new Error(`--shard ${spec}: the index is above the count`);
  return { index, count };
}

/**
 * @param {{files: string[], count: number, weights?: Map<string, number>}} input
 * @returns {string[][]} `count` sorted lists; their disjoint union is exactly `files`
 */
export function planShards({ files, count, weights = new Map() }) {
  if (!Number.isInteger(count) || count < 1) throw new Error(`shard count must be a positive integer (got ${count})`);
  const unique = [...new Set(files)];
  if (unique.length !== files.length) throw new Error('the file list has duplicates');
  const w = (f) => weights.get(f) ?? DEFAULT_WEIGHT_MS;
  const order = [...unique].sort((a, b) => w(b) - w(a) || (a < b ? -1 : a > b ? 1 : 0));
  const shards = Array.from({ length: count }, () => ({ load: 0, files: [] }));
  for (const f of order) {
    let best = 0;
    for (let i = 1; i < count; i += 1) if (shards[i].load < shards[best].load) best = i;
    shards[best].files.push(f);
    shards[best].load += w(f);
  }
  return shards.map((s) => s.files.sort());
}

/** The weight map from a parsed `.test-tiers.json` (`{heavy: [{file, measuredMs}]}`). */
export function weightsFromHeavyList(list) {
  const out = new Map();
  for (const h of list?.heavy ?? []) {
    // A weight that is silently dropped would plan differently from a runner that read it, so a bad entry is an error.
    if (typeof h?.file !== 'string' || !h.file || !Number.isFinite(h.measuredMs) || h.measuredMs < 0) throw new Error(`a heavy-list entry has no usable file/measuredMs: ${JSON.stringify(h)}`);
    if (out.has(h.file)) throw new Error(`the heavy list names ${h.file} twice`);
    // 0 is a real recorded value (a DB-gated file that skipped itself): it weighs like an unmeasured file, never nothing.
    out.set(h.file, h.measuredMs > 0 ? h.measuredMs : DEFAULT_WEIGHT_MS);
  }
  return out;
}

/** The matrix a workflow declares for its shard job, as numbers, or null when it is not a plain list. */
export function matrixShards(workflow, jobId = 'shard') {
  const matrix = workflow?.jobs?.[jobId]?.strategy?.matrix;
  // exclude/include/any other axis changes which jobs GitHub expands, so the list alone would no longer say what runs: fail closed.
  if (!matrix || Object.keys(matrix).some((k) => k !== 'shard')) return null;
  const m = matrix.shard;
  return Array.isArray(m) && m.every(Number.isInteger) ? m : null;
}

/**
 * Exactly-once, both directions: every file is in one shard (not none, not two) and no shard holds a file that does not exist.
 * @returns {{ok: boolean, missing: string[], duplicated: string[], unknown: string[]}}
 */
export function verifyPartition({ files, shards }) {
  const seen = new Map();
  for (const s of shards) for (const f of s) seen.set(f, (seen.get(f) ?? 0) + 1);
  const known = new Set(files);
  const missing = files.filter((f) => !seen.has(f)).sort();
  const duplicated = [...seen].filter(([, n]) => n > 1).map(([f]) => f).sort();
  const unknown = [...seen.keys()].filter((f) => !known.has(f)).sort();
  return { ok: missing.length + duplicated.length + unknown.length === 0 && files.length > 0 && shards.length > 0, missing, duplicated, unknown };
}

/** A short fingerprint of a whole plan (every shard's files), printed by every shard and by the aggregate so two runners that planned differently are visible. */
export function planFingerprint(shards) {
  return crypto.createHash('sha256').update(JSON.stringify(shards)).digest('hex').slice(0, 12);
}

/**
 * Plan for the checkout: files from the directory, weights from `.test-tiers.json`.
 *
 * FAILS CLOSED when the weight list is unreadable or malformed. Every shard derives the plan on its own runner, so a runner that
 * silently fell back to flat weights would plan a DIFFERENT partition from its siblings, and each could validate its own slice
 * while a test ran in two shards or none. Throwing makes that runner fail, never diverge. (`.test-tiers.json` is committed, so a
 * clean checkout always has it; the heavy list's own validation lives in lib/test-tier.mjs.)
 */
export function planForCheckout({ count, readdir = fs.readdirSync, readFile = (p) => fs.readFileSync(p, 'utf8'), heavyPath = '.test-tiers.json' } = {}) {
  const files = listTestFiles({ readdir });
  let list;
  try { list = JSON.parse(readFile(heavyPath)); } catch (e) { throw new Error(`cannot read the shard weights ${heavyPath} (${e.code ?? e.message}); refusing to plan with a list other runners may not share`); }
  if (!Array.isArray(list?.heavy)) throw new Error(`${heavyPath} has no "heavy" array; refusing to plan with weights other runners may not share`);
  const weights = weightsFromHeavyList(list);
  const shards = planShards({ files, count, weights });
  return { files, shards, weights, fingerprint: planFingerprint(shards) };
}

/** The slice `run-tests.mjs --shard <spec>` runs: `{index, count, files, fingerprint}`. Throws on a bad spec or an empty slice. */
export function resolveShard(spec, opts = {}) {
  const { index, count } = parseShardSpec(spec);
  const plan = planForCheckout({ count, ...opts });
  const files = plan.shards[index - 1];
  if (files.length === 0) throw new Error(`shard ${index}/${count} is empty`);
  return { index, count, files, fingerprint: plan.fingerprint };
}
