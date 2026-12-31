/**
 * @fileoverview `fleet watch` (docs/plans/vscode-coordinator-pulse.md section 6). Records are real registry records
 * (written through the registry's own schema); the clock and the sleep are fakes, so nothing here waits.
 */
import { describe, it, after } from 'node:test';
import { git } from './helpers/git.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  cleanupFleetRoots, fleetDirOf, makeFleetRepo, runFleet, scrubbedEnv, tmpRoot, writeFile, commitFile } from './helpers/fleet-repo.mjs';
import { isoOfMs } from './helpers/fixtures.mjs';
import { readSessions, transact } from '../scripts/lib/fleet/registry.mjs';
import { cmdWatch, formatCursor, IDLE_QUIET_MS } from '../scripts/lib/fleet/watch.mjs';
import { modeOf } from '../scripts/lib/fleet/telemetry.mjs';
import { deriveWeaknesses } from '../scripts/lib/fleet/telemetry-insights.mjs';

after(cleanupFleetRoots);

const T0 = Date.parse('2026-12-30T10:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const OID = 'a'.repeat(40);

/** A fleet dir with a fake clock. `onSleep` runs after each poll's sleep, so a test can change records mid-watch. */
function world() {
  const dir = path.join(tmpRoot('fleet-watch-'), 'fleet');
  let t = T0;
  const w = {
    dir,
    onSleep: () => {},
    now: () => t,
    advance: (ms) => { t += ms; },
    /** Create or update one record (rev bumps itself). */
    put(id, over = {}) {
      const tx = transact(dir, (x) => {
        const cur = x.sessions.find((s) => s.id === id);
        const base = cur ?? {
          schemaVersion: 1, rev: 0, id,
          source: { kind: 'branch', branch: id, repo: null, prNumber: null, headRepo: null, headRef: id, baseRef: 'main' },
          worktree: null, intent: 'work', paths: [], state: 'working', gen: 1, startOid: null, waitingOn: [], ready: null,
          knownOverlaps: [], leaseExpiresAt: isoOfMs(T0 + 4 * HOUR), updatedAt: isoOfMs(T0), createdAt: isoOfMs(T0),
        };
        return x.writeSession({ ...base, ...over, rev: base.rev + 1 });
      });
      assert.equal(tx.ok, true);
    },
    ready(id, at = t, oid = OID) { w.put(id, { state: 'ready', ready: { oid, at: isoOfMs(at) } }); },
    async watch(flags = {}, env = {}) {
      const ctx = { dir, env, now: new Date(t), cmd: 'node scripts/fleet.mjs' };
      return cmdWatch(ctx, flags, { clock: () => t, sleep: async (ms) => { t += ms; w.onSleep(t); } });
    },
    snapshot(flags = {}) { return w.watch(flags); },
    wait(cursor, flags = {}) { return w.watch({ ...flags, '--after': cursor }); },
  };
  return w;
}

const named = (items) => items.map((i) => `${i.kind}:${i.id}`);
const wait = (kind, ref, since = isoOfMs(T0)) => ({ kind, ref, since });

/** Each item kind: how a record comes to need the coordinator. */
const KINDS = {
  ready: (w) => w.ready('a'),
  'waiting on a person': (w) => w.put('a', { waitingOn: [wait('human', 'answer')] }),
  'waiting on a session': (w) => w.put('a', { waitingOn: [wait('session', 'b')] }),
  'lease ran out': (w) => w.put('a', { leaseExpiresAt: isoOfMs(T0 - MIN) }),
  finished: (w) => w.put('a', { state: 'done' }),
};

describe('each item kind wakes the watch once, and a cursor that holds it does not', () => {
  for (const [label, make] of Object.entries(KINDS)) {
    const kind = label.startsWith('waiting') ? 'waiting' : label === 'lease ran out' ? 'lease' : label;
    it(`${label}: new item exits "changed" and is named; held item does not`, async () => {
      const w = world();
      w.put('a');
      w.put('keep'); // stays live, so the control below reaches the time limit, not idle
      const before = await w.snapshot();
      make(w);
      const r = await w.wait(before.cursor, { '--minutes': '1' });
      assert.equal(r.outcome, 'changed');
      assert.deepEqual(named(r.fresh), [`${kind}:a`]);
      assert.match(r.text, /^ {2}NEW .* a\b/m);
      assert.equal(w.now(), T0, 'found at the first poll, without sleeping');
      const control = await w.wait(r.cursor, { '--minutes': '1' });
      assert.equal(control.outcome, 'limit');
      assert.deepEqual(control.fresh, []);
    });
  }

  it('ci, train and external waits are not items', async () => {
    const w = world();
    w.put('a', { waitingOn: [wait('ci', 'run-1'), wait('external', 'x'), wait('train', 't-20261230100000-abcd')] });
    assert.deepEqual((await w.snapshot()).items, []);
  });
});

describe('the cursor compares identity, not time', () => {
  it('a ready stamped before the coordinator\'s last read, but written after it, is reported', async () => {
    const w = world();
    w.put('a');
    w.put('b');
    w.ready('b');
    w.advance(10 * MIN);
    const before = await w.snapshot();
    w.ready('a', T0 - HOUR); // `ready` stamps the time the command started
    const r = await w.wait(before.cursor);
    assert.equal(r.outcome, 'changed');
    assert.deepEqual(named(r.fresh), ['ready:a']);
  });

  it('two chained waits over two workers: each is reported exactly once', async () => {
    const w = world();
    w.put('a');
    w.put('b');
    let cursor = (await w.snapshot()).cursor;
    const seen = [];
    let step = 0;
    w.onSleep = () => { step += 1; if (step === 2) w.ready('a'); if (step === 4) w.ready('b'); };
    for (let i = 0; i < 2; i += 1) {
      const r = await w.wait(cursor);
      assert.equal(r.outcome, 'changed');
      seen.push(...named(r.fresh));
      cursor = r.cursor;
    }
    assert.deepEqual(seen, ['ready:a', 'ready:b']);
    const quiet = await w.wait(cursor, { '--minutes': '1' });
    assert.equal(quiet.outcome, 'limit', 'neither is reported a second time');
  });

  it('a worker that finished before any read is listed an hour later, and not two days later', async () => {
    const w = world();
    w.put('a', { state: 'done' });
    w.advance(HOUR);
    assert.deepEqual(named((await w.snapshot()).items), ['finished:a']);
    w.advance(47 * HOUR);
    assert.deepEqual((await w.snapshot()).items, []);
  });

  it('an unchanged item reads the same twice, and is gone when its record changes', async () => {
    const w = world();
    w.put('a', { waitingOn: [wait('human', 'answer')] });
    const first = await w.snapshot();
    w.advance(5 * MIN);
    const second = await w.snapshot();
    assert.equal(second.cursor, first.cursor);
    assert.deepEqual(second.items, first.items);
    w.put('a', { waitingOn: [] });
    const third = await w.snapshot();
    assert.deepEqual(third.items, []);
    assert.equal(third.cursor, formatCursor([]));
  });
});

describe('--id', () => {
  it('an unrelated worker going ready is not reported, and does not hold idle off', async () => {
    const w = world();
    w.put('mine');
    w.put('other');
    const before = await w.snapshot({ '--id': ['mine'] });
    w.onSleep = () => w.ready('other');
    const limited = await w.wait(before.cursor, { '--id': ['mine'], '--minutes': '1' });
    assert.equal(limited.outcome, 'limit');
    assert.deepEqual(limited.items, []);
    w.onSleep = () => {};
    w.put('mine', { state: 'abandoned' });
    const done = await w.wait(before.cursor, { '--id': ['mine'] });
    const idle = await w.wait(done.cursor, { '--id': ['mine'] });
    assert.equal(idle.outcome, 'idle', '"other" is still live, and is not asked about');
  });

  it('a named worker that claims and goes ready in minute 40, with no message, is reported', async () => {
    const w = world();
    const start = await w.snapshot({ '--id': ['late'] });
    w.onSleep = (t) => { if (t === T0 + 40 * MIN) w.ready('late'); };
    const missing = await w.wait(start.cursor, { '--id': ['late'] });
    assert.deepEqual(named(missing.fresh), ['unregistered:late'], 'first it says the worker has not claimed');
    const r = await w.wait(missing.cursor, { '--id': ['late'] });
    assert.equal(r.outcome, 'changed');
    assert.deepEqual(named(r.fresh), ['ready:late']);
    assert.equal(w.now(), T0 + 40 * MIN);
  });

  it('a named worker that never claims keeps the watch open, and the time limit lists it as "no record yet"', async () => {
    const w = world();
    const start = await w.snapshot({ '--id': ['ghost'] });
    const missing = await w.wait(start.cursor, { '--id': ['ghost'] });
    const from = w.now();
    const r = await w.wait(missing.cursor, { '--id': ['ghost'] });
    assert.equal(r.outcome, 'limit');
    assert.equal(w.now(), from + 60 * MIN);
    assert.deepEqual(r.pending, ['ghost']);
    assert.match(r.text, /no record yet: ghost/);
  });

  it('the last named worker finishes during a watch: "changed" first, then "idle"', async () => {
    const w = world();
    w.put('last');
    const start = await w.snapshot({ '--id': ['last'] });
    w.onSleep = () => { w.onSleep = () => {}; w.put('last', { state: 'done', updatedAt: isoOfMs(w.now()) }); };
    const changed = await w.wait(start.cursor, { '--id': ['last'] });
    assert.equal(changed.outcome, 'changed');
    const next = await w.wait(changed.cursor, { '--id': ['last'] });
    assert.equal(next.outcome, 'idle');
    assert.match(next.text, /arm no watch/);
  });

  it('a named worker that outlasts its lease and then goes ready is reported both times, never "idle" between', async () => {
    const w = world();
    w.put('slow');
    const start = await w.snapshot({ '--id': ['slow'] });
    w.onSleep = () => { w.onSleep = () => {}; w.put('slow', { leaseExpiresAt: isoOfMs(w.now()) }); };
    const lapsed = await w.wait(start.cursor, { '--id': ['slow'] });
    assert.deepEqual(named(lapsed.fresh), ['lease:slow']);
    assert.doesNotMatch(lapsed.text, /arm no watch/);
    const at = w.now() + 30 * MIN;
    w.onSleep = (t) => { if (t === at) w.ready('slow'); };
    const r = await w.wait(lapsed.cursor, { '--id': ['slow'] });
    assert.equal(r.outcome, 'changed');
    assert.deepEqual(named(r.fresh), ['ready:slow']);
  });
});

describe('the watch ends by itself', () => {
  it('time limit: "limit" at --minutes, and the next command repeats --id and --minutes', async () => {
    const w = world();
    w.put('a');
    w.put('b');
    const start = await w.snapshot({ '--id': ['a', 'b'], '--minutes': '5' });
    const r = await w.wait(start.cursor, { '--id': ['a', 'b'], '--minutes': '5' });
    assert.equal(r.outcome, 'limit');
    assert.equal(w.now(), T0 + 5 * MIN);
    assert.equal(r.command, `node scripts/fleet.mjs watch --after ${r.cursor} --id a --id b --minutes 5`);
  });

  it('idle with --id: at once when every named worker is finished', async () => {
    const w = world();
    w.put('a', { state: 'done' });
    w.put('b', { state: 'abandoned' });
    const start = await w.snapshot({ '--id': ['a', 'b'] });
    const r = await w.wait(start.cursor, { '--id': ['a', 'b'] });
    assert.equal(r.outcome, 'idle');
    assert.equal(w.now(), T0);
  });

  it('an unnamed read before a launched worker claims says to name it, not just "arm no watch"', async () => {
    const r = await world().snapshot();
    assert.match(r.text, /has not claimed yet; then name it with --id/);
  });

  it('idle without --id: only after ten minutes with no live claim', async () => {
    const w = world();
    const start = await w.snapshot();
    const r = await w.wait(start.cursor);
    assert.equal(r.outcome, 'idle');
    assert.equal(w.now(), T0 + IDLE_QUIET_MS);
  });

  it('a live claim that appears restarts the ten minutes', async () => {
    const w = world();
    w.put('a', { leaseExpiresAt: isoOfMs(T0 - MIN) });
    const start = await w.snapshot(); // the cursor already holds the lease that ran out
    w.onSleep = (t) => {
      if (t === T0 + 5 * MIN) w.put('a', { leaseExpiresAt: isoOfMs(T0 + HOUR) });
      if (t === T0 + 6 * MIN) w.put('a', { leaseExpiresAt: isoOfMs(T0 - MIN) });
    };
    const r = await w.wait(start.cursor);
    assert.equal(r.outcome, 'idle');
    assert.equal(w.now(), T0 + 6 * MIN + IDLE_QUIET_MS);
  });
});

describe('a registry that cannot be read completely', () => {
  const bad = (w) => writeFile(w.dir, 'sessions/bad.json', '{ not json');

  it('three polls in a row: exit 1, "no longer watching", never a quiet "limit"', async () => {
    const w = world();
    w.put('a');
    const start = await w.snapshot();
    bad(w);
    const r = await w.wait(start.cursor, { '--minutes': '1' });
    assert.equal(r.code, 'error');
    assert.equal(r.ok, false);
    assert.match(r.reason, /no longer watching/);
    assert.equal(r.outcome, undefined);
    assert.equal(w.now(), T0 + 20_000);
  });

  it('two bad polls then a good one: the watch goes on', async () => {
    const w = world();
    w.put('a');
    const start = await w.snapshot();
    bad(w);
    let polls = 0;
    w.onSleep = () => { polls += 1; if (polls === 2) fs.unlinkSync(path.join(w.dir, 'sessions', 'bad.json')); };
    assert.equal((await w.wait(start.cursor, { '--minutes': '1' })).outcome, 'limit');
  });

  it('a snapshot exits 1 at once and prints no cursor', async () => {
    const w = world();
    bad(w);
    const r = await w.snapshot();
    assert.equal(r.code, 'error');
    assert.equal(r.cursor, undefined);
    assert.doesNotMatch(r.text, /cursor/);
  });
});

describe('usage errors', () => {
  it('a malformed cursor, minutes out of range and an empty id are refused as argv errors', async () => {
    const w = world();
    for (const flags of [{ '--after': '' }, { '--after': 'w1.xyz' }, { '--after': 'w2' }, { '--minutes': '0' },
      { '--minutes': '241' }, { '--minutes': '1.5' }, { '--id': [' '] }]) {
      await assert.rejects(() => w.watch(flags), { name: 'ArgvError' }, JSON.stringify(flags));
    }
  });
});

describe('through the CLI', () => {
  const fx = makeFleetRepo();
  const env = (extra = {}) => {
    const e = scrubbedEnv({ FLEET_TELEMETRY: 'off', ...extra });
    if (!extra.CLAUDECODE) delete e.CLAUDECODE; // this suite may itself run inside Claude Code
    return e;
  };
  const run = (args, extra) => runFleet(args, { cwd: fx.repo, env: env(extra) });
  // `ready` needs a commit the base lacks.
  git(['checkout', '-q', '-b', 'work'], fx.repo);
  commitFile(fx.repo, 'a.txt', 'work\n');
  const claimed = run(['claim', '--id', 'main', '--intent', 'x', '--paths', 'a.txt']);
  const marked = run(['ready', '--id', 'main']);

  it('records made by claim and ready are reported, and a fresh cursor exits "changed" at once', () => {
    assert.equal(claimed.status, 0, claimed.stdout + claimed.stderr);
    assert.equal(marked.status, 0, marked.stdout + marked.stderr);
    assert.equal(readSessions(fleetDirOf(fx.repo)).sessions[0].state, 'ready');
    const r = run(['watch', '--after', 'w1', '--id', 'main', '--minutes', '1', '--json']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.json.outcome, 'changed');
    assert.deepEqual(named(r.json.items), ['ready:main']);
    assert.match(r.json.command, /watch --after w1\.[0-9a-f]{12} --id main --minutes 1 --json$/);
  });

  it('with CLAUDECODE set the wait refuses (exit 3) and the snapshot still works, naming no waiting command', () => {
    const waiting = run(['watch', '--after', 'w1'], { CLAUDECODE: '1' });
    assert.equal(waiting.status, 3, waiting.stdout + waiting.stderr);
    assert.match(waiting.stdout, /REFUSED: .*CLAUDECODE/);
    assert.match(waiting.stdout, /VS Code terminal can inherit/, 'the one way an ordinary VS Code chat gets it');
    assert.doesNotMatch(waiting.stdout, /unset|Remove-Item|CLAUDECODE=/, 'never offers a way round it: in a real Claude shell the refusal is right');
    const snap = run(['watch'], { CLAUDECODE: '1' });
    assert.equal(snap.status, 0, snap.stdout + snap.stderr);
    assert.match(snap.stdout, /ready {10}main @ /);
    assert.match(snap.stdout, /^next: .*watch$/m);
  });

  it('a malformed cursor exits 2', () => {
    assert.equal(run(['watch', '--after', 'nonsense']).status, 2);
  });
});

describe('telemetry does not read a long watch as a slow command', () => {
  it('the waiting form has no latency budget; the snapshot keeps the default', () => {
    assert.equal(modeOf('watch', { '--after': 'w1' }), 'wait');
    assert.equal(modeOf('watch', {}), 'snapshot');
    const signal = (mode) => ({ verb: 'watch', mode, n: 20, error: 0, argv: 0, refused: 0, pending: 0, p95Ms: HOUR });
    const latency = (mode) => deriveWeaknesses({ goldenSignals: [signal(mode)] }, null).findings.filter((f) => f.signal === 'latency').length;
    assert.equal(latency('wait'), 0);
    assert.equal(latency('snapshot'), 1);
  });
});

describe('a named worker that never registers', () => {
  it('wakes the coordinator after a short grace, names it, and does not wake again on the same cursor', async () => {
    const w = world();
    const before = await w.snapshot({ '--id': ['ghost'] });
    const start = w.now();
    const r = await w.wait(before.cursor, { '--id': ['ghost'] });
    assert.equal(r.outcome, 'changed');
    assert.deepEqual(named(r.fresh), ['unregistered:ghost']);
    assert.match(r.text, /never registered +ghost/);
    assert.ok(w.now() - start <= 6 * MIN, 'well before the 60-minute limit');
    const again = await w.wait(r.cursor, { '--id': ['ghost'], '--minutes': '10' });
    assert.equal(again.outcome, 'limit');
    assert.deepEqual(again.fresh, []);
  });
});

describe('the unregistered grace survives re-arming', () => {
  it('counts from the first read across short waits', async () => {
    const w = world();
    let cursor = (await w.snapshot({ '--id': ['ghost'] })).cursor;
    const start = w.now();
    let r;
    for (let i = 0; i < 5; i += 1) {
      r = await w.wait(cursor, { '--id': ['ghost'], '--minutes': '2' });
      cursor = r.cursor;
      if (r.outcome === 'changed') break;
    }
    assert.equal(r.outcome, 'changed');
    assert.ok(w.now() - start <= 6 * MIN);
  });
});

describe('the unregistered grace starts when the record goes missing', () => {
  it('not from the start of the watch', async () => {
    const w = world();
    w.put('gone');
    const start = await w.snapshot({ '--id': ['gone'] });
    let droppedAt = 0;
    w.onSleep = (t) => { if (!droppedAt && t >= T0 + 20 * MIN) { for (const f of fs.readdirSync(w.dir, { recursive: true })) if (/gone-[0-9a-f]+\.json$/.test(String(f))) fs.rmSync(path.join(w.dir, String(f)), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); droppedAt = t; } };
    const r = await w.wait(start.cursor, { '--id': ['gone'] });
    assert.deepEqual(named(r.fresh), ['unregistered:gone'], `${r.outcome} ${fs.readdirSync(w.dir, { recursive: true })}`);
    assert.ok(w.now() - droppedAt >= 5 * MIN, `waited ${(w.now() - droppedAt) / MIN} min`);
    assert.ok(droppedAt > 0);
  });
});
