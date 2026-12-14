import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import url from 'node:url';
import { spawnSync } from 'node:child_process';

import {
  withFileLock, withFileLockSync, sleepSync, isPidAlive, LockTimeoutError, _internals,
} from '../scripts/lib/file-lock.mjs';
import { startStderrCapture } from './helpers/capture-stderr.mjs';

// `withFileLock` (async) had no dedicated suite before this file — only
// incidental coverage in tests/maintenance-checks.test.mjs. Phase 3 of
// docs/plans/learning-persona-quickfix-honest-failure.md adds the SYNC
// variant, whose whole reason to exist is that `appendQuarantine` must stay
// synchronous (making loadSession async ripples through 4 call sites for a
// diagnostic file). A sync lock cannot sleep-loop, so its contention contract
// is "bounded attempts, then decline" rather than "wait" — and that
// difference is exactly what these tests pin.

const MODULE_PATH = path.resolve(
  path.dirname(url.fileURLToPath(import.meta.url)), '..', 'scripts', 'lib', 'file-lock.mjs',
);

let tmpDir;
let lockPath;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-lock-'));
  lockPath = path.join(tmpDir, 'resource.lock');
});

afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch { /* best effort */ }
});

describe('file-lock / withFileLockSync — acquire, run, release', () => {
  it('runs the callback and returns its value', () => {
    const result = withFileLockSync(lockPath, {}, () => 'payload');
    assert.equal(result.ok, true);
    assert.equal(result.value, 'payload');
  });

  it('releases the lock even when the callback throws, and propagates the throw', () => {
    assert.throws(
      () => withFileLockSync(lockPath, {}, () => { throw new Error('boom'); }),
      /boom/,
    );
    assert.equal(
      fs.existsSync(lockPath), false,
      'the lock file must be released in a finally, or one throwing caller wedges the resource',
    );
  });

  it('holds the lock for the duration of the critical section', () => {
    let observedDuringSection = null;
    withFileLockSync(lockPath, {}, () => {
      observedDuringSection = fs.existsSync(lockPath);
    });
    assert.equal(observedDuringSection, true, 'the lock must exist while fn runs');
    assert.equal(fs.existsSync(lockPath), false, 'and must be gone after');
  });

  it('is re-acquirable after a clean release', () => {
    assert.equal(withFileLockSync(lockPath, {}, () => 1).ok, true);
    assert.equal(withFileLockSync(lockPath, {}, () => 2).ok, true);
  });
});

describe('file-lock / withFileLockSync — contention declines, never blocks or throws', () => {
  it('returns {ok:false, reason:"lock-contention"} when the lock is held', () => {
    // Simulate a live holder: a lock file owned by a PID that IS alive (our
    // own), so the stale-recovery path cannot fire and this is genuine
    // contention rather than an abandoned lock.
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: process.pid, token: 'someone-elses-token', acquiredAt: new Date().toISOString(),
    }));

    let ran = false;
    const result = withFileLockSync(lockPath, {}, () => { ran = true; });

    assert.equal(result.ok, false);
    assert.equal(result.reason, 'lock-contention');
    assert.equal(ran, false, 'the critical section must NOT run without the lock');
  });

  it('does not throw on contention — the caller contract is never-throw', () => {
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: process.pid, token: 't', acquiredAt: new Date().toISOString(),
    }));
    assert.doesNotThrow(() => withFileLockSync(lockPath, {}, () => {}));
  });

  it('leaves a contended lock file byte-intact', () => {
    const payload = JSON.stringify({
      pid: process.pid, token: 'held', acquiredAt: '2026-01-01T00:00:00.000Z',
    });
    fs.writeFileSync(lockPath, payload);
    withFileLockSync(lockPath, {}, () => {});
    assert.equal(
      fs.readFileSync(lockPath, 'utf-8'), payload,
      'declining must not disturb the holder\'s lock file',
    );
  });

  it('bounds its attempts — it does not spin (no sleep loop on a sync path)', () => {
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: process.pid, token: 't', acquiredAt: new Date().toISOString(),
    }));
    const startedAt = Date.now();
    withFileLockSync(lockPath, { attempts: 3 }, () => {});
    assert.ok(
      Date.now() - startedAt < 1000,
      'a sync lock must decline promptly rather than busy-wait',
    );
  });
});

