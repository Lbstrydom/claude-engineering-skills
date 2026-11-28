/**
 * @fileoverview Same-host CI holds back every repo's fresh heavy grants (plan docs/plans/fleet-lease-ci-cross-repo-holdback.md):
 * D1 CI is declared (`ci: true` on a `lease run`), D2 a waiting CI runner that could go refuses every fresh non-CI grant
 * (`ci-waiting`) and CI runs are ordered among themselves only, D3 a CI grant starts no turn, D3a serving a grant keeps the
 * repo's other waiting runs, D5 a dead or silent CI waiter stops holding back, D6 nothing live is preempted, D7 capacity.
 * The consumer report it answers (2026-11-28, consumer-reported): a self-hosted runner on a developer machine timed out three CI
 * steps in a day with zero test failures, because other repos' local sessions were granted the slot ahead of it.
 * Hermetic: pure decisions over a fake clock and pid probe; `runUnderLease` over a temp lease directory, fake sleep and signals.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as L from '../scripts/lib/fleet/lease.mjs';
import * as R from '../scripts/lib/fleet/lease-run.mjs';
import { LIMITS, withRunner } from '../scripts/lib/fleet/lease-model.mjs';

const { LeaseSchema, decideAcquire, decideAnnounce, decideRelease, emptyLease } = L;

const SCOPE = 'win32:box';
/** Pids in `alive` are running; every other pid is dead. */
const probeOf = (...alive) => ({ scope: SCOPE, isPidAlive: (p) => alive.includes(p) });
const Y = { repoKey: 'aaaaaaaaaaaa', holder: 'main' };       // a developer's local repo
const Z = { repoKey: 'bbbbbbbbbbbb', holder: 'main' };       // another local repo, holding the slot at first
const X = { repoKey: 'cccccccccccc', holder: 'gha' };        // the self-hosted runner's checkout
const X2 = { repoKey: 'dddddddddddd', holder: 'gha' };       // a second repo's CI on the same runner host
const X3 = { repoKey: 'eeeeeeeeeeee', holder: 'gha' };
const LABEL = { a: 'o/y', b: 'o/z', c: 'o/x', d: 'o/x2', e: 'o/x3' };
const repoOf = (id) => LABEL[id.repoKey[0]];
const T = (hm) => new Date(`2026-11-28T${hm}:00.000Z`);
const q = (id, extra = {}) => ({ identity: id, repo: repoOf(id), forMin: 30, ...extra });
const run = (id, pid, extra = {}) => q(id, { exclusive: true, pid, ...extra });
const ok = (d) => { assert.equal(d.ok, true, JSON.stringify({ code: d.code, reason: d.reason })); return d.lease; };
const waiterOf = (lease, id) => (lease.waiters ?? []).find((w) => w.repoKey === id.repoKey);
const valid = (lease) => { const r = LeaseSchema.safeParse(lease); assert.equal(r.success, true, JSON.stringify(r.error?.issues)); return lease; };
const ZTOKEN = 'bbbbbbbbbbbbbbbb';
/** Z holds the slot from 08:00 for 60 minutes (pid 900). */
const heldByZ = () => ok(decideAcquire(emptyLease(), q(Z, { forMin: 60, pid: 900, newToken: ZTOKEN }), T('08:00'), probeOf(900)));
const refusedQueued = (d, code) => { assert.equal(d.ok, false); assert.equal(d.code, code, d.reason); assert.equal(d.queued, true); return d.lease; };
/** Strip `ci` from every runner: the same lease, but nobody declared CI (the positive control). */
const withoutCi = (lease) => ({ ...lease, waiters: lease.waiters.map((w) => ({ ...w, runners: (w.runners ?? []).map(({ ci, ...r }) => r) })) });

