/**
 * @fileoverview SQL fragments that scope a run-id write/read to the repo that owns the run, and to the AUDIT population of a
 * run's `audit_findings` (docs/plans/store-writer-repo-scoping-and-full-identity.md; debts 6706b21a3335 + b317f770f683).
 *
 * `audit_runs.repo_id` is the owner of a run. A run id is a minted UUID, so a cross-repo write needs a mis-threaded id — but
 * the store is multi-repo, and an FK proves a run EXISTS, not whose it is. `repoId` is OPTIONAL everywhere (an un-threaded
 * caller keeps today's behaviour): the guard is defence in depth at the data-access boundary, not a new requirement.
 *
 * @module scripts/lib/store/run-scope
 */
import { one } from '../db/query.mjs';

/**
 * Whether `repoId` may write to `runId`: true when no repoId was supplied, or the run is that repo's.
 * A run's `repo_id` never changes, so a preceding SELECT is sound. Query errors propagate.
 * @param {string} runId
 * @param {string|null|undefined} repoId
 * @returns {Promise<boolean>}
 */
export async function runOwnedBy(runId, repoId) {
  if (repoId == null) return true;
  return !!(await one('SELECT 1 AS ok FROM audit_runs WHERE id = $1 AND repo_id = $2', [runId, repoId]));
}

/**
 * The finding/pass-stat writers' receipt for a run they must not write, or null when they may.
 * A failing ownership query is a failed write with its error, never a rejection.
 * @param {string} runId
 * @param {string|null|undefined} repoId
 * @param {string} writer named in the foreign-run error
 */
export async function refuseForeignRun(runId, repoId, writer) {
  try {
    if (await runOwnedBy(runId, repoId)) return null;
  } catch (error) {
    process.stderr.write(`  [learning] ${writer} ownership check failed: ${error.message}\n`);
    return { applied: false, rows: 0, reason: 'write-failed', error };
  }
  return { applied: false, rows: 0, reason: 'foreign-run', error: new Error(`${writer}: audit_runs ${runId} belongs to another repo`) };
}

/**
 * Pass names of populations that are NOT the audit ledger's: the final reviewer's two roles (adjudicated by
 * `finding-disposition.mjs`, not by the audit ledger), the model A/B arms and the plan baseline. LIKE patterns: `%` is the wildcard,
 * `_` and `\` are escaped. A real-store census (2026-12-13) found only merged/plan/final-review/final-review-shadow.
 */
/** The final-review roles (single definition; shadow-overlap re-exports it). */
export const FINAL_REVIEW_PASSES = Object.freeze(['final-review', 'final-review-shadow']);

export const NON_AUDIT_PASS_PATTERNS = Object.freeze([...FINAL_REVIEW_PASSES, 'model-ab-%', 'plan-baseline']);

/**
 * `AND`-ready clause restricting `audit_findings` rows to the audit population. A NULL pass_name is classified as audit
 * (COALESCE), deliberately. Pushes its one parameter onto `params`.
 * @param {unknown[]} params
 * @returns {string}
 */
export function auditPopulationGuard(params) {
  params.push([...NON_AUDIT_PASS_PATTERNS]);
  return `COALESCE(pass_name, '') NOT LIKE ALL($${params.length}::text[])`;
}

/**
 * `AND`-ready clause requiring the row's run to belong to `repoId`, or `''` when no repoId was supplied. Pushes its parameter
 * onto `params`. `runCol` is a trusted column expression, never caller input.
 * @param {string} runCol  e.g. `run_id` or `f.run_id`
 * @param {unknown[]} params
 * @param {string|null|undefined} repoId
 * @returns {string}
 */
export function runRepoGuard(runCol, params, repoId) {
  if (repoId == null) return '';
  params.push(repoId);
  return `AND EXISTS (SELECT 1 FROM audit_runs r WHERE r.id = ${runCol} AND r.repo_id = $${params.length})`;
}
