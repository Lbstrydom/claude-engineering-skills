/**
 * @fileoverview Scope the external (A/B/C) findings read to the audit UNITS the solo runs covered.
 * A unit is `(audited_sha, audited_tree)`; `commit_sha` is HEAD at capture, shared by every dirty-tree round on that
 * HEAD, so the commit-keyed merge would otherwise mix rounds. Pure: no I/O. Debt e2500821a9ba,
 * docs/plans/solo-control-unit-rekey.md.
 *
 * @module scripts/lib/solo-control/unit-scope
 */

/** The unit key of an external row, or null when its identity is incomplete. Same shape as a discovered unit's `resumeKey`. */
export function unitKeyOf(row) {
  return row?.audited_sha && row?.audited_tree ? `${row.audited_sha}:${row.audited_tree}` : null;
}

/**
 * One row per (commit, arm, canonical_id): the newest audit run, then run id, then fingerprint. The query keeps units
 * apart, so a commit passed through unscoped would otherwise count one defect once per round.
 */
function newestPerCanonical(rows) {
  const when = (r) => Number(r.run_created_us ?? 0); // microseconds: a JS Date would drop them and let run_id decide
  const rank = (a, b) => when(b) - when(a) || String(b.run_id).localeCompare(String(a.run_id), 'en') || String(a.finding_fingerprint).localeCompare(String(b.finding_fingerprint), 'en');
  const best = new Map();
  for (const r of rows) {
    const key = JSON.stringify([r.commit_sha, r.arm, r.canonical_id]);
    if (!best.has(key) || rank(r, best.get(key)) < 0) best.set(key, r);
  }
  return [...best.values()];
}

/** Commit shas are not unique across repositories (forks, shared history), and one store holds many. */
function sameRepoRows(allRows, targetFor, logs) {
  const byCommit = new Map();
  for (const r of allRows) {
    const group = byCommit.get(r.commit_sha);
    if (group) group.push(r);
    else byCommit.set(r.commit_sha, [r]);
  }
  const rows = [];
  let unmatched = false;
  let foreign = 0;
  for (const [commit, mine] of byCommit) {
    const target = targetFor(commit)?.toLowerCase();
    const kept = target ? mine.filter((r) => String(r.repo_name ?? '').toLowerCase() === target) : [];
    if (kept.length === 0) {
      unmatched = true;
      logs.push(`REFUSING: commit ${String(commit).slice(0, 12)} ${target ? `has external rows only from other repositories than ${target}` : 'cannot be tied to a repository (no local clone with an origin remote)'}.`);
    }
    foreign += mine.length - kept.length;
    rows.push(...kept);
  }
  if (foreign) logs.push(`  ${foreign} external row(s) dropped: from another repository.`);
  return { rows, unmatched };
}

/**
 * @param {object[]} extRows rows from `fetchExternalFindings` (carry commit_sha, audited_sha, audited_tree)
 * @param {{perCommit?: {sha: string, unitKey?: string}[]}[]} soloRuns
 * @param {{allowConflation?: boolean, targetFor?: (commit: string) => string|null}} [opts] `targetFor` names the repository a
 *   commit belongs to (`owner/repo`); rows of another repository are dropped, and a commit left with none refuses
 * @returns {{rows: object[], dropped: number, refuse: boolean, conflated: {commit: string, units: string[]}[], logs: string[]}}
 */
export function scopeExternalToUnits(allRows, soloRuns, { allowConflation = false, targetFor = null } = {}) {
  const unitsByCommit = new Map(); // only discovered units (key `sha:tree`); a bare-sha key is a manual commit
  const wholeCommit = new Set(); // commits some solo run reviewed as a commit diff, not as a unit
  for (const run of soloRuns) for (const c of run.perCommit || []) {
    // A partial unit keeps its findings in the run-level list; its perCommit entry holds only their count.
    const kept = c.findings?.length || c.findings > 0
      || (run.findings || []).some((f) => f.commit === c.sha && (f.unitKey ?? f.commit) === (c.unitKey ?? c.sha));
    if (c.state && c.state !== 'ran' && !kept) continue; // reviewed nothing: covers no unit and no commit
    if (!c.unitKey || !String(c.unitKey).includes(':')) { wholeCommit.add(c.sha); continue; }
    if (!unitsByCommit.has(c.sha)) unitsByCommit.set(c.sha, new Set());
    unitsByCommit.get(c.sha).add(c.unitKey);
  }
  const conflated = [...unitsByCommit].filter(([, u]) => u.size > 1).map(([commit, u]) => ({ commit, units: [...u].sort() }));
  const logs = [];
  const { rows: extRows, unmatched } = targetFor ? sameRepoRows(allRows, targetFor, logs) : { rows: allRows, unmatched: false };
  for (const c of conflated) logs.push(`${allowConflation ? '⚠' : 'REFUSING:'} commit ${c.commit.slice(0, 12)} stands for ${c.units.length} audit units (${c.units.join(', ')}) but merge is commit-keyed, so their findings would be conflated${allowConflation ? ' (--allow-unit-conflation: proceeding unscoped)' : '; pass --allow-unit-conflation to accept that'}.`);
  // No override for a repository mismatch: dropping every row of a commit would read as "found nothing".
  const refuse = unmatched || (conflated.length > 0 && !allowConflation);
  const conflatedSet = new Set(conflated.map((c) => c.commit));
  let dropped = 0;
  const rows = extRows.filter((r) => {
    const units = unitsByCommit.get(r.commit_sha);
    if (!units || units.size !== 1 || conflatedSet.has(r.commit_sha)) return true;
    if (units.has(unitKeyOf(r))) return true;
    dropped++;
    return false;
  });
  for (const commit of [...unitsByCommit.keys()].filter((k) => wholeCommit.has(k))) logs.push(`⚠ commit ${commit.slice(0, 12)} was also reviewed as a whole commit diff, not as its audited unit; external rows are scoped to the unit.`);
  if (dropped) logs.push(`  ${dropped} external row(s) dropped: not from the audited unit of their commit (other tree, or no identity).`);
  return { rows: newestPerCanonical(rows), dropped, refuse, conflated, logs };
}
