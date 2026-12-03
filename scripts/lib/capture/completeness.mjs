/**
 * @fileoverview Completeness reconciliation, PURE core (docs/plans/own-model-full-capture.md
 * section 2.9, phase P0).
 *
 * Silent loss is made visible by reconciling START EVENTS from lifecycle sources that already
 * exist against their COMPLETIONS, never by trusting the capture path to count itself:
 *
 *   audit-dispatch  starts = `audit_runs` rows          completion = the run's call rows, against
 *                                                        the producing process's own counter
 *   chip-launch     starts = ledger `task` rows         completion = a later ledger `outcome` row; a start the PR sweep
 *                                                        derived from a PR is a `proxy:pr-derived`, never `ok`
 *   fleet-land      starts = ledger merged outcomes     completion = UNMEASURED: no independent start event exists yet
 *                                                        (a PR-derived merge is labelled `proxy:pr-derived`)
 *   audit-linkage   runs   = code runs old enough for a PR  completion = the run carries a work item (>= 95%)
 *
 * What cannot be observed is `unmeasured`, never zero loss. Zero starts is `unmeasured:zero-starts`,
 * never 100%. A reader never pools capture schema versions.
 *
 * Everything here is PURE (rows in, verdicts out). The store reads live in `../store/capture-completeness-queries.mjs`.
 *
 * @module scripts/lib/capture/completeness
 */
import { ATTEMPT_OUTCOMES } from './schema-version.mjs';

/** Closed per-run verdicts for the audit-dispatch source. */
export const RUN_VERDICTS = Object.freeze([
  'reconciled',          // rows observed == recorded - dropped, nothing dropped
  'dropped',             // the buffer cap shed rows and counted them: explained loss
  'gap',                 // fewer rows landed than the producer counted: UNEXPLAINED loss
  'excess',              // MORE rows than the counter admits: the counter and the rows disagree
  'in-flight',           // too young to judge (no summary yet, inside the grace window)
  'unmeasured',          // no producer counter exists: cannot tell loss from "no calls"
]);

/** Fraction of calls that must carry a price before a cost sum is compared at all. */
export const MIN_PRICED_FILL = 0.95;

/** A run younger than this has not had time to flush its summary. */
export const IN_FLIGHT_GRACE_MS = 6 * 60 * 60 * 1000;
/** A chip younger than this has not had time to land or be abandoned. */
export const CHIP_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * Judge ONE run. PURE.
 * @param {{started_at: string|Date, summaries: number, recorded: number, dropped: number, rows: number}} r
 * @param {number} nowMs
 * @returns {{verdict: string, expected: number|null, observed: number, missing: number}}
 */
export function judgeRun(r, nowMs) {
  const observed = n(r.rows);
  const summaries = n(r.summaries);
  if (summaries === 0) {
    const age = nowMs - new Date(r.started_at).getTime();
    // No counter. A young run may simply not have flushed; an old one is UNMEASURED, because zero
    // rows and zero summary cannot be told apart from a run that made no model calls at all.
    return { verdict: age < IN_FLIGHT_GRACE_MS ? 'in-flight' : 'unmeasured', expected: null, observed, missing: 0 };
  }
  const recorded = n(r.recorded);
  const dropped = n(r.dropped);
  // A counter that says zero and rows that say zero come from the SAME capture path: a broken seam and a run
  // with no model calls read alike, so it is unmeasured, never reconciled.
  if (recorded === 0 && observed === 0) return { verdict: 'unmeasured', expected: 0, observed, missing: 0 };
  const expected = Math.max(0, recorded - dropped);
  const missing = Math.max(0, expected - observed);
  if (missing > 0) return { verdict: 'gap', expected, observed, missing };
  if (observed > expected) return { verdict: 'excess', expected, observed, missing: 0 };
  if (dropped > 0) return { verdict: 'dropped', expected, observed, missing: 0 };
  return { verdict: 'reconciled', expected, observed, missing: 0 };
}

