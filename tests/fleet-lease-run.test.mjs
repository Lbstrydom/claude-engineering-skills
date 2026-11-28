/**
 * @fileoverview `lease run` and what it stands on (plan docs/plans/fleet-lease-turns-and-journal.md D7): the exclusive acquire,
 * the atomic release-to-CI-window, and `runUnderLease` - acquire, bounded wait in the queue, attach, run, release on every
 * catchable exit. Hermetic: a real lease directory in a temp folder, a fake clock, fake sleep, fake pid probe and a fake
 * signal registrar - no processes. The incidents it answers: a wrapper that ignored a REFUSED acquire (2026-10-14 12:30Z) and
 * a `timeout` wrapper that SIGTERMed the push it protected (2026-10-15 00:13Z).
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as L from '../scripts/lib/fleet/lease.mjs';
import * as R from '../scripts/lib/fleet/lease-run.mjs';

const { LeaseSchema, decideAcquire, decideRelease, emptyLease, readLease, transactLease } = L;

const SCOPE = 'win32:box';
const probe = { scope: SCOPE, isPidAlive: () => false };
const aliveProbe = { scope: SCOPE, isPidAlive: () => true };
/** A waiting runner's own process is alive (pid 4242, `base`'s pid): only every OTHER pid reads dead. */
const runProbe = { scope: SCOPE, isPidAlive: (pid) => pid === 4242 };
const A = { repoKey: 'aaaaaaaaaaaa', holder: 'sync-pr' };
const B = { repoKey: 'bbbbbbbbbbbb', holder: 'main' };
const repoOf = (id) => (id.repoKey.startsWith('a') ? 'o/a' : 'o/b');
const T = (hm) => new Date(`2026-10-15T${hm}:00.000Z`);
const q = (id, extra = {}) => ({ identity: id, repo: repoOf(id), ...extra });
const ok = (d) => { assert.equal(d.ok, true, JSON.stringify({ code: d.code, reason: d.reason })); return d.lease; };
const acq = (lease, id, extra, when) => decideAcquire(lease, q(id, { newToken: '1111111111111111', pid: 1, ...extra }), T(when), probe);

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-lease-run-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

const fileLease = () => readLease(dir).lease;
const seed = (lease) => fs.writeFileSync(path.join(dir, 'lease.json'), JSON.stringify(lease, null, 2));

/** A mutable fake clock; `sleep` advances it and runs an optional hook (another repo acting between polls). */
function world(startHm = '08:00') {
  const w = { t: T(startHm), sleeps: 0, hook: null };
  w.now = () => w.t;
  w.sleep = async (ms) => { w.sleeps += 1; w.t = new Date(w.t.getTime() + ms); if (w.hook) w.hook(w.sleeps); };
  return w;
}
/** A fake signal registrar: `fire(sig)` calls the installed handler; `installed` says whether one is live. */
function fakeSignals() {
  const s = { handler: null, installs: 0, removes: 0 };
  s.install = (h) => { s.handler = h; s.installs += 1; return () => { s.handler = null; s.removes += 1; }; };
  s.fire = (sig) => s.handler?.(sig);
  return s;
}
const base = (w, id, extra = {}) => ({ dir, identity: id, repo: repoOf(id), kind: 'gate', forMin: 30, pid: 4242, now: w.now, sleep: w.sleep, probe: runProbe, signals: fakeSignals(), log: () => {}, ...extra });
const journalKinds = (l) => (l.journal ?? []).map((e) => e.kind);

