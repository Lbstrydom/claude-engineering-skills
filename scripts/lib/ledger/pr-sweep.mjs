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
  derivePrWorkItemId, prEventId, workItemFromBranch, workItemFromPrBody, PR_SWEEP_SESSION_ID, DEFAULT_BRANCH_NAMES,
} from './work-item.mjs';
import { execFileSync } from '../child-process.mjs';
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

const PR_NODE = `number state createdAt updatedAt mergedAt closedAt headRefName headRepository { nameWithOwner } body mergeCommit { oid }
  timelineItems(first: ${PR_SWEEP_PAGE}, itemTypes: [CLOSED_EVENT, REOPENED_EVENT]) {
    totalCount pageInfo { hasNextPage endCursor } nodes { __typename ... on ClosedEvent { createdAt } ... on ReopenedEvent { createdAt } }
  }`;

/** Split `owner/name`; null for anything else (a repo this adapter cannot ask GitHub about). */
export function splitRepo(repoName) {
  const m = String(repoName ?? '').match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  return m ? { owner: m[1], name: m[2] } : null;
}

/** Real `gh api graphql` runner: `(query, vars) => parsed data`. Variables are passed as typed fields, never interpolated. */
export function defaultGraphql({ cwd = process.cwd(), exec = execFileSync, timeoutMs = 60_000, token = null, env = process.env } = {}) {
  // An explicit token (the account resolved for THIS repo) outranks gh's active account on every call.
  const callEnv = token ? { ...env, GH_TOKEN: token, GH_HOST: 'github.com' } : env;
  return (query, vars = {}) => {
    const args = ['api', 'graphql', '-f', `query=${query}`];
    for (const [k, v] of Object.entries(vars)) args.push(typeof v === 'number' ? '-F' : '-f', `${k}=${v}`);
    let out;
    try { out = exec('gh', args, { cwd, env: callEnv, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }); }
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
    closedAt: node.closedAt ?? null, headRefName: node.headRefName ?? null, headRepo: node.headRepository?.nameWithOwner ?? null, body: node.body ?? '', mergeCommit: node.mergeCommit?.oid ?? null,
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

/** A branch run is tied to a PR only inside its window: from this long before the PR was opened until it closed. */
export const BRANCH_LINK_LEAD_DAYS = 14;
/** No branch evidence from a default branch, or from a detached HEAD (those link by sha only). */
const NO_BRANCH_EVIDENCE = new Set([...DEFAULT_BRANCH_NAMES, 'HEAD']);

/**
 * PURE. Decide, per audit run, the ONE PR it belongs to, or that it cannot be decided.
 *
 *   1. a run that already has a work item is final (never read again, never rewritten);
 *   2. sha evidence (GitHub's own commit -> PR index): exactly one PR -> that PR; two or more, or `totalCount` over the page -> ambiguous;
 *      a candidate PR this sweep could not load -> deferred;
 *   3. otherwise, branch evidence, ONLY when the PR list was complete: the run's branch names the head ref of PRs whose window
 *      `[createdAt - 14 d, closedAt|mergedAt|now]` holds the run's `created_at`; one -> that PR, two or more -> ambiguous.
 *
 * The output is a PR NUMBER per run: the work-item id is resolved at write time, under the PR's binding lock.
 * @param {object[]} prs every PR this sweep loaded (list + sha candidates), normalised
 * @param {Map<string, {numbers: number[], total: number}>} shaPrs sha -> the PRs GitHub says contain it (absent = not looked up)
 * @param {Array<{id: string, branch?: string|null, audited_sha?: string|null, commit_sha?: string|null, created_at: string|Date, work_item_id?: string|null}>} runs
 * @param {{branchEvidence?: boolean, nowMs?: number}} [o]
 * @returns {{links: Array<{runId: string, prNumber: number, basis: 'sha'|'branch'}>, ambiguous: string[], deferred: string[], final: number, counts: {sha: number, branch: number}}}
 */
export function planAuditLinks(prs, shaPrs, runs, { branchEvidence = true, nowMs = Date.now(), repoName = null } = {}) {
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  const byHead = new Map();
    // Branch evidence needs a POSITIVELY identified head repository. A PR from a fork, or with a null head (a deleted fork), cannot
  // link a run by itself, but a same-named one in the window is evidence the branch is NOT unambiguous.
  const isHere = (p) => !!p.headRepo && !!repoName && p.headRepo.toLowerCase() === repoName.toLowerCase();
  for (const p of prs) {
    if (!p.headRefName) continue;
    const list = byHead.get(p.headRefName);
    if (list) list.push(p); else byHead.set(p.headRefName, [p]);
  }
  const links = [];
  const ambiguous = [];
  const deferred = [];
  let final = 0;
  const counts = { sha: 0, branch: 0 };
  for (const run of runs) {
    if (run.work_item_id) { final += 1; continue; }
    const sha = run.audited_sha ?? run.commit_sha ?? null;
    const ev = sha ? shaPrs.get(sha) : null;
    if (sha && !ev) { deferred.push(run.id); continue; }                       // not looked up this sweep (budget): a later sweep decides
    if (ev && (ev.total > SHA_ASSOCIATED_PRS_LIMIT || ev.numbers.length >= 2)) { ambiguous.push(run.id); continue; }
    if (ev && ev.numbers.length === 1) {
      if (!byNumber.has(ev.numbers[0])) { deferred.push(run.id); continue; }   // the candidate PR could not be loaded: no events, no binding
      links.push({ runId: run.id, prNumber: ev.numbers[0], basis: 'sha' }); counts.sha += 1; continue;
    }
    // No sha evidence (a sha GitHub does not know, or a run with none): branch evidence, only over a COMPLETE PR list.
    if (!branchEvidence || !run.branch || NO_BRANCH_EVIDENCE.has(run.branch)) { deferred.push(run.id); continue; }
    const at = new Date(run.created_at).getTime();
    const hits = (byHead.get(run.branch) ?? []).filter((p) => {
      const from = Date.parse(p.createdAt) - BRANCH_LINK_LEAD_DAYS * 86_400_000;
      const to = Date.parse(p.mergedAt ?? p.closedAt ?? '') || nowMs;
      return at >= from && at <= to;
    });
    const here = hits.filter(isHere);
    if (hits.length === 1 && here.length === 1) { links.push({ runId: run.id, prNumber: hits[0].number, basis: 'branch' }); counts.branch += 1; }
    else if (hits.length >= 2 && here.length >= 1) ambiguous.push(run.id);   // a fork PR beside ours makes the name ambiguous
    else deferred.push(run.id);                                              // none, or only PRs whose head is not positively this repo
  }
  return { links, ambiguous, deferred, final, counts };
}

/**
 * GitHub's commit -> PRs index for a page of shas (50 a query), newest first, up to `maxPages`. A sha beyond the cap is simply
 * absent from the result (its runs are `deferred`); a sha GitHub does not know is `{numbers: [], total: 0}`.
 * @returns {Promise<{shaPrs: Map<string, {numbers: number[], total: number}>, pages: number, truncated: boolean}>}
 */
export async function fetchShaPrs(shas, { graphql, repoName, maxPages = PR_SWEEP_MAX_SHA_PAGES }) {
  const r = splitRepo(repoName);
  const list = [...new Set(shas)].filter((x) => /^[0-9a-f]{40,64}$/.test(x));   // interpolated into the query: hex only
  const shaPrs = new Map();
  let pages = 0;
  for (let i = 0; i < list.length && pages < maxPages; i += PR_SWEEP_PAGE, pages += 1) {
    const chunk = list.slice(i, i + PR_SWEEP_PAGE);
    const body = chunk.map((sha, k) => `s${k}: object(oid: "${sha}") { ... on Commit { associatedPullRequests(first: ${SHA_ASSOCIATED_PRS_LIMIT}) { totalCount nodes { number } } } }`).join('\n');
    const data = await withRetry(() => graphql(`query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${body}}}`, { owner: r.owner, name: r.name }));
    chunk.forEach((sha, k) => {
      const c = data?.repository?.[`s${k}`]?.associatedPullRequests;
      shaPrs.set(sha, { numbers: (c?.nodes ?? []).map((n) => n.number), total: c?.totalCount ?? 0 });
    });
  }
  return { shaPrs, pages, truncated: list.length > pages * PR_SWEEP_PAGE };
}

/**
 * Plan and write the PR-derived lifecycle events of this repo's last `PR_SWEEP_WINDOW_DAYS` days.
 * @param {{repoName: string, dryRun?: boolean, nowMs?: number, deps: {graphql: Function, submit: (e: object, o: object) => Promise<{state: string, reason?: string}>}}} a
 * @returns {Promise<object>} envelope: counts by receipt state, `partial` reasons, `lifecycleIncomplete`, per-PR bindings
 */
export async function sweepPrs({ repoName, dryRun = false, nowMs = Date.now(), deps }) {
  const sinceMs = nowMs - PR_SWEEP_WINDOW_DAYS * 86_400_000;
  const { prs, truncated } = await listRecentPrs({ graphql: deps.graphql, repoName, sinceMs, maxPrs: deps.maxPrs ?? PR_SWEEP_MAX_PRS });

  // Audit linkage evidence, gathered BEFORE events are written so a sha-candidate PR older than the list still gets its events
  // and its binding before any run is linked to it.
  let runs = [];
  let linkage = null;
  let shaInfo = { shaPrs: new Map(), pages: 0, truncated: false };
  let runsCapped = false;
  if (deps.readLinkableRuns) {
    try { runs = await deps.readLinkableRuns({ repoName, sinceMs }); } catch { linkage = { status: 'unavailable:runs-unreadable' }; }
    if (runs.length >= (deps.runsLimit ?? 5000)) runsCapped = true;
    if (runs.length) {
      const shas = [...new Set(runs.map((r) => r.audited_sha ?? r.commit_sha).filter(Boolean))];   // runs are newest first: so are the shas
      shaInfo = await fetchShaPrs(shas, { graphql: deps.graphql, repoName, maxPages: deps.maxShaPages ?? PR_SWEEP_MAX_SHA_PAGES });
      const have = new Set(prs.map((p) => p.number));
      const extra = [...new Set([...shaInfo.shaPrs.values()].flatMap((v) => (v.total <= SHA_ASSOCIATED_PRS_LIMIT && v.numbers.length === 1 ? v.numbers : [])))].filter((n) => !have.has(n));
      if (extra.length) prs.push(...await fetchPrsByNumber(extra, { graphql: deps.graphql, repoName }));
    }
  }
  for (const pr of prs) if (pr._timeline.hasNext || pr.timelineMissing) await completeTimeline(pr, { graphql: deps.graphql, repoName });
  const plan = planAllPrEvents(prs, { repoName });
  const results = {};
  const refused = {};
  let skipped = 0;
  const conflicts = [];
  let existingReadFailed = false;
  if (!dryRun) {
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

  // Branch evidence is only trusted over a COMPLETE PR list: an omitted PR could have made a branch tie ambiguous.
  const decided = planAuditLinks(prs, shaInfo.shaPrs, runs, { branchEvidence: !truncated, nowMs, repoName });
  if (deps.readLinkableRuns && !linkage) {
    linkage = {
      status: 'ok', eligible_runs: runs.length, planned: decided.links.length, by_basis: decided.counts, ambiguous: decided.ambiguous.length,
      deferred: decided.deferred.length, ...(shaInfo.truncated ? { partial: 'partial:sha-pages-capped' } : runsCapped ? { partial: 'partial:runs-capped' } : {}),
    };
    if (!dryRun && deps.linkAuditRuns) {
      const w = await deps.linkAuditRuns(decided.links.map((l) => ({ runId: l.runId, prNumber: l.prNumber })), { repoName });
      linkage = { ...linkage, ...w, status: w.status, deferred: decided.deferred.length + (w.deferred ?? 0) };
    }
  }
  // The sweep is only as good as its parts: a linkage that could not read or verify its writes makes the whole sweep NOT ok.
  const bad = linkage && (String(linkage.status).startsWith('unavailable') || String(linkage.status).startsWith('partial:unverified'));
  return {
    status: bad ? linkage.status : 'ok', dryRun, window_days: PR_SWEEP_WINDOW_DAYS, prs: prs.length, events: plan.events.length, skipped_existing: skipped, results, refused, conflicts,
    ...(existingReadFailed ? { existing_read: 'failed' } : {}),
    ...(truncated ? { partial: 'partial:pr-list-truncated' } : {}),
    lifecycle_incomplete: plan.lifecycleIncomplete,
    ...(linkage ? { linkage } : {}),
    prList: prs, plan,
  };
}
