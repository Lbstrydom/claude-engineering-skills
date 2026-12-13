/**
 * @fileoverview audit_pass_stats writes and timings.
 * Re-exported by `../runs-findings.mjs`, the public surface.
 *
 * @module scripts/lib/store/runs-findings/pass-stats
 */
import { many, one, insertReturning, updateWhere } from '../../db/query.mjs';
import { isCloudEnabled } from '../repo.mjs';
import { runOwnedBy } from '../run-scope.mjs';
import { detectPassStatsRoundColumn, columnExists } from '../column-probes.mjs';

// ── audit_pass_stats ───────────────────────────────────────────────────────

/**
 * Insert a pass-level stats row.
 *
 * @param {number} [round] 1-based audit round. Written only when the `round`
 *   column exists (migration 20260605120000); on an un-migrated store it is
 *   omitted and the row defaults to round 1 server-side — preserving today's
 *   behaviour (WS1 §1.3a). An UNRESOLVED probe is not that store: omitting the
 *   round would file a round-N row as round 1, so the call returns `applied:false`
 *   (`round-probe-unresolved`): a visible lost write (audit.passStats is lost-only), not a bad row.
 * @param {{detectRound?: Function}} [deps] test seam
 */
export async function recordPassStats(runId, passName, stats, round, deps = {}) {
  if (!runId) return { applied: false, rows: 0, reason: 'no-run-id' };
  if (!await isCloudEnabled()) return { applied: false, rows: 0, reason: 'cloud-off' };
  const { detectRound = detectPassStatsRoundColumn, repoId } = deps;
  if (!await runOwnedBy(runId, repoId)) return { applied: false, rows: 0, reason: 'foreign-run', error: new Error(`recordPassStats: audit_runs ${runId} belongs to another repo`) };
  const { present: hasRound, definitive: roundProbeDefinitive } = await detectRound();
  if (Number.isInteger(round) && !hasRound && !roundProbeDefinitive) return { applied: false, rows: 0, reason: 'round-probe-unresolved' };
  // Model-A/B/C per-arm-execution columns (migration 20260701120000): written
  // only when present AND the caller supplied them, so the normal audit path is
  // byte-identical on an un-migrated store or when not shadowing.
  const armCols = {};
  if (stats.sourceModel !== undefined && await columnExists('audit_pass_stats', 'source_model', many, isCloudEnabled)) armCols.source_model = stats.sourceModel;
  if (stats.stage !== undefined && await columnExists('audit_pass_stats', 'stage', many, isCloudEnabled)) armCols.stage = stats.stage;
  if (stats.structuredOutputOk !== undefined && await columnExists('audit_pass_stats', 'structured_output_ok', many, isCloudEnabled)) armCols.structured_output_ok = stats.structuredOutputOk;
  if (stats.costUsd !== undefined && await columnExists('audit_pass_stats', 'cost_usd', many, isCloudEnabled)) armCols.cost_usd = stats.costUsd;
  if (stats.usageUnmeterable !== undefined && await columnExists('audit_pass_stats', 'usage_unmeterable', many, isCloudEnabled)) armCols.usage_unmeterable = stats.usageUnmeterable;
  // v2 (migration 20260701140000): the explicit arm for per-arm cost attribution
  // (B-gemini vs C-gemini share stage='gemini' + model, so cost splits by arm).
  if (stats.arm !== undefined && await columnExists('audit_pass_stats', 'arm', many, isCloudEnabled)) armCols.arm = stats.arm;
  try {
    await insertReturning('audit_pass_stats', {
      run_id: runId,
      pass_name: passName,
      findings_raised: stats.raised || 0,
      findings_accepted: stats.accepted || 0,
      findings_dismissed: stats.dismissed || 0,
      findings_compromised: stats.compromised || 0,
      input_tokens: stats.inputTokens,
      output_tokens: stats.outputTokens,
      latency_ms: stats.latencyMs,
      reasoning_effort: stats.reasoning,
      prompt_variant_id: stats.promptVariantId,
      ...(hasRound && Number.isInteger(round) ? { round } : {}),
      ...armCols,
    });
    return { applied: true, rows: 1 };
  } catch (err) {
    process.stderr.write(`  [learning] recordPassStats failed: ${err.message}\n`);
    // Receipt, same contract as recordFindings: the caller cannot otherwise tell
    // a persisted stat row from a swallowed failure.
    return { applied: false, rows: 0, reason: 'write-failed', error: err };
  }
}