describe('D2: a waiting CI job holds back every repo', () => {
  // Y's run waited first (07:59... 08:00:30), X's CI second; then Z releases at 08:10.
  const scene = () => {
    let l = heldByZ();
    l = refusedQueued(decideAcquire(l, run(Y, 501), T('08:01'), probeOf(900, 501)), 'held');
    l = refusedQueued(decideAcquire(l, run(X, 800, { ci: true }), T('08:02'), probeOf(900, 501, 800)), 'held');
    return ok(decideRelease(l, q(Z, { token: ZTOKEN, endTurn: true }), T('08:10'), probeOf(501, 800)));
  };

  it('a CI runner from repo X makes repo Y\'s fresh grant refuse `ci-waiting`; without the CI declaration Y (the head) is granted', () => {
    const l = scene();
    assert.equal(waiterOf(l, X).runners[0].ci, true, 'the CI runner is recorded as CI');
    const y = decideAcquire(l, run(Y, 501), T('08:10'), probeOf(501, 800));
    assert.equal(y.ok, false);
    assert.equal(y.code, 'ci-waiting');
    assert.match(y.reason, /a CI job of o\/x \(gha, waiting since 08:02Z\) goes first: a waiting same-host CI job holds back every fresh heavy run/);
    assert.equal(y.queued, true, 'the held-back run keeps waiting like any refused run');
    // Positive control: the very same lease with nobody declaring CI grants Y, who waited longest.
    const control = decideAcquire(withoutCi(l), run(Y, 501), T('08:10'), probeOf(501, 800));
    assert.equal(control.ok, true, JSON.stringify(control));
    assert.equal(control.basis, 'head');
  });

  it('holds back a one-shot acquire and a third repo too, and a `--wait 0` refusal does not queue (#550)', () => {
    const l = scene();
    assert.equal(decideAcquire(l, q(Z, { pid: 900 }), T('08:10'), probeOf(501, 800)).code, 'ci-waiting');
    const zero = decideAcquire(l, run(Z, 901, { queue: false }), T('08:10'), probeOf(501, 800, 901));
    assert.equal(zero.code, 'ci-waiting');
    assert.equal(zero.queued, false);
    assert.deepEqual(zero.lease.waiters, l.waiters, 'a zero-wait refusal creates no waiter');
  });

  it('the CI job is granted ahead of the older waiting repo, basis `ci`, starting no turn, and its own entry ends served', () => {
    const l = scene();
    const x = decideAcquire(l, run(X, 800, { ci: true }), T('08:10'), probeOf(501, 800));
    assert.equal(x.ok, true, JSON.stringify(x));
    assert.equal(x.basis, 'ci');
    assert.equal(x.lease.heavy.holder, 'gha');
    assert.equal(x.lease.turn?.repoKey === X.repoKey, false, 'a CI grant starts no turn for the CI checkout');
    assert.equal(waiterOf(x.lease, X), undefined, 'no other run waited in X\'s entry: it ended served');
    assert.ok(waiterOf(x.lease, Y), 'Y keeps its place');
    const acquired = [...x.lease.journal].reverse().find((e) => e.kind === 'acquired');
    assert.equal(acquired.basis, 'ci');
    valid(x.lease);
  });

  it('a non-CI request sharing a recorded CI runner\'s (holder, pid) still yields to it (audit R1 H3/H5)', () => {
    let l = heldByZ();
    l = refusedQueued(decideAcquire(l, run(X, 800, { ci: true }), T('08:02'), probeOf(900, 800)), 'held');
    l = ok(decideRelease(l, q(Z, { token: ZTOKEN, endTurn: true }), T('08:10'), probeOf(800)));
    const twin = decideAcquire(l, run(X, 800), T('08:10'), probeOf(800));
    assert.equal(twin.code, 'ci-waiting', 'another invocation of the same process is not the CI job');
    assert.equal(decideAcquire(l, run(X, 800, { ci: true }), T('08:10'), probeOf(800)).basis, 'ci', 'control: the CI request itself is granted');
  });

  it('`ci: true` in the request is the only declaration: a runner without it is not CI', () => {
    let l = heldByZ();
    l = refusedQueued(decideAcquire(l, run(X, 800), T('08:02'), probeOf(900, 800)), 'held');
    assert.equal('ci' in waiterOf(l, X).runners[0], false);
    l = ok(decideRelease(l, q(Z, { token: ZTOKEN, endTurn: true }), T('08:10'), probeOf(800)));
    assert.notEqual(decideAcquire(l, run(Y, 501), T('08:10'), probeOf(501, 800)).code, 'ci-waiting');
  });
});

