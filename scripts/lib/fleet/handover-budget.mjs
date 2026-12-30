/**
 * @fileoverview What `handover winddown|prepare|receive` share about time and outcome: one budget per repo, the progress
 * lines, the capped list of unprobed items and the exit class (docs/plans/handover-names-what-it-skipped.md).
 *
 * @module scripts/lib/fleet/handover-budget
 */
import path from 'node:path';
import { ok, refused, unmeasured } from './result.mjs';
import { UNREGISTERED_BUDGET } from './unregistered.mjs';

/** Raises the time each repo gets (`UNREGISTERED_BUDGET.handoverMs` by default). */
export const REPO_TIMEOUT_ENV = 'FLEET_HANDOVER_REPO_TIMEOUT_MS';
export const BUDGET_REMEDY = `set ${REPO_TIMEOUT_ENV} to give each repo longer`;
/** How many unprobed items the terminal text and the handover markdown name; JSON and the manifest carry all. */
export const UNPROBED_IN_TEXT = 5;
export const UNPROBED_IN_MARKDOWN = 20;
const MAX_TIMEOUT_MS = 2_147_483_647;

/** One repo's budget in ms. Anything but a positive integer up to 2^31-1 means the default. */
export function repoBudgetMs(env = process.env) {
  const raw = String(env?.[REPO_TIMEOUT_ENV] ?? '').trim();
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return n > 0 && n <= MAX_TIMEOUT_MS ? n : UNREGISTERED_BUDGET.handoverMs;
}

/** `a, b, and 3 more`. */
export function cappedList(items, max) {
  const more = items.length - max;
  return `${items.slice(0, max).join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

export const progressToStderr = (line) => { process.stderr.write(`${line}\n`); };

/**
 * Start one repo's turn: its deadline begins NOW, so a slow repo never eats the next one's time. `done` prints the
 * closing progress line.
 * @returns {{deadlineAt: number, done: (notMeasured: string[]) => void}}
 */
export function repoTurn(verb, index, total, repo, { env, write = progressToStderr, clock = Date.now }) {
  const started = clock();
  const head = `fleet handover ${verb}: [${index + 1}/${total}] ${path.basename(repo)}`;
  write(`${head} started`);
  return {
    deadlineAt: started + repoBudgetMs(env),
    done: (notMeasured) => write(`${head} done in ${Math.round((clock() - started) / 1000)}s; not measured: ${notMeasured.length ? notMeasured.join('; ') : 'nothing'}`),
  };
}

/** The closing line of a run that is not clean, naming both classes; null when it is. */
export function outcomeLine(blocking, notMeasured) {
  const missing = notMeasured.join('; ');
  if (blocking.length) return `BLOCKING (exit 3): ${blocking.join('; ')}${missing ? `. NOT MEASURED too: ${missing}` : ''}`;
  return missing ? `NOT MEASURED (exit 5, nothing blocks): ${missing}` : null;
}

/** Exit class: a blocking step wins (3); otherwise anything not measured is 5; otherwise ok. */
export function handoverOutcome({ blocking, notMeasured, blockedReason, unmeasuredReason }, payload) {
  if (blocking.length) return refused(blockedReason, payload);
  return notMeasured.length ? unmeasured(unmeasuredReason, payload) : ok(payload);
}
