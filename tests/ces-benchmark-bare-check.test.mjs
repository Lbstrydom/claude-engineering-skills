import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOGUE, selectProblems } from '../scripts/lib/ces-benchmark/freeze.mjs';
import { SETTINGS } from '../scripts/lib/ces-benchmark/settings.mjs';
import { BARE_SETTINGS, STAGE, bareOutcome, barePlan, bareProblems } from '../scripts/lib/ces-benchmark/bare-check.mjs';
import { runStage } from '../scripts/lib/ces-benchmark/campaign.mjs';
import { rowsSetDefects } from '../scripts/lib/ces-benchmark/rows.mjs';
import { BARE_CHECKS, REQUIRED_CHECKS } from '../scripts/lib/ces-benchmark/stage0.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('bare-check takes the next five problems and none of the Stage 2 or rehearsal ones', () => {
  const stage2 = selectProblems(CATALOGUE, SETTINGS.selection.salt, SETTINGS.selection.quotas).map((p) => p.name);
  const mine = bareProblems();
  assert.deepEqual(mine.map((p) => p.name).sort(), ['dag_execution', 'eve_jump_planner', 'eve_route_planner', 'trajectory_api', 'xjq']);
  assert.deepEqual(mine.map((p) => p.difficulty).sort(), ['easy', 'hard', 'medium', 'medium', 'medium']);
  for (const p of mine) {
    assert.ok(!stage2.includes(p.name), p.name);
    assert.notEqual(p.name, SETTINGS.rehearsal.name);
  }
  assert.equal(mine.reduce((n, p) => n + p.steps, 0), 19);
});

test('bare-check keeps the Bare side of Stage 1 and changes only cap, run cap and problems', () => {
  for (const k of ['modelProfile', 'modelProfiles', 'effort', 'pins', 'stepLimitSeconds', 'outputTokenLimit', 'allowedHosts']) {
    assert.deepEqual(BARE_SETTINGS[k], SETTINGS[k], k);
  }
  assert.equal(BARE_SETTINGS.stages[STAGE].capUsd, 10);
  assert.ok(!BARE_CHECKS.includes('paid-path'));
  assert.equal(BARE_CHECKS.length, REQUIRED_CHECKS.length);
});

test('the $10 cap holds: a run whose cap does not fit is never started', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bare-check-'));
  const started = [];
  const out = await runStage({
    plan: barePlan(), capUsd: 10, settings: BARE_SETTINGS, ledgerFile: path.join(dir, 'ledger.jsonl'), readSpend: () => [],
    execute: async (r) => { started.push(r.runId); return { state: 'complete', reason: 'ok', chargedUsd: r.capUsd }; },
  });
  assert.equal(out.moneyOut, true);
  assert.ok(out.spentUsd <= 10);
  assert.ok(started.length < 5);
  await assert.rejects(runStage({ plan: barePlan(), capUsd: 10.01, settings: BARE_SETTINGS, ledgerFile: path.join(dir, 'x', 'ledger.jsonl'), readSpend: () => [], execute: async () => ({}) }));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

test('a problem\'s own test package is no scorer change; a different version of a shared one is', () => {
  const row = (problem, scorerVersions) => ({ status: 'scored', problem, scorerVersions });
  const base = { python: '3.12.16', pytest: '9.2.0' };
  assert.deepEqual(rowsSetDefects([row('a', base), row('b', { ...base, lxml: '6.2.1' })]), []);
  assert.equal(rowsSetDefects([row('a', base), row('b', { ...base, pytest: '9.3.0' })]).length, 1);
  assert.equal(rowsSetDefects([row('a', base), row('a', { ...base, lxml: '6.2.1' })]).length, 1);
});

const plan = barePlan();
const rowsFor = (solvedPerProblem, extra = {}) => plan.flatMap((r, i) => Array.from({ length: r.steps }, (_, s) => (
  { runId: r.runId, iso: s < solvedPerProblem[i] ? 1 : 0, core: 1, partial: 0.5, reasonCode: 'ok', ...extra[r.problem] })));
const verdictOf = (rows, controlFailures = []) => bareOutcome({ plan, rows, controlFailures });

test('the rule: below 10% no Stage 2, from 20% possible, between unclear; equal weight per problem', () => {
  assert.equal(verdictOf(rowsFor([0, 0, 0, 0, 0])).verdict, 'no-stage-2');
  // plan order: 5, 5, 3, 3, 3 steps
  assert.equal(verdictOf(rowsFor([5, 0, 0, 0, 0])).verdict, 'stage-2-possible');
  assert.equal(verdictOf(rowsFor([0, 0, 0, 0, 0])).isoShare, 0);
  const between = verdictOf(rowsFor([2, 0, 0, 0, 0]));
  assert.ok(Math.abs(between.isoShare - 0.08) < 1e-9);
  assert.equal(between.verdict, 'no-stage-2');
  assert.equal(verdictOf(rowsFor([3, 0, 0, 0, 0])).verdict, 'unclear');   // 12%
  assert.equal(verdictOf(rowsFor([5, 0, 0, 0, 0]), ['controls failed']).verdict, 'unclear');
});

test('a row without its scores is not read as unsolved, and a capped run stays capped with rows missing', () => {
  const rows = rowsFor([0, 0, 0, 0, 0], { [plan[0].problem]: { iso: undefined }, [plan[1].problem]: { iso: null } });
  const out = verdictOf(rows);
  assert.deepEqual(out.problems.slice(0, 2).map((p) => [p.state, p.isoShare]), [['no-result', null], ['no-result', null]]);
  assert.equal(out.verdict, 'unclear');
  const short = rowsFor([0, 0, 0, 0, 0], { [plan[0].problem]: { reasonCode: 'spend-limit' } }).filter((r, i) => i !== 0);
  assert.equal(verdictOf(short).problems[0].state, 'capped');
});

test('a capped run is reported as capped and left out, and under 4 complete problems is unclear', () => {
  const capped = Object.fromEntries([plan[0].problem, plan[1].problem].map((p) => [p, { reasonCode: 'spend-limit' }]));
  const one = bareOutcome({ plan, rows: rowsFor([0, 0, 0, 0, 0], { [plan[0].problem]: { reasonCode: 'spend-limit' } }), controlFailures: [] });
  assert.equal(one.completeProblems, 4);
  assert.equal(one.problems[0].state, 'capped');
  assert.equal(one.verdict, 'no-stage-2');
  const two = verdictOf(rowsFor([0, 0, 0, 0, 0], capped));
  assert.equal(two.completeProblems, 3);
  assert.equal(two.verdict, 'unclear');
  assert.equal(verdictOf(rowsFor([0, 0, 0, 0, 0]).filter((r) => r.runId !== plan[0].runId && r.runId !== plan[1].runId)).verdict, 'unclear');
});