describe('D2: CI runs are ordered among themselves', () => {
  it('the earlier CI job goes first; a fresh unrecorded CI request orders behind every recorded one', () => {
    let l = heldByZ();
    l = refusedQueued(decideAcquire(l, run(X, 800, { ci: true }), T('08:01'), probeOf(900, 800)), 'held');
    l = refusedQueued(decideAcquire(l, run(X2, 801, { ci: true }), T('08:02'), probeOf(900, 800, 801)), 'held');
    l = ok(decideRelease(l, q(Z, { token: ZTOKEN, endTurn: true }), T('08:10'), probeOf(800, 801)));
    const later = decideAcquire(l, run(X2, 801, { ci: true }), T('08:10'), probeOf(800, 801));
    assert.equal(later.code, 'ci-waiting');
    assert.match(later.reason, /a CI job of o\/x \(gha, waiting since 08:01Z\) goes first$/);
    const fresh = decideAcquire(l, run(X3, 802, { ci: true }), T('08:10'), probeOf(800, 801, 802));
    assert.equal(fresh.code, 'ci-waiting', 'never refused before, so it joins the back of the CI queue');
    const first = decideAcquire(l, run(X, 800, { ci: true }), T('08:10'), probeOf(800, 801));
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.basis, 'ci');
  });

  it('ties are deterministic (repoKey, then holder), and two CI jobs of ONE checkout keep each other\'s place (D3a)', () => {
    let l = heldByZ();
    l = refusedQueued(decideAcquire(l, run(X2, 801, { ci: true }), T('08:01'), probeOf(900, 801)), 'held');
    l = refusedQueued(decideAcquire(l, run(X, 800, { ci: true }), T('08:01'), probeOf(900, 800, 801)), 'held');
    const XB = { ...X, holder: 'gha-b' };
    l = refusedQueued(decideAcquire(l, run(XB, 803, { ci: true }), T('08:03'), probeOf(900, 800, 801, 803)), 'held');
    l = ok(decideRelease(l, q(Z, { token: ZTOKEN, endTurn: true }), T('08:10'), probeOf(800, 801, 803)));
    assert.equal(decideAcquire(l, run(X2, 801, { ci: true }), T('08:10'), probeOf(800, 801, 803)).code, 'ci-waiting', 'same since: cccc before dddd');
    const x = decideAcquire(l, run(X, 800, { ci: true }), T('08:10'), probeOf(800, 801, 803));
    assert.equal(x.ok, true, JSON.stringify(x));
    const entry = waiterOf(x.lease, X);
    assert.ok(entry, 'the entry stays: another CI job of this checkout still waits');
    assert.deepEqual(entry.runners.map((r) => r.holder), ['gha-b']);
    assert.equal(entry.since, waiterOf(l, X).since, 'the repo keeps its place in the queue');
    valid(x.lease);
  });
});

