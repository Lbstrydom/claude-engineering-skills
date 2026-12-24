/**
 * @fileoverview Run and pair states, retries and stop rules (docs/plans/ces-benchmark.md §2.4, C6).
 *
 * The ledger is append-only and fsynced: one line per state change of an attempt (`reserved -> running ->
 * complete | lost`), plus `dropped` and `stop` records. It has a cap per run; the lock, the bound configuration
 * and the cap check are those of the AGENTS.md ablation runner.
 *
 * A "unit" is what is retried and dropped together: one run in Stage 1, a problem's pair in Stage 2.
 *
 * @module scripts/lib/ces-benchmark/campaign
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { acquireCampaignLock, bindCampaignConfig, validateCap } from '../agents-md-ablation/runner.mjs';
import { appendLine } from './freeze.mjs';
import { SETTINGS } from './settings.mjs';

const EPS = 1e-9;
const MAX_LOSSES = 2;
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** The planned runs of a stage, in order. `problems` ([{name, steps}]) is used by Stage 2 only. */
export function planStage(stage, settings = SETTINGS, problems = []) {
  const run = (runId, problem, side, unit, sideOrder) => ({
    runId, stage, problem: problem.name, side, steps: problem.steps, unit, sideOrder,
    capUsd: settings.runCapPerStepUsd[side] * problem.steps,
  });
  if (stage === 1) {
    return ['ces-1', 'bare-1', 'bare-2', 'bare-3'].map((id, i) =>
      run(id, settings.rehearsal, id.split('-')[0], id, i + 1));
  }
  if (stage !== 2) throw new Error(`planStage: unknown stage ${stage}`);
  if (!problems.length) throw new Error('planStage: Stage 2 needs the selected problems');
  return problems.flatMap((p) => {
    const cesFirst = Number.parseInt(sha256(`${settings.selection.salt}:order:${p.name}`).slice(0, 2), 16) % 2 === 0;
    const sides = cesFirst ? ['ces', 'bare'] : ['bare', 'ces'];
    return sides.map((side, i) => run(`${p.name}-${side}`, p, side, p.name, i + 1));
  });
}

// ── ledger ──────────────────────────────────────────────────────────────────

/** Attempts (latest state of each), dropped units and the stop record. A damaged line throws: money is at stake. */
export function readLedger(file) {
  const attempts = new Map();
  const dropped = new Set();
  let stop = null;
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const e = JSON.parse(line);
    if (e.type === 'stop') stop ??= e;
    else if (e.type === 'dropped') dropped.add(e.unit);
    else attempts.set(e.attemptId, { ...attempts.get(e.attemptId), ...e });
  }
  return { attempts, dropped, stop };
}

const append = (file, entry, now) => appendLine(file, { ...entry, at: now() });

/** Money against the stage cap: the settled charge, or the whole run cap while an attempt is open. */
export function ledgerSpend(ledger) {
  let sum = 0;
  for (const a of ledger.attempts.values()) {
    sum += a.state === 'complete' || a.state === 'lost' ? a.chargedUsd : a.capUsd;
  }
  return sum;
}

/** What the gateway log says an attempt was charged; null when the log does not show the run at all. */
function chargedFromLog(calls, a) {
  const mine = calls?.filter((c) => c.runId === a.runId && Number(c.attempt) === a.attempt) ?? [];
  if (!mine.some((c) => c.event === 'run-start')) return null;
  const open = new Map();
  let sum = 0;
  for (const c of mine) {
    if (c.event === 'reserve') open.set(c.id, c.strictUsd ?? c.reservedUsd);
    else if (c.event === 'settle') { open.delete(c.id); sum += c.chargedUsd; }
  }
  for (const usd of open.values()) sum += usd;
  return Number.isFinite(sum) ? sum : null;
}

/** Mark every attempt a dead process left open as lost, charged from the log, else at its full cap. */
export function recover(ledgerFile, gatewayCalls, now = () => new Date().toISOString()) {
  for (const a of readLedger(ledgerFile).attempts.values()) {
    if (a.state !== 'reserved' && a.state !== 'running') continue;
    append(ledgerFile, { attemptId: a.attemptId, state: 'lost', reason: 'crashed',
      chargedUsd: chargedFromLog(gatewayCalls, a) ?? a.capUsd }, now);
  }
  return readLedger(ledgerFile);
}

// ── running a stage ─────────────────────────────────────────────────────────

function unitsOf(plan) {
  const units = new Map();
  for (const r of plan) units.set(r.unit, [...(units.get(r.unit) ?? []), r]);
  return [...units];
}

/** Where a unit stands: losses so far, the attempt to work on, and which of its runs that attempt still lacks. */
function standing(ledger, unit, runs) {
  const mine = [...ledger.attempts.values()].filter((a) => a.unit === unit);
  const lost = new Set(mine.filter((a) => a.state === 'lost').map((a) => a.attempt));
  const attempt = 1 + lost.size;
  const done = new Set(mine.filter((a) => a.attempt === attempt && a.state === 'complete').map((a) => a.runId));
  return { losses: lost.size, attempt, todo: runs.filter((r) => !done.has(r.runId)), complete: done.size === runs.length };
}

