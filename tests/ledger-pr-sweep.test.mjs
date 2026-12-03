/**
 * @fileoverview PR-derived work items, pure seams (docs/plans/own-model-pr-derived-work-items.md).
 * Ids, lifecycle planning, the train hook's convergence on the sweep's row, and the persisted-contract validity of every event.
 * The DB behaviour (binding lock, barriers, linkage) is in ledger-pr-sweep.db.test.mjs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  derivePrWorkItemId, derivedPrWorkItemSuffix, prEventId, PR_SWEEP_SESSION_REF, PR_SWEEP_SESSION_ID, isWorkItemId,
  workItemFromBranch,
} from '../scripts/lib/ledger/work-item.mjs';
import { sessionHandle, prepareLedgerEvent } from '../scripts/lib/ledger/prepare.mjs';
import { parseIngress } from '../scripts/lib/ledger/schemas.mjs';
import {
  planPrEvents, planAllPrEvents, currentOutcome, sweepPrs, listRecentPrs, completeTimeline, fetchPrsByNumber, defaultGraphql, GhUnavailableError, isTransientFailure, planAuditLinks, fetchShaPrs,
  PR_SWEEP_WINDOW_DAYS, PR_TIMELINE_MAX_PAGES,
} from '../scripts/lib/ledger/pr-sweep.mjs';
import { trainMergeEvents } from '../scripts/lib/fleet/ledger-hook.mjs';

const REPO = 'Lbstrydom/claude-engineering-skills';
const T0 = '2026-11-20T10:00:00.000Z';
const T1 = '2026-11-20T12:00:00.000Z';
const T2 = '2026-11-21T09:00:00.000Z';
const T3 = '2026-11-22T09:00:00.000Z';
const SHA = 'c'.repeat(40);
const pr = (over = {}) => ({ number: 7, state: 'OPEN', createdAt: T0, body: 'text', headRefName: 'claude/x', transitions: [], ...over });
const WI = '0194f3a0-5b7c-7c3d-8e1f-2a3b4c5d6e7f';

describe('ids', () => {
  it('derivePrWorkItemId is a valid, deterministic UUIDv7 that differs per repo and PR, and carries createdAt', () => {
    const a = derivePrWorkItemId(REPO, 7, Date.parse(T0));
    assert.ok(isWorkItemId(a));
    assert.equal(a, derivePrWorkItemId(REPO, 7, Date.parse(T0)));
    assert.notEqual(a, derivePrWorkItemId(REPO, 8, Date.parse(T0)));
    assert.notEqual(a, derivePrWorkItemId('o/other', 7, Date.parse(T0)));
    assert.equal(parseInt(a.replace(/-/g, '').slice(0, 12), 16), Date.parse(T0), 'time-ordered like a minted id');
  });
  it('the timestamp-free suffix is a function of repo and number only', () => {
    const a = derivePrWorkItemId(REPO, 7, Date.parse(T0));
    const b = derivePrWorkItemId(REPO, 7, Date.parse(T3));
    assert.notEqual(a, b);
    assert.equal(a.slice(13), derivedPrWorkItemSuffix(REPO, 7));
    assert.equal(b.slice(13), derivedPrWorkItemSuffix(REPO, 7));
    assert.notEqual(derivedPrWorkItemSuffix(REPO, 7), derivedPrWorkItemSuffix(REPO, 8));
  });
  it('prEventId is stable per transition and differs per kind, time and PR', () => {
    const id = prEventId(REPO, 7, 'merged', T2);
    assert.equal(id, prEventId(REPO, 7, 'merged', new Date(T2).toISOString()));
    assert.equal(id, prEventId(REPO, 7, 'merged', '2026-11-21T11:00:00+02:00'), 'one instant, one id');
    assert.notEqual(id, prEventId(REPO, 7, 'abandoned', T2));
    assert.notEqual(id, prEventId(REPO, 7, 'merged', T3));
    assert.notEqual(id, prEventId(REPO, 8, 'merged', T2));
  });
  it('PR_SWEEP_SESSION_REF is pinned to what `prepare` persists for session_id "pr-sweep"', () => {
    assert.equal(PR_SWEEP_SESSION_REF, sessionHandle(PR_SWEEP_SESSION_ID));
    const r = prepareLedgerEvent(planPrEvents(pr(), { repoName: REPO }).events[0], { repo: { id: null, name: REPO }, flag: true, purgeGeneration: 0 });
    assert.ok(r.ok, r.reason);
    assert.equal(r.event.session_ref, PR_SWEEP_SESSION_REF);
  });
});

describe('planPrEvents', () => {
  const kinds = (ev) => ev.map((e) => (e.kind === 'task' ? 'task' : e.payload.kind));
  it('open -> one task; merged -> task + merged with the merge sha; closed unmerged -> task + abandoned', () => {
    assert.deepEqual(kinds(planPrEvents(pr(), { repoName: REPO }).events), ['task']);
    const m = planPrEvents(pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA }), { repoName: REPO }).events;
    assert.deepEqual(kinds(m), ['task', 'merged']);
    assert.equal(m[1].payload.merge_sha, SHA);
    assert.equal(m[1].event_at, T1);
    const c = planPrEvents(pr({ state: 'CLOSED', closedAt: T1 }), { repoName: REPO }).events;
    assert.deepEqual(kinds(c), ['task', 'abandoned']);
    assert.equal(c[1].event_at, T1);
  });
  it('the CLOSED event that accompanies a merge is the merge, not an abandonment', () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA, transitions: [{ type: 'CLOSED', at: '2026-11-20T12:00:01.000Z' }] });
    assert.deepEqual(kinds(planPrEvents(p, { repoName: REPO }).events), ['task', 'merged']);
  });
  it('close -> reopen -> merge yields task, abandoned, task, merged with four distinct ids', () => {
    const p = pr({ state: 'MERGED', mergedAt: T3, mergeCommit: SHA, transitions: [{ type: 'CLOSED', at: T1 }, { type: 'REOPENED', at: T2 }, { type: 'CLOSED', at: T3 }] });
    const ev = planPrEvents(p, { repoName: REPO }).events;
    assert.deepEqual(kinds(ev), ['task', 'abandoned', 'task', 'merged']);
    assert.equal(new Set(ev.map((e) => e.event_id)).size, 4);
  });
  it('close -> reopen -> close yields two abandoned rows with different ids', () => {
    const p = pr({ state: 'CLOSED', closedAt: T3, transitions: [{ type: 'CLOSED', at: T1 }, { type: 'REOPENED', at: T2 }, { type: 'CLOSED', at: T3 }] });
    const ev = planPrEvents(p, { repoName: REPO }).events;
    assert.deepEqual(kinds(ev), ['task', 'abandoned', 'task', 'abandoned']);
    const ab = ev.filter((e) => e.kind === 'outcome');
    assert.notEqual(ab[0].event_id, ab[1].event_id);
  });
  it('is stable across two plans (a re-sweep collapses on event_id)', () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    assert.deepEqual(planPrEvents(p, { repoName: REPO }), planPrEvents(structuredClone(p), { repoName: REPO }));
  });
  it('an explicit footer or wi- head ref wins over the derived id; otherwise the derived id', () => {
    assert.equal(planPrEvents(pr({ body: `x\nWork-Item: ${WI}\n` }), { repoName: REPO }).workItemId, WI);
    assert.equal(planPrEvents(pr({ headRefName: `claude/wi-${WI}` }), { repoName: REPO }).workItemId, workItemFromBranch(`claude/wi-${WI}`));
    const p = planPrEvents(pr(), { repoName: REPO });
    assert.equal(p.explicit, false);
    assert.equal(p.workItemId, derivePrWorkItemId(REPO, 7, Date.parse(T0)));
  });
  it('an incomplete lifecycle writes only the opening task and the merge, never a guessed close or reopen', () => {
    const p = pr({ state: 'MERGED', mergedAt: T3, mergeCommit: SHA, lifecycleIncomplete: true, transitions: [{ type: 'CLOSED', at: T1 }, { type: 'REOPENED', at: T2 }] });
    assert.deepEqual(kinds(planPrEvents(p, { repoName: REPO }).events), ['task', 'merged']);
    assert.deepEqual(planAllPrEvents([p], { repoName: REPO }).lifecycleIncomplete, [7]);
  });
  it('every event is a valid ingress event and prepares to a STRUCTURAL-valid persisted event for every repo flag', () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA, transitions: [{ type: 'CLOSED', at: T0 }, { type: 'REOPENED', at: T0 }] });
    for (const e of planPrEvents(p, { repoName: REPO }).events) {
      assert.ok(parseIngress(e).ok, JSON.stringify(parseIngress(e)));
      for (const flag of [true, false, null, 'unknown']) {
        const r = prepareLedgerEvent(e, { repo: { id: null, name: REPO }, flag, purgeGeneration: 0 });
        assert.ok(r.ok, `${flag}: ${r.reason}`);
        assert.equal(r.event.purge_generation, 0);
        assert.equal(r.event.event_id, e.event_id);
        assert.equal(r.event.actor, 'system');
      }
    }
  });
});

describe('retry classification', () => {
  it('by status first: 429 and 5xx and network errors are transient; every other 4xx is not', () => {
    for (const t of ['HTTP 429: Too Many Requests', 'HTTP 503: Service Unavailable', 'HTTP 502', 'ETIMEDOUT', 'connect ECONNRESET', 'RATE_LIMITED']) assert.equal(isTransientFailure(t), true, t);
    for (const t of ['HTTP 401: Bad credentials', 'HTTP 403: API rate limit exceeded', 'HTTP 404: Not Found', 'HTTP 422', 'graphql: no data']) assert.equal(isTransientFailure(t), false, t);
  });
});

describe('transition ids', () => {
  it('a reopen in the same second the PR was opened is its own transition, not a duplicate of the opening task', () => {
    const ev = planPrEvents(pr({ transitions: [{ type: 'REOPENED', at: T0 }] }), { repoName: REPO }).events;
    assert.equal(ev.length, 2);
    assert.notEqual(ev[0].event_id, ev[1].event_id);
  });
  it('an explicit work item survives gh returning no timestamps (never discarded)', () => {
    const [ev] = trainMergeEvents({ merges: [{ pr: 7 }] }, { repoName: REPO, nowIso: T3, workItemOf: () => ({ explicit: WI, createdAt: null, mergedAt: null }) });
    assert.equal(ev.work_item_id, WI);
    assert.equal(ev.session_id, undefined);
  });
});

describe('currentOutcome', () => {
  const row = (kind, at, outcome_kind = null) => ({ kind, event_at: at, outcome_kind });
  it('reads the latest transition; a task after the last outcome means open', () => {
    assert.equal(currentOutcome([]), null);
    assert.equal(currentOutcome([row('task', T0)]), 'open');
    assert.equal(currentOutcome([row('task', T0), row('outcome', T1, 'merged')]), 'merged');
    assert.equal(currentOutcome([row('task', T0), row('outcome', T1, 'abandoned'), row('task', T2)]), 'open');
    assert.equal(currentOutcome([row('outcome', T1, 'abandoned'), row('task', T0), row('task', T2), row('outcome', T3, 'abandoned')]), 'abandoned');
  });
  it('at one instant the outcome follows its task, and observation rows are ignored', () => {
    assert.equal(currentOutcome([row('outcome', T1, 'merged'), row('task', T1)]), 'merged');
    assert.equal(currentOutcome([row('task', T0), row('outcome', T1, 'merged'), row('outcome', T2, 'observed-clean')]), 'merged');
  });
});

describe('the train hook writes the SAME row the sweep does', () => {
  it('with gh info, trainMergeEvents carries the deterministic id, the derived item, mergedAt and the pr-sweep session', () => {
    const [ev] = trainMergeEvents({ merges: [{ pr: 7, mergeCommit: SHA }] }, { repoName: REPO, nowIso: T3, workItemOf: () => ({ explicit: null, createdAt: T0, mergedAt: T1 }) });
    const swept = planPrEvents(pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA }), { repoName: REPO }).events.find((e) => e.kind === 'outcome');
    assert.deepEqual(ev, swept);
    assert.ok(parseIngress(ev).ok);
  });
  it('an explicit id from gh wins; no gh info stays uncorrelated, unlabelled and with a minted id (never guessed)', () => {
    const [a] = trainMergeEvents({ merges: [{ pr: 7 }] }, { repoName: REPO, nowIso: T3, workItemOf: () => ({ explicit: WI, createdAt: T0, mergedAt: T1 }) });
    assert.equal(a.work_item_id, WI);
    const [b] = trainMergeEvents({ merges: [{ pr: 7 }] }, { repoName: REPO, nowIso: T3, workItemOf: () => null });
    assert.equal(b.work_item_id, null);
    assert.equal(b.session_id, undefined);
    assert.equal(b.event_id, undefined);
    assert.equal(b.event_at, T3);
  });
});

// ── Phase 2: the sweep over an injected GraphQL ───────────────────────────────────────────────────────────────────
const NOW = Date.parse('2026-12-02T12:00:00Z');
const DAY = 86_400_000;
const node = (number, over = {}) => ({
  number, state: 'MERGED', createdAt: new Date(NOW - 5 * DAY).toISOString(), updatedAt: new Date(NOW - 4 * DAY).toISOString(), mergedAt: new Date(NOW - 4 * DAY).toISOString(),
  closedAt: null, headRefName: `b${number}`, headRepository: { nameWithOwner: REPO }, body: '', mergeCommit: { oid: SHA }, timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, ...over,
});
/** A fake `gh api graphql` serving PR pages from `all` (newest first). */
function fakeGraphql(all, { pageSize = 50, onCall = () => {}, timeline = {} } = {}) {
  return (query, vars) => {
    onCall(query, vars);
    if (query.includes('pullRequests(')) {
      const start = vars.after ? Number(vars.after) : 0;
      const nodes = all.slice(start, start + pageSize);
      const end = start + nodes.length;
      return { repository: { pullRequests: { pageInfo: { hasNextPage: end < all.length, endCursor: String(end) }, nodes } } };
    }
    if (query.includes('timelineItems') && vars.number != null) {
      const pages = timeline[vars.number] ?? [];
      const i = vars.after ? Number(vars.after) : 0;
      const nodes = pages[i] ?? [];
      return { repository: { pullRequest: { timelineItems: { pageInfo: { hasNextPage: i + 1 < pages.length, endCursor: String(i + 1) }, nodes } } } };
    }
    const byNumber = {};
    for (const m of query.matchAll(/(p\d+): pullRequest\(number: (\d+)\)/g)) byNumber[m[1]] = all.find((n) => n.number === Number(m[2])) ?? null;
    return { repository: byNumber };
  };
}
const submitInto = (log) => async (e, o) => { log.push({ e, o }); return { state: 'persisted' }; };

