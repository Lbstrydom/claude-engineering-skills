/**
 * @fileoverview The Bare-only check (docs/plans/ces-benchmark.md, "Bare-only check"): does plain Claude Code solve
 * enough whole steps for Stage 2 to be worth running? Its problems, caps and decision rule, as values and pure
 * functions. It reuses the campaign, gateway and scorer of the benchmark; only this file says what differs.
 *
 * @module scripts/lib/ces-benchmark/bare-check
 */
import { SETTINGS, deepFreeze } from './settings.mjs';
import { CATALOGUE, selectProblems } from './freeze.mjs';

export const STAGE = 'bare-check';

/** Problems taken from the same seeded order, directly after the ones Stage 2 takes. */
const NEXT = Object.freeze({ easy: 1, medium: 3, hard: 1 });

/** The Stage 1 settings with this check's cap, run cap, problem count and rule. Model, effort, images and pins unchanged. */
export const BARE_SETTINGS = deepFreeze({
  ...SETTINGS,
  stages: { [STAGE]: { capUsd: 10 } },
  runCapPerStepUsd: { bare: 0.9 },
  bareCheck: {
    next: NEXT,
    rule: { noStage2Below: 0.10, possibleFrom: 0.20, minProblems: 4, figure: 'mean over problems of the share of steps solved (ISO)' },
  },
});

/** The five problems: per difficulty, the ones after Stage 2's quota in the seeded order. */
export function bareProblems(catalogue = CATALOGUE, settings = SETTINGS) {
  const { salt, quotas } = settings.selection;
  const upTo = (n) => selectProblems(catalogue, salt, n);
  const taken = new Set(upTo(quotas).map((p) => p.name));
  const all = upTo(Object.fromEntries(Object.entries(NEXT).map(([d, n]) => [d, quotas[d] + n])));
  return all.filter((p) => !taken.has(p.name) && p.name !== settings.rehearsal.name);
}

/** One Bare run per problem, the longest first, so the runs with the largest caps start while the most money is free. */
export function barePlan(problems = bareProblems(), settings = BARE_SETTINGS) {
  return [...problems].sort((a, b) => b.steps - a.steps).map((p) => ({
    runId: `${p.name}-bare`, stage: STAGE, problem: p.name, side: 'bare', steps: p.steps, unit: p.name, sideOrder: 1,
    capUsd: settings.runCapPerStepUsd.bare * p.steps,
  }));
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * The check's figure and verdict. A problem is complete when it has a scored or not-reached row for every step and
 * its run did not hit a spending cap; a capped run is reported as capped and never counted as a failure to solve.
 * A row without its scores is never read as 0: the problem has no result.
 *
 * @param {object} input
 * @param {object[]} input.plan
 * @param {object[]} input.rows - rows of the usable attempts
 * @param {string[]} input.controlFailures
 */
export function bareOutcome({ plan, rows, controlFailures, settings = BARE_SETTINGS }) {
  const { rule } = settings.bareCheck;
  const problems = plan.map((r) => {
    const mine = rows.filter((x) => x.runId === r.runId);
    const capped = mine.some((x) => x.reasonCode === 'spend-limit');
    const measured = mine.length === r.steps && mine.every((x) => Number.isFinite(x.iso) && Number.isFinite(x.core));
    const state = capped ? 'capped' : measured ? 'complete' : 'no-result';
    // a not-reached step has no partial score: it passed nothing
    const share = (k) => (measured ? mean(mine.map((x) => (k === 'partial' ? x[k] ?? 0 : x[k]))) : null);
    return { problem: r.problem, steps: r.steps, state, isoShare: share('iso'), coreShare: share('core'), partialShare: share('partial') };
  });
  const complete = problems.filter((p) => p.state === 'complete');
  const isoShare = mean(complete.map((p) => p.isoShare));
  let verdict = 'unclear';
  if (complete.length >= rule.minProblems && !controlFailures.length) {
    if (isoShare < rule.noStage2Below - 1e-9) verdict = 'no-stage-2';
    else if (isoShare >= rule.possibleFrom - 1e-9) verdict = 'stage-2-possible';
  }
  return {
    verdict, isoShare, coreShare: mean(complete.map((p) => p.coreShare)), partialShare: mean(complete.map((p) => p.partialShare)),
    completeProblems: complete.length, problems, note: 'one run per problem: a rough figure',
  };
}
