/**
 * @fileoverview Store side of the own-model decision ledger
 * (docs/plans/own-model-decision-ledger.md decisions 3, 8, 10, 12, 13).
 *
 * `recordLedgerEvents` is the ONLY writer. It re-validates the PERSISTED contract
 * (never ingress: shaping already happened in `prepareLedgerEvent`), takes the
 * purge advisory lock in SHARED mode so a concurrent `own_model_purge` waits for
 * it, refuses events older than their scope's purge barrier, and inserts
 * `ON CONFLICT DO NOTHING` so a replay or a duplicate derived observation is a
 * counted no-op rather than a second row.
 *
 * Per-event receipt states: `persisted | duplicate | refused`. Delivery states
 * that involve no store (`spooled`, `disabled`, `failed-*`) belong to the caller.
 *
 * @module scripts/lib/store/own-model-ledger
 */
import { many, query, withTx } from '../db/query.mjs';
import { isCloudEnabled } from './repo.mjs';
import { parsePersisted } from '../ledger/schemas.mjs';
import { PR_SWEEP_SESSION_REF, derivedPrWorkItemSuffix } from '../ledger/work-item.mjs';
import { scanForSecrets } from '../secret-patterns.mjs';

/** Strings of a payload that are narrative, for the writer's second secret check. */
function narrativeText(p) {
  const out = [];
  for (const k of ['brief_text', 'brief_ref', 'rationale', 'state_summary', 'proposal_text', 'revision_text']) if (typeof p?.[k] === 'string') out.push(p[k]);
  for (const o of p?.options ?? []) for (const k of ['label', 'summary']) if (typeof o?.[k] === 'string') out.push(o[k]);
  return out.join('\n');
}

/**
 * The generation producers should stamp: the highest barrier generation, or 0.
 * @returns {Promise<number>}
 */
export async function readPurgeGeneration() {
  const rows = await many('SELECT COALESCE(MAX(generation), 0)::text AS g FROM own_model_purge_barrier');
  return Number(rows[0]?.g ?? 0);
}

/**
 * Resolve a repo by canonical name and read its eligibility flag. A lookup that
 * cannot run is `'unknown'` — never `null` — so the shaping fails closed.
 * @param {string|null} repoName
 * @returns {Promise<{id: string|null, name: string|null, flag: true|false|null|'unknown'}>}
 */
export async function lookupRepoFlag(repoName) {
  if (!repoName) return { id: null, name: null, flag: 'unknown' };
  try {
    if (!await isCloudEnabled()) return { id: null, name: repoName, flag: 'unknown' };
    const rows = await many('SELECT id, name, training_eligible FROM audit_repos WHERE name = $1', [repoName]);
    if (rows.length !== 1) return { id: null, name: repoName, flag: 'unknown' };
    return { id: rows[0].id, name: rows[0].name, flag: rows[0].training_eligible };
  } catch {
    return { id: null, name: repoName, flag: 'unknown' };
  }
}

/** The PR number a PR-derived event is about (`pr:<n>` in a task's brief_ref or an outcome's ref), or null. */
function prNumberOf(e) {
  if (e.session_ref !== PR_SWEEP_SESSION_REF || !e.repo_name) return null;
  const ref = e.kind === 'task' ? e.payload?.brief_ref : e.kind === 'outcome' ? e.payload?.ref : null;
  const m = typeof ref === 'string' ? ref.match(/^pr:(\d{1,7})$/) : null;
  return m ? Number(m[1]) : null;
}

const prBindingLockKey = (repo, n) => `pr-binding:${repo}#${n}`;

/**
 * The work item already bound to a PR: the `work_item_id` of the earliest PR-derived ledger row of this repo naming it.
 * MUST run inside a transaction holding the PR's binding lock (`insertLedgerEventsTx`, `linkAuditRuns`), so two producers
 * of one PR serialise and the second always sees the first's binding. A purge deletes the rows, so a purged PR reads unbound.
 * @param {string} repoName
 * @param {number} number
 * @returns {Promise<string|null>}
 */