describe('file-lock / tryAcquireLock — EPERM is treated as contention, like EEXIST', () => {
  // Windows: two processes racing {flag:'wx'} on the same lock path can
  // surface libuv's uv_fs_open race as EPERM instead of the POSIX EEXIST —
  // reproduced live via tests/write-ledger-entries.test.mjs's two-real-
  // process "two simultaneous writers" test, which crashed outright before
  // this fix. Both codes mean the same thing here: someone else won the
  // create race, not a genuine permission failure.
  let originalWriteFileSync;

  afterEach(() => {
    if (originalWriteFileSync) {
      fs.writeFileSync = originalWriteFileSync;
      originalWriteFileSync = null;
    }
  });

  it('returns null (not a throw) on EPERM from the exclusive create', () => {
    originalWriteFileSync = fs.writeFileSync;
    fs.writeFileSync = () => {
      const err = new Error('operation not permitted');
      err.code = 'EPERM';
      throw err;
    };
    assert.equal(_internals.tryAcquireLock(lockPath), null);
  });

  it('still returns null on the POSIX EEXIST shape (unchanged behaviour)', () => {
    originalWriteFileSync = fs.writeFileSync;
    fs.writeFileSync = () => {
      const err = new Error('file already exists');
      err.code = 'EEXIST';
      throw err;
    };
    assert.equal(_internals.tryAcquireLock(lockPath), null);
  });

  it('still throws on an unrelated error code — not a blanket swallow', () => {
    originalWriteFileSync = fs.writeFileSync;
    fs.writeFileSync = () => {
      const err = new Error('read-only file system');
      err.code = 'EROFS';
      throw err;
    };
    assert.throws(() => _internals.tryAcquireLock(lockPath), /read-only file system/);
  });
});

describe('file-lock / withFileLockSync — stale lock recovery', () => {
  it('recovers a lock owned by a dead PID that is older than the stale threshold', () => {
    // PID 0x7FFFFFFE is not a live process on any platform we run on.
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: 2147483646, token: 'abandoned', acquiredAt: '2020-01-01T00:00:00.000Z',
    }));
    // Backdate well past STALE_LOCK_MS so the age gate opens.
    const old = Date.now() - (10 * 60_000);
    fs.utimesSync(lockPath, new Date(old), new Date(old));

    const originalWrite = process.stderr.write;
    process.stderr.write = () => true;
    let result;
    try {
      result = withFileLockSync(lockPath, {}, () => 'recovered');
    } finally {
      process.stderr.write = originalWrite;
    }

    assert.equal(result.ok, true, 'an abandoned lock must not block the resource forever');
    assert.equal(result.value, 'recovered');
  });

  it('does NOT recover a fresh lock owned by a dead PID (age gate)', () => {
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: 2147483646, token: 'young', acquiredAt: new Date().toISOString(),
    }));
    const result = withFileLockSync(lockPath, {}, () => 'should-not-run');
    assert.equal(
      result.ok, false,
      'a dead PID with a fresh mtime may be a lock whose creator was preempted mid-write',
    );
  });
});

