/**
 * @fileoverview The pre-registered decision rules (plan §6). Pure functions over settled, in-block rows.
 * `F(arm, tasks)` is the count of failed SCORED runs; every arm in a stage is compared with that stage's own V0.
 *
 * @module scripts/lib/agents-md-ablation/rules
 */
export const REQUIRED_BLOCKS = 5;

/** Group valid rows: drop incomplete blocks (T0 canary miss) for every arm alike; INSUFFICIENT unless exactly 5 valid blocks remain. */
export function validBlocks(rows) {
  const byBlock = new Map();
  for (const r of rows) { if (!byBlock.has(r.block)) byBlock.set(r.block, []); byBlock.get(r.block).push(r); }
  const valid = [];
  for (const [b, rs] of [...byBlock].sort((x, y) => x[0] - y[0])) {
    const canary = rs.find((r) => r.task_id === 'T0');
    const complete = canary && canary.state === 'settled' && canary.canary === true && !rs.some((r) => r.contaminated);
    if (complete) valid.push(b);
  }
  const use = valid.slice(0, REQUIRED_BLOCKS);
  return { blocks: use, sufficient: use.length === REQUIRED_BLOCKS, rows: rows.filter((r) => use.includes(r.block) && r.task_id !== 'T0') };
}

const failures = (rows, variant, tasks, obligation) => rows.filter((r) => r.variant_id === variant && tasks.includes(r.task_id)).filter((r) => {
  if (r.state !== 'settled') return true; // a lost cell is a failure of the cell, never a pass
  if (obligation) return (r.grader_criteria ?? []).some((c) => c.id === obligation && !c.pass) || !(r.grader_criteria ?? []).some((c) => c.id === obligation);
  return !r.grader_pass;
}).length;
const runs = (rows, variant, tasks) => rows.filter((r) => r.variant_id === variant && tasks.includes(r.task_id)).length;

export function instrumentSighted(rows) {
  const t = ['T5', 'T6'];
  const v0 = runs(rows, 'V0', t) - failures(rows, 'V0', t);
  const gap = failures(rows, 'Vnull', t) - failures(rows, 'V0', t);
  return { v0Pass: v0, v0Runs: runs(rows, 'V0', t), gap, sighted: runs(rows, 'V0', t) === 10 && v0 >= 8 && gap >= 4 };
}

/** One-sided Fisher exact p that `arm` fails at least as often as observed vs V0 (hypergeometric tail). */
export function fisherOneSided(failA, nA, failB, nB) {
  const N = nA + nB; const K = failA + failB;
  const lf = (n) => { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; };
  const lc = (n, k) => lf(n) - lf(k) - lf(n - k);
  let p = 0;
  for (let x = failA; x <= Math.min(K, nA); x++) if (K - x <= nB) p += Math.exp(lc(K, x) + lc(N - K, nA - x) - lc(N, nA));
  return p;
}

/** Bundle rule (necessary, never sufficient): F(arm, P) <= F(V0, P) + 1, with V0 baseline sufficiency (>= 8/10 on the probe set). */
export function bundleRule(rows, arm, probe, minV0 = 0.8) {
  const n = runs(rows, 'V0', probe);
  const fV0 = failures(rows, 'V0', probe); const fArm = failures(rows, arm, probe);
  if (n === 0 || (n - fV0) / n < minV0) return { outcome: 'INSUFFICIENT', fV0, fArm, n };
  return { outcome: fArm <= fV0 + 1 ? 'PASS' : 'FAIL', fV0, fArm, n, fisherP: fisherOneSided(fArm, runs(rows, arm, probe), fV0, n) };
}

/** Rule O: per covered obligation. Equal failure counts authorise a cut; one extra failure blocks; V0 must pass >= 4/5. */
export function ruleO(rows, arm, task, obligation, bundleOutcome) {
  const nV0 = runs(rows, 'V0', [task]); const nArm = runs(rows, arm, [task]);
  const fV0 = failures(rows, 'V0', [task], obligation); const fArm = failures(rows, arm, [task], obligation);
  if (bundleOutcome !== 'PASS') return { outcome: 'KEEP', why: `bundle ${bundleOutcome}`, fV0, fArm };
  if (nV0 !== 5 || nArm !== 5) return { outcome: 'INSUFFICIENT', why: 'n != 5', fV0, fArm };
  if (nV0 - fV0 < 4) return { outcome: 'INSUFFICIENT', why: 'V0 baseline < 4/5', fV0, fArm };
  return fArm <= fV0 ? { outcome: 'CUT', fV0, fArm, fisherP: fisherOneSided(fArm, nArm, fV0, nV0) } : { outcome: 'KEEP', why: 'extra failure', fV0, fArm };
}