export async function readPrBindingTx(repoName, number) {
  const ref = `pr:${number}`;
  const rows = await many(
    `SELECT work_item_id FROM own_model_ledger
      WHERE repo_name = $1 AND session_ref = $2 AND work_item_id IS NOT NULL
        AND ((kind = 'task' AND payload->>'brief_ref' = $3) OR (kind = 'outcome' AND payload->>'ref' = $3))
      ORDER BY ingested_at, event_at, event_id LIMIT 1`, [repoName, PR_SWEEP_SESSION_REF, ref]);
  return rows[0]?.work_item_id ?? null;
}

/**
 * `readPrBindingTx` for many PRs in ONE query (the same predicate and order, so the retained binding is the same one).
 * @returns {Promise<Map<number, string>>} PR number -> work item (absent = unbound)
 */
export async function readPrBindingsTx(repoName, numbers) {
  if (!numbers.length) return new Map();
  const refs = numbers.map((n) => `pr:${n}`);
  const rows = await many(
    `SELECT DISTINCT ON (ref) ref, work_item_id FROM (
       SELECT COALESCE(payload->>'brief_ref', payload->>'ref') AS ref, work_item_id, ingested_at, event_at, event_id FROM own_model_ledger
        WHERE repo_name = $1 AND session_ref = $2 AND work_item_id IS NOT NULL
          AND ((kind = 'task' AND payload->>'brief_ref' = ANY($3::text[])) OR (kind = 'outcome' AND payload->>'ref' = ANY($3::text[])))) b
      ORDER BY ref, ingested_at, event_at, event_id`, [repoName, PR_SWEEP_SESSION_REF, refs]);
  return new Map(rows.map((r) => [Number(r.ref.slice(3)), r.work_item_id]));
}

/** Take the per-PR binding locks (ascending, so two batches cannot deadlock). Lock order everywhere: these, THEN the purge lock. */
export async function lockPrBindingsTx(prs) {
  const keys = [...new Set(prs.map(({ repo, number }) => prBindingLockKey(repo, number)))].sort();
  if (!keys.length) return;
  // ONE round trip, still in ascending key order: the ordered subquery (OFFSET 0 keeps the planner from flattening it) is what the
  // lock function is evaluated over, row by row.
  await query('SELECT count(pg_advisory_xact_lock(hashtextextended(k, 0))) FROM (SELECT k FROM unnest($1::text[]) AS k ORDER BY k OFFSET 0) s', [keys]);
}

/**
 * The transaction BODY of `recordLedgerEvents`, shared with every writer that must obey the same locks and barriers.
 * Order: per-PR binding locks (ascending) -> shared purge lock -> binding re-read -> barrier check -> insert.
 * PR-derived events are re-pointed at the PR's retained binding; an event whose resolved id differed is reported in
 * `conflicts` (`conflict:binding-changed`), never silently rewritten without a trace.
 * MUST be called inside `withTx`.
 * @param {object[]} accepted validated PERSISTED events
 * @returns {Promise<{receipts: object[], generation: number, conflicts: Array<{repo: string, pr: number, kept: string, offered: string}>}>}
 */
