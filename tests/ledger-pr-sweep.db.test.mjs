/**
 * @fileoverview PR-derived work items against a real Postgres (docs/plans/own-model-pr-derived-work-items.md).
 *
 * The per-PR binding lock, the barrier on explicit AND derived ids, the purge race and (Cluster B) the NULL-only audit linkage
 * are Postgres behaviour a pure test cannot see.
 * Enrolled in scripts/db-test-container.mjs ISOLATED_SUITE_FILES AND .github/workflows/postgres-parity.yml — two edits, always.
 * INC-002: gated on `assertDisposableDbUrl`, never on "is the URL set".
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const TEST_URL = process.env.AUDIT_DB_TEST_URL;
const skip = TEST_URL ? false : 'AUDIT_DB_TEST_URL not set (integration block)';

describe('PR-derived work items (DB integration)', { skip }, () => {
  let q, store, prepare, wi, sweep, hook;
  const tag = crypto.randomUUID().slice(0, 8);
  const repoName = `o/prsw-${tag}`;
  const T0 = '2026-11-20T10:00:00.000Z';
  const T1 = '2026-11-20T12:00:00.000Z';
  const SHA = 'a'.repeat(40);
  const created = { items: [], repos: [] };
  let nextPr = 1000 + Math.floor(Math.random() * 5000);

  const pr = (over = {}) => ({ number: nextPr += 1, state: 'OPEN', createdAt: T0, body: '', headRefName: 'claude/x', transitions: [], ...over });
  /** PERSISTED events for one PR as the sweep would write them, generation 0 (or an override for the negative control). */
  const persisted = (p, { generation = 0, body } = {}) => sweep.planPrEvents({ ...p, ...(body !== undefined ? { body } : {}) }, { repoName }).events.map((e) => {
    const r = prepare.prepareLedgerEvent(e, { repo: { id: null, name: repoName }, flag: true, purgeGeneration: generation });
    assert.ok(r.ok, r.reason);
    created.items.push(r.event.work_item_id);
    return r.event;
  });
  const rowsOf = (n) => q.many(`SELECT * FROM own_model_ledger WHERE repo_name = $1 AND (payload->>'brief_ref' = $2 OR payload->>'ref' = $2) ORDER BY event_at, event_id`, [repoName, `pr:${n}`]);
  const items = async (n) => [...new Set((await rowsOf(n)).map((r) => r.work_item_id))];

  before(async () => {
    const { assertDisposableDbUrl, _resetForTest } = await import('../scripts/lib/db/client.mjs');
    assertDisposableDbUrl(TEST_URL, { productionUrl: process.env.AUDIT_DB_URL });
    process.env.AUDIT_DB_URL = TEST_URL;
    _resetForTest?.();
    q = await import('../scripts/lib/db/query.mjs');
    store = await import('../scripts/lib/store/own-model-ledger.mjs');
    prepare = await import('../scripts/lib/ledger/prepare.mjs');
    wi = await import('../scripts/lib/ledger/work-item.mjs');
    sweep = await import('../scripts/lib/ledger/pr-sweep.mjs');
    hook = await import('../scripts/lib/fleet/ledger-hook.mjs');
  });

  after(async () => {
    if (!q) return;
    await q.withTx(async () => {
      await q.query("SELECT set_config('own_model.purge', 'on', true)");
      await q.query('DELETE FROM own_model_ledger WHERE repo_name = $1 OR work_item_id = ANY($2::text[])', [repoName, created.items]);
    });
    await q.query('DELETE FROM own_model_purge_barrier WHERE scope_value = ANY($1::text[])', [[...created.items, repoName]]);
    const { closePool } = await import('../scripts/lib/db/client.mjs');
    await closePool();
  });

  test('a PR sweep lands task + merged on ONE derived work item, and a repeat sweep inserts nothing', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    const first = await store.recordLedgerEvents(persisted(p));
    assert.deepEqual(first.receipts.map((r) => r.state), ['persisted', 'persisted']);
    const again = await store.recordLedgerEvents(persisted(p));
    assert.deepEqual(again.receipts.map((r) => r.state), ['duplicate', 'duplicate']);
    assert.deepEqual(await items(p.number), [wi.derivePrWorkItemId(repoName, p.number, Date.parse(T0))]);
    assert.equal((await rowsOf(p.number)).length, 2);
  });

  test('the proof-plan oracle: no repeated (repo, kind, ref, outcome, event_at) among PR-derived rows', async () => {
    const dup = await q.many(
      `SELECT repo_name, kind, payload->>'ref' AS ref, coalesce(payload->>'kind', 'task') AS k, event_at, count(*) FROM own_model_ledger
        WHERE session_ref = $1 AND repo_name = $2 GROUP BY 1,2,3,4,5 HAVING count(*) > 1`, [wi.PR_SWEEP_SESSION_REF, repoName]);
    assert.deepEqual(dup, []);
  });

  test('binding: a footer added later does not move a bound PR; the rows stay on the first id and the change is reported', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    await store.recordLedgerEvents(persisted(p));
    const bound = (await items(p.number))[0];
    const footer = wi.mintWorkItemId(); created.items.push(footer);
    const evs = persisted({ ...p, state: 'CLOSED', mergedAt: null, closedAt: '2026-11-21T00:00:00.000Z' }, { body: `Work-Item: ${footer}` });
    const res = await store.recordLedgerEvents(evs);
    assert.ok(res.conflicts.length >= 1, 'conflict:binding-changed reported');
    assert.deepEqual(res.conflicts[0], { repo: repoName, pr: p.number, kept: bound, offered: footer });
    assert.deepEqual(await items(p.number), [bound], 'nothing landed on the footer id');
  });

  test('train-first then sweep: one work item, one merged event_id, in both orders', async () => {
    for (const order of ['train-first', 'sweep-first']) {
      const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
      const footer = wi.mintWorkItemId(); created.items.push(footer);
      const [train] = hook.trainMergeEvents({ merges: [{ pr: p.number, mergeCommit: SHA }] }, { repoName, nowIso: T1, workItemOf: () => ({ explicit: footer, createdAt: T0, mergedAt: T1 }) })
        .map((e) => { const r = prepare.prepareLedgerEvent(e, { repo: { id: null, name: repoName }, flag: true, purgeGeneration: 0 }); assert.ok(r.ok, r.reason); return r.event; });
      const swept = persisted(p);
      if (order === 'train-first') { await store.recordLedgerEvents([train]); await store.recordLedgerEvents(swept); }
      else { await store.recordLedgerEvents(swept); await store.recordLedgerEvents([train]); }
      const rows = await rowsOf(p.number);
      assert.equal(new Set(rows.map((r) => r.work_item_id)).size, 1, `${order}: one work item`);
      assert.equal(rows.filter((r) => r.kind === 'outcome').length, 1, `${order}: one merged row`);
      assert.equal(train.event_id, swept.find((e) => e.kind === 'outcome').event_id, 'the same deterministic event_id');
    }
  });

  test('concurrent producers of one PR with different resolved ids end on ONE work item and one conflict', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    const footer = wi.mintWorkItemId(); created.items.push(footer);
    const a = persisted(p);
    const b = persisted(p, { body: `Work-Item: ${footer}` });
    const [ra, rb] = await Promise.all([store.recordLedgerEvents(a), store.recordLedgerEvents(b)]);
    assert.equal((await items(p.number)).length, 1, 'every row of the PR on one work item');
    assert.equal([...(ra.conflicts ?? []), ...(rb.conflicts ?? [])].length >= 1, true);
  });

  test('purge, then a metadata change: the barrier on the derived id holds for a re-sweep with no footer or the old id as a footer', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    await store.recordLedgerEvents(persisted(p));
    const derived = wi.derivePrWorkItemId(repoName, p.number, Date.parse(T0));
    const { deleted } = await store.purgeLedger({ workItem: derived });
    assert.equal(deleted, 2);
    for (const body of ['', `Work-Item: ${derived}`]) {
      const r = await store.recordLedgerEvents(persisted(p, { body }));
      assert.deepEqual(r.receipts.map((x) => [x.state, x.reason]), [['refused', 'purged-scope'], ['refused', 'purged-scope']], `footer ${body ? 'names the old derived id' : 'absent'}`);
    }
    assert.equal((await rowsOf(p.number)).length, 0, 'the purged PR did not come back');
    // The same PR re-derived with a DIFFERENT createdAt (a different timestamp prefix) is still the same PR: the barrier matches the suffix.
    const shifted = await store.recordLedgerEvents(persisted({ ...p, createdAt: '2026-11-19T01:00:00.000Z' }));
    assert.ok(shifted.receipts.every((x) => x.state === 'refused'), 'a different createdAt cannot launder a purged PR');
  });

  test('the train hook path is barrier-checked too: a spooled merge of a purged PR is refused at flush', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    await store.recordLedgerEvents(persisted(p));
    await store.purgeLedger({ workItem: wi.derivePrWorkItemId(repoName, p.number, Date.parse(T0)) });
    const [ev] = hook.trainMergeEvents({ merges: [{ pr: p.number, mergeCommit: SHA }] }, { repoName, nowIso: T1, workItemOf: () => ({ explicit: null, createdAt: T0, mergedAt: T1 }) });
    const prepared = prepare.prepareLedgerEvent(ev, { repo: { id: null, name: repoName }, flag: true, purgeGeneration: 0 });
    assert.equal((await store.recordLedgerEvents([prepared.event])).receipts[0].reason, 'purged-scope');
  });

  test('purge race (security): generation 0 is refused by a barrier; the CURRENT generation would pass it (negative control)', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    await store.recordLedgerEvents(persisted(p));
    const { generation } = await store.purgeLedger({ workItem: wi.derivePrWorkItemId(repoName, p.number, Date.parse(T0)) });
    assert.ok(generation > 0);
    const zero = await store.recordLedgerEvents(persisted(p, { generation: 0 }));
    assert.ok(zero.receipts.every((r) => r.state === 'refused'), 'stamped 0: refused');
    const stamped = await store.recordLedgerEvents(persisted(p, { generation }));
    assert.ok(stamped.receipts.every((r) => r.state === 'persisted'), 'NEGATIVE CONTROL: stamping the current generation re-inserts the purged PR, which is why PR events are stamped 0');
  });

  test('listPrEvents answers by PR number whatever the event time, with the PR and its bound work item', async () => {
    const old = pr({ createdAt: '2025-01-02T00:00:00.000Z', state: 'MERGED', mergedAt: '2025-01-03T00:00:00.000Z', mergeCommit: SHA });
    const other = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    await store.recordLedgerEvents([...persisted(old), ...persisted(other)]);
    const got = await store.listPrEvents({ repoName, prNumbers: [old.number] });
    assert.equal(got.length, 2);
    assert.ok(got.every((r) => r.pr === old.number && r.work_item_id === wi.derivePrWorkItemId(repoName, old.number, Date.parse(old.createdAt))));
    assert.deepEqual(await store.listPrEvents({ repoName, prNumbers: [] }), []);
  });

  test('a repo barrier refuses PR events of that repo', async () => {
    const other = `o/prsw-repo-${tag}`;
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    await store.purgeLedger({ repo: other });
    const evs = sweep.planPrEvents(p, { repoName: other }).events.map((e) => prepare.prepareLedgerEvent(e, { repo: { id: null, name: other }, flag: true, purgeGeneration: 0 }).event);
    created.items.push(...evs.map((e) => e.work_item_id));
    const r = await store.recordLedgerEvents(evs);
    assert.ok(r.receipts.every((x) => x.reason === 'purged-scope'));
    await q.query('DELETE FROM own_model_purge_barrier WHERE scope_value = $1', [other]);
  });

  test('non-PR events are unaffected: minted ids, other session refs and observation outcomes skip the binding', async () => {
    const item = wi.mintWorkItemId(); created.items.push(item);
    const ev = prepare.prepareLedgerEvent({ kind: 'outcome', work_item_id: item, repo: repoName, coordinator: 'CES', actor: 'system', event_at: T1, payload: { kind: 'observed-clean', ref: 'pr:4242', merge_sha: SHA } },
      { repo: { id: null, name: repoName }, flag: true, purgeGeneration: 0 }).event;
    const r = await store.recordLedgerEvents([ev]);
    assert.equal(r.receipts[0].state, 'persisted');
    assert.equal(r.conflicts, undefined);
  });
});
