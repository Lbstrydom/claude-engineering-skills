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
 * @param {object[]} extRows rows from `fetchExternalFindings` (carry commit_sha, audited_sha, audited_tree)
 * @param {{perCommit?: {sha: string, unitKey?: string}[]}[]} soloRuns
 * @param {{allowConflation?: boolean}} [opts]
 * @returns {{rows: object[], dropped: number, refuse: boolean, conflated: {commit: string, units: string[]}[], logs: string[]}}
 */
export function scopeExternalToUnits(extRows, soloRuns, { allowConflation = false } = {}) {
  const unitsByCommit = new Map(); // only discovered units (key `sha:tree`); a bare-sha key is a manual commit
  for (const run of soloRuns) for (const c of run.perCommit || []) {
    if (!c.unitKey || !String(c.unitKey).includes(':')) continue;
    if (!unitsByCommit.has(c.sha)) unitsByCommit.set(c.sha, new Set());
    unitsByCommit.get(c.sha).add(c.unitKey);
  }
  const conflated = [...unitsByCommit].filter(([, u]) => u.size > 1).map(([commit, u]) => ({ commit, units: [...u].sort() }));
  const logs = [];
  for (const c of conflated) logs.push(`${allowConflation ? '⚠' : 'REFUSING:'} commit ${c.commit.slice(0, 12)} stands for ${c.units.length} audit units (${c.units.join(', ')}) but merge is commit-keyed, so their findings would be conflated${allowConflation ? ' (--allow-unit-conflation: proceeding unscoped)' : '; pass --allow-unit-conflation to accept that'}.`);
  const refuse = conflated.length > 0 && !allowConflation;
  const conflatedSet = new Set(conflated.map((c) => c.commit));
  let dropped = 0;
  const rows = extRows.filter((r) => {
    const units = unitsByCommit.get(r.commit_sha);
    if (!units || units.size !== 1 || conflatedSet.has(r.commit_sha)) return true;
    if (units.has(unitKeyOf(r))) return true;
    dropped++;
    return false;
  });
  if (dropped) logs.push(`  ${dropped} external row(s) dropped: not from the audited unit of their commit (other tree, or no identity).`);
  return { rows, dropped, refuse, conflated, logs };
}
