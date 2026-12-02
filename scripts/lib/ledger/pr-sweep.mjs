/**
 * @fileoverview `ledger sweep-prs`: make each pull request the work item
 * (docs/plans/own-model-pr-derived-work-items.md).
 *
 * Chips start from the desktop app (no `ledger mint`) and PRs merge with `gh pr merge` (no `ship-train land`), so the
 * ledger never saw a task or outcome. A PR is an artefact every chip already produces, so its lifecycle is derived
 * from it: `task` when opened or reopened, `outcome` abandoned/merged on each close/merge. Every id is deterministic,
 * so any number of sweeps, hosts or replays collapse on `event_id UNIQUE`.
 *
 * This module is the PURE planners (PRs in, events out) plus, further down, the injectable-dependency sweep. The
 * durable PR to work-item binding and the purge barrier are enforced where the rows are written
 * (`insertLedgerEventsTx` in `../store/own-model-ledger.mjs`), never here.
 *
 * @module scripts/lib/ledger/pr-sweep
 */
import {
  derivePrWorkItemId, prEventId, workItemFromBranch, workItemFromPrBody, PR_SWEEP_SESSION_ID,
} from './work-item.mjs';
import { execFileSync } from 'node:child_process';
import { coordinatorFor } from '../fleet/ledger-hook.mjs';

/** A merge also emits a CLOSED timeline event at (about) the merge time: that is the merge, not an abandonment. */
export const MERGE_CLOSE_SKEW_MS = 2000;

/**
 * The work item of a PR and how it was resolved. An explicit id (body footer, then head ref) always wins; else the
 * deterministic derived id.
 * @param {{number: number, createdAt: string, body?: string|null, headRefName?: string|null}} pr
 * @param {string} repoName
 * @returns {{workItemId: string, explicit: boolean}}
 */
export function resolvePrWorkItem(pr, repoName) {
  const explicit = workItemFromPrBody(pr.body) ?? workItemFromBranch(pr.headRefName);
  if (explicit) return { workItemId: explicit, explicit: true };
  return { workItemId: derivePrWorkItemId(repoName, pr.number, Date.parse(pr.createdAt)), explicit: false };
}

/**
 * PURE. The lifecycle events of ONE PR, in time order. One event per TRANSITION, each with a deterministic id.
 *
 *   opened            -> task                      @ createdAt
 *   REOPENED          -> task                      @ that time
 *   CLOSED (unmerged) -> outcome abandoned         @ that time   (the CLOSED that accompanies a merge is not one)
 *   merged            -> outcome merged            @ mergedAt
 *
 * A PR whose timeline was not read in full (`lifecycleIncomplete`) emits ONLY the opening task and the merge, both known
 * without the timeline: never a guessed close or reopen.
 * @param {object} pr {number, state, createdAt, mergedAt?, closedAt?, mergeCommit?, body?, headRefName?, transitions?: Array<{type: 'CLOSED'|'REOPENED', at: string}>, lifecycleIncomplete?: boolean}
 * @param {{repoName: string}} ctx
 * @returns {{workItemId: string, explicit: boolean, events: object[]}}
 */
