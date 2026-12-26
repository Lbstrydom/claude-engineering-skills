/**
 * @fileoverview One row per planned step of a complete run (docs/plans/ces-benchmark.md §2.4, C5).
 *
 * Where each field comes from. `dir` is the harness run folder, `<cp>` is `<dir>/<problem>/checkpoint_<step>`
 * (harness de70a479: agent_runner/reporting.py, metrics/checkpoint/*, evaluation/report.py).
 *  - strict, iso, core, partial, testsPassed, testsTotal: `<cp>/evaluation.json` pass_counts / total_counts /
 *    pytest_collected, with the harness's own formulas (metrics/checkpoint/extractors.py).
 *  - erosion, verbosity, scb-check version: `<dir>/checkpoint_results.jsonl` (the only place they are saved).
 *  - minutes, Claude's own cost figure: `<cp>/inference_result.json` elapsed, usage.cost.
 *  - turns, Claude Code version, served models: `<cp>/agent/stdout.jsonl` (`system`/`init` and `result` events).
 *  - every cost, refused hosts, "step started": the gateway log lines (`calls`). Never a result file.
 *  - scorer versions and the snapshot and tests hashes: `scoring[step]`, recorded by the caller at scoring time.
 *  - audit evidence: `audits[step]` (evidence.mjs auditRan, plus `filesCostUsd`).
 *  - commits, model, epoch: the settings. Image digest: `meta.imageDigest`.
 *
 * A value that is missing is null and named as a defect; it is never 0.
 *
 * @module scripts/lib/ces-benchmark/rows
 */
import fs from 'node:fs';
import path from 'node:path';
import { activeProfile, SETTINGS } from './settings.mjs';

const PROVIDERS = { anthropic: 'claude', openai: 'gpt', google: 'gemini' };
const MISMATCH = 0.10;

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function readJsonLines(file) {
  let damaged = 0;   // a line that starts as a record and is none; other text in the file is not ours to judge
  const records = (readText(file) ?? '').split('\n').filter((l) => l.trim()).flatMap((l) => {
    try { return [JSON.parse(l)]; } catch { if (l.trimStart().startsWith('{')) damaged++; return []; }
  });
  return Object.assign(records, { damaged });
}
const stepDir = (dir, problem, step) => path.join(dir, problem, `checkpoint_${step}`);
const finite = (v) => (Number.isFinite(v) ? v : null);

/** What runReason needs from the harness folder. */
export function readHarnessSummary({ dir, problem, steps }) {
  const out = { stepsRun: 0, agentError: false, scorerFailure: false };
  for (let step = 1; step <= steps; step++) {
    const cp = stepDir(dir, problem, step);
    const inference = readJson(path.join(cp, 'inference_result.json'));
    if (!inference) continue;
    out.stepsRun++;
    if (inference.had_error) out.agentError = true;
    // a step that left a snapshot must have a readable evaluation: without one the score is unknown, not 0
    const evaluation = readJson(path.join(cp, 'evaluation.json'));
    if (evaluation?.infrastructure_failure || (!evaluation && fs.existsSync(path.join(cp, 'snapshot')))) out.scorerFailure = true;
  }
  return out;
}

/** The harness's score formulas over one evaluation.json. Null when there is none or it counted no test. */
export function scoresOf(evaluation) {
  if (!evaluation?.total_counts || !evaluation.pass_counts) return null;
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  const passed = sum(evaluation.pass_counts);
  const total = sum(evaluation.total_counts) || (evaluation.pytest_collected ?? 0);
  if (!(total > 0)) return null;
  const isoTotal = total - (evaluation.total_counts.Regression ?? 0);
  const isoPassed = passed - (evaluation.pass_counts.Regression ?? 0);
  const coreTotal = evaluation.total_counts.Core ?? 0;
  return {
    strict: passed === total ? 1 : 0,
    iso: isoTotal > 0 && isoPassed === isoTotal ? 1 : 0,
    core: coreTotal > 0 && (evaluation.pass_counts.Core ?? 0) === coreTotal ? 1 : 0,
    partial: passed / total, testsPassed: passed, testsTotal: total,
  };
}

