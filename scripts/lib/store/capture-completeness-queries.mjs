/**
 * @fileoverview The store reads behind `capture:completeness` (docs/plans/own-model-full-capture.md
 * section 2.9, phase P0). Read-only SQL with every value a bound parameter; the verdicts are in
 * `./completeness.mjs` (pure). A store without the P0 columns still answers: the new-column
 * expressions degrade to NULL, which the report reads as `pre-p0`, never as success.
 *
 * @module scripts/lib/store/capture-completeness-queries
 */
import { many } from '../db/query.mjs';
import { isCloudEnabled } from './repo.mjs';
import { strictColumnExists } from './column-probes.mjs';
import { CANARY_PURPOSE } from '../capture/schema-version.mjs';
import { PR_SWEEP_SESSION_REF, DEFAULT_BRANCH_NAMES } from '../ledger/work-item.mjs';

export { CANARY_PURPOSE };

/**
 * One row per audit run in the window (code runs only: a plan audit has no per-pass call log).
 * Per-run call figures come from ONE aggregate subquery, so no join can multiply a count.
 * @param {{days: number, repo?: string|null, fn?: Function}} o
 */
export async function readAuditRuns({ days, repo = null, fn = many }) {
  const hasP0 = await strictColumnExists('llm_call_provenance', 'logical_call_id', fn, isCloudEnabled);
  const p0 = hasP0
    ? 'COUNT(DISTINCT logical_call_id)::int AS logical_calls, MIN(COALESCE(capture_schema_version, 0)) AS min_version, MAX(COALESCE(capture_schema_version, 0)) AS max_version'
    : '0 AS logical_calls, 0 AS min_version, 0 AS max_version';
  const sql = `
    SELECT r.id AS run_id, r.created_at AS started_at, repo.name AS repo,
           (SELECT COUNT(*)::int FROM llm_call_log_summary s WHERE s.audit_run_id = r.id) AS summaries,
           (SELECT COALESCE(SUM(recorded), 0)::int FROM llm_call_log_summary s WHERE s.audit_run_id = r.id) AS recorded,
           (SELECT COALESCE(SUM(dropped), 0)::int FROM llm_call_log_summary s WHERE s.audit_run_id = r.id) AS dropped,
           COALESCE(c.rows, 0) AS rows, COALESCE(c.logical_calls, 0) AS logical_calls, c.min_version, c.max_version
      FROM audit_runs r
      LEFT JOIN audit_repos repo ON repo.id = r.repo_id
      LEFT JOIN (
        SELECT audit_run_id, COUNT(*)::int AS rows, ${p0}
          FROM llm_call_provenance WHERE purpose IS DISTINCT FROM $3 GROUP BY audit_run_id
      ) c ON c.audit_run_id = r.id
     WHERE r.mode = 'code' AND r.created_at >= now() - ($1::int * interval '1 day')
       AND ($2::text IS NULL OR repo.name = $2)`;
  const runs = await fn(sql, [days, repo, CANARY_PURPOSE]);
  // Outcomes per run in a second, plain GROUP BY (a pre-P0 store has the column absent: none to read).
  const outcomes = hasP0
    ? await fn(`SELECT audit_run_id, attempt_outcome, COUNT(*)::int AS n FROM llm_call_provenance
                 WHERE purpose IS DISTINCT FROM $2 AND attempt_outcome IS NOT NULL
                   AND created_at >= now() - ($1::int * interval '1 day' + interval '1 day')
                 GROUP BY audit_run_id, attempt_outcome`, [days, CANARY_PURPOSE])
    : [];
  const byRun = new Map();
  for (const o of outcomes) {
    const m = byRun.get(o.audit_run_id) ?? {};
    m[o.attempt_outcome] = Number(o.n);
    byRun.set(o.audit_run_id, m);
  }
  return runs.map(({ min_version: lo, max_version: hi, ...r }) => ({ ...r,
    // Rows of two versions in one run are never attributed to either: they are labelled `mixed`, never pooled.
    capture_schema_version: lo == null ? null : (Number(lo) === Number(hi) ? Number(lo) : 'mixed'), outcomes: byRun.get(r.run_id) ?? {} }));
}

/**
 * Ledger `task` rows (chip launches), each flagged by whether the work item has an `outcome` row, and by SOURCE: a task the PR sweep
 * derived from a pull request (`derived`) is a record that a PR exists, not an observed chip start.
 */
export async function readChipTasks({ days, repo = null, fn = many }) {
  return fn(`
    SELECT t.repo_name AS repo, t.work_item_id, t.event_at, (t.session_ref IS NOT DISTINCT FROM $3) AS derived,
           (t.work_item_id IS NOT NULL AND EXISTS (SELECT 1 FROM own_model_ledger o
              WHERE o.kind = 'outcome' AND o.work_item_id = t.work_item_id
                AND o.repo_name IS NOT DISTINCT FROM t.repo_name AND o.event_at >= t.event_at)) AS has_outcome
      FROM own_model_ledger t
     WHERE t.kind = 'task' AND t.event_at >= now() - ($1::int * interval '1 day')
       AND ($2::text IS NULL OR t.repo_name = $2)`, [days, repo, PR_SWEEP_SESSION_REF]);
}