describe('D3a: serving a grant keeps the repo\'s other waiting runs (every basis)', () => {
  it('a short non-CI run that fits before a window keeps its CI sibling\'s runner and since; with no sibling the entry ends served', () => {
    let l = heldByZ();
    const YCI = { ...Y, holder: 'gha' };
    l = refusedQueued(decideAcquire(l, run(YCI, 800, { ci: true, forMin: 30 }), T('08:01'), probeOf(900, 800)), 'held');
    l = refusedQueued(decideAcquire(l, run(Y, 501, { forMin: 5 }), T('08:02'), probeOf(900, 800, 501)), 'held');
    l = ok(decideAnnounce(l, q(Z, { kind: 'quiet', from: T('08:20').toISOString(), until: T('09:00').toISOString(), newId: 'abcd' }), T('08:03'), probeOf(900, 800, 501)));
    l = ok(decideRelease(l, q(Z, { token: ZTOKEN, endTurn: true }), T('08:10'), probeOf(800, 501)));
    const before = waiterOf(l, Y);
    const short = decideAcquire(l, run(Y, 501, { forMin: 5 }), T('08:10'), probeOf(800, 501));
    assert.equal(short.ok, true, 'the CI sibling cannot fit before the window, so it holds nothing back');
    const after = waiterOf(short.lease, Y);
    assert.ok(after, 'the entry stays');
    assert.deepEqual(after.runners.map((r) => [r.holder, r.ci]), [['gha', true]]);
    assert.equal(after.since, before.since);
    assert.equal(after.episode, before.episode);
    valid(short.lease);
  });
});

describe('D3a boundary: `pidless` alone never keeps an entry (audit R1 H4, overruled on deliberation)', () => {
  it('granting the last recorded runner ends the entry even when it is marked pidless: no phantom head is left behind', () => {
    let l = heldByZ();
    l = refusedQueued(decideAcquire(l, q(X, { pid: 77 }), T('08:01'), probeOf(900)), 'held'); // a one-shot acquire: pidless
    l = refusedQueued(decideAcquire(l, run(X, 800, { ci: true }), T('08:02'), probeOf(900, 800)), 'held');
    assert.equal(waiterOf(l, X).pidless, true);
    l = ok(decideRelease(l, q(Z, { token: ZTOKEN, endTurn: true }), T('08:10'), probeOf(800)));
    const x = decideAcquire(l, run(X, 800, { ci: true }), T('08:10'), probeOf(800));
    assert.equal(x.ok, true, JSON.stringify(x));
    assert.equal(waiterOf(x.lease, X), undefined, 'ended served: the pid-less participant re-queues on its next refusal');
  });
});

describe('D5: a dead or silent CI waiter stops holding back', () => {
  const ciWaits = (scope = SCOPE) => {
    let l = heldByZ();
    l = refusedQueued(decideAcquire(l, run(X, 800, { ci: true }), T('08:01'), { scope, isPidAlive: () => true }), 'held');
    return ok(decideRelease(l, q(Z, { token: ZTOKEN, endTurn: true }), T('08:05'), probeOf(800)));
  };

  it('a CI runner whose pid is dead in this scope is reaped at the next decision and Y is granted', () => {
    const l = ciWaits();
    assert.equal(decideAcquire(l, run(Y, 501), T('08:05'), probeOf(501, 800)).code, 'ci-waiting', 'control: alive, it holds back');
    const y = decideAcquire(l, run(Y, 501), T('08:05'), probeOf(501));
    assert.equal(y.ok, true, JSON.stringify(y));
  });

  it('a CI runner in another pid scope (cannot be probed) holds back only until it has not polled for runnerStaleMs', () => {
    const l = ciWaits('linux:wsl');
    const stale = new Date(T('08:01').getTime() + LIMITS.runnerStaleMs + 60_000);
    assert.equal(decideAcquire(l, run(Y, 501), T('08:10'), probeOf(501)).code, 'ci-waiting', 'before the bound it still holds back');
    const y = decideAcquire(l, run(Y, 501), stale, probeOf(501));
    assert.equal(y.ok, true, JSON.stringify(y));
  });

  it('a CI runner that cannot take the slot (another repo\'s window) holds nothing back', () => {
    let l = ciWaits();
    l = ok(decideAnnounce(l, q(Z, { kind: 'quiet', from: T('08:05').toISOString(), until: T('09:00').toISOString(), newId: 'abcd', overTurn: true }), T('08:05'), probeOf(800)));
    assert.equal(decideAcquire(l, run(X, 800, { ci: true }), T('08:06'), probeOf(800)).code, 'window', 'control: the window blocks CI');
    assert.notEqual(decideAcquire(l, run(Z, 901), T('08:06'), probeOf(800, 901)).code, 'ci-waiting', 'the window owner is not held back by a CI job that cannot go');
  });
});

