/**
 * @fileoverview Small sync-pr pieces (CI cancel of a superseded PR, fb1cb13e; the PR-body audit statement). Split out of sync-pr.mjs, which is at the
 * file-size limit.
 * @module scripts/lib/sync-pr-extras
 */
import { ok, why } from './sync-base-lag.mjs';
import { shellQuoteSingle } from './shell-quote.mjs';

/** One page: a sync branch has a handful of runs; a full page is reported as possibly truncated, never read as complete. */
const RUN_LIST_LIMIT = 200;

/** CI run statuses that still hold a runner or a queue slot. */
const LIVE_RUN_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);

/**
 * Closing a PR does not stop its CI: on a single-runner consumer a superseded sync PR's in-flight run held the queue for
 * ~45 minutes with a verdict nobody could act on (fb1cb13e, storyline 2026-12-05). Cancel the closed PR's queued and
 * in-progress runs. Best-effort by design: the PR is already closed, so a failure is a warning that names the manual
 * command, never a reason to un-close or to fail the sync.
 */
export function cancelSupersededRuns(gh, pr, out, log) {
  const q = shellQuoteSingle; // a branch is any git ref: quote it in every command we print (audit H2)
  const listed = gh(['run', 'list', '--branch', pr.branch, '--limit', String(RUN_LIST_LIMIT), '--json', 'databaseId,status,headSha']);
  if (!ok(listed)) { out.warnings.push(`could not list CI runs of closed sync PR #${pr.number} (${why(listed)}) — cancel any in-flight run by hand: gh run list --branch ${q(pr.branch)}`); return; }
  let runs = [];
  const text = String(listed.stdout ?? '').trim();
  if (text) {
    try { runs = JSON.parse(text); } catch { runs = null; }
    if (!Array.isArray(runs)) { out.warnings.push(`unparseable CI run list for closed sync PR #${pr.number} — cancel any in-flight run by hand: gh run list --branch ${q(pr.branch)}`); return; }
  }
  if (runs.length >= RUN_LIST_LIMIT) out.warnings.push(`CI run list of closed sync PR #${pr.number} is a full page (${RUN_LIST_LIMIT}); an older in-flight run may remain - check gh run list --branch ${q(pr.branch)}`);
  const live = runs.filter((x) => x && LIVE_RUN_STATUSES.has(x.status) && Number.isInteger(x.databaseId));
  // Only runs on the closed PR's own head are ours to cancel: a same-named branch elsewhere shares the name, not the commit. Live runs on
  // OTHER commits (an earlier push of this PR, or a fork's) are named, never cancelled and never silently ignored (audit M2/M3).
  const other = live.filter((x) => x.headSha !== pr.headRefOid);
  if (other.length) out.warnings.push(`${other.length} live CI run(s) on branch ${q(pr.branch)} are on another commit than closed PR #${pr.number}'s head (${other.map((x) => x.databaseId).join(', ')}) - left running; cancel by hand if they are yours: gh run cancel <id>`);
  for (const r of live.filter((x) => x.headSha === pr.headRefOid)) {
    const c = gh(['run', 'cancel', String(r.databaseId)]);
    if (ok(c)) { out.cancelledRuns.push({ prNumber: pr.number, runId: r.databaseId, status: r.status }); log(`  cancelled ${r.status} CI run ${r.databaseId} of closed PR #${pr.number}`); }
    else out.warnings.push(`could not cancel CI run ${r.databaseId} of closed sync PR #${pr.number} (${why(c)}) — gh run cancel ${r.databaseId}`);
  }
}

/**
 * The audit statement every sync PR body carries (WCA): a sync PR is mechanical, so it either says why it has no audit or
 * points at the upstream PRs whose audits it carries. Never absent, never both. Returns the lines plus a trailing blank.
 */
export function auditStatementLines({ repo, commitSha, upstreamPrs = [] }) {
  return [
    ...(upstreamPrs.length > 0
      ? upstreamPrs.map((p) => `Audited upstream in: ${p.url}`)
      : [`no audit: mechanical sync of upstream commit https://github.com/${repo}/commit/${commitSha} - no code is authored in this PR and it carries no audit evidence of its own; see the upstream commit`]),
    '',
  ];
}
