/**
 * `consumerLeaseHold` — the sync refuses to write into a consumer while a gate or
 * train of THAT consumer holds the machine lease (field report 2026-11-30: a re-sync
 * landed mid-train in the consumer's main checkout).
 *
 * Positive control first: a live slot held for the consumer's own repository must
 * refuse; the same slot held for ANOTHER repository must not.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { consumerLeaseHold } from '../scripts/lib/sync-lease-hold.mjs';
import { LeaseConfigError } from '../scripts/lib/fleet/lease.mjs';
import { world, T0 } from './helpers/fleet-lease-world.mjs';

const NOW = new Date('2026-11-30T20:20:00.000Z');
const ME = { repoKey: 'aaaaaaaaaaaa', repo: 'owner/consumer' };
const heavy = (over = {}) => ({ holder: 'main', repoKey: ME.repoKey, repo: ME.repo, kind: 'gate', note: 'train', scope: 's', pid: 1, expiresAt: '2026-11-30T20:45:00.000Z', ...over });
const deps = (h, { alive = false, state = 'ok', reason } = {}) => ({
  env: { FLEET_MACHINE_DIR: path.resolve('/fleet-machine') }, now: NOW,
  probe: { scope: 's', isPidAlive: () => alive },
  read: () => ({ state, reason, lease: { heavy: h } }),
  identify: () => ME,
});

describe('consumerLeaseHold — unit (injected lease)', () => {
  it('positive control: a live slot held for THIS consumer refuses, naming the holder and the way to queue', () => {
    const r = consumerLeaseHold('/c', deps(heavy()));
    assert.equal(r.refuse, true);
    assert.match(r.reason, /main holds the machine lease for this repository \(gate: train, until 2026-11-30T20:45:00\.000Z\)/);
    assert.match(r.reason, /--lease-wait/);
  });

  it('negative control: the same live slot held for ANOTHER repository does not refuse', () => {
    assert.deepEqual(consumerLeaseHold('/c', deps(heavy({ repoKey: 'bbbbbbbbbbbb' }))), { refuse: false });
  });

  it('an expired slot whose pid is still alive is a job that overran: refuse', () => {
    const r = consumerLeaseHold('/c', deps(heavy({ expiresAt: '2026-11-30T20:00:00.000Z' }), { alive: true }));
    assert.equal(r.refuse, true);
    assert.match(r.reason, /expired at 2026-11-30T20:00:00\.000Z, but the recorded pid 1 is still running/);
  });

  it('an expired slot whose pid is dead is free', () => {
    assert.deepEqual(consumerLeaseHold('/c', deps(heavy({ expiresAt: '2026-11-30T20:00:00.000Z' }))), { refuse: false });
  });

  it('no heavy slot is free', () => {
    assert.deepEqual(consumerLeaseHold('/c', deps(null)), { refuse: false });
  });

  it('an unreadable lease does not block but says the question was not asked', () => {
    const r = consumerLeaseHold('/c', deps(null, { state: 'unreadable', reason: 'torn' }));
    assert.equal(r.refuse, false);
    assert.match(r.note, /unreadable \(torn\): cannot tell/);
  });

  it('an unconfigured lease directory does not block but says so', () => {
    const r = consumerLeaseHold('/c', { ...deps(heavy()), env: { FLEET_MACHINE_DIR: 'relative/dir' } });
    assert.equal(r.refuse, false);
    assert.match(r.note, /machine lease not checked/);
  });

  it('an unidentifiable consumer does not block but says so', () => {
    const r = consumerLeaseHold('/c', { ...deps(heavy()), identify: () => null });
    assert.equal(r.refuse, false);
    assert.match(r.note, /could not identify/);
  });

  it('only a LeaseConfigError is swallowed', () => {
    assert.ok(new LeaseConfigError('x') instanceof Error);
    assert.throws(() => consumerLeaseHold('/c', { ...deps(heavy()), env: { get FLEET_MACHINE_DIR() { throw new TypeError('boom'); } } }), /boom/);
  });
});

describe('consumerLeaseHold — end to end on a real lease and real repositories', () => {
  it('a slot acquired through `fleet lease acquire` in repo A refuses a sync into A, not into B', () => {
    const w = world();
    assert.equal(w.runA(['lease', 'acquire', '--for', '30']).status, 0);
    const opts = { env: { FLEET_MACHINE_DIR: w.machine }, now: new Date(new Date(T0).getTime() + 60000) };
    const a = consumerLeaseHold(w.a.repo, opts);
    assert.equal(a.refuse, true, JSON.stringify(a));
    assert.deepEqual(consumerLeaseHold(w.b.repo, opts), { refuse: false });
    assert.ok(fs.existsSync(w.leaseFile));
  });
});

describe('sync-to-repos wiring', () => {
  it('asks consumerLeaseHold before it takes the consumer sync lock, and a refusal skips that consumer', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'sync-to-repos.mjs'), 'utf8');
    const ask = src.indexOf('consumerLeaseHold(repo.path)');
    const lock = src.indexOf('acquireConsumerLock(repo.path)');
    assert.ok(ask > 0 && lock > ask, 'the lease must be checked before the sync lock is taken');
    assert.match(src.slice(ask, lock), /if \(hold\.refuse\)[\s\S]*if \(!DRY_RUN\) \{ totalErrors\+\+; console\.log\(''\); continue; \}/);
  });
});