/**
 * After deliberation, update findings_accepted / findings_dismissed /
 * findings_compromised on each pass's stats row. Called by outcome-sync.
 *
 * Post-deliberation counts are run-FINAL (canonical adjudication truth lives in
 * audit_findings.adjudication_outcome; these are denormalized telemetry). Under
 * run-unification one run_id spans many per-round pass_stats rows, so matching
 * on (run_id, pass_name) alone overwrites EVERY round's row. Scope to the LATEST
 * round's row per pass (WS1 §1.3a / Gemini-R2-H1); on a store CONFIRMED to lack
 * the `round` column fall back to the original match. An UNRESOLVED probe is
 * not that store — it refuses the fallback rather than overwrite every round.
 *
 * @param {{many?: Function, one?: Function, updateWhere?: Function, isCloudEnabled?: Function}} [deps] test seam
 * @returns {Promise<{updated: number, attempted: number, reason?: string}|undefined>}
 *   `undefined` only when nothing was attempted (no runId / cloud off).
 */
export async function updatePassStatsPostDeliberation(runId, passCounts, deps = {}) {
  const { many: manyFn = many, one: oneFn = one, updateWhere: updateWhereFn = updateWhere, isCloudEnabled: cloudFn = isCloudEnabled } = deps;
  if (!runId || !await cloudFn()) return;
  const entries = Object.entries(passCounts || {});
  if (!await runOwnedBy(runId, deps.repoId)) {
    process.stderr.write(`  [learning] updatePassStats: run ${runId} belongs to another repo — not written\n`);
    return { updated: 0, attempted: entries.length, reason: 'foreign-run' };
  }
  const { present: hasRound, definitive } = await detectPassStatsRoundColumn(manyFn, cloudFn);
  if (!definitive) {
    process.stderr.write(`  [learning] updatePassStats: audit_pass_stats.round probe unresolved — refusing the all-rounds fallback; ${entries.length} pass row(s) not updated\n`);
    return { updated: 0, attempted: entries.length, reason: 'round-probe-unresolved' };
  }
  let updated = 0;
  for (const [passName, counts] of entries) {
    try {
      const patch = { findings_accepted: counts.accepted, findings_dismissed: counts.dismissed, findings_compromised: counts.compromised || 0 };
      const where = { run_id: runId, pass_name: passName };
      if (hasRound) {
        const maxRow = await oneFn(`SELECT max(round) AS r FROM audit_pass_stats WHERE run_id = $1 AND pass_name = $2`, [runId, passName]);
        where.round = maxRow?.r ?? null; // null: no stats row for this pass — matches nothing
      }
      // An UPDATE that matched nothing is not a write, however cleanly it returned.
      const { rowCount } = where.round === null ? { rowCount: 0 } : await updateWhereFn('audit_pass_stats', patch, where);
      if (rowCount > 0) updated += 1;
      else process.stderr.write(`  [learning] updatePassStats(${passName}): no audit_pass_stats row for run ${runId} — not written\n`);
    } catch (err) {
      process.stderr.write(`  [learning] updatePassStats(${passName}) failed: ${err.message}\n`);
    }
  }
  return { updated, attempted: entries.length };
}

/**
 * Average pass timing/token data per pass_name across all rows where
 * input_tokens > 0. Aggregated IN SQL — this used to ship every historical
 * stats row into Node to compute a handful of averages. A NULL output/latency
 * counts as 0 (sum() skips it; the row still counts), as the JS loop did.
 * @param {{many?: Function, isCloudEnabled?: Function}} [deps] test seam
 */
export async function getPassTimings(deps = {}) {
  const { many: manyFn = many, isCloudEnabled: cloudFn = isCloudEnabled } = deps;
  if (!await cloudFn()) return [];
  try {
    const rows = await manyFn(
      `SELECT pass_name, count(*) AS n, sum(input_tokens) AS total_in,
              coalesce(sum(output_tokens), 0) AS total_out, coalesce(sum(latency_ms), 0) AS total_lat
         FROM audit_pass_stats WHERE input_tokens > 0
        GROUP BY pass_name ORDER BY pass_name`
    );
    return rows.map((r) => {
      const n = Number(r.n);
      return {
        passName: r.pass_name,
        avgInputTokens: Math.round(Number(r.total_in) / n),
        avgOutputTokens: Math.round(Number(r.total_out) / n),
        avgLatencyMs: Math.round(Number(r.total_lat) / n),
        runCount: n,
      };
    });
  } catch (err) {
    process.stderr.write(`  [learning] getPassTimings failed: ${err.message}\n`);
    return [];
  }
}
