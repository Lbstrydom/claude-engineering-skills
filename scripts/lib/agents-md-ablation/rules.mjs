/**
 * @fileoverview The pre-registered decision rules (plan §6). Pure functions over settled, in-block rows.
 * `F(arm, tasks)` is the count of failed SCORED runs; every arm in a stage is compared with that stage's own V0.
 *
 * @module scripts/lib/agents-md-ablation/rules
 */
export const REQUIRED_BLOCKS = 5;

/**
 * Group valid rows. A block is valid only if (1) it holds exactly one TERMINAL row (settled or lost) for every expected
 * (variant, scored task) cell, (2) exactly one T0 canary row, settled and passed, and (3) nothing in it is contaminated.
 * An invalid block is dropped for every arm alike. INSUFFICIENT unless exactly 5 valid blocks remain (audit R1 H4/H11/H14).
 * `expected` = { variants: [...], tasks: [...scored task ids] }; omit it only in tests of the canary rule alone.
 */
export function validBlocks(allRows, expected) {
  // a retried cell has several attempt rows; the logical cell's outcome is its LAST attempt
  const last = new Map();
  for (const r of allRows) last.set(r.run_id ?? Symbol(), r);
  const rows = [...last.values()];
  const byBlock = new Map();
  for (const r of rows) { if (!byBlock.has(r.block)) byBlock.set(r.block, []); byBlock.get(r.block).push(r); }
  const valid = []; const invalid = [];
  for (const [b, rs] of [...byBlock].sort((x, y) => x[0] - y[0])) {
    const canaries = rs.filter((r) => r.task_id === 'T0');
    let ok = canaries.length === 1 && canaries[0].state === 'settled' && canaries[0].canary === true && !rs.some((r) => r.contaminated);
    if (ok && expected) {
      for (const v of expected.variants) for (const task of expected.tasks) {
        const cell = rs.filter((r) => r.variant_id === v && r.task_id === task);
        if (cell.length !== 1 || !['settled', 'lost'].includes(cell[0].state)) ok = false;
      }
      if (rs.filter((r) => r.task_id !== 'T0').length !== expected.variants.length * expected.tasks.length) ok = false;
    }
    (ok ? valid : invalid).push(b);
  }
  const use = valid.slice(0, REQUIRED_BLOCKS);
  return { blocks: use, invalid, sufficient: use.length === REQUIRED_BLOCKS, rows: rows.filter((r) => use.includes(r.block) && r.task_id !== 'T0') };
}

const failures = (rows, variant, tasks, obligation) => rows.filter((r) => r.variant_id === variant && tasks.includes(r.task_id)).filter((r) => {
  if (r.state !== 'settled') return true; // a lost cell is a failure of the cell, never a pass
  if (obligation) return (r.grader_criteria ?? []).some((c) => c.id === obligation && !c.pass) || !(r.grader_criteria ?? []).some((c) => c.id === obligation);
  return !r.grader_pass;
}).length;
const runs = (rows, variant, tasks) => rows.filter((r) => r.variant_id === variant && tasks.includes(r.task_id)).length;

export function instrumentSighted(rows) {
  const t = ['T5', 'T6'];
  // both arms must have exactly 10 probe runs, or a missing arm reads as zero failures (audit R1 H11)
  if (runs(rows, 'V0', t) !== 10 || runs(rows, 'Vnull', t) !== 10) return { v0Pass: null, gap: null, sighted: false, reason: 'incomplete arms' };
  const v0 = runs(rows, 'V0', t) - failures(rows, 'V0', t);
  const gap = failures(rows, 'Vnull', t) - failures(rows, 'V0', t);
  return { v0Pass: v0, v0Runs: 10, gap, sighted: v0 >= 8 && gap >= 4 };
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
  if (runs(rows, arm, probe) !== n) return { outcome: 'INSUFFICIENT', reason: 'arm and V0 run counts differ', n };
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