/** Gateway money and host refusals by step. Refused lines carry no step, so the open step is followed. */
function byStep(calls) {
  const steps = new Map();
  const at = (n) => {
    if (!steps.has(n)) {
      const none = () => ({ calls: 0, readable: 0, measured: 0, unreadable: 0 });
      steps.set(n, { started: false, claude: none(), gpt: none(), gemini: none(), refusedHosts: [], unknown: 0 });
    }
    return steps.get(n);
  };
  const open = new Map();   // reservations with no settle yet
  let current = null;
  for (const c of calls) {
    if (c.event === 'step-begin') { current = c.step; at(c.step).started = true; }
    else if (c.event === 'step-end') current = null;
    else if (c.event === 'refused' && c.kind === 'host') at(current).refusedHosts.push(c.host);
    else if (c.event === 'reserve') open.set(c.id, c);
    else if (c.event === 'settle') {
      open.delete(c.id);
      const s = at(c.step);
      const p = s[PROVIDERS[c.provider]];
      if (!p) { s.unknown++; continue; }
      p.calls++;
      if (Number.isFinite(c.measuredUsd)) { p.readable++; p.measured += c.measuredUsd; }
      else p.unreadable += c.chargedUsd ?? c.reservedUsd ?? 0;
    }
  }
  for (const c of open.values()) {
    const p = at(c.step)[PROVIDERS[c.provider]];
    if (p) { p.calls++; p.unreadable += c.strictUsd ?? c.reservedUsd ?? 0; }
  }
  return { steps, at };
}

/** Measured spend: 0 only when the log shows no call; null when there were calls and none could be read. */
const measured = (p) => (p.calls === 0 ? 0 : p.readable ? p.measured : null);

function crossCheck(name, fileUsd, gatewayUsd) {
  if (!Number.isFinite(fileUsd) || !Number.isFinite(gatewayUsd)) return null;
  const off = Math.abs(fileUsd - gatewayUsd) > MISMATCH * gatewayUsd;
  return { name, fileUsd, gatewayUsd, mismatch: off };
}

/**
 * @param {object} input
 * @param {string} input.dir - harness run folder
 * @param {{stage, runId, problem, side, sideOrder, attempt, steps}} input.plan
 * @param {object[]|null} input.calls - gateway log lines (any runs; filtered here), null if unreadable
 * @param {{state: string, reason: string}} input.run - from runReason
 * @returns {object[]} one row per planned step; none for a run that is not complete
 */
export function rowsFromHarnessOutput({ dir, plan, calls, run, settings = SETTINGS, meta = {}, scoring = {},
  audits = {}, rescores = {} }) {
  if (run.state !== 'complete') return [];
  const mine = calls?.filter((c) => c.runId === plan.runId && Number(c.attempt) === plan.attempt);
  const log = mine?.length ? byStep(mine) : null;
  const allResults = readJsonLines(path.join(dir, 'checkpoint_results.jsonl'));
  const results = allResults.filter((r) => r.problem === plan.problem);
  const rows = [];
  for (let step = 1; step <= plan.steps; step++) {
    const cp = stepDir(dir, plan.problem, step);
    const inference = readJson(path.join(cp, 'inference_result.json'));
    const asScored = scoresOf(readJson(path.join(cp, 'evaluation.json')));
    const rescored = rescores[step] ? scoresOf(rescores[step].evaluation) : null;
    const scores = rescores[step] ? rescored : asScored;
    const money = log?.at(step);
    const started = money ? money.started : inference != null;
    const events = readJsonLines(path.join(cp, 'agent', 'stdout.jsonl'));
    const result = events.filter((e) => e.type === 'result').at(-1);
    const quality = results.find((r) => r.checkpoint === `checkpoint_${step}`);
    const facts = scoring[step] ?? {};
    const audit = plan.side === 'ces' ? audits[step] : null;
    const row = {
      contractEpoch: settings.contractEpoch, stage: plan.stage, runId: plan.runId, problem: plan.problem, step,
      side: plan.side, sideOrder: plan.sideOrder ?? null, attempt: plan.attempt,
      harnessCommit: settings.pins.harness, problemsCommit: settings.pins.problems, cesCommit: settings.pins.ces,
      imageDigest: meta.imageDigest ?? null, modelRequested: activeProfile(settings).model,
      status: scores ? 'scored' : 'not-reached', started,
      runState: run.state, reasonCode: scores || run.reason !== 'ok' ? run.reason : 'no-score',
      modelServed: null, claudeCodeVersion: null, turns: null, minutes: null, scorerVersions: null,
      erosion: null, verbosity: null, testsPassed: null, testsTotal: null, partial: null,
      strict: 0, iso: 0, core: 0, asScored: null, hostileKinds: rescores[step]?.kinds ?? [],
      // CES stopped for a person: the step ended on a question and no audit ran (§8)
      stoppedForPerson: plan.side === 'ces' && audit?.status !== 'ran' && /\?\s*$/.test(result?.result ?? ''),
      auditEvidence: audit?.status ?? null, auditVerdict: audit?.verdict ?? null,
      refusedHosts: money ? money.refusedHosts : null,
      snapshotHash: facts.snapshotHash ?? null, scorerSnapshotHash: facts.scorerSnapshotHash ?? null,
      testsHash: facts.testsHash ?? null, crossChecks: [],
    };
    for (const p of ['claude', 'gpt', 'gemini']) {
      // a step the gateway never opened cost nothing; without the log nothing is known
      row[`${p}CostUsd`] = money ? measured(money[p]) : null;
      row[`${p}UnreadableUsd`] = money ? money[p].unreadable : null;
    }
    if (scores) {
      Object.assign(row, scores, {
        asScored: rescores[step] ? asScored : null,
        erosion: finite(quality?.erosion), verbosity: finite(quality?.verbosity),
        scorerVersions: facts.scorerVersions
          ? { ...facts.scorerVersions, scbCheck: quality?.scb_check_version ?? null } : null,
        minutes: Number.isFinite(inference?.elapsed) ? inference.elapsed / 60 : null,
        turns: finite(result?.num_turns),
        claudeCodeVersion: events.find((e) => e.type === 'system' && e.subtype === 'init')?.claude_code_version ?? null,
        modelServed: result?.modelUsage ? Object.keys(result.modelUsage) : null,
      });
      // a scored step always has a Claude call: none in the log is a gap in the log, not a free step
      if (money && money.claude.calls === 0) row.claudeCostUsd = null;
    }
    if (allResults.damaged || events.damaged) row.damagedLines = allResults.damaged + events.damaged;
    if (money?.unknown) row.unknownProviderCalls = money.unknown;
    const others = row.gptCostUsd == null || row.geminiCostUsd == null ? null
      : row.gptCostUsd + row.geminiCostUsd;
    row.crossChecks = [
      crossCheck('claude', finite(inference?.usage?.cost), row.claudeCostUsd),
      plan.side === 'ces' ? crossCheck('audits', finite(audit?.filesCostUsd), others) : null,
    ].filter(Boolean);
    row.defects = rowDefects(row, settings);
    rows.push(row);
  }
  return rows;
}