describe('D6: a live holder is never preempted', () => {
  it('CI waits for the holder; the holder\'s renewal is granted with CI waiting; CI goes once the holder releases', () => {
    let l = heldByZ();
    l = refusedQueued(decideAcquire(l, run(X, 800, { ci: true }), T('08:01'), probeOf(900, 800)), 'held');
    assert.equal(decideAcquire(l, run(X, 800, { ci: true }), T('08:05'), probeOf(900, 800)).code, 'held', 'a live slot is refused to CI too');
    const renew = decideAcquire(l, q(Z, { token: ZTOKEN, pid: 900, forMin: 60 }), T('08:05'), probeOf(900, 800));
    assert.equal(renew.ok, true, JSON.stringify(renew));
    assert.equal(renew.renewed, true);
    l = ok(decideRelease(renew.lease, q(Z, { token: ZTOKEN, endTurn: true }), T('08:30'), probeOf(800)));
    assert.equal(decideAcquire(l, run(X, 800, { ci: true }), T('08:30'), probeOf(800)).basis, 'ci');
  });
});

describe('`--priority high` still orders runs inside ONE repo only', () => {
  it('a waiting high run of Y refuses Y\'s normal run (`priority`), never Z\'s', () => {
    const TRAIN = { ...Y, holder: 'train' };
    const CHIP = { ...Y, holder: 'chip' };
    let l = heldByZ();
    l = refusedQueued(decideAcquire(l, run(TRAIN, 700, { priority: 'high' }), T('08:01'), probeOf(900, 700)), 'held');
    l = ok(decideRelease(l, q(Z, { token: ZTOKEN, endTurn: true }), T('08:10'), probeOf(700)));
    assert.equal(decideAcquire(l, run(CHIP, 502), T('08:10'), probeOf(700, 502)).code, 'priority');
    const z = decideAcquire(l, run(Z, 901), T('08:10'), probeOf(700, 901));
    assert.notEqual(z.code, 'priority');
    assert.notEqual(z.code, 'ci-waiting', 'a high priority is not a CI declaration');
  });
});

describe('D1: validation and persistence', () => {
  it('`ci` is optional: absent and false are valid everywhere, a non-boolean is refused, true only on a runner', () => {
    assert.equal(decideAcquire(emptyLease(), q(Y, { pid: 1 }), T('08:00'), probeOf()).ok, true, 'absent');
    assert.equal(decideAcquire(emptyLease(), q(Y, { pid: 1, ci: false }), T('08:00'), probeOf()).ok, true, 'false');
    assert.equal(decideAcquire(emptyLease(), run(Y, 1, { ci: true }), T('08:00'), probeOf()).ok, true, 'true on a runner');
    assert.equal(decideAcquire(emptyLease(), q(Y, { pid: 1, ci: true }), T('08:00'), probeOf()).code, 'bad-request', 'true on a one-shot acquire');
    assert.equal(decideAcquire(emptyLease(), run(Y, 1, { ci: 'yes' }), T('08:00'), probeOf()).code, 'bad-request');
    const held = ok(decideAcquire(emptyLease(), q(Y, { pid: 1, newToken: '1111111111111111' }), T('08:00'), probeOf(1)));
    assert.equal(decideAcquire(held, q(Y, { pid: 1, token: '1111111111111111' }), T('08:05'), probeOf(1)).ok, true, 'a renewal without ci is unchanged');
  });

  it('a refused `ci: false` runner persists no `ci` key, and the lease re-parses', () => {
    const d = decideAcquire(heldByZ(), run(X, 800, { ci: false }), T('08:01'), probeOf(900, 800));
    const r = waiterOf(valid(d.lease), X).runners[0];
    assert.equal('ci' in r, false);
    const withCi = decideAcquire(heldByZ(), run(X, 800, { ci: true }), T('08:01'), probeOf(900, 800));
    assert.equal(waiterOf(valid(withCi.lease), X).runners[0].ci, true);
  });
});