export async function insertLedgerEventsTx(accepted) {
  const receipts = [];
  const conflicts = [];
  const prKeys = accepted.map((e) => ({ repo: e.repo_name, number: prNumberOf(e) })).filter((k) => k.number != null);
  await lockPrBindingsTx(prKeys);
  // SHARED: any number of writers; an exclusive purge waits for all of them.
  await query('SELECT pg_advisory_xact_lock_shared(own_model_purge_lock_key())');

  // Re-point PR-derived events at the retained binding. A PR's first event in this batch (earliest event_at) binds it when none exists.
  const bound = new Map();   // `${repo}#${n}` -> work item
  for (const e of [...accepted].sort((a, b) => String(a.event_at).localeCompare(String(b.event_at)))) {
    const n = prNumberOf(e);
    if (n == null) continue;
    const key = `${e.repo_name}#${n}`;
    if (!bound.has(key)) bound.set(key, (await readPrBindingTx(e.repo_name, n)) ?? e.work_item_id ?? null);
    const kept = bound.get(key);
    if (kept && e.work_item_id && e.work_item_id !== kept) conflicts.push({ repo: e.repo_name, pr: n, kept, offered: e.work_item_id });
    if (kept) e.work_item_id = kept;
  }

  const items = [...new Set([
    ...accepted.map((e) => e.work_item_id),
    ...conflicts.map((c) => c.offered),
  ].filter(Boolean))];
  const repos = [...new Set(accepted.flatMap((e) => [e.repo_name, e.repo_id]).filter(Boolean))];
  // A purged PR's binding row is gone, so a barrier on ANY id the PR could derive to also refuses it: match the derived id's
  // timestamp-free suffix, which is a function of repo and number alone.
  const suffixes = [...new Set(prKeys.map(({ repo, number }) => derivedPrWorkItemSuffix(repo, number)))];
  const barriers = await many(
    `SELECT scope_kind, scope_value, generation::text AS g FROM own_model_purge_barrier
      WHERE (scope_kind = 'work_item' AND (scope_value = ANY($1::text[]) OR substr(scope_value, 14) = ANY($3::text[])))
         OR (scope_kind = 'repo' AND scope_value = ANY($2::text[]))`, [items, repos, suffixes]);
  const byItem = new Map(barriers.filter((b) => b.scope_kind === 'work_item').map((b) => [b.scope_value, Number(b.g)]));
  const bySuffix = new Map();
  for (const b of barriers) if (b.scope_kind === 'work_item') bySuffix.set(b.scope_value.slice(13), Math.max(bySuffix.get(b.scope_value.slice(13)) ?? 0, Number(b.g)));
  const byRepo = new Map(barriers.filter((b) => b.scope_kind === 'repo').map((b) => [b.scope_value, Number(b.g)]));
  const generation = await readPurgeGeneration();
  for (const e of accepted) {
    const n = prNumberOf(e);
    const derived = n == null ? 0 : (bySuffix.get(derivedPrWorkItemSuffix(e.repo_name, n)) ?? 0);
    const offered = n == null ? 0 : Math.max(0, ...conflicts.filter((c) => c.repo === e.repo_name && c.pr === n).map((c) => byItem.get(c.offered) ?? 0));
    const barrier = Math.max(byItem.get(e.work_item_id) ?? 0, derived, offered, byRepo.get(e.repo_name) ?? 0, byRepo.get(e.repo_id) ?? 0);
    if (e.purge_generation < barrier) {
      receipts.push({ event_id: e.event_id, state: 'refused', reason: 'purged-scope' });
      continue;
    }
    const res = await query(
      `INSERT INTO own_model_ledger
         (event_id, kind, work_item_id, decision_id, parent_decision_id, parent_event_id, repo_id, repo_name,
          coordinator, actor, event_at, purge_generation, schema_version, redaction_version, tool_sha,
          policy_version, session_ref, content_state, training_eligible, eligibility_basis, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
       ON CONFLICT DO NOTHING`,
      [e.event_id, e.kind, e.work_item_id ?? null, e.decision_id ?? null, e.parent_decision_id ?? null,
        e.parent_event_id ?? null, e.repo_id ?? null, e.repo_name ?? null, e.coordinator, e.actor, e.event_at,
        e.purge_generation, e.schema_version, e.redaction_version, e.tool_sha ?? null, e.policy_version ?? null,
        e.session_ref ?? null, e.content_state, e.training_eligible, e.eligibility_basis ?? null, JSON.stringify(e.payload)]);
    receipts.push({ event_id: e.event_id, state: res.rowCount === 1 ? 'persisted' : 'duplicate' });
  }
  return { receipts, generation, conflicts };
}

/**
 * @param {object[]} events PERSISTED events
 * @returns {Promise<{ok: boolean, reason?: string, receipts: Array<{event_id: string, state: 'persisted'|'duplicate'|'refused', reason?: string}>, generation: number, conflicts?: object[]}>}
 */
export async function recordLedgerEvents(events) {
  if (!await isCloudEnabled()) return { ok: false, reason: 'cloud-off', receipts: [], generation: 0 };
  const receipts = [];
  const accepted = [];
  for (const raw of events) {
    const v = parsePersisted(raw);
    if (!v.ok) { receipts.push({ event_id: raw?.event_id ?? null, state: 'refused', reason: `persisted:${v.error}` }); continue; }
    if (scanForSecrets(narrativeText(v.event.payload)).matched) {
      receipts.push({ event_id: v.event.event_id, state: 'refused', reason: 'secret-in-content' });
      continue;
    }
    accepted.push(v.event);
  }
  let generation = 0;
  let conflicts = [];
  await withTx(async () => {
    const r = await insertLedgerEventsTx(accepted);
    receipts.push(...r.receipts);
    generation = r.generation;
    conflicts = r.conflicts;
  });
  return { ok: true, receipts, generation, ...(conflicts.length ? { conflicts } : {}) };
}