describe('sweepPrs', () => {
  it('writes every event with purgeGeneration 0 and tallies receipts; --dry-run writes nothing', async () => {
    const all = [node(3), node(2, { state: 'OPEN', mergedAt: null, mergeCommit: null }), node(1)];
    const log = [];
    const r = await sweepPrs({ repoName: REPO, nowMs: NOW, deps: { graphql: fakeGraphql(all), submit: submitInto(log) } });
    assert.equal(r.prs, 3);
    assert.equal(r.events, 5);
    assert.deepEqual(r.results, { persisted: 5 });
    assert.ok(log.every((x) => x.o.purgeGeneration === 0), 'a purge barrier of any generation refuses a re-derived fact');
    const dry = await sweepPrs({ repoName: REPO, nowMs: NOW, dryRun: true, deps: { graphql: fakeGraphql(all), submit: () => assert.fail('dry run wrote') } });
    assert.equal(dry.events, 5);
  });
  it('reads a fixed window and stops at the first PR updated before it; no cursor state is kept', async () => {
    const old = node(1, { updatedAt: new Date(NOW - (PR_SWEEP_WINDOW_DAYS + 1) * DAY).toISOString() });
    const r = await sweepPrs({ repoName: REPO, nowMs: NOW, dryRun: true, deps: { graphql: fakeGraphql([node(3), node(2), old]), submit: () => {} } });
    assert.equal(r.prs, 2);
  });
  it('pages the PR list and reports partial:pr-list-truncated at the cap, still writing the PRs read', async () => {
    const all = Array.from({ length: 7 }, (_, i) => node(100 - i));
    const log = [];
    const r = await sweepPrs({ repoName: REPO, nowMs: NOW, deps: { graphql: fakeGraphql(all, { pageSize: 3 }), submit: submitInto(log), maxPrs: 5 } });
    assert.equal(r.prs, 5);
    assert.equal(r.partial, 'partial:pr-list-truncated');
    assert.ok(log.length > 0);
    const full = await sweepPrs({ repoName: REPO, nowMs: NOW, dryRun: true, deps: { graphql: fakeGraphql(all, { pageSize: 3 }), submit: () => {} } });
    assert.equal(full.prs, 7);
    assert.equal(full.partial, undefined);
  });
  it('a refusal (purged scope) is counted by reason, not hidden', async () => {
    const r = await sweepPrs({ repoName: REPO, nowMs: NOW, deps: { graphql: fakeGraphql([node(1)]), submit: async () => ({ state: 'refused', reason: 'purged-scope' }) } });
    assert.deepEqual([r.results, r.refused], [{ refused: 2 }, { 'purged-scope': 2 }]);
  });
  it('transitions spanning several timeline pages are all emitted; beyond the page cap the PR is lifecycle-incomplete', async () => {
    const t = (i, type) => ({ __typename: type, createdAt: new Date(NOW - (30 - i) * 3600_000).toISOString() });
    const first = [t(1, 'ClosedEvent'), t(2, 'ReopenedEvent')];
    const mk = (n) => node(n, { state: 'OPEN', mergedAt: null, mergeCommit: null, timelineItems: { totalCount: 99, pageInfo: { hasNextPage: true, endCursor: '1' }, nodes: first } });
    const pages = (k) => Array.from({ length: k }, (_, i) => [t(3 + 2 * i, 'ClosedEvent'), t(4 + 2 * i, 'ReopenedEvent')]);
    const ok = await sweepPrs({ repoName: REPO, nowMs: NOW, dryRun: true, deps: { graphql: fakeGraphql([mk(5)], { timeline: { 5: [first, ...pages(1)] } }), submit: () => {} } });
    assert.deepEqual(ok.lifecycle_incomplete, []);
    assert.equal(ok.plan.events.filter((e) => e.kind === 'task').length, 1 + 2, 'opening task + a reopen per page');
    const many = await sweepPrs({ repoName: REPO, nowMs: NOW, dryRun: true, deps: { graphql: fakeGraphql([mk(6)], { timeline: { 6: [first, ...pages(PR_TIMELINE_MAX_PAGES + 2)] } }), submit: () => {} } });
    assert.deepEqual(many.lifecycle_incomplete, [6]);
    assert.deepEqual(many.plan.events.map((e) => e.kind), ['task'], 'an open PR with an unread timeline writes only its opening task');
  });
  it('a rate-limited page is retried once, then the sweep is unavailable', async () => {
    let calls = 0;
    const flaky = (fail) => (q, v) => { calls += 1; if (calls <= fail) throw new GhUnavailableError('rate limited', { transient: true }); return fakeGraphql([node(1)])(q, v); };
    const once = await listRecentPrs({ graphql: flaky(1), repoName: REPO, sinceMs: NOW - 30 * DAY });
    assert.equal(once.prs.length, 1);
    calls = 0;
    await assert.rejects(listRecentPrs({ graphql: flaky(2), repoName: REPO, sinceMs: NOW - 30 * DAY }), GhUnavailableError);
  });
  it('a repo name that is not owner/name is unavailable, never an empty sweep', async () => {
    await assert.rejects(listRecentPrs({ graphql: () => ({}), repoName: 'noslash', sinceMs: 0 }), GhUnavailableError);
  });
  it('fetchPrsByNumber returns the PRs GitHub has and omits the rest', async () => {
    const got = await fetchPrsByNumber([1, 99, 2], { graphql: fakeGraphql([node(1), node(2)]), repoName: REPO });
    assert.deepEqual(got.map((p) => p.number).sort(), [1, 2]);
  });
  it('defaultGraphql: gh missing or failing is GhUnavailableError, and variables are typed fields never interpolated', () => {
    const calls = [];
    const g = defaultGraphql({ exec: (cmd, args) => { calls.push(args); return JSON.stringify({ data: { ok: 1 } }); } });
    assert.deepEqual(g('query($n:Int!){x}', { n: 5, s: 'a b' }), { ok: 1 });
    assert.deepEqual(calls[0].slice(-4), ['-F', 'n=5', '-f', 's=a b']);
    assert.throws(() => defaultGraphql({ exec: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } })('q'), GhUnavailableError);
    assert.throws(() => defaultGraphql({ exec: () => 'not json' })('q'), GhUnavailableError);
    assert.throws(() => defaultGraphql({ exec: () => JSON.stringify({ errors: [{ message: 'rate' }] }) })('q'), GhUnavailableError);
  });
  it('GraphQL errors beside data fail the read (never a silent partial), except NOT_FOUND for an absent PR number', () => {
    const run = (j) => defaultGraphql({ exec: () => JSON.stringify(j) })('q');
    assert.throws(() => run({ data: { repository: { p0: { number: 1 }, p1: null } }, errors: [{ type: 'INTERNAL', message: 'resolver failed' }] }), GhUnavailableError);
    assert.deepEqual(run({ data: { repository: { p0: null } }, errors: [{ type: 'NOT_FOUND', message: 'no PR', path: ['repository', 'p0'] }] }), { repository: { p0: null } });
    assert.throws(() => run({ data: { repository: { p0: null } }, errors: [{ type: 'NOT_FOUND', message: 'body', path: ['repository', 'p0', 'body'] }] }), GhUnavailableError, 'a NOT_FOUND on a nested field is a broken read');
    assert.throws(() => run({ data: { repository: { p0: null } }, errors: [{ type: 'NOT_FOUND', message: 'no path' }] }), GhUnavailableError);
  });
  it('only a transient failure is retried: auth errors fail at once, a rate limit gets its one retry', async () => {
    let calls = 0;
    const failing = (msg) => defaultGraphql({ exec: () => { calls += 1; throw Object.assign(new Error('x'), { stderr: msg }); } });
    calls = 0;
    await assert.rejects(listRecentPrs({ graphql: failing('HTTP 401: Bad credentials'), repoName: REPO, sinceMs: 0 }), GhUnavailableError);
    assert.equal(calls, 1, 'not retried');
    calls = 0;
    await assert.rejects(listRecentPrs({ graphql: failing('HTTP 403: API rate limit exceeded'), repoName: REPO, sinceMs: 0 }), GhUnavailableError);
    assert.equal(calls, 1, 'a 4xx other than 429 is never retried, 403 included');
    calls = 0;
    await assert.rejects(listRecentPrs({ graphql: failing('HTTP 503: Service Unavailable'), repoName: REPO, sinceMs: 0 }), GhUnavailableError);
    assert.equal(calls, 2, 'a 5xx is retried once');
  });
  it('a PR node with no timeline connection is lifecycle-incomplete, not an empty complete timeline', async () => {
    const n = node(9, { state: 'OPEN', mergedAt: null, mergeCommit: null }); delete n.timelineItems;
    const r = await sweepPrs({ repoName: REPO, nowMs: NOW, dryRun: true, deps: { graphql: fakeGraphql([n]), submit: () => {} } });
    assert.deepEqual(r.lifecycle_incomplete, [9]);
  });
  it('events already stored are skipped, so a repeat sweep submits only what is new', async () => {
    const all = [node(3), node(2)];
    const dry = await sweepPrs({ repoName: REPO, nowMs: NOW, dryRun: true, deps: { graphql: fakeGraphql(all), submit: () => {} } });
    const stored = dry.plan.events.slice(0, 3).map((e) => ({ event_id: e.event_id, work_item_id: e.work_item_id, pr: Number(e.payload.brief_ref?.slice(3) ?? e.payload.ref.slice(3)) }));
    const log = [];
    const r = await sweepPrs({ repoName: REPO, nowMs: NOW, deps: { graphql: fakeGraphql(all), submit: submitInto(log), existingEvents: async () => stored } });
    assert.equal(r.skipped_existing, 3);
    assert.equal(log.length, dry.events - 3);
    assert.deepEqual(r.conflicts, [], 'same binding: no drift');
    // the footer changed after everything was recorded: nothing is submitted, yet the drift is reported
    const drifted = stored.map((x) => ({ ...x, work_item_id: WI }));
    const d = await sweepPrs({ repoName: REPO, nowMs: NOW, deps: { graphql: fakeGraphql(all), submit: submitInto([]), existingEvents: async () => drifted } });
    assert.ok(d.conflicts.length >= 1 && d.conflicts.every((c) => c.kept === WI && c.reason === 'conflict:binding-changed'));
    // the stored rows are asked for by PR number (not by a time window), so an old PR's binding is found
    let asked = null;
    await sweepPrs({ repoName: REPO, nowMs: NOW, dryRun: false, deps: { graphql: fakeGraphql(all), submit: submitInto([]), existingEvents: async (a) => { asked = a; return []; } } });
    assert.deepEqual(asked, { repoName: REPO, prNumbers: [3, 2] });
    // an unreadable store read only loses the optimisation: every event is still submitted, and the failure is reported
    const log2 = [];
    const f = await sweepPrs({ repoName: REPO, nowMs: NOW, deps: { graphql: fakeGraphql(all), submit: submitInto(log2), existingEvents: async () => { throw new Error('db down'); } } });
    assert.equal(f.existing_read, 'failed');
    assert.equal(log2.length, dry.events);
  });
  it('completeTimeline marks a PR complete when the first page was the whole timeline', async () => {
    const p = { number: 1, transitions: [], _timeline: { total: 0, hasNext: false, cursor: null } };
    assert.equal((await completeTimeline(p, { graphql: () => assert.fail('no call'), repoName: REPO })).lifecycleIncomplete, false);
  });
});

