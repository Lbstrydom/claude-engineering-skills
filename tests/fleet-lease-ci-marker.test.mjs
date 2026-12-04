/**
 * @fileoverview A same-host CI job declares "CI running" with a marker file, no lease tooling in the CI clone (plan
 * docs/plans/fleet-lease-ci-running-marker.md). Consumer-reported 2026-11-28/29: seven CI runs lost in a day on a self-hosted
 * runner on the developer machine, six to local load from OTHER repos - and the CI clone cannot call `lease run --ci`, because
 * the lease tooling lives in the consumer's gitignored `scripts/.claude-skills/`.
 *
 * Every assertion has its positive control: the same scene without the marker (or with the opposite fact) decides the other way.
 * Decisions are pure over a fake clock and probe; the reader runs over temp folders; the round trip runs the generated workflow
 * script with node, exactly as the `shell: node {0}` step does, and always kills the keeper it starts.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as L from '../scripts/lib/fleet/lease.mjs';
import * as M from '../scripts/lib/fleet/lease-ci-marker.mjs';
import { LIMITS, MACHINE_DIR_ENV, MACHINE_DIR_NAME, currentScope, defaultProbe, machineDir } from '../scripts/lib/fleet/lease-model.mjs';
import { settleQueue } from '../scripts/lib/fleet/lease-turns.mjs';
import { cleanupFleetRoots, FLEET_CLI } from './helpers/fleet-repo.mjs';
import { world } from './helpers/fleet-lease-world.mjs';

const { decideAcquire, decideRelease, decideWait, emptyLease } = L;

after(cleanupFleetRoots);
const tmpDirs = [];
// No bare-pid kills in cleanup (a reused pid could be anyone's): removing the temp folders removes every keeper's marker and job
// sentinel, and each keeper exits on its next beat by its own rule.
after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-ci-marker-')); tmpDirs.push(d); return d; };

const SCOPE = 'win32:box';
const probeOf = (...alive) => ({ scope: SCOPE, isPidAlive: (p) => alive.includes(p) });
/** A probe that reports `marks` as the honoured CI markers. */
const marked = (base, marks) => ({ ...base, ciRunning: () => marks });
const MARK = { file: '/m/1-1-0000000000000000.json', state: 'live', honoured: true, repo: 'o/ci', pid: 4242, since: '2026-11-29T08:00:00.000Z', startedAt: '2026-11-29T08:00:00.000Z', reason: 'running' };
/** A pid scope that is certainly not this process's. */
const OTHER_SCOPE = `${currentScope()}-other`;
const Y = { repoKey: 'aaaaaaaaaaaa', holder: 'main' };
const Z = { repoKey: 'bbbbbbbbbbbb', holder: 'main' };
const X = { repoKey: 'cccccccccccc', holder: 'gha' };
const W = { repoKey: 'dddddddddddd', holder: 'main' };
const LABEL = { a: 'o/y', b: 'o/z', c: 'o/x', d: 'o/w' };
const T = (hm) => new Date(`2026-11-29T${hm}:00.000Z`);
const q = (id, extra = {}) => ({ identity: id, repo: LABEL[id.repoKey[0]], forMin: 30, ...extra });
const run = (id, pid, extra = {}) => q(id, { exclusive: true, pid, ...extra });
const ok = (d) => { assert.equal(d.ok, true, JSON.stringify({ code: d.code, reason: d.reason })); return d.lease; };
const ZTOKEN = 'bbbbbbbbbbbbbbbb';
const heldByZ = (now = T('08:00'), probe = probeOf(900)) => ok(decideAcquire(emptyLease(), q(Z, { forMin: 60, pid: 900, newToken: ZTOKEN }), now, probe));

/** Write a marker the way the snippet does (name, record): its last beat `beatAgeMs` ago, written `atAgeMs` ago. */
function writeMarker(dir, { pid = 4242, scope = currentScope(), repo = 'o/ci', beatAgeMs = 0, atAgeMs = 0, body } = {}) {
  const d = path.join(dir, M.CI_MARKER_DIR);
  fs.mkdirSync(d, { recursive: true });
  const file = path.join(d, `${Date.now()}-${pid}-${crypto.randomBytes(8).toString('hex')}.json`);
  fs.writeFileSync(file, body ?? JSON.stringify({ v: 1, repo, pid, scope, at: new Date(Date.now() - atAgeMs).toISOString() }));
  const t = new Date(Date.now() - beatAgeMs);
  fs.utimesSync(file, t, t);
  return file;
}