// Gate finding G6 — the dead TOCTOU guard.
//
// forceRelease's mtime comparison read statSync twice, microseconds apart,
// with nothing in between: `verifyStat.mtimeMs !== fs.statSync(path).mtimeMs`.
// That compares a value against itself, so it was effectively always false,
// and the result was then discarded outright with `void`. It read as a TOCTOU
// protection and provided none.
//
// In scope by impact, not authorship: this plan adds a SYNCHRONOUS acquisition
// path to this module, and a sync caller meeting a stale lock lands in exactly
// this recovery code — appendQuarantine's never-throw contract rides on it.
describe('file-lock / forceRelease TOCTOU guard is live (G6)', () => {
  it('the mtime observation is captured at inspection time, not re-read at compare time', () => {
    const src = fs.readFileSync(MODULE_PATH, 'utf-8');
    assert.ok(
      !/void mtimeMovedForward/.test(src),
      'the discarded-guard pattern must be gone, not merely renamed',
    );
    assert.ok(
      !/verifyStat\.mtimeMs !== \(fs\.statSync\(lockPath\)\.mtimeMs\)/.test(src),
      'comparing statSync against a second statSync of the same file can only report "unchanged"',
    );
  });

  const OWNED = { state: 'owned', owner: { pid: 2147483646, token: 'stale' } };

  it('aborts when a different owner holds the lock at re-check time', () => {
    const d = _internals.shouldAbortForceRelease({
      fresh: OWNED, freshMtimeMs: 1000,
      verifyOwner: { pid: 4242, token: 'someone-else' }, verifyMtimeMs: 1000,
    });
    assert.equal(d.abort, true);
    assert.equal(d.why, 'owner changed');
  });

  // The case the DEAD comparison could never catch, and the reason mtime is
  // still carried alongside the owner check: the replacement is unreadable,
  // so verifyOwner is null and an owner-only guard short-circuits to
  // "unchanged" and unlinks a live lock.
  it('aborts when the file changed into something unreadable (owner check blind, mtime catches it)', () => {
    const d = _internals.shouldAbortForceRelease({
      fresh: OWNED, freshMtimeMs: 1000,
      verifyOwner: null, verifyMtimeMs: 2000,
    });
    assert.equal(d.abort, true);
    assert.equal(d.why, 'mtime changed');
  });

  it('aborts when the mtime cannot be observed on either side (fails closed)', () => {
    for (const [freshMtimeMs, verifyMtimeMs] of [[null, 1000], [1000, null], [null, null]]) {
      const d = _internals.shouldAbortForceRelease({
        fresh: OWNED, freshMtimeMs, verifyOwner: null, verifyMtimeMs,
      });
      assert.equal(d.abort, true, `unobservable mtime (${freshMtimeMs}, ${verifyMtimeMs}) must fail closed`);
      assert.equal(d.why, 'mtime unobservable');
    }
  });

  // Vacuous-pass guard: the decision function must be able to return the
  // OTHER answer, or every assertion above passes for the wrong reason.
  it('does NOT abort when owner and mtime are both unchanged (negative control)', () => {
    const d = _internals.shouldAbortForceRelease({
      fresh: OWNED, freshMtimeMs: 1000,
      verifyOwner: { pid: 2147483646, token: 'stale' }, verifyMtimeMs: 1000,
    });
    assert.equal(d.abort, false, 'an untouched stale lock must still be recoverable');
  });

  // End-to-end: the wired path still recovers a genuinely abandoned lock.
  it('force-releases an untouched stale lock end-to-end', () => {
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: 2147483646, token: 'stale', acquiredAt: '2020-01-01T00:00:00.000Z',
    }));
    const old = Date.now() - (10 * 60_000);
    fs.utimesSync(lockPath, new Date(old), new Date(old));

    const originalWrite = process.stderr.write;
    process.stderr.write = () => true;
    let released;
    try {
      released = _internals.forceRelease(lockPath, 'test', { pid: 2147483646, token: 'stale' });
    } finally {
      process.stderr.write = originalWrite;
    }
    assert.equal(released, true);
    assert.equal(fs.existsSync(lockPath), false);
  });
});

