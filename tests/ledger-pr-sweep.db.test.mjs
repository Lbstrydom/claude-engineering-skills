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
  let q, store, prepare, wi, sweep, hook, link;
  const tag = crypto.randomUUID().slice(0, 8);
  const repoName = `o/prsw-${tag}`;
  const T0 = '2026-11-20T10:00:00.000Z';
  const T1 = '2026-11-20T12:00:00.000Z';
  const SHA = 'a'.repeat(40);
  const created = { items: [], repos: [] };
  const repoId = crypto.randomUUID();
  const otherRepoId = crypto.randomUUID();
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
    link = await import('../scripts/lib/store/work-item-linkage.mjs');
    await q.query('INSERT INTO audit_repos (id, name) VALUES ($1, $2), ($3, $4)', [repoId, repoName, otherRepoId, `${repoName}-b`]);
  });

  after(async () => {
    if (!q) return;
    await q.withTx(async () => {
      await q.query("SELECT set_config('own_model.purge', 'on', true)");
      await q.query('DELETE FROM own_model_ledger WHERE repo_name = $1 OR work_item_id = ANY($2::text[])', [repoName, created.items]);
    });
    await q.query('DELETE FROM llm_call_provenance WHERE repo_id = ANY($1::uuid[])', [[repoId, otherRepoId]]);
    await q.query('DELETE FROM audit_runs WHERE repo_id = ANY($1::uuid[])', [[repoId, otherRepoId]]);
    await q.query('DELETE FROM audit_repos WHERE id = ANY($1::uuid[])', [[repoId, otherRepoId]]);
    await q.query('DELETE FROM own_model_purge_barrier WHERE scope_value = ANY($1::text[])', [[...created.items, repoName, repoId]]);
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

  // ── Cluster B: the audit linkage writer ────────────────────────────────────────────────────────────────────────────
  const mkRun = async (over = {}) => {
    const id = crypto.randomUUID();
    await q.query(`INSERT INTO audit_runs (id, repo_id, plan_file, mode, branch, audited_sha, created_at) VALUES ($1, $2, 'x.md', $3, $4, $5, $6)`,
      [id, over.repoId ?? repoId, over.mode ?? 'code', over.branch ?? 'claude/x', over.sha ?? null, over.createdAt ?? new Date().toISOString()]);
    return id;
  };
  const mkProv = async (runId, over = {}) => {
    const id = crypto.randomUUID();
    await q.query('INSERT INTO llm_call_provenance (call_id, audit_run_id, repo_id, producer, schema_version) VALUES ($1, $2, $3, $4, 1)', [id, runId, over.repoId ?? repoId, 'audit']);
    return id;
  };
  const runWi = async (id) => (await q.one('SELECT work_item_id FROM audit_runs WHERE id = $1', [id])).work_item_id;
  const provWi = async (id) => (await q.one('SELECT work_item_id FROM llm_call_provenance WHERE call_id = $1', [id])).work_item_id;
  const bindPr = async (p) => { await store.recordLedgerEvents(persisted(p)); return (await items(p.number))[0]; };

  test('readLinkableRuns: only this repo\'s unlinked CODE runs inside the window', async () => {
    const mine = await mkRun();
    await mkRun({ mode: 'plan' });
    await mkRun({ repoId: otherRepoId });
    await mkRun({ createdAt: '2020-01-01T00:00:00Z' });
    const linked = await mkRun(); await q.query('UPDATE audit_runs SET work_item_id = $1 WHERE id = $2', [wi.mintWorkItemId(), linked]);
    const got = (await link.readLinkableRuns({ repoName, sinceMs: Date.now() - 86_400_000 })).map((r) => r.id);
    assert.ok(got.includes(mine));
    assert.ok(!got.includes(linked));
    assert.equal(got.length, 1 + (await q.many(`SELECT 1 FROM audit_runs WHERE repo_id = $1 AND mode = 'code' AND work_item_id IS NULL AND created_at > now() - interval '1 day' AND id <> $2`, [repoId, mine])).length);
  });

  test('linkAuditRuns writes the id the LEDGER retains, NULL-only: an explicit id is never rewritten', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    const bound = await bindPr(p);
    const run = await mkRun();
    const explicit = await mkRun(); const mine = wi.mintWorkItemId(); await q.query('UPDATE audit_runs SET work_item_id = $1 WHERE id = $2', [mine, explicit]);
    const res = await link.linkAuditRuns([{ runId: run, prNumber: p.number }, { runId: explicit, prNumber: p.number }], { repoName });
    assert.deepEqual([res.status, res.linked, res.already], ['ok', 1, 1]);
    assert.equal(await runWi(run), bound);
    assert.equal(await runWi(explicit), mine, 'an explicit id is final');
    const again = await link.linkAuditRuns([{ runId: run, prNumber: p.number }], { repoName });
    assert.deepEqual([again.linked, again.already], [0, 1], 'a repeat changes nothing');
  });

  test('a PR with no binding links nothing: its runs are deferred', async () => {
    const run = await mkRun();
    const res = await link.linkAuditRuns([{ runId: run, prNumber: 999_999 }], { repoName });
    assert.deepEqual([res.linked, res.deferred], [0, 1]);
    assert.equal(await runWi(run), null);
  });

  test('repo isolation: a run of repo B linked under repo A updates nothing, and the provenance repair never touches repo B', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    await bindPr(p);
    const foreign = await mkRun({ repoId: otherRepoId });
    const fp = await mkProv(foreign, { repoId: otherRepoId });
    const res = await link.linkAuditRuns([{ runId: foreign, prNumber: p.number }], { repoName });
    assert.equal(res.foreign, 1);
    assert.equal(await runWi(foreign), null);
    assert.equal(await provWi(fp), null);
  });

  test('provenance repair: a row inserted AFTER its run was linked gets the id on the next call', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    const bound = await bindPr(p);
    const run = await mkRun();
    const early = await mkProv(run);
    await link.linkAuditRuns([{ runId: run, prNumber: p.number }], { repoName });
    assert.equal(await provWi(early), bound);
    const late = await mkProv(run);
    assert.equal(await provWi(late), null);
    const res = await link.linkAuditRuns([], { repoName });
    assert.ok(res.provenance_repaired >= 1);
    assert.equal(await provWi(late), bound);
  });

  test('transaction failure: an error mid-linkAuditRuns leaves no run half-linked', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    await bindPr(p);
    const good = await mkRun();
    await assert.rejects(link.linkAuditRuns([{ runId: good, prNumber: p.number }, { runId: 'not-a-uuid', prNumber: p.number }], { repoName }));
    assert.equal(await runWi(good), null, 'rolled back');
  });

  test('concurrent binding: linkAuditRuns racing two producers of one PR links to the id the ledger retained', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    const footer = wi.mintWorkItemId(); created.items.push(footer);
    const run = await mkRun();
    await Promise.all([store.recordLedgerEvents(persisted(p)), store.recordLedgerEvents(persisted(p, { body: `Work-Item: ${footer}` })), link.linkAuditRuns([{ runId: run, prNumber: p.number }], { repoName })]);
    const retained = await items(p.number);
    assert.equal(retained.length, 1);
    const w = await runWi(run);
    assert.ok(w === null || w === retained[0], 'never an id the ledger does not hold');
    await link.linkAuditRuns([{ runId: run, prNumber: p.number }], { repoName });
    assert.equal(await runWi(run), retained[0]);
  });

  test('purge race (security): a purge committed before the write refuses the link and the repair; an earlier link survives (D-2)', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    const bound = await bindPr(p);
    const linkedRun = await mkRun();
    await link.linkAuditRuns([{ runId: linkedRun, prNumber: p.number }], { repoName });
    assert.equal(await runWi(linkedRun), bound);
    await store.purgeLedger({ workItem: bound });
    const fresh = await mkRun();
    const res = await link.linkAuditRuns([{ runId: fresh, prNumber: p.number }], { repoName });
    assert.equal(res.linked, 0);
    assert.equal(await runWi(fresh), null, 'no NEW link to a purged item');
    assert.equal(await runWi(linkedRun), bound, 'existing links survive a purge today (decision D-2)');
    const late = await mkProv(linkedRun);
    await link.linkAuditRuns([], { repoName });
    assert.equal(await provWi(late), null, 'the repair leaves a post-purge provenance row NULL');
    // negative control: the same repair on a run whose item is NOT purged does fill the row
    const p2 = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    const b2 = await bindPr(p2);
    const r2 = await mkRun(); await link.linkAuditRuns([{ runId: r2, prNumber: p2.number }], { repoName });
    const pv2 = await mkProv(r2); await link.linkAuditRuns([], { repoName });
    assert.equal(await provWi(pv2), b2);
  });

  test('purge committed while a link is IN FLIGHT: the link waits on the purge lock, then finds no binding and links nothing', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    const bound = await bindPr(p);
    const run = await mkRun();
    let purgeStarted; const started = new Promise((r) => { purgeStarted = r; });
    const purge = q.withTx(async () => {
      await q.query('SELECT * FROM own_model_purge($1, $2)', [bound, null]);   // takes the exclusive purge lock, holds it until commit
      purgeStarted();
      await new Promise((r) => setTimeout(r, 600));
    });
    await started;
    const inFlight = link.linkAuditRuns([{ runId: run, prNumber: p.number }], { repoName });   // blocks on the shared purge lock
    await purge;
    const res = await inFlight;
    assert.equal(res.linked, 0);
    assert.equal(await runWi(run), null, 'a purge that commits first wins');
  });

  test('provenance repair applies the SAME suffix equivalence as linking: a run whose id shares a purged id\'s derived suffix is not repaired', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    const derivedA = wi.derivePrWorkItemId(repoName, p.number, Date.parse('2026-11-01T00:00:00Z'));
    const derivedB = wi.derivePrWorkItemId(repoName, p.number, Date.parse('2026-11-02T00:00:00Z'));   // same PR, other createdAt: same suffix
    created.items.push(derivedA, derivedB);
    await store.purgeLedger({ workItem: derivedA });
    const run = await mkRun(); await q.query('UPDATE audit_runs SET work_item_id = $1 WHERE id = $2', [derivedB, run]);
    const pv = await mkProv(run);
    await link.linkAuditRuns([], { repoName });
    assert.equal(await provWi(pv), null);
    // negative control: an unrelated item is repaired
    const other = wi.mintWorkItemId(); created.items.push(other);
    const run2 = await mkRun(); await q.query('UPDATE audit_runs SET work_item_id = $1 WHERE id = $2', [other, run2]);
    const pv2 = await mkProv(run2);
    await link.linkAuditRuns([], { repoName });
    assert.equal(await provWi(pv2), other);
  });

  test('an unwritable link is `unverified`, never counted as already linked', async () => {
    const p = pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA });
    await bindPr(p);
    const res = await link.linkAuditRuns([{ runId: crypto.randomUUID(), prNumber: p.number }], { repoName });   // a run id that does not exist
    assert.deepEqual([res.linked, res.already, res.unverified, res.status], [0, 0, 1, 'partial:unverified-writes']);
  });

  test('a repo barrier refuses every link of that repo', async () => {
    const barRepo = `${repoName}-barred`;
    const rid = crypto.randomUUID();
    await q.query('INSERT INTO audit_repos (id, name) VALUES ($1, $2)', [rid, barRepo]);
    try {
      const evs = sweep.planPrEvents(pr({ state: 'MERGED', mergedAt: T1, mergeCommit: SHA }), { repoName: barRepo }).events.map((e) => prepare.prepareLedgerEvent(e, { repo: { id: null, name: barRepo }, flag: true, purgeGeneration: 0 }).event);
      created.items.push(...evs.map((e) => e.work_item_id));
      await store.recordLedgerEvents(evs);
      const n = Number(evs[0].payload.brief_ref.slice(3));
      await store.purgeLedger({ repo: barRepo });
      await store.recordLedgerEvents(evs);   // refused, but even a binding written before the barrier cannot link
      const run = await mkRun({ repoId: rid });
      const res = await link.linkAuditRuns([{ runId: run, prNumber: n }], { repoName: barRepo });
      assert.equal(res.linked, 0);
      assert.equal(await runWi(run), null);
    } finally {
      await q.query('DELETE FROM audit_runs WHERE repo_id = $1', [rid]);
      await q.query('DELETE FROM own_model_purge_barrier WHERE scope_value = $1', [barRepo]);
      await q.query('DELETE FROM audit_repos WHERE id = $1', [rid]);
    }
  });

  test('an unresolvable repo is unavailable and writes nothing', async () => {
    const res = await link.linkAuditRuns([{ runId: crypto.randomUUID(), prNumber: 1 }], { repoName: `${repoName}-nope` });
    assert.equal(res.status, 'unavailable');
  });

  test('an older sha-candidate PR with an explicit footer and no binding is bound to the FOOTER id, and the run links to it', async () => {
    const footer = wi.mintWorkItemId(); created.items.push(footer);
    const n = nextPr += 1;
    const shaF = 'f'.repeat(40);
    const run = await mkRun({ branch: 'HEAD', sha: shaF });
    const gql = (qy) => {
      if (qy.includes('object(oid:')) return { repository: { s0: { associatedPullRequests: { totalCount: 1, nodes: [{ number: n }] } } } };
      if (qy.includes('pullRequest(number:')) return { repository: { p0: { number: n, state: 'MERGED', createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', mergedAt: '2026-10-02T00:00:00.000Z', closedAt: '2026-10-02T00:00:00.000Z', headRefName: 'claude/f', body: `Work-Item: ${footer}`, mergeCommit: { oid: SHA }, timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } } };
      return { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [] } } };
    };
    const submit = async (e, o) => {
      const r = prepare.prepareLedgerEvent(e, { repo: { id: null, name: repoName }, flag: true, purgeGeneration: o.purgeGeneration });
      return (await store.recordLedgerEvents([r.event])).receipts[0];
    };
    const out = await sweep.sweepPrs({ repoName, deps: { graphql: gql, submit, existingEvents: store.listPrEvents, readLinkableRuns: link.readLinkableRuns, linkAuditRuns: link.linkAuditRuns } });
    assert.equal(out.linkage.linked, 1);
    assert.deepEqual(await items(n), [footer], 'the ledger binding is the footer id');
    assert.equal(await runWi(run), footer, 'and the audit run carries the same id');
  });

  test('end to end: sweepPrs links an older sha-candidate PR to the id its events bound, and a re-sweep changes nothing', async () => {
    const oldPr = { number: nextPr += 1, state: 'MERGED', createdAt: '2026-10-01T00:00:00.000Z', mergedAt: '2026-10-02T00:00:00.000Z', mergeCommit: SHA, body: '', headRefName: 'claude/old', transitions: [], timeline: null };
    const shaX = 'e'.repeat(40);
    const detached = await mkRun({ branch: 'HEAD', sha: shaX });
    const gql = (qy) => {
      if (qy.includes('object(oid:')) return { repository: { s0: { associatedPullRequests: { totalCount: 1, nodes: [{ number: oldPr.number }] } } } };
      if (qy.includes('pullRequest(number:')) return { repository: { p0: { number: oldPr.number, state: 'MERGED', createdAt: oldPr.createdAt, updatedAt: oldPr.createdAt, mergedAt: oldPr.mergedAt, closedAt: oldPr.mergedAt, headRefName: oldPr.headRefName, body: '', mergeCommit: { oid: SHA }, timelineItems: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } } };
      return { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [] } } };
    };
    const submit = (e, o) => submitVia(e, o);
    async function submitVia(e, o) {
      const r = prepare.prepareLedgerEvent(e, { repo: { id: null, name: repoName }, flag: true, purgeGeneration: o.purgeGeneration });
      created.items.push(r.event.work_item_id);
      return (await store.recordLedgerEvents([r.event])).receipts[0];
    }
    const deps = { graphql: gql, submit, existingEvents: store.listPrEvents, readLinkableRuns: link.readLinkableRuns, linkAuditRuns: link.linkAuditRuns };
    const first = await sweep.sweepPrs({ repoName, deps });
    assert.equal(first.linkage.linked, 1);
    assert.equal(await runWi(detached), wi.derivePrWorkItemId(repoName, oldPr.number, Date.parse(oldPr.createdAt)));
    const again = await sweep.sweepPrs({ repoName, deps });
    assert.deepEqual([again.results, again.skipped_existing, again.linkage.linked], [{}, 0, 0]);
  });

  test('completeness reads on the real schema: derived flags, merges by source, and the audit-linkage inputs', async () => {
    const cq = await import('../scripts/lib/store/capture-completeness-queries.mjs');
    const rc = await import('../scripts/lib/capture/completeness.mjs');
    const now = new Date();
    const merged = pr({ state: 'MERGED', createdAt: new Date(now - 5 * 86_400_000).toISOString(), mergedAt: new Date(now - 4 * 86_400_000).toISOString(), mergeCommit: SHA });
    await store.recordLedgerEvents(persisted(merged));
    const tasks = (await cq.readChipTasks({ days: 30, repo: repoName })).filter((t) => t.derived);
    assert.ok(tasks.length >= 1 && tasks.every((t) => t.derived === true));
    const verdict = rc.reconcileChipLaunch(tasks, Date.now()).find((g) => g.repo === repoName);
    assert.equal(verdict.status, 'proxy:pr-derived');
    const merges = (await cq.readFleetMerges({ days: 30, repo: repoName })).find((m) => m.repo === repoName);
    assert.equal(merges.derived, merges.merges);
    // audit linkage inputs: an old-enough linked run and an unlinked one, both created before the last sweep
    const old = new Date(now - 4 * 86_400_000).toISOString();
    const a = await mkRun({ createdAt: old, branch: 'claude/l' }); await mkRun({ createdAt: old, branch: 'claude/u' });
    await q.query('UPDATE audit_runs SET work_item_id = $1 WHERE id = $2', [wi.mintWorkItemId(), a]);
    await mkRun({ createdAt: now.toISOString(), branch: 'claude/young' });            // inside the 2-day grace: not judged
    await mkRun({ createdAt: old, branch: 'main' });                                    // default branch: no PR names it
    const input = await cq.readAuditLinkage({ days: 30, repo: repoName });
    const g = rc.reconcileAuditLinkage(input).find((x) => x.repo === repoName);
    assert.deepEqual([g.eligible, g.linked, g.status], [2, 1, 'partial:unlinked']);
    assert.deepEqual(g.top_unlinked_branches, [{ branch: 'claude/u', count: 1 }]);
    const none = await cq.readAuditLinkage({ days: 30, repo: `${repoName}-never-swept` });
    assert.deepEqual(none, { sweeps: [], runs: [] });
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