describe('D7: capacity', () => {
  const at = (i) => new Date(T('08:00').getTime() + i * 1000);

  it('an entry full of CI runners does not record the next CI run, and the refusal says so; a recorded one does not', () => {
    let w = { repoKey: X.repoKey, repo: 'o/x', by: 'gha@o/x', since: at(0).toISOString(), forMin: 30, refusals: 0, episode: 'e' };
    for (let i = 0; i < LIMITS.maxRunners; i += 1) w = withRunner(w, run({ ...X, holder: `c${i}` }, 100 + i, { ci: true }), { forMin: 30, now: at(i), scope: SCOPE });
    const nonCi = withRunner(w, run({ ...X, holder: 'n' }, 300), { forMin: 30, now: at(20), scope: SCOPE });
    assert.equal(nonCi.runners.filter((r) => r.ci).length, LIMITS.maxRunners, 'a non-CI run never evicts a CI runner');
    const pids = Array.from({ length: LIMITS.maxRunners + 1 }, (_, i) => 100 + i);
    const full = { ...heldByZ(), waiters: [w] };
    const d = decideAcquire(full, run({ ...X, holder: 'c10' }, 110, { ci: true }), T('08:01'), probeOf(900, ...pids));
    assert.equal(d.ok, false);
    assert.equal(d.ciUnrecorded, true);
    const first = decideAcquire(heldByZ(), run(X, 800, { ci: true }), T('08:01'), probeOf(900, 800));
    assert.equal(first.ciUnrecorded, undefined, 'control: a recorded CI run carries no flag');
  });

  it('a normal-priority CI run evicts a HIGH-priority non-CI runner from a full entry (audit R1 H1); a non-CI run cannot', () => {
    let w = { repoKey: X.repoKey, repo: 'o/x', by: 'gha@o/x', since: at(0).toISOString(), forMin: 30, refusals: 0, episode: 'e' };
    for (let i = 0; i < LIMITS.maxRunners; i += 1) w = withRunner(w, run({ ...X, holder: `t${i}` }, 100 + i, { priority: 'high' }), { forMin: 30, now: at(i), scope: SCOPE });
    const withCi = withRunner(w, run(X, 800, { ci: true }), { forMin: 30, now: at(20), scope: SCOPE });
    assert.equal(withCi.runners.some((r) => r.ci && r.pid === 800), true, 'the CI run is recorded');
    assert.equal(withCi.runners.some((r) => r.holder === 't0'), false, 'the stalest high run made room');
    const normal = withRunner(w, run({ ...X, holder: 'n' }, 300), { forMin: 30, now: at(20), scope: SCOPE });
    assert.equal(normal.runners.some((r) => r.pid === 300), false, 'control: a normal non-CI run still cannot evict a high one');
  });

  it('a saturated lease (20 repos x 10 CI runners) still decides, naming the oldest CI job', () => {
    const waiters = [];
    for (let i = 0; i < LIMITS.maxWaiters; i += 1) {
      const repoKey = i.toString(16).padStart(12, 'f');
      const runners = Array.from({ length: LIMITS.maxRunners }, (_, j) => ({ holder: `r${j}`, pid: 1000 + i * 10 + j, scope: SCOPE, priority: 'normal', forMin: 30, since: new Date(T('08:00').getTime() + (i * 10 + j) * 1000).toISOString(), at: T('08:09').toISOString(), ci: true }));
      waiters.push({ repoKey, repo: `o/r${i}`, by: 'x', since: T('08:00').toISOString(), forMin: 30, refusals: 1, episode: `e${i}`, runners });
    }
    const lease = valid({ ...emptyLease(), waiters });
    const d = decideAcquire(lease, run(Y, 501), T('08:10'), { scope: SCOPE, isPidAlive: () => true });
    assert.equal(d.code, 'ci-waiting');
    assert.match(d.reason, /a CI job of o\/r0 \(r0, waiting since 08:00Z\)/);
  });
});

