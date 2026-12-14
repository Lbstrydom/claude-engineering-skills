/**
 * @fileoverview Debt a07cf3086bd5: a repo's last session retired while the repo still held the slot lost the "work gone"
 * fact, so the later plain release kept the turn (and, on merged evidence, the running CI window) for work that was gone.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { decideAcquire, decideRelease, emptyLease, LeaseSchema, settleQueue } from '../scripts/lib/fleet/lease.mjs';
import { endTurnWorkGone } from '../scripts/lib/fleet/lease-turns.mjs';
import { cleanupFleetRoots } from './helpers/fleet-repo.mjs';
import { world } from './helpers/fleet-lease-world.mjs';

const T0 = Date.parse('2026-10-13T20:00:00.000Z');
const at = (min) => new Date(T0 + min * 60_000);
const probe = { scope: 's', pidAlive: () => 'alive' };
const A = { identity: { holder: 'a', repoKey: 'aaaaaaaaaaaa' }, repo: 'o/a' };
const B = { identity: { holder: 'b', repoKey: 'bbbbbbbbbbbb' }, repo: 'o/b' };
const A2 = { identity: { holder: 'a2', repoKey: A.identity.repoKey }, repo: 'o/a' };
const acquire = (l, who, min, extra = {}) => decideAcquire(l, { ...who, forMin: 30, ...extra }, at(min), probe);
const win = (id, from, until) => ({ id, repoKey: A.identity.repoKey, repo: 'o/a', kind: 'ci', from: at(from).toISOString(), until: at(until).toISOString() });

/** A holds the slot (turn started) with B queued; A's last session is then retired. */
function retiredWhileHolding({ clearCi = false, windows = [] } = {}) {
  const got = acquire(emptyLease(), A, 0, { newToken: '1111111111111111' });
  assert.equal(got.ok, true);
  const queued = acquire({ ...got.lease, windows }, B, 1);
  assert.equal(queued.ok, false);
  const r = endTurnWorkGone(queued.lease ?? got.lease, A.identity.repoKey, at(2), { clearCi });
  assert.equal(r.deferred, 'holds-slot');
  return LeaseSchema.parse(r.lease);
}
const release = (l, min) => {
  const r = decideRelease(l, { ...A, force: false }, at(min), probe);
  assert.equal(r.ok, true);
  return r.lease;
};

after(cleanupFleetRoots);

describe('work gone while the repo holds the slot', () => {
  it('the plain release that follows ends the turn', () => {
    const after = release(retiredWhileHolding(), 3);
    assert.equal(after.turn, undefined);
    assert.equal(after.journal.filter((e) => e.kind === 'turn-ended').at(-1).reason, 'work-gone');
    assert.equal(after.workGone, undefined);
    assert.equal(acquire(after, B, 4).ok, true);
  });
  it('merged evidence also clears the CI window that was running then, never a later or future one', () => {
    const windows = [win('w-20261013195000-0001', -10, 30), win('w-20261013195000-0002', 60, 90)];
    const held = retiredWhileHolding({ clearCi: true, windows });
    const later = { ...held, windows: [...held.windows, win('w-20261013200230-0003', 2.5, 20)] };
    assert.deepEqual(release(later, 3).windows.map((w) => w.id.slice(-4)), ['0002', '0003']);
  });
  it('without merged evidence the running CI window is left', () => {
    const after = release(retiredWhileHolding({ windows: [win('w-20261013195000-0001', -10, 30)] }), 3);
    assert.equal(after.windows.length, 1);
    assert.equal(after.turn, undefined);
  });
  it('a new job of the same repo cancels the mark: the turn survives the release', () => {
    const windows = [win('w-20261013195000-0001', -10, 30)];
    const second = acquire(retiredWhileHolding({ clearCi: true, windows }), A2, 3);
    assert.equal(second.ok, false);
    assert.equal(second.lease.workGone, undefined);
    const after = release(second.lease, 4);
    assert.equal(after.turn?.repoKey, A.identity.repoKey);
    assert.equal(after.windows.length, 1);
  });
  it('the running job renewing its own lease is not a new job', () => {
    const renewed = acquire(retiredWhileHolding(), A, 3, { token: '1111111111111111' });
    assert.equal(renewed.ok, true, renewed.reason);
    assert.equal(release(renewed.lease, 4).turn, undefined);
  });
  it('another repo asking changes nothing, and settling while held keeps the mark', () => {
    const held = retiredWhileHolding();
    assert.equal(settleQueue(held, at(5), probe).workGone.length, 1);
    assert.equal(acquire(held, B, 5).lease.workGone?.length ?? held.workGone.length, 1);
  });
  it('a request that is refused and NOT queued is not a new job: the mark stands', () => {
    const refused = acquire(retiredWhileHolding(), A2, 3, { queue: false });
    assert.equal(refused.ok, false);
    assert.equal(release(refused.lease, 4).turn, undefined);
  });
  it('re-running the retirement keeps the first moment: a CI window started in between is not covered', () => {
    const held = retiredWhileHolding({ clearCi: true });
    const later = { ...held, windows: [win('w-20261013200300-0001', 3, 30)] };
    const again = endTurnWorkGone(later, A.identity.repoKey, at(4));
    assert.deepEqual(again.lease.workGone, held.workGone);
    assert.equal(release(again.lease, 5).windows.length, 1);
  });
});

