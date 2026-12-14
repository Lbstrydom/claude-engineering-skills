/**
 * @fileoverview Read-only queries over runs and findings (dashboard, census, convergence).
 * Re-exported by `../runs-findings.mjs`, the public surface.
 *
 * @module scripts/lib/store/runs-findings/run-reads
 */
import { many, one } from '../../db/query.mjs';
import { isCloudEnabled, getRepoIdByName } from '../repo.mjs';
import { runRepoGuard } from '../run-scope.mjs';
import { strictColumnExists } from '../column-probes.mjs';

/**
 * Read convergence/stop-round signals for one audit_runs row. Powers the
 * convergence_predict outcome detector in
 * scripts/learning/backfill-outcomes.mjs, which previously reached for a
 * raw supabase client (M3 P3 raw-client removal).
 *
 * @param {string} runId
 * @returns {Promise<{roundConvergedAfter: number|null, rigorPressureRound: number|null, rounds: number|null}|null>}
 */
/**
 * Per-run finding-outcome counts, used by the `pass_selection` resolver
 * (Cluster B / Phase 4). `acceptedOrFixed` counts findings the deliberation
 * sustained; `anyAdjudicated` tells the resolver whether outcome-sync has run
 * yet (if not, the decision stays pending rather than resolving to a false 0).
 *
 * @param {string} runId
 * @returns {Promise<{total:number, acceptedOrFixed:number, anyAdjudicated:boolean}|null>}
 */