// Real cross-process mutual exclusion. A same-process test cannot interleave
// inside a synchronous critical section, so it would pass against a broken
// design and is not evidence (R1-H1).
describe('file-lock / withFileLockSync — cross-process exclusion', () => {
  it('two child processes never hold the lock at the same time', () => {
    const witness = path.join(tmpDir, 'witness.log');
    const worker = path.join(tmpDir, 'worker.mjs');
    fs.writeFileSync(worker, `
import fs from 'node:fs';
import { withFileLockSync } from ${JSON.stringify(url.pathToFileURL(MODULE_PATH).href)};
const [lockPath, witness, tag] = process.argv.slice(2);
for (let i = 0; i < 40; i++) {
  const r = withFileLockSync(lockPath, {}, () => {
    // Mark entry and exit. If exclusion holds, no other tag can appear
    // between a matching ENTER/EXIT pair.
    fs.appendFileSync(witness, 'ENTER:' + tag + '\\n');
    for (let s = 0; s < 200000; s++) { /* burn, widening the window */ }
    fs.appendFileSync(witness, 'EXIT:' + tag + '\\n');
  });
  if (!r.ok) { /* contention — retry at the caller, per the contract */ }
}
`);
    fs.writeFileSync(witness, '');

    const runs = ['a', 'b'].map(tag => spawnSync(
      process.execPath, [worker, lockPath, witness, tag],
      { encoding: 'utf-8', timeout: 60_000 },
    ));
    for (const r of runs) assert.equal(r.status, 0, r.stderr);

    const lines = fs.readFileSync(witness, 'utf-8').split('\n').filter(Boolean);
    assert.ok(lines.length > 0, 'vacuous-pass guard: the workers must have entered at least once');

    let inside = null;
    for (const line of lines) {
      const [kind, tag] = line.split(':');
      if (kind === 'ENTER') {
        assert.equal(inside, null, `overlapping critical sections: ${tag} entered while ${inside} held the lock`);
        inside = tag;
      } else {
        assert.equal(inside, tag, `mismatched exit: saw EXIT:${tag} while inside=${inside}`);
        inside = null;
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Mutation-driven coverage (`node scripts/mutation-test.mjs --target file-lock`).
// Faults are injected at the node:fs seam the module reads through; every test
// asserts the outcome a caller or operator sees.
// ---------------------------------------------------------------------------

const DEAD_PID = 2147483646;
// A whole second, so the filesystem stores it exactly and the boundary is exact.
const OLD_MS = 1_700_000_000_000;

const writeOwner = (pid, token = 'tok') => fs.writeFileSync(lockPath, JSON.stringify({ pid, token }));
const setMtime = (ms) => fs.utimesSync(lockPath, new Date(ms), new Date(ms));
const writeAged = (text) => { fs.writeFileSync(lockPath, text); setMtime(OLD_MS); };
const agedOwner = (pid, token = 'tok') => writeAged(JSON.stringify({ pid, token }));
const fsError = (code) => Object.assign(new Error(`injected ${code}`), { code });

/** Capture stderr for the rest of the test (stopped in `afterEach`); returns the live text. */
const captures = [];
function watchStderr() {
  const capture = startStderrCapture();
  captures.push(capture);
  return capture.text;
}

/** Replace one fs call on the LOCK path only: `plan(callNumber, real)` decides. */
function onLockCall(name, plan) {
  const real = fs[name].bind(fs);
  let calls = 0;
  mock.method(fs, name, (target, ...rest) => {
    if (target !== lockPath) return real(target, ...rest);
    calls += 1;
    return plan(calls, () => real(target, ...rest));
  });
  return () => calls;
}

/** A clock that only the backoff sleep advances: records each delay exactly. */
function fakeClock(startMs = OLD_MS + 1) {
  let now = startMs;
  const delays = [];
  mock.method(Date, 'now', () => now);
  mock.method(Math, 'random', () => 0.5);
  mock.method(globalThis, 'setTimeout', (resolve, ms) => {
    delays.push(ms);
    now += ms;
    queueMicrotask(resolve);
  });
  return delays;
}

afterEach(() => {
  mock.restoreAll();
  while (captures.length) captures.pop().restore();
});

describe('file-lock / LockTimeoutError', () => {
  it('names the path and the holder', () => {
    const err = new LockTimeoutError('a.lock', 42);
    assert.equal(err.message, 'lock timeout for a.lock; held by 42');
    assert.equal(err.code, 'LOCK_TIMEOUT');
    assert.equal(err.lockPath, 'a.lock');
    assert.equal(err.heldBy, 42);
  });

  it('says unknown when there is no holder', () => {
    assert.equal(new LockTimeoutError('a.lock', null).message, 'lock timeout for a.lock; held by unknown');
  });
});

describe('file-lock / sleepSync', () => {
  it('blocks for the requested time', () => {
    const started = process.hrtime.bigint();
    sleepSync(60);
    assert.ok(Number(process.hrtime.bigint() - started) / 1e6 >= 45);
  });
});

describe('file-lock / isPidAlive', () => {
  it('rejects a non-number, zero and negative pid without signalling', () => {
    const kill = mock.method(process, 'kill', () => true);
    for (const pid of ['5', undefined, 0, -1]) assert.equal(isPidAlive(pid), false, String(pid));
    assert.equal(kill.mock.callCount(), 0);
  });

  it('is true for a pid that accepts signal 0', () => {
    const kill = mock.method(process, 'kill', () => true);
    assert.equal(isPidAlive(1), true);
    assert.deepEqual(kill.mock.calls[0].arguments, [1, 0]);
  });

  it('treats EPERM as alive and ESRCH as dead', () => {
    let code = 'EPERM';
    mock.method(process, 'kill', () => { throw fsError(code); });
    assert.equal(isPidAlive(7), true);
    code = 'ESRCH';
    assert.equal(isPidAlive(7), false);
  });
});

describe('file-lock / inspectLock', () => {
  it('returns the owner of a well-formed lock', () => {
    writeOwner(12, 'abc');
    assert.deepEqual(_internals.inspectLock(lockPath), { state: 'owned', owner: { pid: 12, token: 'abc' } });
  });

  it('reports a missing lock as unreadable ENOENT', () => {
    assert.deepEqual(_internals.inspectLock(lockPath), { state: 'unreadable', error: 'ENOENT' });
  });

  it('reports the code of any other read error, or its message without one', () => {
    let thrown = fsError('EACCES');
    mock.method(fs, 'readFileSync', () => { throw thrown; });
    assert.deepEqual(_internals.inspectLock(lockPath), { state: 'unreadable', error: 'EACCES' });
    thrown = new Error('no code here');
    assert.deepEqual(_internals.inspectLock(lockPath), { state: 'unreadable', error: 'no code here' });
  });

  it('reports unparseable or half-shaped content as corrupted, with the raw text', () => {
    for (const raw of ['not json', '{"token":"t"}', '{"pid":3}', '{"pid":"3","token":"t"}', 'null']) {
      fs.writeFileSync(lockPath, raw);
      assert.deepEqual(_internals.inspectLock(lockPath), { state: 'corrupted', raw }, raw);
    }
  });
});

describe('file-lock / safeRelease', () => {
  it('removes our own lock quietly', () => {
    const err = watchStderr();
    writeOwner(process.pid, 'mine');
    _internals.safeRelease(lockPath, 'mine');
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(err(), '');
  });

  it('is quiet when the lock is already gone', () => {
    const err = watchStderr();
    _internals.safeRelease(lockPath, 'mine');
    assert.equal(err(), '');
  });

  it('keeps and reports a lock that is no longer ours', () => {
    const err = watchStderr();
    writeOwner(process.pid, 'theirs');
    _internals.safeRelease(lockPath, 'mine');
    assert.equal(fs.existsSync(lockPath), true);
    assert.match(err(), /skipping release of .* no longer owned \(state=owned\)/);
  });

  it('keeps a corrupted lock even if it parses with our token', () => {
    const err = watchStderr();
    fs.writeFileSync(lockPath, '{"token":"mine"}');
    _internals.safeRelease(lockPath, 'mine');
    assert.equal(fs.existsSync(lockPath), true);
    assert.match(err(), /state=corrupted/);
  });

  it('warns when the unlink fails, but not when the file vanished first', () => {
    const err = watchStderr();
    writeOwner(process.pid, 'mine');
    let code = 'ENOENT';
    mock.method(fs, 'unlinkSync', () => { throw fsError(code); });
    _internals.safeRelease(lockPath, 'mine');
    assert.equal(err(), '');
    code = 'EACCES';
    _internals.safeRelease(lockPath, 'mine');
    assert.match(err(), /release of .* failed: injected EACCES/);
  });
});

describe('file-lock / forceRelease', () => {
  const snapshot = { pid: DEAD_PID, token: 'tok' };
  const release = (snap = snapshot) => _internals.forceRelease(lockPath, 'because', snap);
  const refused = (err, state) => {
    assert.equal(fs.existsSync(lockPath), true);
    assert.match(err(), new RegExp(`aborting force-release of .* changed since inspection \\(${state}\\)`));
  };

  it('counts an absent lock as released, quietly', () => {
    const err = watchStderr();
    assert.equal(release(), true);
    assert.equal(err(), '');
  });

  it('removes an aged corrupted lock and logs the reason', () => {
    const err = watchStderr();
    writeAged('garbage');
    assert.equal(release(null), true);
    assert.equal(fs.existsSync(lockPath), false);
    assert.match(err(), /force-released stale lock .*: because/);
  });

  it('keeps a corrupted lock exactly at the age threshold', () => {
    const err = watchStderr();
    writeAged('garbage');
    mock.method(Date, 'now', () => OLD_MS + _internals.STALE_LOCK_MS);
    assert.equal(release(null), false);
    refused(err, 'corrupted');
  });

  it('keeps a corrupted lock whose age cannot be read', () => {
    const err = watchStderr();
    writeAged('garbage');
    onLockCall('statSync', () => { throw fsError('EACCES'); });
    assert.equal(release(null), false);
    assert.match(err(), /changed since inspection \(corrupted\)/);
  });

  it('keeps a lock held by a live process, however old', () => {
    const err = watchStderr();
    agedOwner(process.pid);
    assert.equal(release(null), false);
    refused(err, 'owned');
  });

  it('removes an aged dead-owner lock with no snapshot to compare', () => {
    watchStderr();
    agedOwner(DEAD_PID);
    assert.equal(release(null), true);
    assert.equal(fs.existsSync(lockPath), false);
  });

  it('keeps a dead-owner lock that differs from the snapshot by pid or by token', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    assert.equal(release({ pid: DEAD_PID - 1, token: 'tok' }), false);
    assert.equal(release({ pid: DEAD_PID, token: 'other' }), false);
    refused(err, 'owned');
  });

  it('keeps a dead-owner lock exactly at the age threshold', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    mock.method(Date, 'now', () => OLD_MS + _internals.STALE_LOCK_MS);
    assert.equal(release(), false);
    refused(err, 'owned');
  });

  it('keeps a dead-owner lock whose age cannot be read', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    onLockCall('statSync', () => { throw fsError('EACCES'); });
    assert.equal(release(), false);
    assert.match(err(), /changed since inspection \(owned\)/);
  });

  it('keeps a lock that another process took between inspection and unlink', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    onLockCall('readFileSync', (n, real) => (n === 1 ? real() : JSON.stringify({ pid: process.pid, token: 'new' })));
    assert.equal(release(), false);
    assert.equal(fs.existsSync(lockPath), true);
    assert.match(err(), /owner changed between inspection and unlink/);
  });

  // A half-shaped re-read carries no owner, so it must not be compared as one: the
  // mtime check is what stops the release, and the warning says which check fired.
  for (const second of ['{"pid":1}', '{"token":"new"}', '{"pid":"1","token":"new"}', '{"pid":1,"token":2}']) {
    it(`does not read ${second} as a new owner`, () => {
      const err = watchStderr();
      agedOwner(DEAD_PID);
      onLockCall('readFileSync', (n, real) => (n === 1 ? real() : second));
      onLockCall('statSync', (n, real) => (n === 3 ? { mtimeMs: OLD_MS + 1 } : real()));
      assert.equal(release(), false);
      assert.match(err(), /mtime changed between inspection and unlink/);
    });
  }

  // The third stat of the lock is the re-check just before the unlink.
  it('counts a lock that vanished at the re-check as released', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    onLockCall('statSync', (n, real) => { if (n === 3) throw fsError('ENOENT'); return real(); });
    assert.equal(release(), true);
    assert.equal(err(), '');
  });

  it('refuses when the re-check itself fails, naming the error', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    onLockCall('statSync', (n, real) => { if (n === 3) throw fsError('EACCES'); return real(); });
    assert.equal(release(), false);
    assert.equal(fs.existsSync(lockPath), true);
    assert.match(err(), /re-check failed: EACCES/);
  });

  it('tolerates the file vanishing at the unlink, and rethrows any other unlink error', () => {
    watchStderr();
    agedOwner(DEAD_PID);
    let code = 'ENOENT';
    mock.method(fs, 'unlinkSync', () => { throw fsError(code); });
    assert.equal(release(), true);
    code = 'EACCES';
    assert.throws(() => release(), /injected EACCES/);
  });
});

