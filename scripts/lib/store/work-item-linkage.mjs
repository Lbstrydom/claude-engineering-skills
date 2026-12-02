/**
 * @fileoverview Store side of the audit linkage (docs/plans/own-model-pr-derived-work-items.md sections 2.3, 2.5).
 *
 * `linkAuditRuns` writes the work item of a PR onto the audit runs the planner tied to it. It is
 *   - NULL-only: a run that already has a work item is never rewritten;
 *   - repo-scoped: a run of another repo updates nothing and is reported `refused:foreign-repo`;
 *   - bound to the LEDGER: it writes the id the ledger retains for the PR (re-read under the PR's binding lock), never an id of its
 *     own, so the run and the ledger rows can never name different work items;
 *   - purge-safe: it follows the lock order of `insertLedgerEventsTx` (per-PR binding locks, then the shared purge lock), so a
 *     purge that commits first wins and creates no new link to the purged item; the provenance repair carries the same barriers
 *     in its own WHERE clause;
 *   - ONE transaction, so an error leaves no run half-linked.
 *
 * @module scripts/lib/store/work-item-linkage
 */
import { many, query, withTx } from '../db/query.mjs';
import { isCloudEnabled } from './repo.mjs';
import { lockPrBindingsTx, readPrBindingsTx } from './own-model-ledger.mjs';
import { derivedPrWorkItemSuffix } from '../ledger/work-item.mjs';

/**
 * This repo's code runs created since `sinceMs` that have no work item, newest first. A run with one is final and never read.
 * @param {{repoName: string, sinceMs: number, limit?: number}} a
 * @returns {Promise<Array<{id: string, branch: string|null, audited_sha: string|null, commit_sha: string|null, created_at: string}>>}
 */
export const LINKABLE_RUNS_LIMIT = 5000;
export async function readLinkableRuns({ repoName, sinceMs, limit = LINKABLE_RUNS_LIMIT }) {
  if (!await isCloudEnabled()) return [];
  return many(
    `SELECT r.id, r.branch, r.audited_sha, r.commit_sha, r.created_at
       FROM audit_runs r JOIN audit_repos repo ON repo.id = r.repo_id
      WHERE repo.name = $1 AND r.mode = 'code' AND r.work_item_id IS NULL AND r.created_at >= to_timestamp($2::double precision / 1000.0)
      ORDER BY r.created_at DESC LIMIT $3`, [repoName, sinceMs, limit]);
}

/**
 * @param {Array<{runId: string, prNumber: number}>} links planned links (a PR NUMBER per run: the id is resolved here, under lock)
 * @param {{repoName: string}} o
 * @returns {Promise<{status: 'ok'|'unavailable'|'partial:unverified-writes', linked: number, deferred: number, purged: number, foreign: number, already: number, unverified: number, provenance_repaired: number, byPr: Record<string, string>}>}
 */