// ── Phase 3: audit linkage planner ────────────────────────────────────────────────────────────────────────────────
describe('planAuditLinks', () => {
  const P = (number, head, createdAt, over = {}) => ({ number, headRefName: head, headRepo: REPO, createdAt, mergedAt: null, closedAt: null, ...over });
  const run = (id, over = {}) => ({ id, branch: 'claude/x', audited_sha: null, commit_sha: null, created_at: '2026-11-21T00:00:00Z', ...over });
  const S = (...n) => ({ numbers: n, total: n.length });
  const plan = (prs, sha, runs, o = {}) => planAuditLinks(prs, new Map(Object.entries(sha)), runs, { nowMs: Date.parse('2026-12-02T00:00:00Z'), repoName: REPO, ...o });

  it('sha evidence links a detached HEAD run to its one PR, whatever its branch says', () => {
    const r = plan([P(5, 'claude/x', T0)], { [SHA]: S(5) }, [run('a', { branch: 'HEAD', audited_sha: SHA })]);
    assert.deepEqual(r.links, [{ runId: 'a', prNumber: 5, basis: 'sha' }]);
  });
  it('sha evidence outranks branch evidence', () => {
    const r = plan([P(5, 'claude/x', T0), P(6, 'claude/y', T0)], { [SHA]: S(6) }, [run('a', { audited_sha: SHA, branch: 'claude/x' })]);
    assert.deepEqual(r.links.map((l) => l.prNumber), [6]);
  });
  it('a sha in two PRs, or with totalCount over the page, is ambiguous and stays unlinked', () => {
    const prs = [P(5, 'a', T0), P(6, 'b', T0)];
    assert.deepEqual(plan(prs, { [SHA]: S(5, 6) }, [run('a', { audited_sha: SHA })]).ambiguous, ['a']);
    assert.deepEqual(plan(prs, { [SHA]: { numbers: [5], total: 11 } }, [run('a', { audited_sha: SHA })]).ambiguous, ['a']);
  });
  it('a sha candidate PR that could not be loaded defers the run; a sha not looked up this sweep defers it too', () => {
    assert.deepEqual(plan([], { [SHA]: S(9) }, [run('a', { audited_sha: SHA })]).deferred, ['a']);
    assert.deepEqual(plan([P(5, 'claude/x', T0)], {}, [run('a', { audited_sha: SHA })]).deferred, ['a']);
  });
  it('a sha GitHub does not know falls to branch evidence, inside the PR window only', () => {
    const prs = [P(5, 'claude/x', '2026-11-20T00:00:00Z', { mergedAt: '2026-11-25T00:00:00Z' })];
    const known = { [SHA]: { numbers: [], total: 0 } };
    assert.deepEqual(plan(prs, known, [run('in', { audited_sha: SHA, created_at: '2026-11-22T00:00:00Z' })]).links.map((l) => [l.prNumber, l.basis]), [[5, 'branch']]);
    assert.deepEqual(plan(prs, known, [run('lead', { audited_sha: SHA, created_at: '2026-11-05T00:00:00Z' })]).links.length, 0, 'earlier than 14 days before the PR was opened');
    assert.deepEqual(plan(prs, known, [run('late', { audited_sha: SHA, created_at: '2026-11-30T00:00:00Z' })]).links.length, 0, 'after the PR merged');
    assert.deepEqual(plan(prs, known, [run('lead2', { audited_sha: SHA, created_at: '2026-11-07T00:00:00Z' })]).links.length, 1, 'inside the 14-day lead');
  });
  it('a reused branch with overlapping windows is ambiguous: there is no "latest PR wins"', () => {
    const prs = [P(5, 'claude/x', '2026-11-20T00:00:00Z'), P(6, 'claude/x', '2026-11-21T00:00:00Z')];
    assert.deepEqual(plan(prs, {}, [run('a', { branch: 'claude/x', created_at: '2026-11-22T00:00:00Z' })], {}).ambiguous, ['a']);
  });
  it('a truncated PR list turns branch evidence off; default-branch and HEAD runs are never branch-linked', () => {
    const prs = [P(5, 'claude/x', '2026-11-20T00:00:00Z')];
    assert.equal(plan(prs, {}, [run('a')], { branchEvidence: false }).links.length, 0);
    assert.equal(plan([P(5, 'main', '2026-11-20T00:00:00Z')], {}, [run('a', { branch: 'main' })]).links.length, 0);
  });
  it('a run that already has a work item is final: never read again, never relinked', () => {
    const r = plan([P(5, 'claude/x', T0)], { [SHA]: S(5) }, [run('a', { audited_sha: SHA, work_item_id: WI })]);
    assert.deepEqual([r.links, r.final], [[], 1]);
  });
  it('the same result whatever order the PRs and runs arrive in', () => {
    const prs = [P(5, 'claude/x', '2026-11-20T00:00:00Z'), P(6, 'claude/y', '2026-11-20T00:00:00Z')];
    const runs = [run('a', { branch: 'claude/x' }), run('b', { branch: 'claude/y' })];
    const fwd = plan(prs, {}, runs);
    const rev = plan([...prs].reverse(), {}, [...runs].reverse());
    assert.deepEqual([...fwd.links].sort((x, y) => x.runId.localeCompare(y.runId)), [...rev.links].sort((x, y) => x.runId.localeCompare(y.runId)));
  });
});