describe('file-lock / shouldAbortForceRelease — each half of the owner check', () => {
  const fresh = { state: 'owned', owner: { pid: 1, token: 'a' } };
  const decide = (over) => _internals.shouldAbortForceRelease({
    fresh, freshMtimeMs: 5, verifyOwner: { pid: 1, token: 'a' }, verifyMtimeMs: 5, ...over,
  });

  it('aborts on a changed pid alone and on a changed token alone', () => {
    assert.deepEqual(decide({ verifyOwner: { pid: 2, token: 'a' } }), { abort: true, why: 'owner changed' });
    assert.deepEqual(decide({ verifyOwner: { pid: 1, token: 'b' } }), { abort: true, why: 'owner changed' });
  });

  it('compares no owner against a corrupted inspection', () => {
    assert.deepEqual(decide({ fresh: { state: 'corrupted' } }), { abort: false, why: '' });
  });
});

describe('file-lock / withFileLock — async', () => {
  const stale = () => agedOwner(DEAD_PID);

  it('runs the callback without options and releases the lock', async () => {
    assert.equal(await withFileLock(lockPath, undefined, () => 'v'), 'v');
    assert.equal(fs.existsSync(lockPath), false);
  });

  it('releases the lock when the callback rejects', async () => {
    await assert.rejects(withFileLock(lockPath, {}, async () => { throw new Error('boom'); }), /boom/);
    assert.equal(fs.existsSync(lockPath), false);
  });

  it('backs off exponentially with jitter, capped by the remaining wait, then times out', async () => {
    const delays = fakeClock();
    writeOwner(process.pid);
    await assert.rejects(
      withFileLock(lockPath, { maxWaitMs: 1000, retryBaseMs: 100, retryJitterMs: 10 }, () => 'no'),
      (e) => e instanceof LockTimeoutError && e.heldBy === process.pid,
    );
    assert.deepEqual(delays, [105, 205, 405, 290]);
  });

  it('times out exactly at the wait limit', async () => {
    const delays = fakeClock();
    writeOwner(process.pid);
    await assert.rejects(withFileLock(lockPath, { maxWaitMs: 300, retryBaseMs: 100, retryJitterMs: 0 }, () => 'no'), LockTimeoutError);
    assert.deepEqual(delays, [100, 200]);
  });

  it('uses the default wait, base and jitter', async () => {
    const delays = fakeClock();
    writeOwner(process.pid);
    await assert.rejects(withFileLock(lockPath, undefined, () => 'no'), LockTimeoutError);
    assert.deepEqual(delays.slice(0, 3), [65, 115, 215]);
    const total = delays.reduce((a, b) => a + b, 0);
    assert.ok(total >= 5000 && total < 5100, String(total));
  });

  it('never sleeps for less than a millisecond', async () => {
    const delays = fakeClock();
    writeOwner(process.pid);
    await assert.rejects(withFileLock(lockPath, { maxWaitMs: 3, retryBaseMs: 0, retryJitterMs: 0 }, () => 'no'), LockTimeoutError);
    assert.deepEqual(delays, [1, 1, 1]);
  });

  it('gets the lock once the holder lets go', async () => {
    writeOwner(process.pid);
    const held = lockPath;
    const release = setTimeout(() => fs.rmSync(held, { recursive: true, maxRetries: 3, retryDelay: 50 }), 30);
    try {
      assert.equal(await withFileLock(held, { maxWaitMs: 4000, retryBaseMs: 10 }, () => 'late'), 'late');
    } finally {
      clearTimeout(release);
    }
  });

  it('recovers an aged dead-owner lock without backing off', async () => {
    const err = watchStderr();
    // One mock per method: a second mock of Date.now is not fully restored.
    const delays = fakeClock(OLD_MS + _internals.STALE_LOCK_MS + 1);
    stale();
    assert.equal(await withFileLock(lockPath, {}, () => 'ran'), 'ran');
    assert.deepEqual(delays, []);
    assert.match(err(), new RegExp(`: pid ${DEAD_PID} dead`));
  });

  it('recovers an aged corrupted lock and says why', async () => {
    const err = watchStderr();
    writeAged('garbage');
    assert.equal(await withFileLock(lockPath, {}, () => 'ran'), 'ran');
    assert.match(err(), /malformed lock file \(older than stale threshold\)/);
  });

  for (const [label, text, ageMs] of [
    ['a dead owner exactly at the threshold', JSON.stringify({ pid: DEAD_PID, token: 't' }), 60_000],
    ['a corrupted lock exactly at the threshold', 'garbage', 60_000],
    ['a fresh dead owner', JSON.stringify({ pid: DEAD_PID, token: 't' }), 0],
    ['a fresh corrupted lock', 'garbage', 0],
    ['an old lock with a live owner', JSON.stringify({ pid: process.pid, token: 't' }), 600_000],
  ]) {
    it(`does not attempt recovery of ${label}`, async () => {
      const err = watchStderr();
      writeAged(text);
      mock.method(Date, 'now', () => OLD_MS + ageMs);
      await assert.rejects(withFileLock(lockPath, { maxWaitMs: 0 }, () => 'no'), LockTimeoutError);
      assert.equal(fs.existsSync(lockPath), true);
      assert.equal(err(), '', 'not even a declined force-release');
    });
  }

  it('reports no holder for a corrupted lock', async () => {
    fs.writeFileSync(lockPath, 'garbage');
    await assert.rejects(withFileLock(lockPath, { maxWaitMs: 0 }, () => 'no'), (e) => e.heldBy === null);
  });

  it('recovers a stale lock only once per acquisition', async () => {
    const err = watchStderr();
    stale();
    const realUnlink = fs.unlinkSync.bind(fs);
    mock.method(fs, 'unlinkSync', (p) => { realUnlink(p); stale(); });
    await assert.rejects(withFileLock(lockPath, { maxWaitMs: 0 }, () => 'no'), LockTimeoutError);
    assert.equal(err().match(/force-released/g).length, 1);
  });

  it('keeps the recovery attempt when a force-release is declined', async () => {
    const err = watchStderr();
    stale();
    // Read 2 is forceRelease's own inspection: the first attempt sees a new
    // owner and declines; the next pass sees the stale lock again.
    onLockCall('readFileSync', (n, real) => (n === 2 ? JSON.stringify({ pid: process.pid, token: 'new' }) : real()));
    assert.equal(await withFileLock(lockPath, { retryBaseMs: 1, retryJitterMs: 0 }, () => 'ran'), 'ran');
    assert.match(err(), /aborting force-release/);
  });
});