describe('exclusive acquire (D7, audit R1 H3)', () => {
  it('refuses a second run under the SAME identity while the first holds a live slot, where a plain acquire renews it', () => {
    const l0 = ok(acq(emptyLease(), A, { forMin: 30 }, '08:00'));
    const second = decideAcquire(l0, q(A, { exclusive: true, forMin: 30 }), T('08:05'), probe);
    assert.equal(second.ok, false);
    assert.equal(second.code, 'held');
    assert.match(second.reason, /already holds the slot/);
    assert.equal(second.queued, undefined, 'the same repo does not queue behind itself');
    const plain = decideAcquire(l0, q(A, { forMin: 30 }), T('08:05'), probe);
    assert.equal(plain.ok, false, 'a direct token-less acquire of a LIVE own slot is refused too since D12 (it would rotate the token of another session)');
    assert.equal(plain.code, 'held');
    const renewed = decideAcquire(l0, q(A, { forMin: 30, token: l0.heavy.token }), T('08:05'), probe);
    assert.equal(renewed.ok, true, 'with its token it renews');
    assert.equal(renewed.renewed, true);
  });
  it('after the first run\'s lease expired: refused while its pid is alive or unverifiable, granted (a takeover) when the pid is dead', () => {
    const l0 = ok(acq(emptyLease(), A, { forMin: 10 }, '08:00')); // expires 08:10, pid 1
    const alive = decideAcquire(l0, q(A, { exclusive: true }), T('08:30'), aliveProbe);
    assert.equal(alive.code, 'expired-pid-alive');
    const noPid = ok(decideAcquire(emptyLease(), { ...q(A, { forMin: 10 }), newToken: '2222222222222222' }, T('08:00'), probe));
    assert.equal(decideAcquire(noPid, q(A, { exclusive: true }), T('08:30'), probe).code, 'unverifiable');
    const dead = decideAcquire(l0, q(A, { exclusive: true, forMin: 20 }), T('08:30'), probe);
    assert.equal(dead.ok, true, JSON.stringify(dead));
    assert.equal(dead.event.kind, 'taken-over');
    assert.equal(dead.renewed, false);
  });
});

describe('decideReleaseToCiWindow (D7: the slot becomes a CI window in ONE write)', () => {
  const held = () => ok(acq(emptyLease(), A, { forMin: 60 }, '08:00'));
  const handoff = (lease, extra, when = '08:30') => L.decideReleaseToCiWindow(lease, q(A, { token: lease.heavy?.token, ciWindowMin: 20, ...extra }), T(when), probe);
  it('frees the slot and records a ci window for the consumer, with the release and the announce in the journal', () => {
    const l = held();
    const d = handoff(l);
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(d.lease.heavy, null);
    assert.equal(d.window.kind, 'ci');
    assert.equal(d.window.repoKey, A.repoKey);
    assert.equal(d.window.from, T('08:30').toISOString());
    assert.equal(d.window.until, T('08:50').toISOString());
    assert.deepEqual(journalKinds(d.lease).filter((k) => k === 'released' || k === 'announced'), ['released', 'announced']);
    assert.equal(LeaseSchema.safeParse(d.lease).success, true);
  });
  it('windowRepo (D13): the lease holder and the window owner can differ - the window belongs to the TARGET, and it blocks the holder own repo but not the target', () => {
    const l = held(); // A (the source repo) holds the slot
    const d = handoff(l, { windowRepo: { repoKey: B.repoKey, repo: 'o/b' } });
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(d.window.repoKey, B.repoKey, 'the window belongs to the target');
    assert.equal(d.window.repo, 'o/b');
    assert.equal(d.lease.heavy, null);
    // another job of the SOURCE repo (a different holder) must not stack load on the CI of the target ...
    const sibling = decideAcquire(d.lease, q({ repoKey: A.repoKey, holder: 'worker' }, { forMin: 10 }), T('08:35'), probe);
    assert.equal(sibling.code, 'window');
    // ... while the target's own work is not blocked by its own window (unchanged from before PR 5)
    assert.equal(decideAcquire(d.lease, q(B, { forMin: 10 }), T('08:35'), probe).ok, true);
    assert.equal(L.LeaseSchema.safeParse(d.lease).success, true);
  });
  it('windowRepo is validated; without it the window belongs to the releasing repo (unchanged)', () => {
    const l = held();
    assert.equal(handoff(l, { windowRepo: { repoKey: 'nothex', repo: 'o/b' } }).code, 'bad-request');
    assert.equal(handoff(l, { windowRepo: { repoKey: B.repoKey, repo: '' } }).code, 'bad-request');
    assert.equal(handoff(held()).window.repoKey, A.repoKey);
  });
  it('refuses a stale token and a non-holder, changing nothing', () => {
    const l = held();
    assert.equal(handoff(l, { token: 'ffffffffffffffff' }).code, 'stale-token');
    const other = L.decideReleaseToCiWindow(l, q(B, { token: l.heavy.token, ciWindowMin: 20 }), T('08:30'), probe);
    assert.equal(other.ok, false);
    assert.equal(other.code, 'not-holder');
  });
  it('--end-turn yields the turn in the same transaction', () => {
    const l = held();
    assert.ok(l.turn);
    const d = handoff(l, { endTurn: true });
    assert.equal(d.lease.turn, undefined);
    assert.ok(d.lease.journal.some((e) => e.kind === 'turn-ended' && e.reason === 'yield'));
  });
  it('records the window as reality when the consumer\'s turn ended while another repo waits: overTurn names who, and no turn starts', () => {
    let l = ok(L.decideTurnConfig(emptyLease(), { minutes: 15 }));
    l = ok(acq(l, A, { forMin: 60 }, '08:00')); // turn 08:00-08:15
    l = ok(L.decideWait(l, q(B, { forMin: 20 }), T('08:05'), probe));
    const d = handoff(l, {}, '08:40');
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(d.overTurn.repo, 'o/b');
    assert.equal(d.lease.journal.filter((e) => e.kind === 'turn-started').length, 1, 'only the acquire started a turn');
  });
  it('the handoff window obeys the announced-window contract: an over-long note is a bad request', () => {
    const l = held();
    assert.equal(handoff(l, { note: 'x'.repeat(L.LIMITS.noteMax + 1) }).code, 'bad-request');
    assert.equal(handoff(l, { note: 'ok' }).ok, true);
  });
  it('a full window table never blocks the release: the slot is freed and the missing window is reported', () => {
    let l = held();
    for (let i = 0; i < L.LIMITS.maxWindowsPerRepo; i += 1) l = ok(L.decideAnnounce(l, q(A, { kind: 'quiet', from: `+${100 + i * 30}m`, until: `+${120 + i * 30}m`, newId: `a${String(i).padStart(3, '0')}` }), T('08:10'), probe));
    const d = handoff(l);
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(d.lease.heavy, null);
    assert.equal(d.window, null);
    assert.match(d.windowRefused, /already has/);
  });
});

