/**
 * @fileoverview Mixed versions share one `~/.claude-fleet/lease.json` (plan docs/plans/fleet-lease-two-slots-and-idle-reclaim.md §9):
 * consumers run a synced OLD copy until re-synced. This runs that old code - the commit before this change, taken from git -
 * against state the new code writes, and checks it never double-books, never crashes and never drops the new fields.
 * A failed archive is a test FAILURE, never a skip (a skip would read as proof that was never taken): in a shallow clone run
 * `git fetch --unshallow`.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LeaseSchema, decideAcquire, writeLease } from '../scripts/lib/fleet/lease.mjs';
import { A, B, C, NOW, at, idleBeat, lease, probeAt, record, req, room } from './helpers/fleet-slots-world.mjs';

/** The last `main` commit whose lease code has no second slot: what consumers run until they are re-synced. */
const LEGACY_REF = '284afc65';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEST = path.join(ROOT, '.claude', 'tmp', `legacy-lease-${process.pid}`);
let old;

before(async () => {
  fs.mkdirSync(DEST, { recursive: true });
  const tar = path.join(DEST, 'legacy.tar');
  try {
    execFileSync('git', ['archive', '--format=tar', '-o', tar, LEGACY_REF, 'scripts/lib'], { cwd: ROOT, stdio: 'pipe' });
    execFileSync('tar', ['-xf', 'legacy.tar'], { cwd: DEST, stdio: 'pipe' });
  } catch (e) {
    assert.fail(`cannot take the old lease code from git at ${LEGACY_REF} (${e.message}). In a shallow clone: git fetch --unshallow`);
  }
  old = await import(pathToFileURL(path.join(DEST, 'scripts', 'lib', 'fleet', 'lease.mjs')).href);
});
after(() => fs.rmSync(DEST, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

/** New code writes `state` to a lease directory; the old code reads it back. */
function oldReads(state) {
  const dir = fs.mkdtempSync(path.join(DEST, 'store-'));
  writeLease(dir, state);
  return old.readLease(dir);
}

/** Both slots taken by the new code. */
function twoHolders() {
  const d = decideAcquire(lease({ heavy: record(A) }), req(B), NOW, probeAt(room(NOW)));
  assert.equal(d.ok, true, d.reason);
  return d.lease;
}
const reclaimedState = () => {
  const d = decideAcquire(lease({ heavy: record(A, { beat: idleBeat(12) }) }), req(B), NOW, probeAt());
  assert.equal(d.ok, true, d.reason);
  return d.lease;
};

describe('the old reader against the new state', () => {
  it('reads two holders and a reclaimed run as ok, not unreadable', () => {
    for (const state of [twoHolders(), reclaimedState()]) {
      const r = oldReads(state);
      assert.equal(r.state, 'ok', r.reason);
      assert.equal(r.lease.heavy.holder !== undefined, true);
    }
  });

  it('refuses a third run: it sees the first slot held', () => {
    const r = oldReads(twoHolders());
    const d = old.decideAcquire(r.lease, req(C), NOW, probeAt());
    assert.equal(d.ok, false);
  });

  it('keeps the new fields through its own writes (release, refusal, heartbeat)', () => {
    const r = oldReads(twoHolders());
    const refused = old.decideAcquire(r.lease, req(C), NOW, probeAt());
    const released = old.decideRelease(r.lease, { identity: A, repo: 'o/a', token: '1111111111111111' }, NOW, probeAt());
    for (const out of [refused.lease, released.lease]) {
      assert.equal(out.heavySlots, 2);
      assert.equal(out.heavy2.holder, B.holder);
      assert.equal(LeaseSchema.safeParse(out).success, true);
    }
  });

  it('a new run after an old release does not add a third: the second holder is promoted', () => {
    const released = old.decideRelease(oldReads(twoHolders()).lease, { identity: A, repo: 'o/a', token: '1111111111111111' }, NOW, probeAt()).lease;
    assert.equal(released.heavy, null);
    const d = decideAcquire(released, req(C), NOW, probeAt(room(NOW)));
    const records = [d.lease?.heavy, d.lease?.heavy2].filter(Boolean);
    assert.ok(records.length <= 2, `records: ${records.map((x) => x.holder)}`);
    assert.equal(d.lease.heavy.holder, B.holder);
  });

  it('keeps reading a reclaimed run\'s list as unknown data', () => {
    const r = oldReads(reclaimedState());
    const d = old.decideHeartbeat(r.lease, { identity: A, token: '1111111111111111', cpuMs: 1 }, at(1), { ceilingAt: at(60) });
    assert.equal(d.ok, false, 'the old runner is told it no longer holds the slot');
    const released = old.decideRelease(r.lease, { identity: B, repo: 'o/b', token: r.lease.heavy.token }, at(1), probeAt());
    assert.equal(released.lease.dormant.length, 1);
  });

  it('control: an events kind the old code does not know DOES make it unreadable, so none is added', () => {
    const state = { ...twoHolders(), events: [{ at: NOW.toISOString(), kind: 'idle-reclaimed', by: 'x@o/x', reason: 'r' }] };
    const dir = fs.mkdtempSync(path.join(DEST, 'store-'));
    fs.writeFileSync(path.join(dir, 'lease.json'), JSON.stringify(state));
    assert.equal(old.readLease(dir).state, 'unreadable');
  });
});

describe('the old writers that succeed', () => {
  it('a successful old heartbeat and announce keep the new fields', () => {
    const r = oldReads(twoHolders());
    const beat = old.decideHeartbeat(r.lease, { identity: A, token: '1111111111111111', cpuMs: 7 }, at(1), { ceilingAt: at(60) });
    assert.equal(beat.ok, true, beat.reason);
    const say = old.decideAnnounce(r.lease, { identity: A, repo: 'o/a', kind: 'ci', until: '+30m' }, NOW, probeAt());
    assert.equal(say.ok, true, say.reason);
    for (const out of [beat.lease, say.lease]) {
      assert.equal(out.heavy2.holder, B.holder);
      assert.equal(out.heavySlots, 2);
    }
  });
});