describe('file-lock / withFileLockSync — attempts and stale boundaries', () => {
  const creates = () => {
    const real = fs.writeFileSync.bind(fs);
    let n = 0;
    mock.method(fs, 'writeFileSync', (p, data, opts) => {
      if (p === lockPath && opts?.flag === 'wx') n += 1;
      return real(p, data, opts);
    });
    return () => n;
  };

  for (const [opts, expected] of [[undefined, 3], [{ attempts: 1 }, 1], [{ attempts: 5 }, 5], [{ attempts: 0 }, 1]]) {
    it(`tries ${expected} time(s) for ${JSON.stringify(opts)}`, () => {
      writeOwner(process.pid);
      const count = creates();
      assert.deepEqual(withFileLockSync(lockPath, opts, () => 'no'), { ok: false, reason: 'lock-contention' });
      assert.equal(count(), expected);
    });
  }

  it('recovers an aged corrupted lock and says why', () => {
    const err = watchStderr();
    writeAged('garbage');
    assert.deepEqual(withFileLockSync(lockPath, {}, () => 'ran'), { ok: true, value: 'ran' });
    assert.match(err(), /malformed lock file \(older than stale threshold\)/);
  });

  it('names the dead pid when it recovers an owned lock', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    assert.equal(withFileLockSync(lockPath, {}, () => 1).ok, true);
    assert.match(err(), new RegExp(`: pid ${DEAD_PID} dead`));
  });

  for (const [label, text, ageMs] of [
    ['a dead owner exactly at the threshold', JSON.stringify({ pid: DEAD_PID, token: 't' }), 60_000],
    ['a corrupted lock exactly at the threshold', 'garbage', 60_000],
    ['a fresh corrupted lock', 'garbage', 0],
    ['an old lock with a live owner', JSON.stringify({ pid: process.pid, token: 't' }), 600_000],
  ]) {
    it(`does not attempt recovery of ${label}`, () => {
      const err = watchStderr();
      writeAged(text);
      mock.method(Date, 'now', () => OLD_MS + ageMs);
      assert.equal(withFileLockSync(lockPath, {}, () => 'no').ok, false);
      assert.equal(fs.existsSync(lockPath), true);
      assert.equal(err(), '');
    });
  }

  it('recovers a stale lock only once', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    const realUnlink = fs.unlinkSync.bind(fs);
    mock.method(fs, 'unlinkSync', (p) => { realUnlink(p); agedOwner(DEAD_PID); });
    assert.equal(withFileLockSync(lockPath, { attempts: 4 }, () => 'no').ok, false);
    assert.equal(err().match(/force-released/g).length, 1);
  });

  it('just retries when the lock age cannot be read', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    onLockCall('statSync', () => { throw fsError('EACCES'); });
    assert.equal(withFileLockSync(lockPath, {}, () => 'no').ok, false);
    assert.equal(err(), '');
  });
});

