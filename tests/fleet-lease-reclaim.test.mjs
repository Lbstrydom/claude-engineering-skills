/**
 * @fileoverview Reclaiming a slot whose holder's process tree is CPU-idle (plan docs/plans/fleet-lease-two-slots-and-idle-reclaim.md D4).
 * Only a measured, sustained idleness of a run that can report it wakes up again; the reclaimed run is never forgotten.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { endTurnWorkGone } from '../scripts/lib/fleet/lease-turns.mjs';
import { LIMITS, decideAcquire, decideHeartbeat, decideRelease, settleQueue } from '../scripts/lib/fleet/lease.mjs';
import { A, B, C, NOW, at, idleBeat, lease, probeAt, record, req, room } from './helpers/fleet-slots-world.mjs';

const idleMin = LIMITS.reclaimIdleMs / 60_000;
const idleHolder = (beat = idleBeat(idleMin)) => lease({ heavy: record(A, { beat }) });
const askB = (l, extra) => decideAcquire(l, req(B), NOW, probeAt(extra));

describe('what may be reclaimed', () => {
  it('a holder idle for the whole window gives its slot to another repo, kept as dormant', () => {
    const d = askB(idleHolder(idleBeat(idleMin + 2)));
    // slot 2 first: room is unmeasured here, so the reclaim is what grants
    assert.equal(d.ok, true, d.reason);
    assert.equal(d.lease.heavy.holder, B.holder);
    assert.equal(d.lease.dormant.length, 1);
    assert.equal(d.lease.dormant[0].holder, A.holder);
    assert.equal(d.reclaimed.idleMin, idleMin + 2);
    assert.ok(d.lease.events.some((e) => e.kind === 'taken-over'));
    assert.ok(d.lease.journal.some((e) => e.mode === 'reclaimed'));
  });

  it('prefers the free second slot over reclaiming', () => {
    const d = askB(idleHolder(), room(NOW));
    assert.equal(d.slot, 'heavy2');
    assert.equal(d.lease.dormant, undefined);
  });

  const no = (name, l) => it(name, () => assert.equal(askB(l).ok, false));
  no('not before the window is over', idleHolder(idleBeat(idleMin - 1)));
  no('not a runner that does not say it can report back (old checkout)', idleHolder(idleBeat(idleMin, { aware: false })));
  no('not when the sample is stale', idleHolder({ ...idleBeat(idleMin), sampledAt: at(-5).toISOString() }));
  no('not when the runner has stopped beating', idleHolder({ ...idleBeat(idleMin), at: at(-5).toISOString() }));
  const noPid = record(A, { beat: idleBeat(idleMin) });
  delete noPid.pid;
  no('not a holder with no recorded pid', lease({ heavy: noPid }));
  no('not with slots switched off', { ...idleHolder(), heavySlots: 1 });
});

describe('the reclaimed run', () => {
  const reclaimed = () => askB(idleHolder()).lease;
  // With the second slot taken by C, a woken run has nowhere to go and stays dormant.
  const full = () => ({ ...reclaimed(), heavy2: record(C, { pid: 43, token: '3333333333333333' }) });
  const beat = (l, cpuMs, now) => decideHeartbeat(l, { identity: A, token: '1111111111111111', cpuMs, procs: '42' }, now, { ceilingAt: at(600) });

  it('is told it is dormant, and stays uncounted while idle', () => {
    const d = beat(reclaimed(), 5000, at(1));
    assert.equal(d.ok, true, d.reason);
    assert.equal(d.dormant, true);
    assert.equal(d.heavy.awakeAt, undefined);
  });

  it('counts again once it moves, so nobody is added beside two runs', () => {
    const woke = beat(full(), 9000, at(1));
    assert.equal(woke.lease.dormant[0].awakeAt, at(1).toISOString());
    const c = decideAcquire(woke.lease, req({ repoKey: 'dddddddddddd', holder: 'chip-d' }), at(1), probeAt(room(at(1))));
    assert.equal(c.ok, false, 'two holders and an awake reclaimed run: nobody else');
  });

  it('takes a free second slot at once: it was already being counted', () => {
    const d = beat(reclaimed(), 9000, at(1));
    assert.equal(d.resumed, true);
    assert.equal(d.lease.heavy2.holder, A.holder);
  });

  it('takes a freed slot back ahead of the queue', () => {
    let l = beat(full(), 9000, at(1)).lease;
    l = decideRelease(l, { identity: B, repo: 'o/b', token: l.heavy.token }, at(2), probeAt()).lease;
    const d = beat(l, 9500, at(3));
    assert.equal(d.resumed, true);
    // C moved up into the primary when B left, so A takes the second slot.
    assert.equal(d.lease.heavy.holder, C.holder);
    assert.equal(d.lease.heavy2.holder, A.holder);
    assert.equal(d.lease.dormant.length, 0);
    assert.equal(d.lease.heavy2.launchedAt, at(1).toISOString());
  });

  it('its release drops the record and is never a failed release', () => {
    const d = decideRelease(reclaimed(), { identity: A, repo: 'o/a', token: '1111111111111111' }, at(1), probeAt());
    assert.equal(d.ok, true, d.reason);
    assert.equal(d.reclaimed, true);
    assert.equal(d.lease.dormant.length, 0);
    assert.equal(d.lease.heavy.holder, B.holder);
  });

  it('a person can remove it with a reason', () => {
    const d = decideRelease(reclaimed(), { identity: C, repo: 'o/c', force: true, reason: 'gone', dormant: 'chip-a@o/a' }, at(1), probeAt());
    assert.equal(d.ok, true, d.reason);
    assert.equal(d.lease.dormant.length, 0);
    assert.equal(d.lease.events.at(-1).kind, 'forced-release');
  });

  it('is dropped automatically only when its pid is proved dead while it is idle', () => {
    const dead = { scope: 'win32:box', isPidAlive: () => false };
    assert.equal(settleQueue(reclaimed(), NOW, dead).dormant.length, 0);
    const woke = beat(full(), 9000, at(1)).lease;
    assert.equal(settleQueue(woke, at(1), dead).dormant.length, 1);
  });
});

describe('a reclaimed run whose sampling fails', () => {
  it('counts again once its last good sample is stale, however fresh its beat', () => {
    const d = decideAcquire(idleHolder(), req(B), NOW, probeAt());
    let l = d.lease;
    for (let m = 1; m <= 5; m += 1) l = decideHeartbeat(l, { identity: A, token: '1111111111111111' }, at(m), { ceilingAt: at(600) }).lease;
    const c = decideAcquire(l, req(C), at(5), probeAt(room(at(5))));
    assert.equal(c.ok, false, c.reason);
  });
});

describe('a reclaimed run is still a run', () => {
  const reclaimed = () => decideAcquire(idleHolder(), req(B), NOW, probeAt()).lease;

  it('its identity cannot start a second exclusive run', () => {
    const d = decideAcquire(reclaimed(), req(A, { exclusive: true }), at(1), probeAt());
    assert.equal(d.ok, false);
    assert.match(d.reason, /reclaimed run/);
  });

  it('a release with a wrong token is refused, not reported done', () => {
    const d = decideRelease(reclaimed(), { identity: A, repo: 'o/a', token: '9999999999999999' }, at(1), probeAt());
    assert.equal(d.code, 'stale-token');
  });

  it('its repo\'s turn and work are not treated as gone', () => {
    const l = { ...reclaimed(), turn: { repoKey: A.repoKey, repo: 'o/a', startedAt: at(-1).toISOString(), endsAt: at(50).toISOString() } };
    assert.equal(endTurnWorkGone(l, A.repoKey, at(1)).turnEnded, false);
  });
});

describe('release finds the right record', () => {
  const reclaimed = () => decideAcquire(idleHolder(), req(B), NOW, probeAt()).lease;

  it('the reclaimed run\'s token releases it although its identity holds a slot again', () => {
    const l = { ...reclaimed(), heavy2: record(A, { pid: 43, token: '5555555555555555' }) };
    const d = decideRelease(l, { identity: A, repo: 'o/a', token: '1111111111111111' }, at(1), probeAt());
    assert.equal(d.reclaimed, true);
    assert.equal(d.lease.heavy2.token, '5555555555555555');
  });

  it('a forced release with two expired records takes the provably dead one', () => {
    const l = lease({
      heavy: record(A, { expiresAt: at(-1).toISOString() }),
      heavy2: record(B, { pid: 99, token: '2222222222222222', expiresAt: at(-1).toISOString() }),
    });
    const d = decideRelease(l, { identity: C, repo: 'o/c', force: true, reason: 'gone' }, NOW, probeAt());
    assert.equal(d.released.holder, B.holder);
  });
});