describe('linkage hardening', () => {
  const P = (number, head, headRepo) => ({ number, headRefName: head, headRepo, createdAt: '2026-11-20T00:00:00Z', mergedAt: null, closedAt: null });
  const R = { id: 'a', branch: 'feature', audited_sha: null, commit_sha: null, created_at: '2026-11-22T00:00:00Z' };
  it('a PR whose head is in a FORK says nothing about this repo\'s branch of the same name', () => {
    const fork = planAuditLinks([P(5, 'feature', 'someone/fork')], new Map(), [R], { repoName: REPO });
    assert.deepEqual([fork.links, fork.deferred], [[], ['a']]);
    const same = planAuditLinks([P(5, 'feature', REPO)], new Map(), [R], { repoName: REPO });
    assert.deepEqual(same.links.map((l) => l.prNumber), [5]);
    const both = planAuditLinks([P(5, 'feature', REPO), P(6, 'feature', 'someone/fork')], new Map(), [R], { repoName: REPO });
    assert.deepEqual([both.links, both.ambiguous], [[], ['a']], 'a same-named fork PR in the window makes the branch ambiguous');
    const deleted = planAuditLinks([P(5, 'feature', null)], new Map(), [R], { repoName: REPO });
    assert.deepEqual([deleted.links, deleted.deferred], [[], ['a']], 'a null head (deleted fork) is unresolved, never a match');
  });
  it('the default-branch names are ONE list shared by the planner and the measurement', async () => {
    const { DEFAULT_BRANCH_NAMES } = await import('../scripts/lib/ledger/work-item.mjs');
    for (const b of DEFAULT_BRANCH_NAMES) assert.equal(planAuditLinks([P(5, b, REPO)], new Map(), [{ ...R, branch: b }], { repoName: REPO }).links.length, 0, `${b}: no branch evidence`);
    assert.deepEqual([...DEFAULT_BRANCH_NAMES].sort(), ['develop', 'main', 'master', 'trunk']);
  });
  const sweepWith = (extra) => sweepPrs({ repoName: REPO, nowMs: NOW, deps: { graphql: (q, v) => (q.includes('object(oid:') ? { repository: {} } : fakeGraphql([node(1)])(q, v)), submit: async () => ({ state: 'persisted' }), ...extra } });
  it('a linkage that could not read its runs makes the whole sweep NOT ok (never a quiet success)', async () => {
    const r = await sweepWith({ readLinkableRuns: async () => { throw new Error('db down'); }, linkAuditRuns: () => assert.fail('no write') });
    assert.match(r.status, /^unavailable/);
  });
  it('a store that would not take the linkage writes is not ok either; unverified writes are partial', async () => {
    const run = [{ id: 'r', branch: 'b1', audited_sha: null, commit_sha: null, created_at: new Date(NOW - DAY).toISOString() }];
    assert.equal((await sweepWith({ readLinkableRuns: async () => run, linkAuditRuns: async () => ({ status: 'unavailable', reason: 'cloud-off' }) })).status, 'unavailable');
    assert.equal((await sweepWith({ readLinkableRuns: async () => run, linkAuditRuns: async () => ({ status: 'partial:unverified-writes', unverified: 1 }) })).status, 'partial:unverified-writes');
    assert.equal((await sweepWith({ readLinkableRuns: async () => run, linkAuditRuns: async () => ({ status: 'ok', linked: 0 }) })).status, 'ok');
  });
  it('a full page of runs is reported partial:runs-capped, never read as the whole backlog', async () => {
    const runs = Array.from({ length: 3 }, (_, i) => ({ id: `r${i}`, branch: `b${i}`, audited_sha: null, commit_sha: null, created_at: new Date(NOW - DAY).toISOString() }));
    const r = await sweepWith({ readLinkableRuns: async () => runs, runsLimit: 3, linkAuditRuns: async () => ({ status: 'ok' }) });
    assert.equal(r.linkage.partial, 'partial:runs-capped');
  });
});