/**
 * Aggregate audit-dispatch runs per repo x capture_schema_version. PURE.
 * @param {Array<object>} runs one row per run: repo, capture_schema_version (nullable), started_at,
 *   summaries, recorded, dropped, rows, logical_calls, outcomes ({outcome: count})
 * @param {number} nowMs
 */
export function reconcileAuditDispatch(runs, nowMs) {
  const groups = new Map();
  for (const r of runs ?? []) {
    // A run with NO call rows has no knowable version: it is its own bucket, never `pre-p0`. Filed under pre-p0, the
    // runs that died before their first call (5 of them on 2026-11-29/30, all on v1 tooling) hid there and left the
    // v1 row reading `ok | unmeasured 0` (measured 2026-12-02).
    const version = n(r.rows) === 0 && r.capture_schema_version == null ? 'no-call-rows'
      : r.capture_schema_version == null || Number(r.capture_schema_version) === 0 ? 'pre-p0' : String(r.capture_schema_version);   // 'mixed' arrives already labelled
    const key = `${r.repo ?? 'unknown'}\u0000${version}`;
    let g = groups.get(key);
    if (!g) {
      g = { repo: r.repo ?? 'unknown', capture_schema_version: version, starts: 0, logical_calls: 0, attempts: 0, expected_attempts: 0,
        missing_attempts: 0, outcomes: Object.fromEntries(ATTEMPT_OUTCOMES.map((o) => [o, 0])), runs_by_verdict: Object.fromEntries(RUN_VERDICTS.map((v) => [v, 0])), gap_runs: [] };
      groups.set(key, g);
    }
    const j = judgeRun(r, nowMs);
    g.starts += 1;
    g.runs_by_verdict[j.verdict] += 1;
    g.logical_calls += n(r.logical_calls);
    g.attempts += j.observed;
    g.expected_attempts += j.expected ?? 0;
    g.missing_attempts += j.missing;
    for (const [o, c] of Object.entries(r.outcomes ?? {})) if (o in g.outcomes) g.outcomes[o] += n(c);
    if (j.verdict === 'gap') g.gap_runs.push({ run_id: r.run_id, expected: j.expected, observed: j.observed });
  }
  const out = [...groups.values()].sort((a, b) => (a.repo + a.capture_schema_version).localeCompare(b.repo + b.capture_schema_version));
  for (const g of out) {
    const judged = g.starts - g.runs_by_verdict['in-flight'];
    g.status = judged === 0 ? 'unmeasured:zero-judgeable-starts'
      : (g.runs_by_verdict.gap > 0 || g.runs_by_verdict.excess > 0) ? 'gap'
        : g.runs_by_verdict.unmeasured > 0 ? 'partial:unmeasured-runs'
          : g.runs_by_verdict.dropped > 0 ? 'partial:dropped'
            : 'ok';
  }
  return out;
}

/**
 * Chip launch: ledger `task` rows against later `outcome` rows for the same work item. PURE.
 *
 * Starts are split by SOURCE. A task the PR sweep derived (`derived`) is a record that a pull request exists, and its outcome comes
 * from the same PR, so a repo whose starts are ALL derived cannot show a chip-launch gap: it reads `proxy:pr-derived`, never `ok`
 * (docs/plans/own-model-pr-derived-work-items.md section 2.7). Derived starts are counted apart and are never judged a gap (an old
 * open PR is not a lost chip). Minted starts keep the verdicts they always had.
 * @param {Array<{repo: string, work_item_id: string|null, event_at: string|Date, has_outcome: boolean, derived?: boolean}>} tasks
 */