export async function linkAuditRuns(links, { repoName }) {
  const out = { status: 'ok', linked: 0, deferred: 0, purged: 0, foreign: 0, already: 0, unverified: 0, provenance_repaired: 0, byPr: {} };
  if (!await isCloudEnabled()) return { ...out, status: 'unavailable', reason: 'cloud-off' };
  const repoRows = await many('SELECT id FROM audit_repos WHERE name = $1', [repoName]);
  if (repoRows.length !== 1) return { ...out, status: 'unavailable', reason: 'repo-unresolved' };
  const repoId = repoRows[0].id;

  await withTx(async () => {
    // Lock order, everywhere: per-PR binding locks (ascending), THEN the shared purge lock.
    const prs = [...new Set(links.map((l) => l.prNumber))].sort((a, b) => a - b);
    await lockPrBindingsTx(prs.map((number) => ({ repo: repoName, number })));
    await query('SELECT pg_advisory_xact_lock_shared(own_model_purge_lock_key())');

    const bindings = await readPrBindingsTx(repoName, prs);   // pr number -> retained work item (the ledger's own), one query

    const items = [...new Set(bindings.values())];
    const suffixes = prs.map((n) => derivedPrWorkItemSuffix(repoName, n));
    const barriers = await many(
      `SELECT scope_kind, scope_value FROM own_model_purge_barrier
        WHERE (scope_kind = 'work_item' AND (scope_value = ANY($1::text[]) OR substr(scope_value, 14) = ANY($3::text[])))
           OR (scope_kind = 'repo' AND scope_value = ANY($2::text[]))`, [items, [repoName, repoId], suffixes]);
    const repoBarred = barriers.some((b) => b.scope_kind === 'repo');
    const itemBarred = new Set(barriers.filter((b) => b.scope_kind === 'work_item').map((b) => b.scope_value));
    const suffixBarred = new Set(barriers.filter((b) => b.scope_kind === 'work_item').map((b) => b.scope_value.slice(13)));

    const writable = [];
    for (const l of links) {
      const item = bindings.get(l.prNumber);
      if (!item) { out.deferred += 1; continue; }   // the PR's events were refused or are not written yet: link nothing
      if (repoBarred || itemBarred.has(item) || suffixBarred.has(derivedPrWorkItemSuffix(repoName, l.prNumber))) { out.purged += 1; continue; }
      writable.push({ ...l, item });
    }
    // One scoped, NULL-only UPDATE for every link; RETURNING says which rows it actually wrote, so nothing is counted on faith.
    if (writable.length) {
      const wrote = await many(
        `UPDATE audit_runs a SET work_item_id = v.item FROM unnest($1::uuid[], $2::text[]) AS v(id, item)
          WHERE a.id = v.id AND a.repo_id = $3 AND a.work_item_id IS NULL RETURNING a.id`, [writable.map((l) => l.runId), writable.map((l) => l.item), repoId]);
      const done = new Set(wrote.map((r) => r.id));
      for (const l of writable) if (done.has(l.runId)) { out.linked += 1; out.byPr[l.prNumber] = l.item; }
      const rest = writable.filter((l) => !done.has(l.runId));
      if (rest.length) {
        // another repo's row is classified by its repo_id alone: its work item is never read
        const rows = await many('SELECT id, repo_id, CASE WHEN repo_id = $2 THEN work_item_id END AS work_item_id FROM audit_runs WHERE id = ANY($1::uuid[])', [rest.map((l) => l.runId), repoId]);
        const byId = new Map(rows.map((r) => [r.id, r]));
        for (const l of rest) {
          const row = byId.get(l.runId);
          if (row && row.repo_id !== repoId) out.foreign += 1;
          else if (row && row.work_item_id) out.already += 1;      // genuinely populated (explicit, or linked earlier): final
          else out.unverified += 1;                                // missing, unreadable, or still NULL after the write: never "already linked"
        }
      }
      if (out.unverified) out.status = 'partial:unverified-writes';
    }

    // Provenance rows follow their run's link. This covers runs linked earlier and rows that arrived after the run was linked, and
    // it carries the barriers in its own WHERE clause, so it cannot create a link to a purged item either.
    if (!repoBarred) {
      const rep = await query(
        `UPDATE llm_call_provenance p SET work_item_id = r.work_item_id
           FROM audit_runs r
          WHERE p.audit_run_id = r.id AND p.work_item_id IS NULL AND r.work_item_id IS NOT NULL AND r.repo_id = $1
            AND NOT EXISTS (SELECT 1 FROM own_model_purge_barrier b
                             WHERE (b.scope_kind = 'work_item' AND (b.scope_value = r.work_item_id OR substr(b.scope_value, 14) = substr(r.work_item_id, 14)))
                                OR (b.scope_kind = 'repo' AND b.scope_value = ANY($2::text[])))`, [repoId, [repoName, repoId]]);
      out.provenance_repaired = rep.rowCount ?? 0;
    }
  });
  return out;
}