describe('fetchShaPrs and the linkage sweep', () => {
  const shaN = (i) => i.toString(16).padStart(40, '0');
  const shaGraphql = (known) => (q) => {
    const repo = {};
    for (const m of q.matchAll(/(s\d+): object\(oid: "([0-9a-f]+)"\)/g)) { const k = known[m[2]]; repo[m[1]] = k ? { associatedPullRequests: { totalCount: k.total ?? k.n.length, nodes: k.n.map((number) => ({ number })) } } : null; }
    return { repository: repo };
  };
  it('asks 50 shas a query, reads totalCount, and a sha GitHub does not know is zero PRs', async () => {
    const shas = Array.from({ length: 120 }, (_, i) => shaN(i + 1));
    let queries = 0;
    const g = (q, v) => { queries += 1; return shaGraphql({ [shaN(1)]: { n: [7] }, [shaN(2)]: { n: [7, 8] }, [shaN(3)]: { n: [1], total: 12 } })(q, v); };
    const { shaPrs, pages, truncated } = await fetchShaPrs(shas, { graphql: g, repoName: REPO });
    assert.deepEqual([queries, pages, truncated], [3, 3, false]);
    assert.deepEqual(shaPrs.get(shaN(1)), { numbers: [7], total: 1 });
    assert.equal(shaPrs.get(shaN(3)).total, 12);
    assert.deepEqual(shaPrs.get(shaN(50)), { numbers: [], total: 0 });
  });
  it('the page cap leaves the rest unlooked-up (so their runs are deferred) and says so; non-hex strings are never interpolated', async () => {
    const shas = Array.from({ length: 120 }, (_, i) => shaN(i + 1));
    const r = await fetchShaPrs(shas, { graphql: shaGraphql({}), repoName: REPO, maxPages: 2 });
    assert.deepEqual([r.shaPrs.size, r.truncated], [100, true]);
    const evil = await fetchShaPrs(['"){x}', shaN(1)], { graphql: (q) => { assert.ok(!q.includes('{x}')); return shaGraphql({})(q); }, repoName: REPO });
    assert.equal(evil.shaPrs.size, 1);
  });
  it('sweepPrs loads a sha-candidate PR older than the list, writes its events BEFORE linking, and passes PR numbers to the writer', async () => {
    const recent = node(10, { headRefName: 'claude/r' });
    const old = node(3, { headRefName: 'claude/o', updatedAt: new Date(NOW - 90 * DAY).toISOString() });
    const OLDSHA = shaN(77);
    const order = [];
    const gql = (q, v) => {
      if (q.includes('object(oid:')) return shaGraphql({ [OLDSHA]: { n: [3] } })(q, v);
      return fakeGraphql([recent, old])(q, v);
    };
    // the by-number alias lookup needs `old`, which the paged list cuts off at the window
    const r = await sweepPrs({ repoName: REPO, nowMs: NOW, deps: {
      graphql: gql,
      readLinkableRuns: async () => [{ id: 'r1', branch: 'HEAD', audited_sha: OLDSHA, commit_sha: null, created_at: new Date(NOW - DAY).toISOString() }],
      submit: async (e) => { order.push(`event:${e.payload.brief_ref ?? e.payload.ref}`); return { state: 'persisted' }; },
      linkAuditRuns: async (links) => { order.push('link'); assert.deepEqual(links, [{ runId: 'r1', prNumber: 3 }]); return { status: 'ok', linked: 1, deferred: 0, purged: 0, foreign: 0, already: 0 }; },
    } });
    assert.ok(order.includes('event:pr:3'), 'the older PR got its events');
    assert.equal(order.at(-1), 'link', 'linking is last');
    assert.ok(order.indexOf('event:pr:3') < order.indexOf('link'));
    assert.equal(r.linkage.linked, 1);
    assert.deepEqual(r.linkage.by_basis, { sha: 1, branch: 0 });
  });
  it('--dry-run reads runs and plans links but writes nothing, links included', async () => {
    const r = await sweepPrs({ repoName: REPO, nowMs: NOW, dryRun: true, deps: {
      graphql: (q, v) => (q.includes('object(oid:') ? shaGraphql({})(q, v) : fakeGraphql([node(1, { headRefName: 'claude/b' })])(q, v)),
      readLinkableRuns: async () => [{ id: 'r1', branch: 'claude/b', audited_sha: null, commit_sha: null, created_at: new Date(NOW - 5 * DAY).toISOString() }],
      submit: () => assert.fail('wrote an event'), linkAuditRuns: () => assert.fail('wrote a link'),
    } });
    assert.deepEqual([r.linkage.planned, r.linkage.by_basis.branch], [1, 1]);
  });
  it('a truncated PR list turns branch evidence off for the sweep', async () => {
    const all = Array.from({ length: 4 }, (_, i) => node(100 - i, { headRefName: `claude/${i}` }));
    const r = await sweepPrs({ repoName: REPO, nowMs: NOW, dryRun: true, deps: {
      graphql: fakeGraphql(all, { pageSize: 2 }), maxPrs: 2,
      readLinkableRuns: async () => [{ id: 'r1', branch: 'claude/0', audited_sha: null, commit_sha: null, created_at: new Date(NOW - 5 * DAY).toISOString() }],
      submit: () => {},
    } });
    assert.equal(r.partial, 'partial:pr-list-truncated');
    assert.deepEqual([r.linkage.planned, r.linkage.deferred], [0, 1]);
  });
});