describe('runUnderLease: the CI declaration at the shared run boundary', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-lease-ci-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const signals = { install: () => () => {} };
  const opts = (extra) => {
    const w = { t: T('08:00') };
    return { dir, identity: X, repo: 'o/x', kind: 'test', forMin: 30, pid: 4242, now: () => w.t, sleep: async (ms) => { w.t = new Date(w.t.getTime() + ms); }, probe: probeOf(4242, 900), signals, ...extra };
  };

  it('`ci: true` needs a whole-number wait of at least 1 minute; nothing is read or queued otherwise', async () => {
    for (const waitMin of [0, undefined, 1.5]) {
      let ran = false;
      const res = await R.runUnderLease(opts({ ci: true, ...(waitMin === undefined ? {} : { waitMin }) }), async () => { ran = true; });
      assert.equal(res.outcome, 'bad-request', `waitMin ${waitMin}`);
      assert.match(res.reason, /--ci needs --wait/);
      assert.equal(ran, false);
      assert.equal(fs.existsSync(path.join(dir, 'lease.json')), false, 'nothing was written');
    }
    const noQueue = await R.runUnderLease(opts({ ci: true, waitMin: 1, queueOnRefusal: false }), async () => {});
    assert.equal(noQueue.outcome, 'bad-request', 'a CI run that would not queue holds nothing back (audit R1 H2)');
    assert.match(noQueue.reason, /must queue on refusal/);
    let ran = false;
    let nested;
    const res = await R.runUnderLease(opts({ ci: true, waitMin: 1 }), async ({ token }) => {
      ran = true;
      // A nested call in the SAME process, under the live token (audit R3 H1): it runs inside the lease, not refused by the guard.
      nested = await R.runUnderLease(opts({ inheritedToken: token }), async () => {});
    });
    assert.equal(res.outcome, 'ran', 'control: a one-minute wait proceeds');
    assert.equal(ran, true);
    assert.equal(nested.outcome, 'ran');
    assert.equal(nested.nested, true);
  });

  it('two concurrent runs of one process sharing (repo, holder, pid) are refused when one is CI (audit R2 H1); its own holder is not', async () => {
    // Z holds the slot, so the CI run waits; its sleep stays pending until released.
    fs.writeFileSync(path.join(dir, 'lease.json'), JSON.stringify(heldByZ()));
    let stop;
    const stopSignals = { install: (h) => { stop = h; return () => {}; } };
    const ciRun = R.runUnderLease(opts({ ci: true, waitMin: 5, signals: stopSignals, sleep: () => new Promise(() => {}) }), async () => {});
    await new Promise((r) => setImmediate(r));
    const twin = await R.runUnderLease(opts({}), async () => {});
    assert.equal(twin.outcome, 'bad-request');
    assert.match(twin.reason, /shares this identity/);
    const twinCi = await R.runUnderLease(opts({ ci: true, waitMin: 1 }), async () => {});
    assert.equal(twinCi.outcome, 'bad-request');
    const otherHolder = await R.runUnderLease(opts({ identity: { ...X, holder: 'gha-2' } }), async () => {});
    assert.notEqual(otherHolder.outcome, 'bad-request', 'control: its own holder is a different runner');
    const stale = await R.runUnderLease(opts({ inheritedToken: '0123456789abcdef' }), async () => {});
    assert.equal(stale.outcome, 'bad-request', 'a token that is not honoured acquires, so it is reserved like any run (audit R4 H1)');
    const linkRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-lease-ci-link-'));
    try {
      const link = path.join(linkRoot, 'alias');
      fs.symlinkSync(dir, link, 'junction');
      const aliased = await R.runUnderLease(opts({ dir: link }), async () => {});
      assert.equal(aliased.outcome, 'bad-request', 'a link to the same store is the same store (audit R4 H2)');
      // A store that does not exist yet, under a linked parent, canonicalises the same way (audit R5 M1).
      const linkParent = path.join(linkRoot, 'parent');
      fs.symlinkSync(path.dirname(dir), linkParent, 'junction');
      const notYet = path.join(dir, 'not-yet', 'deeper');
      assert.equal(R.canonicalDir(path.join(linkParent, path.basename(dir), 'not-yet', 'deeper')), R.canonicalDir(notYet));
      assert.equal(R.canonicalDir(notYet), path.join(fs.realpathSync.native(dir), 'not-yet', 'deeper'));
    } finally { fs.rmSync(linkRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
    const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-lease-ci-2-'));
    try {
      const elsewhere = await R.runUnderLease(opts({ dir: otherDir }), async () => {});
      assert.equal(elsewhere.outcome, 'ran', 'another lease store shares no queue (audit R3 H2)');
    } finally { fs.rmSync(otherDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
    stop('SIGTERM');
    assert.equal((await ciRun).code, 'stopped');
    const after = await R.runUnderLease(opts({}), async () => {});
    assert.notEqual(after.outcome, 'bad-request', 'the guard is released when the CI run ends');
  });

  it('a held-back local run reports not-granted `ci-waiting`, never ran; a CI run full of siblings says once that it is unrecorded', async () => {
    // A CI runner of another repo waits (recorded, polled now); the slot is free.
    let w = { repoKey: X2.repoKey, repo: 'o/x2', by: 'gha@o/x2', since: T('07:59').toISOString(), forMin: 30, refusals: 1, episode: 'e' };
    w = withRunner(w, run(X2, 900, { ci: true }), { forMin: 30, now: T('08:00'), scope: SCOPE });
    fs.writeFileSync(path.join(dir, 'lease.json'), JSON.stringify({ ...emptyLease(), waiters: [w] }));
    let ran = false;
    const local = await R.runUnderLease(opts({ identity: Y, repo: 'o/y' }), async () => { ran = true; });
    assert.equal(local.ran, false);
    assert.equal(local.outcome, 'not-granted');
    assert.equal(local.code, 'ci-waiting');
    assert.equal(ran, false);

    // Fill the CI repo's entry with CI runners (all alive), then a further CI run of that repo waits: told ONCE, across polls.
    let full = w;
    for (let i = 1; i < LIMITS.maxRunners; i += 1) full = withRunner(full, run({ ...X2, holder: `g${i}` }, 900 + i, { ci: true }), { forMin: 30, now: T('08:00'), scope: SCOPE });
    fs.writeFileSync(path.join(dir, 'lease.json'), JSON.stringify({ ...emptyLease(), heavy: null, waiters: [full] }));
    const lines = [];
    const alive = Array.from({ length: LIMITS.maxRunners + 2 }, (_, i) => 900 + i);
    const res = await R.runUnderLease(opts({ identity: { ...X2, holder: 'late' }, repo: 'o/x2', pid: 4242, ci: true, waitMin: 2, probe: { scope: SCOPE, isPidAlive: (p) => p === 4242 || alive.includes(p) }, log: (m) => lines.push(m) }), async () => {});
    assert.equal(res.ran, false);
    assert.equal(res.code, 'ci-waiting', 'the recorded CI runners are older and go first');
    assert.equal(lines.filter((m) => /not recorded as a waiting CI job/.test(m)).length, 1, lines.join('\n'));
  });
});