describe('a new session of the repo is new work (claimed, no lease acquire yet)', () => {
  it('`fleet claim` cancels the recorded mark, so the old holder releasing keeps the turn', () => {
    const w = world();
    assert.equal(w.runA(['lease', 'acquire', '--for', '30']).status, 0);
    assert.match(w.runA(['release']).stdout, /cleanup deferred/);
    const read = () => JSON.parse(fs.readFileSync(w.leaseFile, 'utf8'));
    assert.equal(read().workGone?.length, 1, 'precondition: the mark is recorded');
    const claimed = w.runA(['claim', '--intent', 'next job', '--id', 'next-job']);
    assert.equal(claimed.status, 0, claimed.stdout + claimed.stderr);
    assert.equal(read().workGone, undefined);
  });

  it('a cancel that cannot take the lease lock is in the claim result with its repair, and re-claiming repairs it', () => {
    const w = world();
    assert.equal(w.runA(['lease', 'acquire', '--for', '30']).status, 0);
    assert.match(w.runA(['release']).stdout, /cleanup deferred/);
    const read = () => JSON.parse(fs.readFileSync(w.leaseFile, 'utf8'));
    const lockPath = path.join(path.dirname(w.leaseFile), 'lease.lock');
    // A live holder (this test process): the claim's bounded wait runs out instead of reclaiming the lock.
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'held-by-test', acquiredAt: new Date().toISOString() }));
    const args = ['claim', '--intent', 'next job', '--id', 'next-job'];
    const claimed = w.runA(args);
    assert.equal(claimed.status, 0, claimed.stdout + claimed.stderr);
    assert.match(claimed.stdout, /pending work-gone mark was not cancelled .*re-run `.*claim --id next-job/);
    assert.equal(read().workGone?.length, 1, 'the mark is still there: the warning is true');
    fs.rmSync(lockPath, { force: true, recursive: true, maxRetries: 3, retryDelay: 50 });
    const again = w.runA(args);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.doesNotMatch(again.stdout, /was not cancelled/);
    assert.equal(read().workGone, undefined);
  });
  it('the residual until that repair: a release by the old holder ends the turn, and the new claim is untouched', () => {
    const w = world();
    assert.equal(w.runA(['lease', 'acquire', '--for', '30']).status, 0);
    assert.match(w.runA(['release']).stdout, /cleanup deferred/);
    const read = () => JSON.parse(fs.readFileSync(w.leaseFile, 'utf8'));
    const lockPath = path.join(path.dirname(w.leaseFile), 'lease.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'held-by-test', acquiredAt: new Date().toISOString() }));
    assert.match(w.runA(['claim', '--intent', 'next job', '--id', 'next-job']).stdout, /was not cancelled/);
    fs.rmSync(lockPath, { force: true, recursive: true, maxRetries: 3, retryDelay: 50 });
    assert.equal(w.runA(['lease', 'release']).status, 0);
    assert.equal(read().turn, undefined, 'the stale mark applied: the turn ended');
    assert.match(w.runA(['status']).stdout, /next-job/);
    assert.equal(w.runA(['lease', 'acquire', '--for', '30']).status, 0, 'the repo takes the slot again');
  });
});
