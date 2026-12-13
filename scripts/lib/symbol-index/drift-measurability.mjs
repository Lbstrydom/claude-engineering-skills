/**
 * @fileoverview May `arch:drift` present a score as the current status?
 *
 * The score describes the ACTIVE snapshot. When a later refresh failed, or the
 * snapshot's commit cannot be shown to be the default branch's tip, a figure
 * printed beside a warning still reads as the current result (upstream
 * a8b53b6b), so there is no figure at all. Pure.
 *
 * @module scripts/lib/symbol-index/drift-measurability
 */

import { classifyHolderLiveness } from '../../symbol-index/refresh-lock.mjs';

const FRESHNESS_REASONS = Object.freeze({
  behind: 'index-behind',
  'off-branch': 'index-off-branch',
});

const unmeasured = (reason, detail) => ({ measured: false, reason, detail });

/**
 * @param {object} args
 * @param {{ok: boolean, run?: object|null, error?: string}} args.latest - `getLatestRefreshRun`
 * @param {{state: string, detail: string}} args.freshness - `assessIndexFreshness`
 * @param {string} args.activeRefreshId
 * @param {Date} [args.now]
 * @returns {{measured: true} | {measured: false, reason: string, detail: string}}
 */
export function assessDriftMeasurability({ latest, freshness, activeRefreshId, now = new Date() }) {
  if (!latest?.ok) return unmeasured('refresh-state-unknown', `the refresh history could not be read (${latest?.error ?? 'no answer'})`);
  const run = latest.run;
  if (!run) return unmeasured('refresh-state-unknown', 'a snapshot is active but no refresh run is recorded');
  if (run.id !== activeRefreshId) {
    if (run.status === 'aborted') {
      return unmeasured('last-refresh-failed', `refresh ${run.id} failed after the active snapshot: ${run.error ?? 'no reason recorded'}`);
    }
    if (run.status === 'running' && classifyHolderLiveness(run, { now }).verdict === 'stale') {
      return unmeasured('last-refresh-failed', `refresh ${run.id} stopped without finishing (no recent heartbeat)`);
    }
  }
  if (freshness.state === 'current') return { measured: true };
  return unmeasured(FRESHNESS_REASONS[freshness.state] ?? 'index-freshness-unknown',
    `the active index is ${freshness.detail}, as of the last fetch`);
}

/** The report written in place of a score — to stdout and `--out`. */
export function renderUnmeasured({ repoName, refreshId, reason, detail }) {
  return [
    `# Architecture drift — ${repoName}`,
    '',
    '**Status: UNMEASURED** — no score is reported.',
    '',
    `- Reason: \`${reason}\` — ${detail}`,
    `- Active snapshot: \`${refreshId}\``,
    '',
    'Run `npm run arch:refresh` on the default branch (after `git fetch`), then `npm run arch:drift` again.',
    '',
  ].join('\n');
}