/** Ledger merged outcomes (fleet land): the only landing record there is, split by source (PR-derived vs any other). */
export async function readFleetMerges({ days, repo = null, fn = many }) {
  return fn(`
    SELECT repo_name AS repo, COUNT(*)::int AS merges, (COUNT(*) FILTER (WHERE session_ref = $3))::int AS derived
      FROM own_model_ledger
     WHERE kind = 'outcome' AND payload->>'kind' = 'merged' AND event_at >= now() - ($1::int * interval '1 day')
       AND ($2::text IS NULL OR repo_name = $2)
     GROUP BY repo_name`, [days, repo, PR_SWEEP_SESSION_REF]);
}

/** Audit runs younger than this have had no time for a PR to open, so they are not judged. */
export const AUDIT_LINKAGE_MIN_AGE_DAYS = 2;

/**
 * The audit-linkage inputs: per repo the time of its last PR sweep (the latest `ingested_at` of its PR-derived rows: a lower bound,
 * since a sweep that inserts nothing new does not move it) and its code runs of the window older than the grace period, off the
 * default branch, with whether each carries a work item. Judged in `reconcileAuditLinkage` (pure).
 * @returns {Promise<{sweeps: Array<{repo: string, last_sweep: string|Date}>, runs: Array<{repo: string, branch: string|null, linked: boolean, created_at: string|Date}>}>}
 */
export async function readAuditLinkage({ days, repo = null, fn = many }) {
  const sweeps = await fn(`SELECT repo_name AS repo, MAX(ingested_at) AS last_sweep FROM own_model_ledger
                            WHERE session_ref = $1 AND ($2::text IS NULL OR repo_name = $2) GROUP BY repo_name`, [PR_SWEEP_SESSION_REF, repo]);
  const runs = await fn(`SELECT repo.name AS repo, r.branch, (r.work_item_id IS NOT NULL) AS linked, r.created_at
                           FROM audit_runs r LEFT JOIN audit_repos repo ON repo.id = r.repo_id
                          WHERE r.mode = 'code' AND r.created_at >= now() - ($1::int * interval '1 day')
                            AND r.created_at < now() - ($3::int * interval '1 day')
                            AND COALESCE(r.branch, '') <> ALL($4::text[])
                            AND ($2::text IS NULL OR repo.name = $2)`, [days, repo, AUDIT_LINKAGE_MIN_AGE_DAYS, [...DEFAULT_BRANCH_NAMES]]);
  return { sweeps, runs };
}

/** Sum of per-call cost against the run-level estimate, over runs that HAVE call rows. */
export async function readCostFigures({ days, repo = null, fn = many, cloudFn = isCloudEnabled }) {
  // attempt_outcome is a P0 column: on a pre-P0 store every attempt is meterable (the old behaviour), never a SQL error.
  const hasOutcome = await strictColumnExists('llm_call_provenance', 'attempt_outcome', fn, cloudFn);
  const outcome = hasOutcome ? 'c.attempt_outcome' : 'NULL::text AS attempt_outcome';
  // meterable = the attempt reported usage, OR it did not fail (a success/legacy row with no usage is a capture LOSS
  // and stays in the denominator); only a FAILED attempt with no usage has nothing to price.
  const meterable = `(input_tokens IS NOT NULL OR output_tokens IS NOT NULL OR attempt_outcome IS NULL OR attempt_outcome = 'success')`;
  const rows = await fn(`
    WITH runs AS (
      SELECT r.id, r.total_cost_estimate FROM audit_runs r LEFT JOIN audit_repos repo ON repo.id = r.repo_id
       WHERE r.mode = 'code' AND r.created_at >= now() - ($1::int * interval '1 day') AND ($2::text IS NULL OR repo.name = $2)
         AND EXISTS (SELECT 1 FROM llm_call_provenance c WHERE c.audit_run_id = r.id AND c.producer = 'audit' AND c.purpose IS DISTINCT FROM $3)
    ), calls AS (
      SELECT c.cost_usd, c.input_tokens, c.output_tokens, ${outcome} FROM llm_call_provenance c JOIN runs ON runs.id = c.audit_run_id
       WHERE c.producer = 'audit' AND c.purpose IS DISTINCT FROM $3
    )
    SELECT (SELECT SUM(cost_usd) FROM calls) AS call_cost_usd,
           (SELECT SUM(total_cost_estimate) FROM runs) AS run_cost_usd,
           -- SUM skips a NULL estimate silently; count them so a partial run-side total is never read as complete
           (SELECT COUNT(*)::int FROM runs WHERE total_cost_estimate IS NULL) AS unestimated_runs,
           (SELECT COUNT(*)::int FROM calls) AS rows,
           (SELECT COUNT(*)::int FROM calls WHERE ${meterable}) AS meterable_rows,
           -- numerator and denominator over the SAME population, or a priced unmeterable row inflates the fill
           (SELECT COUNT(cost_usd)::int FROM calls WHERE ${meterable}) AS priced_rows`, [days, repo, CANARY_PURPOSE]);
  return rows[0] ?? null;
}
