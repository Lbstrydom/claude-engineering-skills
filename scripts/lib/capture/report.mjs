/**
 * @fileoverview The capture-completeness report builder and renderer, shared by the `capture:completeness`
 * CLI and the dashboard panel so the two can never disagree (docs/plans/own-model-full-capture.md section 2.9).
 * Metadata only. `deps.queries` is the test seam.
 *
 * @module scripts/lib/capture/report
 */
import { reconcileAuditDispatch, reconcileChipLaunch, reconcileFleetLand, reconcileAuditLinkage, reconcileCost, exitCodeFor } from './completeness.mjs';
import { CAPTURE_SCHEMA_VERSION } from './schema-version.mjs';
import { SWEEP_NON_GATING } from './sweep-first.mjs';

/** Build the report from the store. `deps` is the test seam. */
export async function buildReport({ days = 7, repo = null, nowMs = Date.now(), deps = {}, sweep = null } = {}) {
  const q = deps.queries ?? await import('../store/capture-completeness-queries.mjs');
  const [runs, tasks, merges, cost, linkage] = await Promise.all([
    q.readAuditRuns({ days, repo }), q.readChipTasks({ days, repo }), q.readFleetMerges({ days, repo }), q.readCostFigures({ days, repo }),
    q.readAuditLinkage({ days, repo }),
  ]);
  const report = {
    schema: 'capture-completeness/v1', capture_schema_version: CAPTURE_SCHEMA_VERSION, windowDays: days, repo,
    auditDispatch: reconcileAuditDispatch(runs, nowMs),
    chipLaunch: reconcileChipLaunch(tasks, nowMs),
    fleetLand: reconcileFleetLand(merges),
    auditLinkage: reconcileAuditLinkage(linkage),
    cost: reconcileCost(cost),
    ...(sweep ? { sweep } : {}),   // the sweep that preceded this reading (absent = none ran: a library caller, e.g. the dashboard)
  };
  report.exitCode = exitCodeFor(report);
  return report;
}

/** One line per group, so a person reads the loss without reading JSON. */
export function renderReport(r) {
  const lines = [`capture:completeness (window ${r.windowDays}d, schema v${r.capture_schema_version}) exit ${r.exitCode}`];
  const sect = (title, rows, fmt) => {
    lines.push(`${title}:${rows.length ? '' : ' unmeasured:zero-starts'}`);
    for (const g of rows) lines.push(`  ${fmt(g)}`);
  };
  sect('audit-dispatch', r.auditDispatch, (g) => `${g.repo} v${g.capture_schema_version}: ${g.status} | starts ${g.starts}, attempts ${g.attempts}/${g.expected_attempts} expected, logical ${g.logical_calls}, ${JSON.stringify(g.runs_by_verdict)}`);
  sect('chip-launch', r.chipLaunch, (g) => `${g.repo}: ${g.status} | starts ${g.starts}, completed ${g.completed}, open ${g.open}, gaps ${g.gaps}, uncorrelated ${g.uncorrelated}${g.derived_starts ? ` | PR-derived (proxy) starts ${g.derived_starts}: completed ${g.derived_completed}, open ${g.derived_open}` : ''}`);
  sect('fleet-land', r.fleetLand, (g) => `${g.repo}: ${g.status} | starts ${g.starts} (PR-derived ${g.derived ?? 0}, other ${g.minted ?? g.starts})`);
  lines.push(`audit-linkage:${(r.auditLinkage ?? []).length ? '' : ' unmeasured:no-runs'}`);
  for (const g of r.auditLinkage ?? []) {
    lines.push(`  ${g.repo}: ${g.status} | eligible ${g.eligible}, linked ${g.linked}${g.fraction == null ? '' : ` (${(g.fraction * 100).toFixed(1)}%)`}${g.top_unlinked_branches?.length ? `, top unlinked branches ${g.top_unlinked_branches.map((b) => `${b.branch}=${b.count}`).join(' ')}` : ''}`);
  }
  if (r.sweep) lines.push(`pr-sweep: ${r.sweep.status}${r.sweep.gh_account ? ` (gh account ${r.sweep.gh_account})` : ''}${SWEEP_NON_GATING.includes(r.sweep.status) ? '' : ' | links may be stale: this reading is NOT fresh'}${r.sweep.status === 'ok' && !r.repo && r.sweep.repo ? ` | swept ${r.sweep.repo} only: other repos below were not swept by this run` : ''}`);
  lines.push(`cost: ${r.cost.status}${r.cost.delta == null ? '' : ` (delta ${(r.cost.delta * 100).toFixed(1)}%, derived)`}${r.cost.fill == null ? '' : `, priced ${(r.cost.fill * 100).toFixed(2)}% of meterable`}${r.cost.unmeterable ? `, ${r.cost.unmeterable} unmeterable attempt(s)` : ''}`);
  return lines.join('\n');
}
