/**
 * @fileoverview The decision rules of docs/plans/ces-benchmark.md §6, as pure functions. The unit is the problem,
 * never the step.
 *
 * @module scripts/lib/ces-benchmark/analysis
 */

const EPS = 1e-9;                  // sums and thresholds: +10 points and -5.0 points must land exactly
export const WIN_POINTS = 0.10;
export const CORE_FLOOR = -0.05;
export const P_LIMIT = 0.05;
export const MIN_PROBLEMS = 8;

// two-sided 95% t critical values, df 1..30
const T95 = [
  12.7062, 4.3027, 3.1824, 2.7764, 2.5706, 2.4469, 2.3646, 2.3060, 2.2622, 2.2281,
  2.2010, 2.1788, 2.1604, 2.1448, 2.1314, 2.1199, 2.1098, 2.1009, 2.0930, 2.0860,
  2.0796, 2.0739, 2.0687, 2.0639, 2.0595, 2.0555, 2.0518, 2.0484, 2.0452, 2.0423,
];

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function share(rows, field) {
  const values = rows.map((r) => r[field]);
  if (values.some((v) => v !== 0 && v !== 1)) throw new Error(`a row has no ${field} score`);
  return mean(values);
}

/**
 * One difference per problem from the usable pair: both sides complete in the same attempt (the latest such one).
 * A problem without such a pair, or with unequal step counts, is listed in `excluded` and left out on both sides.
 */
export function problemDiffs(rows) {
  const problems = new Map();
  for (const r of rows) {
    if (!problems.has(r.problem)) problems.set(r.problem, new Map());
    const attempts = problems.get(r.problem);
    if (!attempts.has(r.attempt)) attempts.set(r.attempt, { ces: [], bare: [] });
    if (r.runState === 'complete') attempts.get(r.attempt)[r.side].push(r);
  }
  const pairs = [];
  const excluded = [];
  for (const [problem, attempts] of problems) {
    const usable = [...attempts].filter(([, s]) => s.ces.length && s.bare.length).sort((a, b) => b[0] - a[0])[0];
    if (!usable) { excluded.push({ problem, why: 'no-complete-pair' }); continue; }
    const [attempt, { ces, bare }] = usable;
    if (ces.length !== bare.length) { excluded.push({ problem, why: 'unequal-step-counts' }); continue; }
    const c = share(ces, 'iso');
    const b = share(bare, 'iso');
    pairs.push({ problem, attempt, steps: ces.length, ces: c, bare: b, diff: c - b,
      coreDiff: share(ces, 'core') - share(bare, 'core') });
  }
  return { pairs, excluded };
}

/**
 * Exact sign-flip test: the share of all 2^n sign patterns whose sum is at least the observed one. Ties count.
 * `direction` 'loses' reverses the signs first.
 */
export function signFlipP(diffs, direction = 'wins') {
  if (direction !== 'wins' && direction !== 'loses') throw new Error(`unknown direction ${direction}`);
  const d = direction === 'loses' ? diffs.map((x) => -x) : diffs;
  if (!d.length) return null;
  if (d.length > 24) throw new Error('signFlipP: too many problems to enumerate');
  const observed = d.reduce((a, b) => a + b, 0);
  const patterns = 2 ** d.length;
  let atLeast = 0;
  for (let m = 0; m < patterns; m++) {
    let sum = 0;
    for (let i = 0; i < d.length; i++) sum += (m >> i) & 1 ? d[i] : -d[i];
    if (sum >= observed - EPS) atLeast++;
  }
  return atLeast / patterns;
}

/** Descriptive 95% t interval over the problem differences; null with fewer than two. */
export function tInterval95(diffs) {
  const n = diffs.length;
  if (n < 2) return null;
  if (n - 1 > T95.length) throw new Error('tInterval95: no critical value beyond 30 degrees of freedom');
  const m = mean(diffs);
  const sd = Math.sqrt(diffs.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1));
  const half = T95[n - 2] * (sd / Math.sqrt(n));
  return { mean: m, lower: m - half, upper: m + half, df: n - 1 };
}

/** Equal-weight mean Core difference; exactly -5.0 points still passes. */
export function coreGuardrail(pairs) {
  const m = mean(pairs.map((p) => p.coreDiff));
  return { mean: m, pass: m != null && m >= CORE_FLOOR - EPS };
}

/**
 * The verdict. Nothing is computed before the stage ends.
 * @param {object} input
 * @param {object[]} input.rows - every row of the stage (complete runs)
 * @param {boolean} input.stageEnded
 * @param {boolean} input.moneyOut - the money ran out before every planned pair was attempted
 * @param {string[]} input.controlFailures - names of failed controls; an empty list means all passed
 * @param {number} [input.stoppedForPersonShare] - §8: share of CES steps that stopped to ask a question
 */
export function verdict({ rows, stageEnded, moneyOut, controlFailures, stoppedForPersonShare = 0 }) {
  if (stageEnded !== true) throw new Error('verdict: nothing is computed before the stage ends');
  if (typeof moneyOut !== 'boolean' || !Array.isArray(controlFailures)) {
    throw new Error('verdict: moneyOut and controlFailures must be stated');
  }
  const { pairs, excluded } = problemDiffs(rows);
  const scored = new Set(pairs.map((x) => `${x.problem}#${x.attempt}`));   // only the attempts the scores come from
  const started = rows.filter((r) => r.side === 'ces' && r.runState === 'complete' && r.started === true && scored.has(`${r.problem}#${r.attempt}`));
  const ran = started.filter((r) => r.auditEvidence === 'ran').length;
  const reasons = [];
  if (moneyOut) reasons.push('money-ran-out');
  if (pairs.length < MIN_PROBLEMS) reasons.push('fewer-than-8-problems');
  if (!started.length) reasons.push('no-ces-step-started');
  else if (ran * 5 < started.length * 4) reasons.push('audit-coverage-below-80');
  if (controlFailures.length) reasons.push('control-failed');
  if (stoppedForPersonShare > 0.2) reasons.push('stopped-for-a-person');

  const diffs = pairs.map((p) => p.diff);
  const meanDiff = mean(diffs);
  const p = signFlipP(diffs, 'wins');
  const pLoses = signFlipP(diffs, 'loses');
  const core = coreGuardrail(pairs);
  let outcome = 'NO CLEAR RESULT';
  if (reasons.length) outcome = 'UNMEASURED';
  else if (meanDiff >= WIN_POINTS - EPS && p <= P_LIMIT && core.pass) outcome = 'CES WINS';
  else if (meanDiff <= -WIN_POINTS + EPS && pLoses <= P_LIMIT) outcome = 'CES LOSES';
  return { verdict: outcome, reasons, n: pairs.length, meanDiff, p, pLoses, core, interval: tInterval95(diffs),
    auditCoverage: { started: started.length, ran }, pairs, excluded };
}