describe('D4: a live marker holds back every repo\'s fresh non-CI grant', () => {
  it('refuses another repo\'s fresh grant `ci-running`, queued; without the marker the same request is granted', () => {
    const d = decideAcquire(emptyLease(), run(Y, 501), T('08:10'), marked(probeOf(501), [MARK]));
    assert.equal(d.ok, false);
    assert.equal(d.code, 'ci-running');
    assert.match(d.reason, /CI is running on this host \(o\/ci, marker since 08:00Z\): a fresh heavy run waits for it to end/);
    assert.equal(d.queued, true, 'it waits like any refused run');
    // Positive control: the same decision with no marker grants.
    ok(decideAcquire(emptyLease(), run(Y, 501), T('08:10'), probeOf(501)));
    ok(decideAcquire(emptyLease(), run(Y, 501), T('08:10'), marked(probeOf(501), [])));
  });

  it('a one-shot acquire is refused too, and the refusal names every marker beyond the first', () => {
    const d = decideAcquire(emptyLease(), q(Y), T('08:10'), marked(probeOf(), [MARK, { ...MARK, since: '2026-11-29T08:05:00.000Z' }]));
    assert.equal(d.code, 'ci-running');
    assert.match(d.reason, /o\/ci, marker since 08:00Z and 1 more/);
  });

  it('a CI request (`lease run --ci`) is not held back by a marker; the same request without --ci is', () => {
    ok(decideAcquire(emptyLease(), run(X, 800, { ci: true }), T('08:10'), marked(probeOf(800), [MARK])));
    assert.equal(decideAcquire(emptyLease(), run(X, 800), T('08:10'), marked(probeOf(800), [MARK])).code, 'ci-running');
  });

  it('a live holder is never preempted: its token renewal under a marker is granted; a fresh grant at that instant is refused', () => {
    const l = heldByZ();
    const p = marked(probeOf(900, 501), [MARK]);
    const renew = decideAcquire(l, q(Z, { forMin: 60, pid: 900, token: ZTOKEN }), T('08:30'), p);
    assert.equal(renew.ok, true, renew.reason);
    assert.equal(renew.renewed, true);
    // Positive control: after Z releases, a FRESH grant to Z itself is held back by the same marker.
    const freed = ok(decideRelease(l, q(Z, { token: ZTOKEN }), T('08:31'), p));
    assert.equal(decideAcquire(freed, q(Z, { forMin: 60, pid: 900 }), T('08:32'), p).code, 'ci-running');
  });
});