describe('runUnderLease', () => {
  it('granted: the job runs holding the slot with the runner\'s pid, and the slot is released afterwards', async () => {
    const w = world();
    let seen;
    const res = await R.runUnderLease(base(w, A), async ({ token }) => {
      const h = fileLease().heavy;
      seen = { holder: h.holder, pid: h.pid, token: h.token === token };
      return { fine: true };
    });
    assert.equal(res.ran, true);
    assert.equal(res.outcome, 'ran');
    assert.deepEqual(res.result, { fine: true });
    assert.deepEqual(seen, { holder: 'sync-pr', pid: 4242, token: true });
    assert.equal(fileLease().heavy, null);
    assert.deepEqual(journalKinds(fileLease()).filter((k) => k === 'acquired' || k === 'released'), ['acquired', 'released']);
  });

  it('REFUSED with no wait: the job is never called, the result says it did not run, and the repo is NOT queued', async () => {
    const w = world();
    seed(ok(acq(emptyLease(), B, { forMin: 60 }, '08:00')));
    let called = false;
    const res = await R.runUnderLease(base(w, A), async () => { called = true; });
    assert.equal(called, false, 'the incident of 2026-10-14 12:30Z: a refused acquire must never run the command');
    assert.equal(res.ran, false);
    assert.equal(res.outcome, 'not-granted');
    assert.equal(res.code, 'held');
    assert.equal(res.queued, false);
    assert.deepEqual(fileLease().waiters ?? [], [], 'a zero-wait refusal leaves no waiter (it used to hold the repo\'s place for 12 h)');
    assert.equal(fileLease().heavy.holder, 'main', 'the other repo\'s slot is untouched');
  });
  it('REFUSED with no wait but queueOnRefusal (sync:pr): the repo is queued, as before - the positive control', async () => {
    const w = world();
    seed(ok(acq(emptyLease(), B, { forMin: 60 }, '08:00')));
    const res = await R.runUnderLease(base(w, A, { queueOnRefusal: true }), async () => { throw new Error('never'); });
    assert.equal(res.queued, true);
    assert.equal(fileLease().waiters[0].repo, 'o/a');
  });

  it('waits in the queue: refused, refused, then granted when the holder releases between polls; the wait is served', async () => {
    const w = world();
    seed(ok(acq(emptyLease(), B, { forMin: 60 }, '08:00')));
    w.hook = (n) => { if (n === 3) transactLease(dir, (r) => ({ value: 1, write: ok(decideRelease(r.lease, q(B, { endTurn: true }), w.t, runProbe)) })); };
    let ran = false;
    const res = await R.runUnderLease(base(w, A, { waitMin: 10, pollMs: 30_000, jitter: 0 }), async () => { ran = true; });
    assert.equal(ran, true);
    assert.equal(res.outcome, 'ran');
    assert.equal(w.sleeps, 3);
    assert.ok(fileLease().journal.some((e) => e.kind === 'wait-ended' && e.reason === 'served'));
  });

  it('gives up at the wait deadline without running, and says how long it waited', async () => {
    const w = world();
    seed(ok(acq(emptyLease(), B, { forMin: 180 }, '08:00')));
    let called = false;
    const res = await R.runUnderLease(base(w, A, { waitMin: 2, pollMs: 30_000, jitter: 0 }), async () => { called = true; });
    assert.equal(called, false);
    assert.equal(res.outcome, 'not-granted');
    assert.ok(w.sleeps >= 3 && w.sleeps <= 5, `polled ${w.sleeps} times in a 2 minute wait`);
    assert.ok(w.t.getTime() - T('08:00').getTime() <= 2 * 60_000 + 30_000, 'it did not wait past the deadline');
    assert.equal(fileLease().waiters.length, 1, 'one queue entry however many polls');
  });

  it('a lease that cannot be read: the job never runs and the result carries the reason', async () => {
    const w = world();
    fs.writeFileSync(path.join(dir, 'lease.json'), '{ not json');
    let called = false;
    const res = await R.runUnderLease(base(w, A), async () => { called = true; });
    assert.equal(called, false);
    assert.equal(res.ran, false);
    assert.equal(res.outcome, 'lease-error');
    assert.match(res.reason, /unreadable|malformed/);
  });

  it('the job throws: the lease is still released, then the error propagates', async () => {
    const w = world();
    await assert.rejects(R.runUnderLease(base(w, A), async () => { throw new Error('boom'); }), /boom/);
    assert.equal(fileLease().heavy, null);
    assert.ok(journalKinds(fileLease()).includes('released'));
  });

  it('a job that rejects with a FALSY value still rejects (null, 0 and "" are rejections), and the slot is released first', async () => {
    for (const value of [null, 0, '', undefined, false]) {
      const w = world();
      let outcome = 'resolved';
      let caught = 'unset';
      try { await R.runUnderLease(base(w, A), async () => { throw value; }); } catch (e) { outcome = 'rejected'; caught = e; }
      assert.equal(outcome, 'rejected', `throw ${String(value)}`);
      assert.equal(caught, value, 'the original rejection value is preserved');
      assert.equal(fileLease().heavy, null);
      fs.rmSync(path.join(dir, 'lease.json'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });

  it('the stop-signal handlers stay installed THROUGH the release, so a signal during it cannot skip it (audit R1 M3)', async () => {
    const w = world();
    const sig = fakeSignals();
    let calls = 0; let handlerDuringRelease = null;
    const watching = (d, fn) => { calls += 1; if (calls === 2) handlerDuringRelease = sig.handler !== null; return transactLease(d, fn); };
    await R.runUnderLease(base(w, A, { signals: sig, transact: watching }), async () => {});
    assert.equal(handlerDuringRelease, true);
    assert.equal(sig.handler, null, 'and removed afterwards');
  });

  it('a full window table never blocks the release: the slot is freed, no window is made, and the log says how to record the CI by hand', async () => {
    const w = world();
    let l = ok(acq(emptyLease(), B, { forMin: 5 }, '07:00'));
    l = ok(L.decideRelease(l, q(B, { endTurn: true }), T('07:01'), probe));
    for (let i = 0; i < L.LIMITS.maxWindowsPerRepo; i += 1) l = ok(L.decideAnnounce(l, q(A, { kind: 'quiet', from: `+${200 + i * 30}m`, until: `+${220 + i * 30}m`, newId: `c${String(i).padStart(3, '0')}` }), T('07:02'), probe));
    seed(l);
    const logs = [];
    const res = await R.runUnderLease(base(w, A, { releaseToCiWindow: 20, log: (m) => logs.push(m) }), async () => ({ remoteReached: 'yes' }));
    assert.equal(res.released.ok, true);
    assert.equal(res.released.mode, 'plain', 'no window was recorded, and the result says so');
    assert.equal(fileLease().heavy, null);
    assert.ok(logs.some((m) => /no CI window was recorded/.test(m) && /lease announce --kind ci/.test(m)), logs.join('|'));
  });

  it('attach replaces the recorded pid with the job\'s, so a child that outlives a killed runner still reads as alive', async () => {
    const w = world();
    let pidDuring;
    await R.runUnderLease(base(w, A), async ({ attach }) => { assert.equal(await attach(31337), true); pidDuring = fileLease().heavy.pid; });
    assert.equal(pidDuring, 31337);
  });

  it('exclusive: while one run holds the slot a second run of the SAME holder is refused and never runs', async () => {
    const w = world();
    let second;
    await R.runUnderLease(base(w, A), async () => {
      let called = false;
      second = await R.runUnderLease(base(w, A, { pid: 5555 }), async () => { called = true; });
      assert.equal(called, false);
    });
    assert.equal(second.outcome, 'not-granted');
    assert.equal(second.code, 'held');
    assert.equal(fileLease().heavy, null, 'the first run released its own slot; the second never touched it');
  });

  it('a caught signal fires the job\'s AbortSignal, the lease is released after the job stops, and the result names the signal', async () => {
    const w = world();
    const sig = fakeSignals();
    let aborted = false;
    const res = await R.runUnderLease(base(w, A, { signals: sig }), async ({ signal }) => {
      assert.equal(sig.installs, 1);
      sig.fire('SIGTERM');
      aborted = signal.aborted;
      return { stopped: true };
    });
    assert.equal(aborted, true);
    assert.equal(res.signalled, 'SIGTERM');
    assert.equal(res.ran, true);
    assert.equal(fileLease().heavy, null);
    assert.equal(sig.removes, 1, 'the handlers are removed again - they never outlive the job');
  });

  it('a second signal during the stop asks to exit at once', async () => {
    const w = world();
    const sig = fakeSignals();
    let forced = null;
    await R.runUnderLease(base(w, A, { signals: sig, forceExit: (code) => { forced = code; } }), async () => { sig.fire('SIGINT'); sig.fire('SIGINT'); });
    assert.equal(forced, 130);
  });

  it('endTurn: the release yields the turn', async () => {
    const w = world();
    await R.runUnderLease(base(w, A, { endTurn: true }), async () => {});
    assert.ok(fileLease().journal.some((e) => e.kind === 'turn-ended' && e.reason === 'yield'));
    assert.equal(fileLease().turn, undefined);
  });

  it('endTurn while the same repo has a job waiting (D9): the turn is kept, released.turnKept is returned and the reason is logged', async () => {
    const w = world();
    const logs = [];
    const sibling = { repoKey: A.repoKey, holder: 'chip-2' };
    const res = await R.runUnderLease(base(w, A, { endTurn: true, log: (m) => logs.push(m) }), async () => {
      // while the job runs, another job of the SAME repo asks for the slot and queues the repo
      transactLease(dir, (r) => ({ value: 1, write: decideAcquire(r.lease, q(sibling, { forMin: 20 }), w.t, probe).lease }));
    });
    assert.equal(res.released.ok, true);
    assert.equal(res.released.turnKept.reason, 'same-repo-waiting');
    assert.ok(logs.some((m) => /--end-turn not applied: o\/a has a job waiting since \d\d:\d\dZ/.test(m) && /lease wait --cancel/.test(m)), logs.join('|'));
    assert.equal(fileLease().turn.repoKey, A.repoKey, 'the turn stays with the repo');
    assert.ok(!fileLease().journal.some((e) => e.kind === 'turn-ended' && e.reason === 'yield'));
  });
  it('endTurn with the release going to a CI window also keeps the turn and returns turnKept', async () => {
    const w = world();
    const sibling = { repoKey: A.repoKey, holder: 'chip-2' };
    const res = await R.runUnderLease(base(w, A, { endTurn: true, releaseToCiWindow: 20 }), async () => {
      transactLease(dir, (r) => ({ value: 1, write: decideAcquire(r.lease, q(sibling, { forMin: 20 }), w.t, probe).lease }));
      return { remoteReached: 'yes' };
    });
    assert.equal(res.released.mode, 'ci-window');
    assert.equal(res.released.turnKept.reason, 'same-repo-waiting');
    assert.equal(fileLease().turn.repoKey, A.repoKey);
  });

  it('windowRepo is passed through: the CI window the run records belongs to the target while the lease was the source (D13)', async () => {
    const w = world();
    const res = await R.runUnderLease(base(w, A, { releaseToCiWindow: 20, windowRepo: { repoKey: B.repoKey, repo: 'o/b' } }), async () => ({ remoteReached: 'yes' }));
    assert.equal(res.released.mode, 'ci-window');
    assert.equal(fileLease().windows[0].repoKey, B.repoKey);
    assert.equal(fileLease().journal.find((e) => e.kind === 'acquired').repoKey, A.repoKey);
  });

  describe('releaseToCiWindow (R1 H2: what reached the remote decides)', () => {
    const run = async (remoteReached, extra = {}) => {
      const w = world();
      const res = await R.runUnderLease(base(w, A, { releaseToCiWindow: 20, ...extra }), async () => ({ remoteReached }));
      return { res, l: fileLease() };
    };
    it('yes, unknown, and a missing answer hand the slot to a CI window in ONE write', async () => {
      for (const answer of ['yes', 'unknown', undefined]) {
        const { res, l } = await run(answer);
        assert.equal(res.released.mode, 'ci-window', String(answer));
        assert.equal(l.heavy, null);
        assert.equal(l.windows.length, 1);
        assert.equal(l.windows[0].kind, 'ci');
        fs.rmSync(path.join(dir, 'lease.json'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      }
    });
    it('no: a plain release, no window', async () => {
      const { res, l } = await run('no');
      assert.equal(res.released.mode, 'plain');
      assert.equal(l.windows.length, 0);
      assert.equal(l.heavy, null);
    });
    it('a job that throws after the remote may have been reached still gets its window', async () => {
      const w = world();
      await assert.rejects(R.runUnderLease(base(w, A, { releaseToCiWindow: 20 }), async () => { const e = new Error('late'); e.remoteReached = 'yes'; throw e; }), /late/);
      assert.equal(fileLease().windows.length, 1);
    });
  });

  it('a release that fails is reported with the by-hand command and never changes the job\'s result', async () => {
    const w = world();
    const logs = [];
    let calls = 0;
    const flaky = (d, fn) => { calls += 1; return calls >= 2 ? { ok: false, reason: 'lock-contention' } : transactLease(d, fn); };
    const res = await R.runUnderLease(base(w, A, { transact: flaky, log: (m) => logs.push(m) }), async () => ({ answer: 42 }));
    assert.deepEqual(res.result, { answer: 42 });
    assert.equal(res.released.ok, false);
    assert.ok(logs.some((m) => /release/.test(m) && /fleet lease release/.test(m)), logs.join('|'));
    assert.ok(fileLease().heavy, 'the slot stays until its lease expires, as designed');
  });
});

describe('re-entry by a LIVE token (a lease run inside a leased command)', () => {
  const TOK = '1111111111111111';
  const held = () => ok(acq(emptyLease(), A, { forMin: 60 }, '08:00')); // A holds, token TOK
  const countingTransact = () => {
    const calls = { n: 0, writes: 0 };
    const t = (d, fn) => { calls.n += 1; return transactLease(d, (read) => { const r = fn(read); if (r.write) calls.writes += 1; return r; }); };
    return { t, calls };
  };

  it('decideReentry: ok only for the live holder\'s token of the same identity; every other case says why', () => {
    const l = held();
    assert.equal(L.decideReentry(l, q(A, { token: TOK }), T('08:05'), probe).ok, true);
    assert.equal(L.decideReentry(l, q(A, { token: TOK }), T('08:05'), probe).lease, undefined, 'read-only: it never returns a lease to write');
    assert.equal(L.decideReentry(l, q(A, { token: '2222222222222222' }), T('08:05'), probe).code, 'stale-token');
    assert.equal(L.decideReentry(l, q({ ...A, holder: 'other' }, { token: TOK }), T('08:05'), probe).code, 'not-holder');
    assert.equal(L.decideReentry(l, q(B, { token: TOK }), T('08:05'), probe).code, 'not-holder', 'another repo is another identity');
    assert.equal(L.decideReentry(l, q(A, { token: TOK }), T('09:30'), probe).code, 'expired');
    const freed = ok(decideRelease(l, q(A, { token: TOK }), T('08:10'), probe));
    assert.equal(L.decideReentry(freed, q(A, { token: TOK }), T('08:11'), probe).code, 'free', 'a token after its release is no proof of anything');
    assert.equal(L.decideReentry(l, q(A, { token: 'not-a-token' }), T('08:05'), probe).code, 'bad-request');
  });

  it('a nested run with the LIVE token passes through: the job runs, nothing is acquired, queued, released or written', async () => {
    const w = world('08:05');
    seed(held());
    const before = JSON.stringify(fileLease());
    const { t, calls } = countingTransact();
    let ctx = null;
    const res = await R.runUnderLease(base(w, A, { inheritedToken: TOK, transact: t, endTurn: true }), async (c) => { ctx = c; return { code: 0 }; });
    assert.equal(res.ran, true);
    assert.equal(res.nested, true);
    assert.equal(res.released, null, 'the enclosing run owns the release');
    assert.equal(ctx.token, TOK);
    assert.equal(ctx.nested, true);
    assert.equal(await ctx.attach(999), false, 'attach is a no-op: the outer runner\'s recorded child pid stays');
    assert.equal(calls.n, 1, 'one read-only decision, and nothing else');
    assert.equal(calls.writes, 0);
    assert.equal(JSON.stringify(fileLease()), before, 'the lease is byte-identical: no acquire, waiter, release or turn change (--end-turn ignored)');
  });

  it('positive control: the same nested run WITHOUT the token is refused (held) and never runs', async () => {
    const w = world('08:05');
    seed(held());
    let ran = false;
    const res = await R.runUnderLease(base(w, A), async () => { ran = true; });
    assert.equal(ran, false);
    assert.equal(res.code, 'held');
  });

  it('a STALE token (the slot was released and taken again) reads as unleased: the run acquires like anyone else and is refused', async () => {
    const w = world('08:15');
    const l = ok(decideRelease(held(), q(A, { token: TOK }), T('08:10'), probe));
    seed(ok(decideAcquire(l, q(A, { newToken: '3333333333333333', pid: 4242, forMin: 60 }), T('08:12'), runProbe)));
    const logs = [];
    let ran = false;
    const res = await R.runUnderLease(base(w, A, { inheritedToken: TOK, log: (m) => logs.push(m) }), async () => { ran = true; });
    assert.equal(ran, false, 'a stale token is never read as held');
    assert.equal(res.ran, false);
    assert.equal(res.code, 'held', 'it took the acquire path, exclusive as today');
    assert.ok(logs.some((m) => /inherited lease token was not honoured/.test(m) && /not the current one/.test(m)), logs.join('|'));
  });

  it('a stale token on a FREE slot acquires normally, and the run releases its own lease', async () => {
    const w = world('08:15');
    seed(ok(decideRelease(held(), q(A, { token: TOK }), T('08:10'), probe)));
    const res = await R.runUnderLease(base(w, A, { inheritedToken: TOK }), async () => ({ code: 0 }));
    assert.equal(res.ran, true);
    assert.equal(res.nested, undefined);
    assert.equal(res.released.ok, true);
    assert.notEqual(res.token, TOK);
  });

  it('the request is validated BEFORE re-entry: a bad --kind is bad-request with a live token, a stale one and none', async () => {
    for (const inheritedToken of [TOK, '9999999999999999', undefined]) {
      const w = world('08:05');
      seed(held());
      const before = JSON.stringify(fileLease());
      let ran = false;
      const res = await R.runUnderLease(base(w, A, { kind: 'bogus', inheritedToken }), async () => { ran = true; });
      assert.equal(ran, false);
      assert.equal(res.outcome, 'bad-request', String(inheritedToken));
      assert.equal(JSON.stringify(fileLease()), before);
    }
  });

  it('a stop signal during a nested job aborts it and removes the handlers; nothing is released', async () => {
    const w = world('08:05');
    seed(held());
    const signals = fakeSignals();
    const res = await R.runUnderLease(base(w, A, { inheritedToken: TOK, signals }), async ({ signal }) => {
      signals.fire('SIGTERM');
      assert.equal(signal.aborted, true);
      return { code: null, signal: 'SIGTERM' };
    });
    assert.equal(res.signalled, 'SIGTERM');
    assert.equal(signals.removes, 1);
    assert.equal(fileLease().heavy.token, TOK, 'the enclosing lease is untouched');
  });
});

describe('--wait 0 never queues, and never changes the holder\'s --end-turn', () => {
  const SIB = { repoKey: A.repoKey, holder: 'chip-2' };

  it('a zero-wait refusal leaves a PRE-EXISTING same-repo waiter entry byte-identical (no create, no refresh, no withdrawal)', async () => {
    const w = world('08:05');
    let l = ok(acq(emptyLease(), B, { forMin: 60 }, '08:00'));
    // another session of repo A is already waiting, as a runner with its own live pid
    l = decideAcquire(l, q(SIB, { exclusive: true, pid: 4242, forMin: 20 }), T('08:01'), runProbe).lease;
    seed(l);
    const before = JSON.stringify(fileLease().waiters);
    const res = await R.runUnderLease(base(w, A, { pid: 5151 }), async () => { throw new Error('never'); });
    assert.equal(res.ran, false);
    assert.equal(res.code, 'held');
    assert.equal(JSON.stringify(fileLease().waiters), before);
    assert.ok(!fileLease().journal.some((e) => e.kind === 'waiting' && e.at === T('08:05').toISOString()));
  });

  it('decideAcquire queue:false: the same refusal (code and reason) as queue:true, journalled once and compressed when repeated', () => {
    const l = ok(acq(emptyLease(), B, { forMin: 60 }, '08:00'));
    const queued = decideAcquire(l, q(A, { forMin: 20 }), T('08:05'), probe);
    const notQueued = decideAcquire(l, q(A, { forMin: 20, queue: false }), T('08:05'), probe);
    assert.equal(notQueued.code, queued.code);
    assert.equal(notQueued.reason, queued.reason, '"don\'t queue me" is not "jump the queue"');
    assert.equal(queued.queued, true);
    assert.equal(notQueued.queued, false);
    assert.deepEqual(notQueued.lease.waiters ?? [], []);
    const again = decideAcquire(notQueued.lease, q(A, { forMin: 20, queue: false }), T('08:06'), probe);
    const refused = again.lease.journal.filter((e) => e.kind === 'refused');
    assert.equal(refused.length, 1);
    assert.equal(refused[0].n, 2);
  });

  it('--end-turn after a same-repo zero-wait refusal yields the turn exactly as with no refusal; the old queueing path kept it', async () => {
    const endTurnAfter = async (refusal) => {
      const w = world('08:00');
      seed(emptyLease());
      return R.runUnderLease(base(w, A, { endTurn: true }), async () => {
        if (refusal) await R.runUnderLease(base(w, SIB, { signals: fakeSignals(), ...refusal }), async () => { throw new Error('never'); });
        return { code: 0 };
      }).then((res) => ({ res, turn: fileLease().turn }));
    };
    const none = await endTurnAfter(null);
    const zero = await endTurnAfter({});
    const old = await endTurnAfter({ queueOnRefusal: true });
    assert.equal(none.res.released.turnKept, undefined);
    assert.equal(none.turn, undefined, 'no refusal: the turn is yielded');
    assert.equal(zero.res.released.turnKept, undefined, 'a zero-wait refusal does not downgrade --end-turn');
    assert.equal(zero.turn, undefined);
    assert.equal(old.res.released.turnKept.reason, 'same-repo-waiting', 'positive control: the queueing refusal is what downgraded it');
  });
});

describe('bad-request is its own outcome', () => {
  it('nothing is read or written, ran is false, and outcome/code are bad-request - distinct from a refusal', async () => {
    const w = world();
    const { calls, t } = (() => { const c = { n: 0 }; return { calls: c, t: (d, fn) => { c.n += 1; return transactLease(d, fn); } }; })();
    for (const bad of [{ kind: 'bogus' }, { priority: 'urgent' }, { forMin: 999 }, { note: 'x'.repeat(L.LIMITS.noteMax + 1) }]) {
      const res = await R.runUnderLease(base(w, A, { ...bad, transact: t }), async () => { throw new Error('never'); });
      assert.equal(res.ran, false);
      assert.equal(res.outcome, 'bad-request', JSON.stringify(bad));
      assert.equal(res.code, 'bad-request');
      assert.equal(res.queued, undefined);
    }
    assert.equal(calls.n, 0, 'validated before any lease transaction');
  });
});