export function reconcileChipLaunch(tasks, nowMs) {
  const groups = new Map();
  for (const t of tasks ?? []) {
    const repo = t.repo ?? 'unknown';
    const g = groups.get(repo) ?? { repo, starts: 0, completed: 0, open: 0, uncorrelated: 0, gaps: 0, derived_starts: 0, derived_completed: 0, derived_open: 0 };
    if (t.derived) {
      g.derived_starts += 1;
      if (t.has_outcome) g.derived_completed += 1; else g.derived_open += 1;
    } else {
      g.starts += 1;
      if (t.work_item_id == null) g.uncorrelated += 1;                       // cannot be joined to a completion: unmeasured
      else if (t.has_outcome) g.completed += 1;
      else if (nowMs - new Date(t.event_at).getTime() < CHIP_GRACE_MS) g.open += 1;
      else g.gaps += 1;                                                      // old, correlated, never landed or abandoned
    }
    groups.set(repo, g);
  }
  const out = [...groups.values()].sort((a, b) => a.repo.localeCompare(b.repo));
  for (const g of out) {
    g.status = g.starts === 0 && g.derived_starts > 0 ? 'proxy:pr-derived'
      : g.gaps > 0 ? 'gap' : g.uncorrelated > 0 ? 'partial:uncorrelated' : g.completed + g.open === 0 ? 'unmeasured:zero-judgeable-starts' : 'ok';
    if (g.status === 'proxy:pr-derived') g.reason = 'every start is derived from a pull request: a record that a PR exists, not an observed chip launch';
  }
  return out;
}

/**
 * Fleet land: the merged outcomes are the only landing record, split by source. PURE.
 * @param {Array<{repo: string, merges: number, derived?: number}>} merges
 */
export function reconcileFleetLand(merges) {
  const groups = new Map();
  for (const m of merges ?? []) {
    const repo = m.repo ?? 'unknown';
    const g = groups.get(repo) ?? { starts: 0, derived: 0 };
    g.starts += n(m.merges);
    g.derived += n(m.derived);
    groups.set(repo, g);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([repo, g]) => {
    const allDerived = g.starts > 0 && g.derived === g.starts;
    return {
      repo, starts: g.starts, derived: g.derived, minted: g.starts - g.derived,
      status: allDerived ? 'proxy:pr-derived' : 'unmeasured:no-independent-start',
      reason: allDerived
        ? 'every merge is derived from a pull request: a merge count, not a measured landing start'
        : 'merged outcomes are the only landing record; a land that records nothing leaves no start to reconcile against (needs a start event from `ship-train plan`)',
    };
  });
}

/** Audit linkage passes at this fraction of eligible runs carrying a work item (the P0 Go number). */
export const AUDIT_LINKAGE_THRESHOLD = 0.95;

/**
 * Audit linkage: of the code runs old enough for a PR to have opened (and created BEFORE the repo's last PR sweep, so the sweep had
 * the chance to link them), how many carry a work item. PURE.
 *
 *   `unmeasured:no-sweep`  the repo has never been swept: nothing could have linked a run
 *   `unmeasured:zero-eligible-runs`  swept, but no run is old enough and before the sweep
 *   `ok`                   at least 95% linked
 *   `partial:unlinked`     below that, with the count and the branches most often left unlinked
 * @param {{sweeps: Array<{repo: string, last_sweep: string|Date}>, runs: Array<{repo: string, branch: string|null, linked: boolean, created_at: string|Date}>}} input
 */
export function reconcileAuditLinkage({ sweeps = [], runs = [] } = {}) {
  const lastSweep = new Map(sweeps.map((s) => [s.repo ?? 'unknown', new Date(s.last_sweep).getTime()]));
  const runsByRepo = new Map();   // one pass: never a filter over every run per repo
  for (const r of runs) { const k = r.repo ?? 'unknown'; (runsByRepo.get(k) ?? runsByRepo.set(k, []).get(k)).push(r); }
  const repos = new Set([...lastSweep.keys(), ...runsByRepo.keys()]);
  const out = [];
  for (const repo of repos) {
    const sweepAt = lastSweep.get(repo);
    if (sweepAt == null) { out.push({ repo, status: 'unmeasured:no-sweep', eligible: 0, linked: 0, unlinked: 0, top_unlinked_branches: [] }); continue; }
    const eligible = (runsByRepo.get(repo) ?? []).filter((r) => new Date(r.created_at).getTime() < sweepAt);
    const linked = eligible.filter((r) => r.linked).length;
    const unlinkedByBranch = new Map();
    for (const r of eligible) if (!r.linked) unlinkedByBranch.set(r.branch ?? '(none)', (unlinkedByBranch.get(r.branch ?? '(none)') ?? 0) + 1);
    const top = [...unlinkedByBranch.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([branch, count]) => ({ branch, count }));
    const g = { repo, eligible: eligible.length, linked, unlinked: eligible.length - linked, fraction: eligible.length ? linked / eligible.length : null, top_unlinked_branches: top };
    g.status = eligible.length === 0 ? 'unmeasured:zero-eligible-runs' : g.fraction >= AUDIT_LINKAGE_THRESHOLD ? 'ok' : 'partial:unlinked';
    out.push(g);
  }
  return out.sort((a, b) => a.repo.localeCompare(b.repo));
}