describe('D5: a held-back head does not lapse while CI runs', () => {
  // Y waits behind Z (a one-shot acquire: its entry is never reaped for want of a polling runner); Z releases at 08:10, so Y is
  // the offered head from then on.
  const offered = () => {
    let l = heldByZ(T('08:00'), probeOf(900, 501));
    const r = decideAcquire(l, q(Y), T('08:05'), probeOf(900, 501));
    assert.equal(r.code, 'held');
    l = ok(decideRelease(r.lease, q(Z, { token: ZTOKEN, endTurn: true }), T('08:10'), probeOf(501)));
    assert.ok(l.waiters.find((w) => w.repoKey === Y.repoKey).offeredAt, 'Y is offered the free slot');
    return l;
  };
  const lapsed = (l) => (l.journal ?? []).some((e) => e.kind === 'wait-ended' && e.reason === 'lapsed');

  it('a settle 20 minutes into a marker restarts the claim clock; without the marker the head lapses', () => {
    const l = offered();
    const held = settleQueue(l, T('08:30'), marked(probeOf(501), [MARK]));
    assert.equal(lapsed(held), false);
    assert.equal(held.waiters[0].offeredAt, T('08:30').toISOString(), 'the claim clock restarted');
    assert.equal(lapsed(settleQueue(l, T('08:30'), probeOf(501))), true, 'positive control: the same head lapses with no marker');
  });

  it('a head already able to go for the whole claim period before the marker began lapses; one blocked within it does not', () => {
    const l = offered(); // offered at 08:10; the claim period is 15 minutes
    const late = { ...MARK, since: T('08:40').toISOString(), startedAt: T('08:40').toISOString() };
    assert.equal(lapsed(settleQueue(l, T('08:41'), marked(probeOf(501), [late]))), true, 'CI began after the claim period had run out');
    const early = { ...MARK, since: T('08:20').toISOString(), startedAt: T('08:20').toISOString() };
    assert.equal(lapsed(settleQueue(l, T('08:41'), marked(probeOf(501), [early]))), false, 'control: CI began inside it');
    // An unreadable (or overflow) marker has no known start - its `since` is only its last beat - so it blocks all along.
    const unknown = { file: '/m/x.json', state: 'unreadable', honoured: true, since: T('08:40').toISOString(), reason: 'garbage' };
    assert.equal(lapsed(settleQueue(l, T('08:41'), marked(probeOf(501), [unknown]))), false, 'an unknown start restarts the clock');
  });

  it('another session\'s write (a `lease wait` from repo W) under a marker does not lapse the head either', () => {
    const l = offered();
    const after = ok(decideWait(l, q(W), T('08:30'), marked(probeOf(501), [MARK])));
    assert.equal(lapsed(after), false);
    assert.equal(lapsed(ok(decideWait(l, q(W), T('08:30'), probeOf(501)))), true, 'positive control');
  });

  it('an offered entry whose waiting run is CI still lapses under a marker (a marker never holds CI back)', () => {
    // Built directly: a CI runner that polled a minute ago (so it is not reaped) on an entry offered 20 minutes ago.
    const runner = { holder: 'gha', pid: 800, scope: SCOPE, priority: 'normal', forMin: 30, since: T('08:05').toISOString(), at: T('08:29').toISOString(), ci: true };
    const l = { ...emptyLease(), waiters: [{ repoKey: X.repoKey, repo: 'o/x', by: 'gha@o/x', since: T('08:05').toISOString(), forMin: 30, refusals: 1, episode: 'e1', offeredAt: T('08:10').toISOString(), runners: [runner] }] };
    assert.equal(lapsed(settleQueue(l, T('08:30'), marked(probeOf(800), [MARK]))), true);
    // Control: the same entry without `ci` on its runner is held by the marker.
    const local = { ...l, waiters: [{ ...l.waiters[0], runners: [{ ...runner, ci: undefined }] }] };
    delete local.waiters[0].runners[0].ci;
    assert.equal(lapsed(settleQueue(local, T('08:30'), marked(probeOf(800), [MARK]))), false);
  });
});