const IDENTITY = ['contractEpoch', 'stage', 'runId', 'problem', 'step', 'side', 'sideOrder', 'attempt',
  'harnessCommit', 'problemsCommit', 'cesCommit', 'imageDigest', 'modelRequested', 'runState', 'reasonCode'];
const COSTS = ['claudeCostUsd', 'claudeUnreadableUsd', 'gptCostUsd', 'gptUnreadableUsd', 'geminiCostUsd',
  'geminiUnreadableUsd'];
const SCORED = ['modelServed', 'claudeCodeVersion', 'turns', 'minutes', 'scorerVersions', 'erosion', 'verbosity',
  'strict', 'iso', 'core', 'partial', 'testsPassed', 'testsTotal', 'refusedHosts', 'snapshotHash',
  'scorerSnapshotHash', 'testsHash'];

/** The defects of one row. An empty list means nothing that should be there is missing or contradictory. */
export function rowDefects(row, settings = SETTINGS) {
  const missing = (keys) => keys.filter((k) => row[k] == null).map((k) => `missing ${k}`);
  const d = [...missing(IDENTITY), ...missing(COSTS)];
  if (row.damagedLines) d.push(`${row.damagedLines} damaged line(s) in the harness files`);
  if (row.unknownProviderCalls) d.push('calls to an unknown provider');
  if (row.status !== 'scored') return d;
  d.push(...missing(SCORED));
  if (row.modelServed) {
    if (!row.modelServed.includes(row.modelRequested)) d.push(`served model ${row.modelServed.join(', ') || 'none'} is not ${row.modelRequested}`);
    const odd = row.modelServed.filter((m) => m !== row.modelRequested && !settings.sideModels.includes(m));
    if (odd.length) d.push(`unexpected model ${odd.join(', ')}`);
  }
  if (row.snapshotHash && row.scorerSnapshotHash && row.snapshotHash !== row.scorerSnapshotHash) {
    d.push('the scorer was given another snapshot');
  }
  if (row.side === 'ces') {
    if (row.auditEvidence == null) d.push('missing auditEvidence');
    else if (row.auditEvidence !== 'not-run' && row.gptCostUsd === 0 && row.geminiCostUsd === 0) {
      d.push('zero audit cost although an audit is not recorded as not run');
    }
  }
  return d;
}

/**
 * Defects only a set of rows can show: a scorer that changed between two rows. A problem's own test packages are
 * installed for that problem only, so across problems a package counts when two rows name different versions of it;
 * within one problem the whole list must match.
 */
export function rowsSetDefects(rows) {
  const mine = rows.filter((r) => r.status === 'scored' && r.scorerVersions);
  const changed = new Set();
  const first = new Map();
  for (const r of mine) {
    const list = Object.entries(r.scorerVersions).sort();
    const own = JSON.stringify(list);
    if (!first.has(`problem ${r.problem}`)) first.set(`problem ${r.problem}`, own);
    else if (first.get(`problem ${r.problem}`) !== own) changed.add(`the packages of ${r.problem}`);
    for (const [name, version] of list) {
      if (!first.has(name)) first.set(name, String(version));
      else if (first.get(name) !== String(version)) changed.add(`${name} ${first.get(name)} and ${version}`);
    }
  }
  return changed.size ? [`scorer versions differ between rows: ${[...changed].join(' | ')}`] : [];
}
