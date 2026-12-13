/**
 * @fileoverview The second heavy slot, admitted only on measured headroom (plan docs/plans/fleet-lease-two-slots-and-idle-reclaim.md D3).
 * The first slot keeps its rules; every doubt means ONE run, never two.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LeaseSchema, decideAcquire, decideLaunched, decideRelease, emptyLease } from '../scripts/lib/fleet/lease.mjs';
import { assessRoom, hostGateFromEnv, slot2Limits, withHost } from '../scripts/lib/fleet/lease-host.mjs';
import { HostLoadConfigError } from '../scripts/lib/host-load.mjs';
import { A, B, C, NOW, at, idleBeat, lease, probeAt, record, req, room } from './helpers/fleet-slots-world.mjs';

const held = (extra) => lease({ heavy: record(A), ...extra });
const ask = (l, id = B, hostRoom = room(NOW)) => decideAcquire(l, req(id), NOW, probeAt(hostRoom));

describe('second slot admission', () => {
  it('grants another repo a second slot when room is measured after the first run started', () => {
    const d = ask(held());
    assert.equal(d.ok, true, d.reason);
    assert.equal(d.slot, 'heavy2');
    assert.equal(d.basis, 'second-slot');
    assert.equal(d.lease.heavy.holder, A.holder);
    assert.equal(d.lease.heavy2.holder, B.holder);
    assert.equal(LeaseSchema.safeParse(d.lease).success, true);
  });

  it('is off without heavySlots 2: exactly today\'s refusal', () => {
    const d = ask({ ...emptyLease(), heavy: record(A) });
    assert.equal(d.ok, false);
    assert.equal(d.code, 'held');
    assert.ok(!/second slot/.test(d.reason), d.reason);
  });

  it('never gives one repo both slots', () => {
    const d = ask(held(), { repoKey: A.repoKey, holder: 'chip-a2' });
    assert.equal(d.ok, false);
    assert.equal(d.code, 'held');
  });

  it('never makes a third: two records refuse a third repo', () => {
    const l = held({ heavy2: record(B, { pid: 43, token: '2222222222222222' }) });
    assert.equal(ask(l, C).ok, false);
  });

  it('refuses without headroom, and when headroom was never measured', () => {
    assert.match(ask(held(), B, room(NOW, 'no-room')).reason, /CPU 80% busy/);
    const unmeasured = decideAcquire(held(), req(B), NOW, probeAt());
    assert.equal(unmeasured.ok, false);
    assert.match(unmeasured.reason, /not measured/);
  });

  it('a reading that predates the first run\'s load does not count (host-stale)', () => {
    const l = lease({ heavy: record(A, { ago: 1 }) });
    const d = decideAcquire(l, req(B), NOW, probeAt(room(NOW)));
    assert.equal(d.code, 'host-stale', d.reason);
  });

  it('a reading older than the reading age limit does not count either', () => {
    const d = ask(held(), B, room(at(-1)));
    assert.equal(d.code, 'host-stale', d.reason);
  });

  it('a first run that has not reported its start admits nobody beside it', () => {
    const d = ask(lease({ heavy: record(A, { launched: false }) }));
    assert.equal(d.code, 'holder-unmeasured', d.reason);
  });

  it('the launch time is written by decideLaunched, fenced by the token', () => {
    const l = lease({ heavy: record(A, { launched: false }) });
    const d = decideLaunched(l, { identity: A, token: '1111111111111111' }, at(1));
    assert.equal(d.lease.heavy.launchedAt, at(1).toISOString());
    assert.equal(decideLaunched(l, { identity: A, token: '2222222222222222' }, at(1)).ok, false);
  });

  it('a saturated host still holds back the second slot', () => {
    const d = decideAcquire(held(), req(B), NOW, { ...probeAt(room(NOW)), hostBusy: { verdict: 'busy', reasons: ['CPU 95%'] } });
    assert.equal(d.code, 'host-busy');
  });

  it('the first slot frees and the second holder moves into it; release by either works', () => {
    const two = held({ heavy2: record(B, { pid: 43, token: '2222222222222222' }) });
    const r = decideRelease(two, { identity: A, repo: 'o/a', token: '1111111111111111' }, NOW, probeAt());
    assert.equal(r.ok, true);
    assert.equal(r.lease.heavy.holder, B.holder);
    assert.equal(r.lease.heavy2, null);
    const r2 = decideRelease(two, { identity: B, repo: 'o/b', token: '2222222222222222' }, NOW, probeAt());
    assert.equal(r2.lease.heavy.holder, A.holder);
    assert.equal(r2.lease.heavy2, null);
  });

  it('the second holder renews without answering to the first repo\'s turn', () => {
    const two = lease({
      heavy: record(A), heavy2: record(B, { pid: 43, token: '2222222222222222' }),
      turn: { repoKey: A.repoKey, repo: 'o/a', startedAt: at(-10).toISOString(), endsAt: at(50).toISOString() },
      waiters: [{ repoKey: C.repoKey, repo: 'o/c', by: 'chip-c@o/c', since: at(-5).toISOString(), forMin: 30, refusals: 1 }],
    });
    const d = decideAcquire(two, req(B, { token: '2222222222222222' }), NOW, probeAt());
    assert.equal(d.ok, true, d.reason);
    assert.equal(d.renewed, true);
    assert.equal(d.lease.turn.repoKey, A.repoKey, 'a second-slot grant starts no turn');
  });
});

describe('headroom assessment', () => {
  const load = (busyPct, freeMb) => ({ cpu: { measured: true, busyPct }, memory: { measured: true, freeMb } });
  const lim = slot2Limits({});

  it('needs CPU under the limit AND enough free commit, both measured', () => {
    assert.equal(assessRoom(load(59, 20_000), lim).verdict, 'room');
    assert.equal(assessRoom(load(60, 20_000), lim).verdict, 'no-room');
    assert.equal(assessRoom(load(10, 14_335), lim).verdict, 'no-room');
    assert.equal(assessRoom({ cpu: { measured: true, busyPct: 10 }, memory: { measured: false } }, lim).verdict, 'unmeasured');
    assert.equal(assessRoom(null, lim).verdict, 'unmeasured');
  });

  it('takes whole-number env overrides and throws on a typo', () => {
    assert.equal(slot2Limits({ FLEET_HOST_SLOT2_CPU_MAX_PCT: '40' }).cpuMaxPct, 40);
    assert.throws(() => slot2Limits({ FLEET_HOST_SLOT2_CPU_MAX_PCT: '40%' }), HostLoadConfigError);
  });

  it('the gate carries the room verdict, and withHost stamps when it was measured', async () => {
    const gate = hostGateFromEnv({}, { measure: async () => ({ v: 1, at: NOW.toISOString(), source: 'pin', host: 'h', cpu: { measured: true, busyPct: 10, cores: 8 }, memory: { measured: true, kind: 'commit', freeMb: 40_000 } }) });
    const a = await gate();
    assert.equal(a.room.verdict, 'room');
    assert.deepEqual(withHost({}, a, NOW).hostRoom.measuredAt, NOW);
    assert.equal(withHost({ x: 1 }, null, NOW).hostRoom, undefined);
  });
});

describe('an idle holder is not reclaimed for the same repo', () => {
  it('its own repo waits', () => {
    const l = lease({ heavy: record(A, { beat: idleBeat(20) }) });
    assert.equal(decideAcquire(l, req({ repoKey: A.repoKey, holder: 'x' }), NOW, probeAt()).ok, false);
  });
});

describe('a grant that adds a run needs the same proof, whichever record it takes', () => {
  const expiredPrimary = () => lease({
    heavy: record(A, { pid: 99, expiresAt: at(-1).toISOString() }), // dead pid: takeover allowed
    heavy2: record(B, { pid: 43, token: '2222222222222222' }),
  });
  const askC = (hostRoom) => decideAcquire(expiredPrimary(), req(C), NOW, probeAt(hostRoom));

  it('refuses to fill a taken-over primary while the second run goes on, without headroom', () => {
    assert.equal(askC().ok, false);
    assert.equal(askC(room(NOW, 'no-room')).ok, false);
  });

  it('grants it when headroom was measured', () => {
    const d = askC(room(NOW));
    assert.equal(d.ok, true, d.reason);
    assert.equal(d.slot, 'heavy');
  });

  it('a forced release takes the expired primary, not the caller\'s own live second slot', () => {
    const d = decideRelease(expiredPrimary(), { identity: B, repo: 'o/b', force: true, reason: 'gone' }, NOW, probeAt());
    assert.equal(d.ok, true, d.reason);
    assert.equal(d.released.holder, A.holder);
    assert.equal(d.lease.heavy.holder, B.holder);
  });

  it('a repo yields its turn while another repo holds a slot', () => {
    const l = lease({ heavy: record(B), turn: { repoKey: A.repoKey, repo: 'o/a', startedAt: at(-10).toISOString(), endsAt: at(50).toISOString(), lastReleasedAt: at(-1).toISOString() } });
    const d = decideRelease(l, { identity: A, repo: 'o/a', endTurn: true }, NOW, probeAt());
    assert.equal(d.ok, true, d.reason);
    assert.equal(d.turnYielded, true);
    assert.equal(d.lease.heavy.holder, B.holder);
  });
});

describe('the queue still holds for the second slot', () => {
  const waiting = (id, ago) => ({ repoKey: id.repoKey, repo: `o/${id.holder.slice(-1)}`, by: `${id.holder}@o/x`, since: at(-ago).toISOString(), episode: 'e1', forMin: 30, refusals: 1 });

  it('a newcomer does not get slot 2 ahead of a repo that is already waiting', () => {
    const d = ask(held({ waiters: [waiting(B, 5)] }), C);
    assert.equal(d.ok, false);
    assert.match(d.reason, /goes first/);
  });

  it('the waiting repo itself gets it, and a waiter from the first holder\'s repo blocks nobody', () => {
    assert.equal(ask(held({ waiters: [waiting(B, 5)] }), B).slot, 'heavy2');
    assert.equal(ask(held({ waiters: [waiting(A, 5)] }), C).slot, 'heavy2');
  });
});