describe('D2/D2b/D2c: the reader classifies every marker', () => {
  const now = () => new Date();
  const states = (r) => r.markers.map((m) => m.state).sort();

  it('live, dead, stale, expired, another scope and unreadable; only live, unverifiable and unreadable are honoured', () => {
    const dir = tmp();
    writeMarker(dir, { pid: 11 });
    writeMarker(dir, { pid: 12 });
    writeMarker(dir, { pid: 11, beatAgeMs: LIMITS.ciMarkerStaleMs + 60_000 });
    writeMarker(dir, { pid: 11, atAgeMs: LIMITS.ciMarkerMaxMs + 60_000 });
    writeMarker(dir, { pid: 13, scope: OTHER_SCOPE });
    writeMarker(dir, { body: '{not json' });
    const probe = { scope: currentScope(), isPidAlive: (p) => p === 11 };
    const r = M.readCiMarkers(dir, now(), probe);
    assert.equal(r.measured, true);
    assert.deepEqual(states(r), ['dead', 'expired', 'live', 'stale', 'unreadable', 'unverifiable']);
    assert.deepEqual(r.honoured.map((m) => m.state).sort(), ['live', 'unreadable', 'unverifiable']);
    // Positive control: the dead marker's pid alive makes it live; stale and expired stay so whatever the pid says.
    const all = M.readCiMarkers(dir, now(), { scope: currentScope(), isPidAlive: () => true });
    assert.deepEqual(states(all), ['expired', 'live', 'live', 'stale', 'unreadable', 'unverifiable']);
  });

  it('a marker dated in the future is not honoured; one past its own `until` is expired; within it, live', () => {
    const dir = tmp();
    const future = writeMarker(dir, { pid: 11 });
    const t = new Date(Date.now() + 60 * 60_000);
    fs.utimesSync(future, t, t);
    writeMarker(dir, { pid: 11, atAgeMs: -60 * 60_000 });
    const probe = { scope: currentScope(), isPidAlive: () => true };
    assert.deepEqual(M.readCiMarkers(dir, new Date(), probe).markers.map((m) => m.state), ['implausible', 'implausible']);
    const dir2 = tmp();
    const rec = (untilMs) => JSON.stringify({ v: 1, repo: 'o/ci', pid: 11, scope: currentScope(), at: new Date(Date.now() - 30 * 60_000).toISOString(), until: new Date(Date.now() + untilMs).toISOString() });
    writeMarker(dir2, { body: rec(-60_000) });
    writeMarker(dir2, { body: rec(60_000) });
    assert.deepEqual(M.readCiMarkers(dir2, new Date(), probe).markers.map((m) => m.state).sort(), ['expired', 'live']);
  });

  it('a marker from another pid scope, or unreadable, stops counting once its keeper stops beating', () => {
    const dir = tmp();
    writeMarker(dir, { body: 'garbage', beatAgeMs: LIMITS.ciMarkerStaleMs + 60_000 });
    writeMarker(dir, { pid: 13, scope: OTHER_SCOPE, beatAgeMs: LIMITS.ciMarkerStaleMs + 60_000 });
    assert.deepEqual(M.readCiMarkers(dir, now()).honoured, []);
  });

  it('no folder is nothing declared; a folder that is a file is UNMEASURED and holds nothing back, said once per probe', () => {
    const dir = tmp();
    assert.deepEqual(M.readCiMarkers(dir, now()), { measured: true, markers: [], honoured: [], reclaimed: 0 });
    fs.writeFileSync(path.join(dir, M.CI_MARKER_DIR), 'not a folder');
    const r = M.readCiMarkers(dir, now());
    assert.equal(r.measured, false);
    const said = [];
    const p = M.withCiMarkers(defaultProbe(), dir, { onUnmeasured: (w) => said.push(w) });
    assert.deepEqual(p.ciRunning(now()), []);
    assert.deepEqual(p.ciRunning(now()), []);
    assert.equal(said.length, 1);
    assert.match(M.ciMarkerLines(r)[0], /UNMEASURED/);
  });

  it('an oversized file is unreadable (bounded by age), a stray name is ignored', () => {
    const dir = tmp();
    writeMarker(dir, { body: 'x'.repeat(M.CI_MARKER_MAX_BYTES + 1) });
    fs.writeFileSync(path.join(dir, M.CI_MARKER_DIR, '1-2.json'), '{}');
    fs.writeFileSync(path.join(dir, M.CI_MARKER_DIR, `${Date.now()}-1-0123456789abcdef.json.tmp`), '{}');
    const r = M.readCiMarkers(dir, now());
    assert.deepEqual(states(r), ['unreadable']);
    assert.match(r.markers[0].reason, /more than a marker's 4096/);
  });

  it('a symbolic link is never followed (skipped where this platform will not create one)', (t) => {
    const dir = tmp();
    const target = writeMarker(tmp(), { pid: 11 });
    fs.mkdirSync(path.join(dir, M.CI_MARKER_DIR), { recursive: true });
    try { fs.symlinkSync(target, path.join(dir, M.CI_MARKER_DIR, path.basename(target))); } catch (e) { t.skip(`cannot create a symlink here (${e.code})`); return; }
    assert.equal(M.readCiMarkers(dir, now(), { scope: currentScope(), isPidAlive: () => true }).markers.length, 0);
    // Positive control: the target itself, in its own folder, reads live.
    assert.equal(M.readCiMarkers(path.dirname(path.dirname(target)), now(), { scope: currentScope(), isPidAlive: () => true }).honoured.length, 1);
  });

  it('a FIFO named like a marker neither blocks nor counts (POSIX only)', (t) => {
    if (process.platform === 'win32') { t.skip('Windows has no FIFOs in a folder'); return; }
    const dir = tmp();
    fs.mkdirSync(path.join(dir, M.CI_MARKER_DIR), { recursive: true });
    const fifo = path.join(dir, M.CI_MARKER_DIR, `${Date.now()}-1-0123456789abcdef.json`);
    const mk = spawnSync('mkfifo', [fifo]);
    if (mk.status !== 0) { t.skip('mkfifo is not available'); return; }
    assert.deepEqual(M.readCiMarkers(dir, now()).markers, []);
  });

  it('reclaim deletes dead and long-dead markers, KEEPS a merely stale one (its keeper may beat again) and the live one', () => {
    const dir = tmp();
    const live = writeMarker(dir, { pid: 11 });
    const dead = writeMarker(dir, { pid: 12 });
    const stale = writeMarker(dir, { pid: 11, beatAgeMs: LIMITS.ciMarkerStaleMs + 60_000 });
    const ancient = writeMarker(dir, { pid: 11, beatAgeMs: LIMITS.ciMarkerMaxMs + 60_000 });
    const probe = { scope: currentScope(), isPidAlive: (p) => p === 11 };
    assert.equal(M.readCiMarkers(dir, now(), probe).reclaimed, 0);
    assert.equal(fs.existsSync(dead) && fs.existsSync(ancient), true, 'a plain read deletes nothing');
    const r = M.readCiMarkers(dir, now(), probe, { reclaim: true });
    assert.equal(r.reclaimed, 2);
    assert.deepEqual([fs.existsSync(live), fs.existsSync(dead), fs.existsSync(stale), fs.existsSync(ancient)], [true, false, true, false]);
    assert.equal(r.honoured.length, 1);
    // The stale marker's keeper beats again (a host resuming): it counts again, because it was not deleted.
    const t = new Date();
    fs.utimesSync(stale, t, t);
    assert.equal(M.readCiMarkers(dir, now(), probe, { reclaim: true }).honoured.length, 2);
  });

  it('markers dated in the future never count toward overflow', () => {
    const dir = tmp();
    const t = new Date(Date.now() + 60 * 60_000);
    for (let i = 0; i < M.CI_MARKER_MAX_FILES + 1; i += 1) { const f = writeMarker(dir, { pid: 12 }); fs.utimesSync(f, t, t); }
    const r = M.readCiMarkers(dir, now(), { scope: currentScope(), isPidAlive: () => true });
    assert.deepEqual(r.honoured, []);
    assert.equal(r.markers.every((m) => m.state === 'implausible'), true);
  });

  it('more than 200 fresh markers hold back as overflow even when every opened one is dead; stale ones never count', () => {
    const dir = tmp();
    for (let i = 0; i < M.CI_MARKER_MAX_FILES + 1; i += 1) writeMarker(dir, { pid: 12 });
    const r = M.readCiMarkers(dir, now(), { scope: currentScope(), isPidAlive: () => false });
    assert.deepEqual(r.honoured.map((m) => m.state), ['overflow']);
    // 250 stale + one live marker read as exactly that live marker: a stopped beat never needs a delete to stop counting.
    const dir2 = tmp();
    for (let i = 0; i < 250; i += 1) writeMarker(dir2, { pid: 12, beatAgeMs: LIMITS.ciMarkerStaleMs + 60_000 });
    writeMarker(dir2, { pid: 11 });
    const r2 = M.readCiMarkers(dir2, now(), { scope: currentScope(), isPidAlive: (p) => p === 11 });
    assert.deepEqual(r2.honoured.map((m) => m.state), ['live']);
    // Control: three markers read normally.
    const dir3 = tmp();
    for (let i = 0; i < 3; i += 1) writeMarker(dir3, { pid: 11 });
    assert.equal(M.readCiMarkers(dir3, now(), { scope: currentScope(), isPidAlive: () => true }).honoured.length, 3);
  });

  it('D4a: a decision on a folder read before the marker exists grants; the next one is refused', () => {
    const dir = tmp();
    const probe = M.withCiMarkers({ scope: currentScope(), isPidAlive: () => true }, dir);
    const first = ok(decideAcquire(emptyLease(), q(Y), now(), probe));
    writeMarker(dir, { pid: 11 });
    assert.equal(decideAcquire(first, q(W), now(), probe).code, 'held', 'the slot is Y\'s: stage 1 answers first');
    assert.equal(decideAcquire(emptyLease(), q(W), now(), probe).code, 'ci-running');
  });

  it('off-host: with no marker folder a marker-aware probe decides exactly like the plain probe', () => {
    const dir = tmp();
    const a = decideAcquire(emptyLease(), q(Y, { newToken: '0123456789abcdef' }), T('08:00'), M.withCiMarkers(probeOf(), dir));
    const b = decideAcquire(emptyLease(), q(Y, { newToken: '0123456789abcdef' }), T('08:00'), probeOf());
    assert.deepEqual(a, b);
  });
});

describe('D2a/D7: the generated workflow steps round-trip through the grant path', () => {
  const runScript = (body, env) => {
    const d = tmp();
    const f = path.join(d, 'step'); // `shell: node {0}` runs a temp file; no extension, as the runner names it
    fs.writeFileSync(f, body);
    // A real Actions runner sets FLEET_/GITHUB_/RUNNER_ variables: the job env here is only what the test gives.
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(FLEET_|GITHUB_|RUNNER_)/.test(k)));
    return spawnSync(process.execPath, [f], { env: { ...clean, ...env }, encoding: 'utf8', timeout: 30_000 });
  };
  const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return fn(); };
  /** A job's environment: the lease dir, GITHUB_ENV, RUNNER_TEMP (the runner empties it at the end of every job). */
  const jobEnv = () => {
    const machine = tmp(); const runnerTemp = tmp();
    const envFile = path.join(tmp(), 'github_env');
    fs.writeFileSync(envFile, '');
    return { machine, runnerTemp, envFile, env: { [MACHINE_DIR_ENV]: machine, GITHUB_ENV: envFile, RUNNER_TEMP: runnerTemp, GITHUB_REPOSITORY: 'o/ci' } };
  };
  const exported = (envFile) => /^FLEET_CI_MARKER=(.+)$/m.exec(fs.readFileSync(envFile, 'utf8'))?.[1];
  /** Running, not merely present: on Linux a keeper that exited but was not yet reaped (a zombie) is not running. */
  const pidAlive = (pid) => {
    try { process.kill(pid, 0); } catch (e) { return e.code === 'EPERM'; }
    if (process.platform !== 'linux') return true;
    try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
  };

  it('the write step publishes a marker the grant path honours; killing its keeper makes it dead; the remove step deletes it', async () => {
    const { machine, envFile, env } = jobEnv();
    const w = runScript(M.CI_MARKER_WRITE_SCRIPT, { ...env, [M.CI_MARKER_MAX_ENV]: '45' });
    assert.equal(w.status, 0, w.stderr);
    const file = exported(envFile);
    assert.ok(file && fs.existsSync(file), 'the path is exported and the marker exists');
    const r = M.readCiMarkers(machine, new Date());
    assert.equal(r.honoured.length, 1, JSON.stringify(r.markers));
    const [m] = r.honoured;
    assert.equal(m.state, 'live');
    assert.equal(m.repo, 'o/ci');
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(written.scope, currentScope(), 'the snippet computes the scope the reader compares');
    assert.ok(Math.abs(Date.parse(written.until) - Date.parse(written.at) - 45 * 60_000) < 2000, 'the job\'s own limit ends the marker (two clock reads apart)');
    assert.equal(M.declaredCiMarker({ FLEET_CI_MARKER: file }), file);
    const d = decideAcquire(emptyLease(), q(Y), new Date(), M.withCiMarkers(defaultProbe(), machine));
    assert.equal(d.code, 'ci-running', 'the grant path recognises the marker the snippet wrote');
    // Negative: its keeper proved gone (an injected probe: a killed detached keeper can linger as a zombie where no init reaps
    // it), the marker reads dead and holds nothing back.
    const deadProbe = { ...defaultProbe(), isPidAlive: (p0) => p0 !== m.pid };
    assert.equal(M.readCiMarkers(machine, new Date(), deadProbe).markers[0].state, 'dead');
    ok(decideAcquire(emptyLease(), q(Y), new Date(), M.withCiMarkers(deadProbe, machine)));
    // The remove step deletes exactly that marker.
    const rm = runScript(M.CI_MARKER_REMOVE_SCRIPT, { FLEET_CI_MARKER: file });
    assert.equal(rm.status, 0, rm.stderr);
    assert.equal(fs.existsSync(file), false);
    assert.equal(M.declaredCiMarker({ FLEET_CI_MARKER: file }), null, 'a removed marker no longer counts as declared');
  });

  it('writes nothing without GITHUB_ENV, with a relative lease dir, or when the export fails; the remove step refuses a non-marker path', () => {
    const listing = (machine) => { try { return fs.readdirSync(path.join(machine, M.CI_MARKER_DIR)); } catch { return []; } };
    const m1 = tmp();
    const a = runScript(M.CI_MARKER_WRITE_SCRIPT, { [MACHINE_DIR_ENV]: m1, RUNNER_TEMP: tmp() });
    assert.notEqual(a.status, 0);
    assert.match(a.stderr, /GITHUB_ENV or RUNNER_TEMP is not set; no marker written/);
    const a2 = runScript(M.CI_MARKER_WRITE_SCRIPT, { [MACHINE_DIR_ENV]: m1, GITHUB_ENV: path.join(tmp(), 'e') });
    assert.match(a2.stderr, /GITHUB_ENV or RUNNER_TEMP is not set; no marker written/);
    assert.deepEqual(listing(m1), []);
    const b = runScript(M.CI_MARKER_WRITE_SCRIPT, { [MACHINE_DIR_ENV]: 'relative/dir', GITHUB_ENV: path.join(tmp(), 'e'), RUNNER_TEMP: tmp() });
    assert.notEqual(b.status, 0);
    assert.match(b.stderr, /must be an absolute path; no marker written/);
    for (const bad of ['', 'abc', '0', '1.5', '361']) {
      const m2 = tmp();
      const r2 = runScript(M.CI_MARKER_WRITE_SCRIPT, { [MACHINE_DIR_ENV]: m2, GITHUB_ENV: path.join(tmp(), 'e'), RUNNER_TEMP: tmp(), [M.CI_MARKER_MAX_ENV]: bad });
      assert.notEqual(r2.status, 0, `FLEET_CI_MAX_MIN=${JSON.stringify(bad)} must fail the step`);
      assert.match(r2.stderr, /FLEET_CI_MAX_MIN must be 1-360; no marker written/);
      assert.deepEqual(listing(m2), []);
    }
    // The export target is a folder: appendFileSync fails after publication, so the marker and its tmp are rolled back.
    const m3 = tmp(); const rt3 = tmp();
    const c = runScript(M.CI_MARKER_WRITE_SCRIPT, { [MACHINE_DIR_ENV]: m3, GITHUB_ENV: tmp(), RUNNER_TEMP: rt3 });
    assert.notEqual(c.status, 0);
    assert.deepEqual(listing(m3), [], 'nothing is left behind');
    assert.deepEqual(fs.readdirSync(rt3), [], 'the job sentinel is rolled back too');
    const bad = path.join(tmp(), 'important.txt');
    fs.writeFileSync(bad, 'keep');
    const rm = runScript(M.CI_MARKER_REMOVE_SCRIPT, { FLEET_CI_MARKER: bad });
    assert.notEqual(rm.status, 0);
    assert.equal(fs.readFileSync(bad, 'utf8'), 'keep', 'the remove step deletes only a marker');
  });

  it('a cancelled job: once the runner empties RUNNER_TEMP the keeper deletes the marker within one beat, and exits', async () => {
    const POLL = 200;
    const { machine, runnerTemp, envFile, env } = jobEnv();
    const w = runScript(M.ciMarkerScripts({ pollMs: POLL }).write, env);
    assert.equal(w.status, 0, w.stderr);
    const file = exported(envFile);
    const { pid } = JSON.parse(fs.readFileSync(file, 'utf8'));
    // It beats: the mtime moves while the job runs (backdate it, then watch the keeper touch it again).
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(file, past, past);
    assert.equal(await until(() => fs.statSync(file).mtimeMs > past.getTime() + 1000, 5000), true, 'the keeper beats');
    assert.equal(M.readCiMarkers(machine, new Date()).honoured.length, 1, 'positive control: honoured while the job runs');
    // Cancel: the remove step never runs; the runner empties RUNNER_TEMP at job end.
    for (const f of fs.readdirSync(runnerTemp)) fs.rmSync(path.join(runnerTemp, f), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    assert.equal(await until(() => !fs.existsSync(file), POLL * 10), true, 'the marker is gone within a few beats of the job ending');
    assert.equal(await until(() => !pidAlive(pid), 5000), true, 'the keeper exits');
    assert.equal(M.readCiMarkers(machine, new Date()).honoured.length, 0);
  });

  it('the remove step ends the keeper too (its next beat finds no marker)', async () => {
    const POLL = 200;
    const { envFile, env } = jobEnv();
    const scripts = M.ciMarkerScripts({ pollMs: POLL });
    assert.equal(runScript(scripts.write, env).status, 0);
    const file = exported(envFile);
    const { pid } = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(runScript(scripts.remove, { FLEET_CI_MARKER: file }).status, 0);
    assert.equal(await until(() => !pidAlive(pid), 5000), true);
  });

  it('a keeper that dies without cleaning up (killed, another pid scope): its marker stops counting ciMarkerStaleMs after its last beat', () => {
    const dir = tmp();
    const f = writeMarker(dir, { pid: 13, scope: OTHER_SCOPE });
    const last = fs.statSync(f).mtimeMs;
    assert.equal(M.readCiMarkers(dir, new Date(last + LIMITS.ciMarkerStaleMs - 1000)).honoured.length, 1, 'positive control: still within the bound');
    assert.equal(M.readCiMarkers(dir, new Date(last + LIMITS.ciMarkerStaleMs + 1000)).honoured.length, 0);
    assert.ok(LIMITS.ciMarkerStaleMs <= 3 * 60_000, 'the stated bound: a leftover marker holds back at most 3 minutes past its last beat');
  });

  it('the snippet is generated from the lease directory\'s single source, and lease.md quotes it byte-for-byte', () => {
    assert.equal(machineDir({}, '/home/u'), path.join('/home/u', MACHINE_DIR_NAME), 'machineDir uses the same constants');
    assert.ok(M.CI_MARKER_WORKFLOW_STEPS.includes(`process.env.${MACHINE_DIR_ENV}`));
    assert.ok(M.CI_MARKER_WORKFLOW_STEPS.includes(`'${MACHINE_DIR_NAME}'`));
    assert.ok(M.CI_MARKER_WORKFLOW_STEPS.includes(`maxMin = cap === undefined ? ${LIMITS.ciMarkerMaxMs / 60_000} : Number(cap)`), 'the snippet defaults to the reader\'s cap');
    assert.ok(M.CI_MARKER_WORKFLOW_STEPS.includes(`${M.CI_MARKER_KEEPER_POLL_MS});`), 'the published keeper beats at the default interval');
    assert.match(M.CI_MARKER_WORKFLOW_STEPS, /One pair per heavy job\. After cheap guards \(a superseded-run check\), right before the first heavy step:/);
    assert.match(M.CI_MARKER_WORKFLOW_STEPS, /- name: Remove the CI-running marker \(fleet lease\)\n {8}if: always\(\)/);
    for (const line of [...M.CI_MARKER_WRITE_SCRIPT.trim().split('\n'), ...M.CI_MARKER_REMOVE_SCRIPT.trim().split('\n')]) {
      assert.ok(M.CI_MARKER_WORKFLOW_STEPS.includes(`          ${line}`), `the YAML carries the tested script line: ${line}`);
    }
    const doc = fs.readFileSync(new URL('../skills/fleet/references/lease.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    assert.ok(doc.includes(M.CI_MARKER_WORKFLOW_STEPS), 'skills/fleet/references/lease.md must quote CI_MARKER_WORKFLOW_STEPS verbatim');
  });
});

describe('D6: a `lease run` inside a marked job must say --ci', () => {
  it('refuses with exit 2 when FLEET_CI_MARKER names an existing marker; a stale value is ignored and the run proceeds', () => {
    const w = world();
    // A marker whose keeper is dead: it exists (so the guard sees it) but holds nothing back (so the control can run).
    const file = writeMarker(w.machine, { pid: 2 ** 30 });
    const now = { FLEET_NOW: new Date().toISOString() };
    const r = w.runA(['lease', 'run', '--', process.execPath, '-e', '0'], { ...now, FLEET_CI_MARKER: file });
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /this job declared CI running on this host .*pass --ci/);
    // Positive controls: a path that is not an existing marker is ignored; and with --ci the run proceeds.
    const stale = path.join(w.machine, M.CI_MARKER_DIR, `${Date.now()}-1-ffffffffffffffff.json`);
    assert.equal(w.runA(['lease', 'run', '--', process.execPath, '-e', '0'], { ...now, FLEET_CI_MARKER: stale }).status, 0);
    const ci = w.runA(['lease', 'run', '--ci', '--wait', '1', '--', process.execPath, '-e', '0'], { ...now, FLEET_CI_MARKER: file });
    assert.equal(ci.status, 0, ci.stdout + ci.stderr);
  });
  it('re-entry is decided BEFORE the guard: a nested run inside a marked job re-enters the live lease with no --ci', () => {
    const w = world();
    const file = writeMarker(w.machine, { pid: 2 ** 30 });
    const out = path.join(os.tmpdir(), `lease-d6-nested-${process.pid}-${Date.now()}.txt`);
    const inner = `require('fs').writeFileSync(${JSON.stringify(out)}, 'ran')`;
    // The outer (--ci) command runs a NESTED `lease run` WITHOUT --ci, inheriting FLEET_CI_MARKER and the lease token.
    const nested = [
      "const {spawnSync}=require('child_process');",
      `const r=spawnSync(process.execPath,[${JSON.stringify(FLEET_CLI)},'lease','run','--',process.execPath,'-e',${JSON.stringify(inner)}],{env:process.env,stdio:'inherit'});`,
      'process.exit(r.status);',
    ].join('');
    try {
      const r = w.runA(['lease', 'run', '--ci', '--wait', '1', '--', process.execPath, '-e', nested], { FLEET_NOW: new Date().toISOString(), FLEET_CI_MARKER: file });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(fs.readFileSync(out, 'utf8'), 'ran', 'the nested command ran');
      assert.match(r.stderr, /running inside the lease this process tree already holds/);
      assert.doesNotMatch(r.stderr, /pass --ci/);
    } finally { fs.rmSync(out, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});