function summary(ledger, units, plan) {
  const per = units.map(([unit, runs]) => ({ unit, ...standing(ledger, unit, runs) }));
  return {
    stopped: ledger.stop ? { reason: ledger.stop.reason } : null,
    moneyOut: ledger.stop?.reason === 'money',
    complete: per.filter((u) => u.complete).map((u) => ({ unit: u.unit, attempt: u.attempt })),
    dropped: [...ledger.dropped],
    runs: plan.map((r) => {
      const mine = [...ledger.attempts.values()].filter((a) => a.runId === r.runId);
      return { runId: r.runId, state: mine.at(-1)?.state ?? 'not-started', attempts: mine.length };
    }),
    spentUsd: ledgerSpend(ledger),
  };
}

/** Run one attempt and settle it. Returns the settled entry plus `stopStage` if the executor asked for it. */
async function runAttempt({ run, attempt, ledgerFile, execute, readSpend, capUsd, now }) {
  const attemptId = `${run.runId}#${attempt}`;
  const base = { attemptId, runId: run.runId, unit: run.unit, attempt, capUsd: run.capUsd };
  const remainingStageUsd = capUsd - ledgerSpend(readLedger(ledgerFile));
  append(ledgerFile, { ...base, state: 'reserved' }, now);
  append(ledgerFile, { attemptId, state: 'running' }, now);
  let out;
  try {
    out = await execute({ ...run, attempt, attemptId, stageCapUsd: capUsd, remainingStageUsd });
  } catch (err) {
    out = { state: 'lost', reason: `executor-failure: ${String(err?.message).slice(0, 200)}` };
  }
  const valid = out?.state === 'complete' || out?.state === 'lost';
  let charged = valid && Number.isFinite(out.chargedUsd) && out.chargedUsd >= 0 ? out.chargedUsd : null;
  if (charged == null) {
    try { charged = chargedFromLog(await readSpend(), { runId: run.runId, attempt }); } catch { /* full cap */ }
  }
  const settled = { attemptId, state: valid ? out.state : 'lost', reason: valid ? out.reason : (out?.reason
    ?? 'executor-failure: no run state'), chargedUsd: charged ?? run.capUsd };
  append(ledgerFile, settled, now);
  const over = settled.chargedUsd > run.capUsd + EPS ? 'run-cap-exceeded' : null;
  return { ...settled, stopStage: out?.stopStage ?? over };
}

/**
 * Run (or resume) a stage. Safe to call again: a finished unit is never repeated, and a recorded stop is final.
 *
 * @param {object} input
 * @param {object[]} input.plan - from planStage
 * @param {number} input.capUsd - stage cap; may be lower than the settings, never higher
 * @param {string} input.ledgerFile
 * @param {(run: object) => Promise<{state: string, reason: string, chargedUsd: number, stopStage?: string}>} input.execute
 * @param {() => object[]|Promise<object[]>} input.readSpend - the gateway log lines; may throw if unreadable
 */
export async function runStage({ plan, capUsd, ledgerFile, execute, readSpend, settings = SETTINGS,
  now = () => new Date().toISOString() }) {
  const stage = plan[0]?.stage;
  if (!settings.stages[stage]) throw new Error(`runStage: unknown stage ${stage}`);
  const cap = validateCap(capUsd, settings.stages[stage].capUsd);
  // the plan carries its own caps, so they are checked against the settings too
  for (const r of plan) {
    if (r.stage !== stage || r.capUsd !== settings.runCapPerStepUsd[r.side] * r.steps) {
      throw new Error(`runStage: run ${r.runId} does not follow the settings`);
    }
  }
  const dir = path.dirname(ledgerFile);
  const release = acquireCampaignLock(dir);
  try {
    bindCampaignConfig(path.join(dir, `stage-${stage}`), {
      contractEpoch: settings.contractEpoch, modelProfile: settings.modelProfile, capUsd: cap, plan,
    });
    let log = null;
    try { log = await readSpend(); } catch { /* recovery then charges the full cap */ }
    recover(ledgerFile, log, now);
    const units = unitsOf(plan);
    for (const [unit, runs] of units) {
      for (;;) {
        const ledger = readLedger(ledgerFile);
        if (ledger.stop) return summary(ledger, units, plan);
        const at = standing(ledger, unit, runs);
        if (at.complete || ledger.dropped.has(unit)) break;
        if (at.losses >= MAX_LOSSES) { append(ledgerFile, { type: 'dropped', unit }, now); break; }
        // everything the unit still needs must fit before any of it starts
        const need = at.todo.reduce((n, r) => n + r.capUsd, 0);
        if (cap - ledgerSpend(ledger) < need - EPS) {
          append(ledgerFile, { type: 'stop', stage, reason: 'money' }, now);
          continue;
        }
        for (const run of at.todo) {
          const settled = await runAttempt({ run, attempt: at.attempt, ledgerFile, execute, readSpend,
            capUsd: cap, now });
          if (settled.stopStage) append(ledgerFile, { type: 'stop', stage, reason: settled.stopStage }, now);
          // one lost side spoils the pair: the other is not run in this attempt
          if (settled.stopStage || settled.state === 'lost') break;
        }
      }
    }
    return summary(readLedger(ledgerFile), units, plan);
  } finally {
    release();
  }
}
