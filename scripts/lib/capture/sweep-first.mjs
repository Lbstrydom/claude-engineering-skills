/**
 * @fileoverview The PR sweep a `capture-completeness report` runs BEFORE it measures
 * (docs/plans/own-model-pr-derived-work-items.md sections 2.6, 10 D-3), so a reading is never taken from a stale link table.
 *
 * It runs `ledger sweep-prs` for the CURRENT repo as a child process (the verb owns the store port and the gh account), and
 * returns a small status object the report prints. A sweep that is unavailable or partial is STATED, never omitted, and it
 * keeps a clean-looking report from exiting 0 (`exitCodeFor`). It never throws: the report is still built.
 *
 * @module scripts/lib/capture/sweep-first
 */
import { spawnSync } from '../child-process.mjs';
import { fileURLToPath } from 'node:url';

const CROSS_SKILL = fileURLToPath(new URL('../../cross-skill.mjs', import.meta.url));
export const SWEEP_TIMEOUT_MS = 10 * 60 * 1000;

/** Statuses that are a deliberate choice, not a failure to measure freshly. */
export const SWEEP_NON_GATING = Object.freeze(['ok', 'skipped:no-sweep', 'skipped:disabled']);

/**
 * @param {{cwd?: string, repo?: string|null, spawn?: Function}} [o]
 * @returns {{status: string, repo?: string|null, gh_account?: string, reason?: string}}
 */
export function sweepBeforeReport({ cwd = process.cwd(), repo = null, spawn = spawnSync } = {}) {
  let r;
  try { r = spawn(process.execPath, [CROSS_SKILL, 'ledger', 'sweep-prs'], { cwd, encoding: 'utf8', timeout: SWEEP_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 }); }
  catch (err) { return { status: 'unavailable:sweep-spawn', reason: String(err?.message ?? err).slice(0, 160) }; }
  if (r?.error) return { status: r.error.code === 'ETIMEDOUT' ? 'unavailable:sweep-timeout' : 'unavailable:sweep-spawn', reason: String(r.error.message).slice(0, 160) };
  let j;
  try { j = JSON.parse(String(r?.stdout ?? '').trim().split('\n').filter(Boolean).pop() ?? ''); } catch { j = null; }
  if (!j || typeof j !== 'object') return { status: 'unavailable:sweep-output', reason: `exit ${r?.status}` };
  // No result is accepted, a non-gating one included, from a child that did not exit cleanly.
  if (r?.status !== 0 || r?.signal) return { status: j.disabled ? 'failed:sweep-exit' : (typeof j.status === 'string' && j.status !== 'ok' ? j.status : 'failed:sweep-exit'), repo: j.repo ?? null };
  if (j.disabled) return { status: 'skipped:disabled', repo: j.repo ?? null };
  let status = typeof j.status === 'string' ? j.status : (j.ok ? 'ok' : (j.unavailable ? 'unavailable:cloud-off' : 'failed'));
  if (j.ok === false && status === 'ok') status = 'failed';
  // A failure is judged BEFORE the repo comparison, so a differently-cased name can never turn it into a skip. GitHub names are case-insensitive.
  // A report requested for another repo than the one swept is NOT fresh for that repo: it gates, and --no-sweep is the explicit way out.
  if (status === 'ok' && repo && !j.repo) status = 'unavailable:sweep-unidentified';   // a scoped report needs the swept repo NAMED, never assumed
  else if (status === 'ok' && repo && String(j.repo).toLowerCase() !== String(repo).toLowerCase()) status = 'unavailable:other-repo';
  // A capped sweep (PR list truncated, sha pages or runs capped) kept `status:'ok'` and recorded the cap only in `partial` /
  // `linkage.partial`; reading `status` alone printed `pr-sweep: ok`. Not in SWEEP_NON_GATING, so the report says so and gates.
  if (status === 'ok') {
    const cap = [j.partial, j.linkage?.partial].find((x) => typeof x === 'string' && x);
    if (cap) status = cap.startsWith('partial:') ? cap : `partial:${cap}`;
  }
  // an unscoped report reads every repo but this sweep covered one: the structure says so, not only the rendered line
  return { status, repo: j.repo ?? null, ...(!repo ? { scope: 'current-repo-only' } : {}), ...(j.gh_account ? { gh_account: j.gh_account } : {}) };
}