describe('file-lock — a lock that cannot be read is not treated as gone', () => {
  const unreadable = () => mock.method(fs, 'readFileSync', () => { throw fsError('EACCES'); });

  it('forceRelease refuses it', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    unreadable();
    assert.equal(_internals.forceRelease(lockPath, 'because', null), false);
    assert.equal(fs.existsSync(lockPath), true);
    assert.match(err(), /changed since inspection \(unreadable\)/);
  });

  it('safeRelease keeps it and says so', () => {
    const err = watchStderr();
    writeOwner(process.pid, 'mine');
    unreadable();
    _internals.safeRelease(lockPath, 'mine');
    assert.equal(fs.existsSync(lockPath), true);
    assert.match(err(), /no longer owned \(state=unreadable\)/);
  });

  it('forceRelease aborts when the age was unreadable at inspection', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    onLockCall('statSync', (n, real) => { if (n === 1) throw fsError('EACCES'); return real(); });
    assert.equal(_internals.forceRelease(lockPath, 'because', null), false);
    assert.match(err(), /mtime unobservable/);
  });
});

describe('file-lock — recovery is bound to the owner that was judged stale', () => {
  // From the second read on, a DIFFERENT dead owner holds the lock: only the
  // snapshot taken by the caller can tell it apart from the one it judged.
  const swapOwner = () => onLockCall('readFileSync', (n, real) => (
    n === 1 ? real() : JSON.stringify({ pid: DEAD_PID - 1, token: 'next' })));

  it('async: does not release the newcomer on the first judgement', async () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    swapOwner();
    await assert.rejects(withFileLock(lockPath, { maxWaitMs: 0 }, () => 'no'), LockTimeoutError);
    assert.match(err(), /changed since inspection \(owned\)/);
    assert.equal(fs.existsSync(lockPath), true);
  });

  it('sync: does not release the newcomer on the first judgement', () => {
    const err = watchStderr();
    agedOwner(DEAD_PID);
    swapOwner();
    assert.equal(withFileLockSync(lockPath, { attempts: 1 }, () => 'no').ok, false);
    assert.match(err(), /changed since inspection \(owned\)/);
    assert.equal(fs.existsSync(lockPath), true);
  });
});