/**
 * Purge by work item and/or repo through the one supported function.
 * @param {{workItem?: string|null, repo?: string|null}} scope
 * @returns {Promise<{deleted: number, generation: number}>}
 */
export async function purgeLedger({ workItem = null, repo = null }) {
  const rows = await many('SELECT deleted::text AS d, generation::text AS g FROM own_model_purge($1, $2)', [workItem, repo]);
  return { deleted: Number(rows[0].d), generation: Number(rows[0].g) };
}

/**
 * The PR-derived rows of THESE PRs of this repo (event id, work item, PR number), whenever they were written: a repeat sweep
 * submits only what is new and reports a binding that drifted from the stored one. Bounded by the plan, not by the window.
 * @param {{repoName: string, prNumbers: number[]}} a
 * @returns {Promise<Array<{event_id: string, work_item_id: string|null, pr: number|null}>>}
 */
export async function listPrEvents({ repoName, prNumbers }) {
  if (!prNumbers?.length) return [];
  const refs = prNumbers.map((n) => `pr:${n}`);
  const rows = await many(
    `SELECT event_id, work_item_id, COALESCE(payload->>'brief_ref', payload->>'ref') AS ref FROM own_model_ledger
      WHERE repo_name = $1 AND session_ref = $2 AND (payload->>'brief_ref' = ANY($3::text[]) OR payload->>'ref' = ANY($3::text[]))
      ORDER BY ingested_at, event_at, event_id`, [repoName, PR_SWEEP_SESSION_REF, refs]);
  return rows.map((r) => ({ event_id: r.event_id, work_item_id: r.work_item_id, pr: /^pr:(\d+)$/.test(r.ref ?? '') ? Number(r.ref.slice(3)) : null }));
}

/** Per-work-item cost rollup (view `own_model_task_cost`). */
export async function readTaskCost({ limit = 50 } = {}) {
  return many('SELECT * FROM own_model_task_cost ORDER BY total_cost_usd DESC NULLS LAST LIMIT $1', [limit]);
}

/** Counts for `ledger status`; an empty ledger is reported as such, never as a measurement of zero health. */
export async function readLedgerCounts() {
  return many(`SELECT kind, content_state, count(*)::int AS n, count(*) FILTER (WHERE work_item_id IS NULL)::int AS uncorrelated
                 FROM own_model_ledger GROUP BY 1, 2 ORDER BY 1, 2`);
}

/**
 * Merged outcomes older than `olderThanDays` with no terminal observation whose
 * parent_event_id is theirs (plan decision 13), a bounded page after the cursor.
 * @param {{olderThanDays?: number, limit?: number, after?: {eventAt: string, eventId: string}|null}} o
 */
export async function listMergedAwaitingObservation({ olderThanDays = 7, limit = 200, after = null, repoName = null } = {}) {
  return many(
    `SELECT m.event_id, m.event_at, m.repo_name, m.work_item_id, m.coordinator, m.purge_generation::text AS purge_generation, m.payload
       FROM own_model_ledger m
      WHERE m.kind = 'outcome' AND m.payload->>'kind' = 'merged'
        AND m.event_at < now() - ($1::int * interval '1 day')
        AND NOT EXISTS (SELECT 1 FROM own_model_ledger c WHERE c.parent_event_id = m.event_id AND c.kind = 'outcome'
                          AND c.payload->>'kind' IN ('reverted', 'observed-clean'))
        AND ($3::timestamptz IS NULL OR (m.event_at, m.event_id) > ($3::timestamptz, $4::uuid))
        AND ($5::text IS NULL OR m.repo_name = $5)
      ORDER BY m.event_at, m.event_id
      LIMIT $2`,
    [olderThanDays, limit, after?.eventAt ?? null, after?.eventId ?? null, repoName]);
}