/**
 * Cost reconciliation: sum of per-call `cost_usd` against `audit_runs.total_cost_estimate`. PURE.
 * `derived`: two stored figures compared, not a metered one. Either side absent or zero reads
 * `unmeasured`, never "within tolerance".
 * @param {{call_cost_usd: number|null, run_cost_usd: number|null, priced_rows: number, rows: number}} c
 * @param {number} [tolerance]
 */
export function reconcileCost(c, tolerance = 0.05) {
  const calls = c?.call_cost_usd == null ? null : Number(c.call_cost_usd);
  const runs = c?.run_cost_usd == null ? null : Number(c.run_cost_usd);
  const rows = n(c?.rows);
  // Fill is over METERABLE attempts when the reader supplies them: a failed attempt that returned no usage has nothing
  // to price, and counting it as "unpriced" mixed a provider outcome into a capture metric (57 such attempts were the
  // whole of the v1 shortfall, measured 2026-12-02). The unmeterable count is reported, never dropped.
  const meterable = c?.meterable_rows == null ? rows : n(c.meterable_rows);
  const unmeterable = rows - meterable;
  const fill = meterable > 0 ? n(c.priced_rows) / meterable : null;
  if (calls == null || runs == null || !(runs > 0) || meterable === 0) return { status: 'unmeasured:no-eligible-rows', call_cost_usd: calls, run_cost_usd: runs, fill, unmeterable };
  const delta = Math.abs(calls - runs) / runs;
  // A sum over a subset of the calls agreeing with the total proves nothing about the rest.
  const unestimated = n(c?.unestimated_runs);
  if (unestimated > 0) return { status: 'partial:unestimated-runs', call_cost_usd: calls, run_cost_usd: runs, delta, fill, unmeterable, unestimated, label: 'derived' };
  if (fill < MIN_PRICED_FILL) return { status: 'partial:unpriced-rows', call_cost_usd: calls, run_cost_usd: runs, delta, fill, unmeterable, label: 'derived' };
  return { status: delta <= tolerance ? 'ok' : 'outside-tolerance', call_cost_usd: calls, run_cost_usd: runs, delta, fill, unmeterable, label: 'derived' };
}

/**
 * Exit code. 0 = measured and no gap; 1 = a measured gap; 3 = the gating source is unmeasured
 * (an unmeasured report is never green). Fleet-land is permanently `unmeasured` in P0 and is shown,
 * not gating.
 * @param {{auditDispatch: Array<{status: string}>, chipLaunch: Array<{status: string}>}} report
 */
export function exitCodeFor(report) {
  // A measured audit-linkage shortfall is a gap of the same standing as the others; its unmeasured states are shown, not gating.
  const all = [...(report.auditDispatch ?? []), ...(report.chipLaunch ?? []), ...(report.auditLinkage ?? []).filter((g) => g.status.startsWith('partial'))];
  if (all.some((g) => g.status === 'gap')) return 1;
  if ((report.auditDispatch ?? []).length === 0) return 3;
  // A sweep that did not complete leaves the links stale: a clean-looking reading must not pass as fresh. A skipped one was a choice.
  if (report.sweep && !(report.sweep.status === 'ok' || String(report.sweep.status).startsWith('skipped:'))) return 3;
  // Anything short of fully measured (unmeasured, partial:*) is not green: it exits 3 until it is explained.
  if (all.some((g) => g.status !== 'ok')) return 3;
  return 0;
}