export function planPrEvents(pr, { repoName }) {
  const { workItemId, explicit } = resolvePrWorkItem(pr, repoName);
  const ref = `pr:${pr.number}`;
  const base = { work_item_id: workItemId, repo: repoName, coordinator: coordinatorFor(repoName), actor: 'system', session_id: PR_SWEEP_SESSION_ID };
  const task = (at, idKind = 'task') => ({ ...base, kind: 'task', event_id: prEventId(repoName, pr.number, idKind, at), event_at: new Date(at).toISOString(), payload: { task_kind: 'chip', brief_ref: ref } });
  const abandoned = (at) => ({ ...base, kind: 'outcome', event_id: prEventId(repoName, pr.number, 'abandoned', at), event_at: new Date(at).toISOString(), payload: { kind: 'abandoned', ref } });
  const merged = pr.mergedAt ? {
    ...base, kind: 'outcome', event_id: prEventId(repoName, pr.number, 'merged', pr.mergedAt), event_at: new Date(pr.mergedAt).toISOString(),
    payload: { kind: 'merged', ref, ...(/^[0-9a-f]{40,64}$/.test(String(pr.mergeCommit ?? '')) ? { merge_sha: pr.mergeCommit } : {}) },
  } : null;

  const events = [task(pr.createdAt)];
  if (!pr.lifecycleIncomplete) {
    const mergedMs = pr.mergedAt ? Date.parse(pr.mergedAt) : null;
    const transitions = [...(pr.transitions ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    let closedSeen = false;
    for (const t of transitions) {
      // its own id namespace: a reopen in the same second as the PR was opened is a different transition, not a duplicate
      if (t.type === 'REOPENED') events.push(task(t.at, 'reopened'));
      else if (t.type === 'CLOSED') {
        closedSeen = true;
        if (mergedMs != null && Math.abs(Date.parse(t.at) - mergedMs) <= MERGE_CLOSE_SKEW_MS) continue;
        events.push(abandoned(t.at));
      }
    }
    // Closed unmerged with no CLOSED event in the timeline we read: the PR's own closedAt is the one transition we know.
    if (!pr.mergedAt && pr.state === 'CLOSED' && pr.closedAt && !closedSeen) events.push(abandoned(pr.closedAt));
  }
  if (merged) events.push(merged);
  events.sort((a, b) => Date.parse(a.event_at) - Date.parse(b.event_at));
  return { workItemId, explicit, events };
}

/**
 * PURE. The events of every PR, with PRs whose lifecycle could not be read in full counted apart.
 * @param {object[]} prs
 * @param {{repoName: string}} ctx
 */
export function planAllPrEvents(prs, { repoName }) {
  const events = [];
  const bindings = new Map();   // pr number -> {workItemId, explicit}
  const lifecycleIncomplete = [];
  for (const pr of prs) {
    const p = planPrEvents(pr, { repoName });
    bindings.set(pr.number, { workItemId: p.workItemId, explicit: p.explicit });
    if (pr.lifecycleIncomplete) lifecycleIncomplete.push(pr.number);
    events.push(...p.events);
  }
  return { events, bindings, lifecycleIncomplete };
}

/**
 * PURE. The current state of a PR from its ledger rows: the latest transition by `event_at`, where a task AFTER the last
 * outcome means open. At equal instants an outcome follows its task (the reconciliation's `o.event_at >= t.event_at`).
 * @param {Array<{kind: 'task'|'outcome', outcome_kind?: string|null, event_at: string|Date}>} rows
 * @returns {'open'|'merged'|'abandoned'|null} null for no rows
 */
export function currentOutcome(rows) {
  const sorted = [...(rows ?? [])]
    .filter((r) => r.kind === 'task' || (r.kind === 'outcome' && (r.outcome_kind === 'merged' || r.outcome_kind === 'abandoned')))
    .sort((a, b) => (new Date(a.event_at) - new Date(b.event_at)) || (a.kind === b.kind ? 0 : a.kind === 'task' ? -1 : 1));
  const last = sorted[sorted.length - 1];
  if (!last) return null;
  return last.kind === 'task' ? 'open' : last.outcome_kind;
}

// ── GitHub adapters (one injected dependency: another forge means a second adapter, not a rewrite) ───────────────

export const PR_SWEEP_WINDOW_DAYS = 30;
export const PR_SWEEP_PAGE = 50;
export const PR_SWEEP_MAX_PRS = 400;
export const PR_SWEEP_MAX_SHA_PAGES = 20;
export const PR_TIMELINE_MAX_PAGES = 4;
export const SHA_ASSOCIATED_PRS_LIMIT = 10;

/** `gh` is absent, unauthenticated, or the API stayed unavailable after the one retry: the check is `unavailable`, never a pass. */
export class GhUnavailableError extends Error {
  /** @param {string} message @param {{transient?: boolean}} [o] only a transient failure (rate limit, 5xx, timeout, network) is retried */
  constructor(message, { transient = false } = {}) { super(message); this.name = 'GhUnavailableError'; this.transient = transient; }
}
/** Retry policy by STATUS first: 429, 5xx, a timeout or a network error are transient; every other 4xx (401, 403, 404, ...) never is. */
const TRANSIENT_TEXT = /timed? ?out|ETIMEDOUT|ECONNRESET|EAI_AGAIN|ENOTFOUND|socket hang up|temporar|RATE_LIMITED/i;
export function isTransientFailure(text) {
  const s = String(text ?? '');
  const status = s.match(/\bHTTP\s+(\d{3})\b/i)?.[1] ?? s.match(/\b(4\d\d|5\d\d)\b/)?.[1];
  if (status) { const n = Number(status); return n === 429 || n >= 500; }
  return TRANSIENT_TEXT.test(s);
}

const PR_NODE = `number state createdAt updatedAt mergedAt closedAt headRefName body mergeCommit { oid }
  timelineItems(first: ${PR_SWEEP_PAGE}, itemTypes: [CLOSED_EVENT, REOPENED_EVENT]) {
    totalCount pageInfo { hasNextPage endCursor } nodes { __typename ... on ClosedEvent { createdAt } ... on ReopenedEvent { createdAt } }
  }`;

/** Split `owner/name`; null for anything else (a repo this adapter cannot ask GitHub about). */
export function splitRepo(repoName) {
  const m = String(repoName ?? '').match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  return m ? { owner: m[1], name: m[2] } : null;
}

/** Real `gh api graphql` runner: `(query, vars) => parsed data`. Variables are passed as typed fields, never interpolated. */
export function defaultGraphql({ cwd = process.cwd(), exec = execFileSync, timeoutMs = 60_000 } = {}) {
  return (query, vars = {}) => {
    const args = ['api', 'graphql', '-f', `query=${query}`];
    for (const [k, v] of Object.entries(vars)) args.push(typeof v === 'number' ? '-F' : '-f', `${k}=${v}`);
    let out;
    try { out = exec('gh', args, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (err) {
      if (err?.code === 'ENOENT') throw new GhUnavailableError('gh is not installed');
      const msg = String(err?.stderr || err?.message || err);
      throw new GhUnavailableError(`gh api failed: ${msg.split('\n')[0].slice(0, 160)}`, { transient: err?.killed === true || isTransientFailure(msg) });
    }
    let j;
    try { j = JSON.parse(out); } catch { throw new GhUnavailableError('gh api returned non-JSON'); }
    // ANY GraphQL error fails the read, except NOT_FOUND whose path is exactly the aliased PR lookup (`repository.pN`: a number GitHub does not have, which `fetchPrsByNumber` reports as absent):
    // a null field beside populated ones must never read as an empty-but-complete answer.
    const real = (j.errors ?? []).filter((e) => !(e?.type === 'NOT_FOUND' && Array.isArray(e.path) && e.path.length === 2 && e.path[0] === 'repository' && /^p\d+$/.test(String(e.path[1]))));
    if (real.length || !j.data) throw new GhUnavailableError(`graphql: ${String(real[0]?.message ?? 'no data').slice(0, 160)}`, { transient: real[0]?.type === 'RATE_LIMITED' || isTransientFailure(real[0]?.message) });
    return j.data;
  };
}

/** One retry for a transient failure, then unavailable. */
async function withRetry(fn) {
  try { return await fn(); } catch (err) {
    if (!(err instanceof GhUnavailableError) || !err.transient) throw err;
    return fn();
  }
}

/** A GraphQL PR node as the planners read it (the timeline's first page attached). */
export function normalizePr(node) {
  const tl = node.timelineItems ?? {};
  return {
    number: node.number, state: node.state, createdAt: node.createdAt, updatedAt: node.updatedAt, mergedAt: node.mergedAt ?? null,
    closedAt: node.closedAt ?? null, headRefName: node.headRefName ?? null, body: node.body ?? '', mergeCommit: node.mergeCommit?.oid ?? null,
    // a PR node with no timeline connection at all is an unread timeline, never an empty complete one
    timelineMissing: !node.timelineItems,
    transitions: (tl.nodes ?? []).map((t) => ({ type: t.__typename === 'ReopenedEvent' ? 'REOPENED' : 'CLOSED', at: t.createdAt })),
    _timeline: { total: tl.totalCount ?? 0, hasNext: !!tl.pageInfo?.hasNextPage, cursor: tl.pageInfo?.endCursor ?? null },
  };
}

/**
 * PRs updated since `sinceMs`, newest first, up to `maxPrs`.
 * @returns {Promise<{prs: object[], truncated: boolean}>}
 */
export async function listRecentPrs({ graphql, repoName, sinceMs, maxPrs = PR_SWEEP_MAX_PRS }) {
  const r = splitRepo(repoName);
  if (!r) throw new GhUnavailableError(`repo "${repoName}" is not owner/name`);
  const q = `query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){pullRequests(first:${PR_SWEEP_PAGE},after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{${PR_NODE}}}}}`;
  const prs = [];
  let after = null;
  let truncated = false;
  for (let page = 0; ; page += 1) {
    const data = await withRetry(() => graphql(q, { owner: r.owner, name: r.name, ...(after ? { after } : {}) }));
    const conn = data?.repository?.pullRequests;
    if (!conn) throw new GhUnavailableError('repository not visible to gh');
    let reachedOld = false;
    for (const n of conn.nodes ?? []) {
      if (Date.parse(n.updatedAt) < sinceMs) { reachedOld = true; break; }
      if (prs.length >= maxPrs) { truncated = true; break; }
      prs.push(normalizePr(n));
    }
    if (truncated || reachedOld || !conn.pageInfo?.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  return { prs, truncated };
}

/** Read the rest of a PR's close/reopen timeline, up to `PR_TIMELINE_MAX_PAGES` pages in all. Marks `lifecycleIncomplete` beyond that. */
export async function completeTimeline(pr, { graphql, repoName }) {
  const r = splitRepo(repoName);
  let { hasNext, cursor } = pr._timeline;
  let pages = 1;
  const q = `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){timelineItems(first:${PR_SWEEP_PAGE},after:$after,itemTypes:[CLOSED_EVENT,REOPENED_EVENT]){pageInfo{hasNextPage endCursor} nodes{__typename ... on ClosedEvent{createdAt} ... on ReopenedEvent{createdAt}}}}}}`;
  while (hasNext && pages < PR_TIMELINE_MAX_PAGES) {
    const data = await withRetry(() => graphql(q, { owner: r.owner, name: r.name, number: pr.number, after: cursor }));
    const tl = data?.repository?.pullRequest?.timelineItems;
    if (!tl) break;
    for (const t of tl.nodes ?? []) pr.transitions.push({ type: t.__typename === 'ReopenedEvent' ? 'REOPENED' : 'CLOSED', at: t.createdAt });
    hasNext = !!tl.pageInfo?.hasNextPage;
    cursor = tl.pageInfo?.endCursor ?? null;
    pages += 1;
  }
  pr.lifecycleIncomplete = hasNext || pr.timelineMissing === true;
  return pr;
}

/** Fetch PRs by number (aliases, 50 a query), with the first timeline page. Numbers GitHub cannot return are absent from the result. */
export async function fetchPrsByNumber(numbers, { graphql, repoName }) {
  const r = splitRepo(repoName);
  const out = [];
  const list = [...new Set(numbers)];
  for (let i = 0; i < list.length; i += PR_SWEEP_PAGE) {
    const chunk = list.slice(i, i + PR_SWEEP_PAGE);
    const body = chunk.map((n, k) => `p${k}: pullRequest(number: ${Number(n)}) { ${PR_NODE} }`).join('\n');
    const data = await withRetry(() => graphql(`query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${body}}}`, { owner: r.owner, name: r.name }));
    for (let k = 0; k < chunk.length; k += 1) { const node = data?.repository?.[`p${k}`]; if (node) out.push(normalizePr(node)); }
  }
  return out;
}

/**
 * Plan and write the PR-derived lifecycle events of this repo's last `PR_SWEEP_WINDOW_DAYS` days.
 * @param {{repoName: string, dryRun?: boolean, nowMs?: number, deps: {graphql: Function, submit: (e: object, o: object) => Promise<{state: string, reason?: string}>}}} a
 * @returns {Promise<object>} envelope: counts by receipt state, `partial` reasons, `lifecycleIncomplete`, per-PR bindings
 */
export async function sweepPrs({ repoName, dryRun = false, nowMs = Date.now(), deps }) {
  const sinceMs = nowMs - PR_SWEEP_WINDOW_DAYS * 86_400_000;
  const { prs, truncated } = await listRecentPrs({ graphql: deps.graphql, repoName, sinceMs, maxPrs: deps.maxPrs ?? PR_SWEEP_MAX_PRS });
  for (const pr of prs) if (pr._timeline.hasNext || pr.timelineMissing) await completeTimeline(pr, { graphql: deps.graphql, repoName });
  const plan = planAllPrEvents(prs, { repoName });
  const results = {};
  const refused = {};
  let skipped = 0;
  const conflicts = [];
  let existingReadFailed = false;
  if (!dryRun) {
    // A repeat sweep is the normal case: events whose id is already stored are skipped (one read), not re-submitted one transaction each.
    // The skip is an optimisation, never a prerequisite: a failed read falls back to submitting every event (the store dedups on event_id).
    let stored = [];
    try { stored = deps.existingEvents ? await deps.existingEvents({ repoName, prNumbers: prs.map((p) => p.number) }) : []; } catch { existingReadFailed = true; }
    const existing = new Set(stored.map((r) => r.event_id));
    // A stored row that names a different work item than this sweep resolved is a binding drift the store would report
    // (`conflict:binding-changed`); skipping the event must not hide it, so it is reported here from the stored rows.
    const boundOf = new Map();
    for (const r of stored) if (r.pr != null && r.work_item_id && !boundOf.has(r.pr)) boundOf.set(r.pr, r.work_item_id);
    for (const [n, b] of plan.bindings) if (boundOf.has(n) && boundOf.get(n) !== b.workItemId) conflicts.push({ pr: n, kept: boundOf.get(n), offered: b.workItemId, reason: 'conflict:binding-changed' });
    for (const e of plan.events) {
      if (existing.has(e.event_id)) { skipped += 1; continue; }
      // generation 0: a re-derivable fact with no source event, so ANY purge barrier refuses it at the write.
      const r = await deps.submit(e, { purgeGeneration: 0 });
      results[r.state] = (results[r.state] ?? 0) + 1;
      if (r.state === 'refused') refused[r.reason ?? 'unknown'] = (refused[r.reason ?? 'unknown'] ?? 0) + 1;
    }
  }
  return {
    status: 'ok', dryRun, window_days: PR_SWEEP_WINDOW_DAYS, prs: prs.length, events: plan.events.length, skipped_existing: skipped, results, refused, conflicts, ...(existingReadFailed ? { existing_read: 'failed' } : {}),
    ...(truncated ? { partial: 'partial:pr-list-truncated' } : {}),
    lifecycle_incomplete: plan.lifecycleIncomplete,
    prList: prs, plan,
  };
}