export async function getRunFindingOutcomeCounts(runId) {
  if (!runId || !await isCloudEnabled()) return null;
  try {
    const row = await one(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE adjudication_outcome = 'accepted')::int AS accepted_or_fixed,
              count(*) FILTER (WHERE adjudication_outcome IS NOT NULL)::int AS adjudicated
         FROM audit_findings WHERE run_id = $1`,
      [runId],
    );
    if (!row) return null;
    return {
      total: Number(row.total),
      acceptedOrFixed: Number(row.accepted_or_fixed),
      anyAdjudicated: Number(row.adjudicated) > 0,
    };
  } catch {
    return null;
  }
}

export async function getAuditRunConvergence(runId) {
  if (!runId || !await isCloudEnabled()) return null;
  try {
    const row = await one(
      `SELECT round_converged_after, rigor_pressure_round, rounds
         FROM audit_runs WHERE id = $1 LIMIT 1`,
      [runId]
    );
    if (!row) return null;
    return {
      roundConvergedAfter: row.round_converged_after,
      rigorPressureRound:  row.rigor_pressure_round,
      rounds:              row.rounds,
    };
  } catch {
    return null;
  }
}

// ── audit-run read queries (dashboard findings viewer, plan §7.0) ───────────

/**
 * Read all findings for one audit run as domain rows (plan §7.0). Pure
 * persistence + raw→domain mapping — NO presentation tokens (M7); the
 * presenter maps these to UI classes downstream.
 *
 * Returns:
 *   - `null` ONLY when cloud is disabled (`isCloudEnabled()` false).
 *   - `[]` when the run exists but has zero findings (a valid result, mapped
 *     differently from `null` by the collector — §5).
 *   - `AuditRunFinding[]` otherwise, in deterministic severity/round order.
 *
 * `deps` is an optional dependency-injection seam for unit tests (plan §9):
 * a fake `{ one, many, isCloudEnabled }` lets the store contract be asserted
 * without a live DB. Production callers omit it and get the real helpers.
 *
 * @param {string} runId
 * @param {{ one?: Function, many?: Function, isCloudEnabled?: Function }} [deps]
 * @returns {Promise<Array<object>|null>}
 */
export async function getRunFindings(runId, deps = {}) {
  const { many: manyFn = many, isCloudEnabled: cloudFn = isCloudEnabled, repoId } = deps;
  if (!runId) return null;
  if (!await cloudFn()) return null;

  const cols = [
    'id', 'finding_fingerprint', 'pass_name', 'severity', 'category',
    'primary_file', 'detail_snapshot', 'round_raised', 'created_at',
  ];
  if (await strictColumnExists('audit_findings', 'adjudication_outcome', manyFn, cloudFn)) cols.push('adjudication_outcome');
  if (await strictColumnExists('audit_findings', 'remediation_state', manyFn, cloudFn)) cols.push('remediation_state');

  const params = [runId];
  const sql =
    `SELECT ${cols.map((c) => `"${c}"`).join(', ')}\n` +
    `  FROM audit_findings\n` +
    ` WHERE run_id = $1 ${runRepoGuard('run_id', params, repoId)}\n` +
    ` ORDER BY CASE severity WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END,\n` +
    `          round_raised, pass_name, primary_file NULLS LAST, id`;

  const rows = await manyFn(sql, params);
  // A run another repo owns is `null`, never `[]` (which means "a real run with no findings").
  if (rows.length === 0 && repoId != null && (await manyFn(`SELECT 1 FROM audit_runs WHERE id = $1 AND repo_id = $2`, [runId, repoId])).length === 0) return null;
  return rows.map((r) => ({
    id: r.id,
    fingerprint: r.finding_fingerprint,
    pass: r.pass_name,
    severity: r.severity,
    category: r.category,
    file: r.primary_file ?? null,
    detail: r.detail_snapshot ?? '',
    round: r.round_raised,
    adjudication: r.adjudication_outcome ?? null,
    remediation: r.remediation_state ?? null,
  }));
}

/**
 * Recent findings for a repo across its audit runs — powers /persona-test
 * Phase 0d pre-test enrichment (replaces the dead PostgREST curl removed in
 * M4; the supabase-js/anon-read path no longer exists). Then joins
 * audit_findings → audit_runs for that repo.
 *
 * Pass a canonical `repoId` (audit_repos.id, resolved from the stable
 * repo_uuid) for an identity-correct lookup — this is the preferred path and
 * matches regardless of the bare-vs-owner/repo display name. `repoName` is a
 * fallback that resolves via the volatile `name` column (legacy / cross-repo
 * queries from a non-repo cwd).
 *
 * Returns `[]` when cloud is off, the repo is unknown, or there are no
 * findings — the persona skill treats an empty candidate set as "no audit
 * context", never an error. `deps` is the same DI seam as getRunFindings.
 *
 * @param {{ repoId?: string, repoName?: string, severities?: string[], limit?: number }} args
 * @param {{ many?: Function, isCloudEnabled?: Function, getRepoIdByName?: Function }} [deps]
 * @returns {Promise<Array<object>>}
 */
export async function getRecentFindingsByRepo(
  { repoId = null, repoName, severities = ['HIGH', 'MEDIUM'], limit = 20 } = {},
  deps = {},
) {
  const {
    many: manyFn = many,
    isCloudEnabled: cloudFn = isCloudEnabled,
    getRepoIdByName: repoIdFn = getRepoIdByName,
  } = deps;
  if (!await cloudFn()) return [];
  // Prefer the canonical repoId; fall back to name resolution only when absent.
  const id = repoId || (repoName ? await repoIdFn(repoName) : null);
  if (!id) return [];

  const sevs = (Array.isArray(severities) && severities.length > 0)
    ? severities : ['HIGH', 'MEDIUM'];
  const n = Math.max(1, Math.min(Number(limit) || 20, 100));

  const sql =
    `SELECT f.id, f.run_id, f.severity, f.category, f.primary_file,\n` +
    `       f.detail_snapshot, f.created_at\n` +
    `  FROM audit_findings f\n` +
    `  JOIN audit_runs r ON r.id = f.run_id\n` +
    ` WHERE r.repo_id = $1 AND f.severity = ANY($2)\n` +
    ` ORDER BY f.created_at DESC\n` +
    ` LIMIT $3`;

  const rows = await manyFn(sql, [id, sevs, n]);
  return rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    severity: r.severity,
    category: r.category,
    file: r.primary_file ?? null,
    detail: r.detail_snapshot ?? '',
    createdAt: r.created_at,
  }));
}

/**
 * Read one audit run's metadata as a domain row (plan §7.0). `null` when the
 * run is absent (collector → `run_not_found`) OR cloud is disabled (collector
 * distinguishes the two by checking `isCloudEnabled()` first — M1). Later-
 * migration columns are probe-guarded so an un-migrated store still returns a
 * row (just with those fields null).
 *
 * `round_converged_after` is frequently NULL even when the column exists (it is
 * resolved out-of-band by the learning pipeline), so the collector treats a
 * present-and-non-null value as authoritative and otherwise consults
 * `getAuditRunConvergence` for the §5 empty-state decision (G1).
 *
 * @param {string} runId
 * @param {{ one?: Function, many?: Function, isCloudEnabled?: Function }} [deps]
 * @returns {Promise<object|null>}
 */
export async function getRunMeta(runId, deps = {}) {
  const { one: oneFn = one, many: manyFn = many, isCloudEnabled: cloudFn = isCloudEnabled, repoId } = deps;
  if (!runId) return null;
  if (!await cloudFn()) return null;

  const cols = ['id', 'plan_file', 'mode', 'rounds', 'gemini_verdict', 'total_findings', 'created_at'];
  for (const c of ['round_converged_after', 'commit_sha', 'branch', 'plan_id', 'audited_sha', 'audited_tree']) {
    if (await strictColumnExists('audit_runs', c, manyFn, cloudFn)) cols.push(c);
  }

  const sql = `SELECT ${cols.map((c) => `"${c}"`).join(', ')} FROM audit_runs WHERE id = $1${repoId == null ? '' : ' AND repo_id = $2'}`;
  const row = await oneFn(sql, repoId == null ? [runId] : [runId, repoId]);
  if (!row) return null;
  return {
    id: row.id,
    planFile: row.plan_file ?? null,
    mode: row.mode ?? null,
    rounds: row.rounds ?? null,
    geminiVerdict: row.gemini_verdict ?? null,
    totalFindings: row.total_findings ?? null,
    roundConvergedAfter: row.round_converged_after ?? null,
    // `commitSha` is HEAD at audit-capture time — the PARENT of a dirty-tree
    // audit, not the commit containing the audited diff (see AGENTS.md's
    // Postgres-Parity-Store section). `auditedSha`/`auditedTree` are the real
    // target identity; both null on pre-2026-07-19 rows.
    commitSha: row.commit_sha ?? null,
    auditedSha: row.audited_sha ?? null,
    auditedTree: row.audited_tree ?? null,
    branch: row.branch ?? null,
    planId: row.plan_id ?? null,
    createdAt: row.created_at ?? null,
  };
}

// ── Skill-efficacy census (docs/plans/skill-efficacy-census.md Phase 2) ────

/**
 * Window-scoped counts for `audit-code`/`audit-plan`, keyed by `audit_runs.mode`.
 *
 * Returns TWO numbers, never collapsed to one (§2 H2 fix): `runCount` is
 * the raw row count — `audit_runs` rows are per-ROUND, not per-invocation, so
 * this over-counts a multi-round session. `commitsTouched` (distinct
 * `commit_sha`) is a LOWER BOUND on invocation count instead — a commit can
 * receive multiple separate sessions, and a session can re-run without a new
 * commit, so neither number alone is "invocations"; the census reports both,
 * labelled honestly.
 *
 * @param {string} repoId
 * @param {'code'|'plan'} mode
 * @param {{currentStart: string, priorStart: string, now: string}} bounds ISO timestamps
 * @returns {Promise<{runCount: {current:number,prior:number,allTime:number}, commitsTouched: {current:number,prior:number,allTime:number}}|null>}
 */
export async function getAuditRunWindowCounts(repoId, mode, { currentStart, priorStart, now }) {
  if (!repoId || !await isCloudEnabled()) return null;
  try {
    const row = await many(
      `SELECT
         count(*) FILTER (WHERE created_at >= $3 AND created_at < $4) AS round_current,
         count(*) FILTER (WHERE created_at >= $5 AND created_at < $3) AS round_prior,
         count(*) AS round_all_time,
         count(DISTINCT commit_sha) FILTER (WHERE created_at >= $3 AND created_at < $4) AS commits_current,
         count(DISTINCT commit_sha) FILTER (WHERE created_at >= $5 AND created_at < $3) AS commits_prior,
         count(DISTINCT commit_sha) AS commits_all_time
         FROM audit_runs WHERE repo_id = $1 AND mode = $2`,
      [repoId, mode, currentStart, now, priorStart],
    );
    const r = row[0] || {};
    const n = (v) => Number(v) || 0;
    return {
      runCount: { current: n(r.round_current), prior: n(r.round_prior), allTime: n(r.round_all_time) },
      commitsTouched: { current: n(r.commits_current), prior: n(r.commits_prior), allTime: n(r.commits_all_time) },
    };
  } catch (err) {
    process.stderr.write(`  [learning] getAuditRunWindowCounts failed: ${err.message}\n`);
    return null;
  }
}

/**
 * Conversion rate for `audit-code`/`audit-plan` (the only two skills with an
 * `audit_findings` finding lifecycle) — §2's precise definition.
 *
 * **Cohort = raise-time** (`audit_findings.created_at` in the window), never
 * fix-time — a finding raised late in the window may still show pending at
 * report time even though it is later fixed; that is expected. **Numerator
 * is a strict SUBSET of the denominator's WHERE clause** (round-3 H1 fix):
 * denominator = distinct accepted fingerprints in the cohort; numerator =
 * distinct fingerprints WITHIN that same accepted set that are also
 * fixed/verified. This guards against the numerator including a
 * fixed-but-never-accepted finding, which could push the rate above 100%.
 *
 * **Right-censoring**: evaluated at report time (current DB state), so a
 * `current`-window cohort has had systematically less time to accumulate a
 * fix than `prior`'s — the caller must render the maturity caveat and must
 * never use this to gate a verdict (§4's decision rubric deliberately does
 * not).
 *
 * @param {string} repoId
 * @param {'code'|'plan'} mode
 * @param {{currentStart: string, priorStart: string, now: string}} bounds ISO timestamps
 * @returns {Promise<{current: {numerator:number,denominator:number}, prior: {numerator:number,denominator:number}}|null>}
 */
export async function getAuditFindingConversionRate(repoId, mode, { currentStart, priorStart, now }) {
  if (!repoId || !await isCloudEnabled()) return null;
  try {
    const row = await many(
      `SELECT
         count(DISTINCT f.finding_fingerprint) FILTER (
           WHERE f.created_at >= $3 AND f.created_at < $4 AND f.adjudication_outcome = 'accepted'
         ) AS current_denominator,
         count(DISTINCT f.finding_fingerprint) FILTER (
           WHERE f.created_at >= $3 AND f.created_at < $4 AND f.adjudication_outcome = 'accepted'
             AND f.remediation_state IN ('fixed', 'verified')
         ) AS current_numerator,
         count(DISTINCT f.finding_fingerprint) FILTER (
           WHERE f.created_at >= $5 AND f.created_at < $3 AND f.adjudication_outcome = 'accepted'
         ) AS prior_denominator,
         count(DISTINCT f.finding_fingerprint) FILTER (
           WHERE f.created_at >= $5 AND f.created_at < $3 AND f.adjudication_outcome = 'accepted'
             AND f.remediation_state IN ('fixed', 'verified')
         ) AS prior_numerator
         FROM audit_findings f
         JOIN audit_runs r ON r.id = f.run_id
        WHERE r.repo_id = $1 AND r.mode = $2`,
      [repoId, mode, currentStart, now, priorStart],
    );
    const r = row[0] || {};
    const n = (v) => Number(v) || 0;
    return {
      current: { numerator: n(r.current_numerator), denominator: n(r.current_denominator) },
      prior: { numerator: n(r.prior_numerator), denominator: n(r.prior_denominator) },
    };
  } catch (err) {
    process.stderr.write(`  [learning] getAuditFindingConversionRate failed: ${err.message}\n`);
    return null;
  }
}
