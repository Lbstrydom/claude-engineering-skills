/**
 * @fileoverview /fleet backlog cluster C3: the places where a failure read as success, or a safe input was refused.
 * Hermetic apart from the CLI envelope case (one `fleet` spawn) and the POSIX signal case (real processes).
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as L from '../scripts/lib/fleet/lease.mjs';
import { runUnderLease } from '../scripts/lib/fleet/lease-run.mjs';
import { leaseRunResult } from '../scripts/lib/fleet/lease-cmd.mjs';
import { endTurnWorkGone } from '../scripts/lib/fleet/lease-turns.mjs';
import { parseVerbArgs } from '../scripts/lib/fleet/argv.mjs';
import { stringToTier } from '../scripts/lib/fleet/config.mjs';
import { CANONICAL_GRANT, parseShipBatchGrant } from '../scripts/lib/fleet/coordinator-grant.mjs';
import { writeStackBase } from '../scripts/lib/fleet/stack-bases.mjs';
import { leaseOk as ok, repoOfAB as repoOf, pidAlive, killQuietly } from './helpers/fixtures.mjs';
import { requestsFor, acquirerFor } from './helpers/fleet-lease-world.mjs';
import { cleanupFleetRoots, tmpRoot } from './helpers/fleet-repo.mjs';

after(cleanupFleetRoots);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = { repoKey: 'aaaaaaaaaaaa', holder: 'sync-pr' };
const T = (hm) => new Date(`2026-10-15T${hm}:00.000Z`);
const probe = { scope: 'win32:box', isPidAlive: (pid) => pid === 4242 };
const q = requestsFor(repoOf);
const acq = acquirerFor(q, T, probe);
const run = (dir, job, log = () => {}) => runUnderLease({
  dir, identity: A, repo: repoOf(A), kind: 'gate', forMin: 30, pid: 4242, now: () => T('08:00'), probe,
  signals: { install: () => () => {} }, heartbeatMs: 0, hostGate: null, log,
}, job);

describe('lease run: a failed process-tree stop keeps the slot held', () => {
  it('does not release, and says how to free it by hand', async () => {
    const dir = tmpRoot('fleet-stopfail-');
    const lines = [];
    const res = await run(dir, async () => ({ code: null, signal: null, timedOut: true, stopFailed: ['force stop: access denied'] }), (s) => lines.push(s));
    assert.equal(L.readLease(dir).lease.heavy.token, res.token, 'the tree may still be running: the slot stays held');
    assert.deepEqual([res.released.ok, res.released.kept], [false, true]);
    assert.match(lines.join('\n'), /slot NOT released.*lease release --token/);
    const said = [];
    const verb = leaseRunResult(res, { say: (s) => said.push(s), cmd: 'x', timeoutMin: 1 });
    assert.equal(verb.ok, false);
    assert.match(said.join('\n'), /the slot is kept held until its lease expires/);
    assert.doesNotMatch(said.join('\n'), /released regardless/);
  });
  it('a nested run\'s failed stop keeps the OUTER run\'s slot held', async () => {
    const dir = tmpRoot('fleet-stopfail-nested-');
    const res = await run(dir, async ({ token }) => {
      await runUnderLease({ dir, identity: A, repo: repoOf(A), inheritedToken: token, now: () => T('08:00'), probe, signals: { install: () => () => {} }, hostGate: null, log: () => {} },
        async () => ({ stopFailed: ['force stop: access denied'] }));
      return { code: 0 };
    });
    assert.deepEqual([res.released.ok, res.released.kept], [false, true]);
    assert.match(res.released.reason, /in a nested run: force stop/);
    assert.equal(L.readLease(dir).lease.heavy.token, res.token);
  });
  const nested = (dir, token, job) => runUnderLease({ dir, identity: A, repo: repoOf(A), inheritedToken: token, now: () => T('08:00'), probe, signals: { install: () => () => {} }, hostGate: null, log: () => {} }, job);
  it('a nested failure that cannot be WRITTEN still keeps the slot: the mark was left before the job', async (t) => {
    const dir = tmpRoot('fleet-stopfail-nowrite-');
    const res = await run(dir, async ({ token }) => {
      await nested(dir, token, async () => {
        const real = fs.writeFileSync;
        t.mock.method(fs, 'writeFileSync', (file, ...rest) => { if (path.basename(String(file)).startsWith('nested-')) throw new Error('disk full'); return real(file, ...rest); });
        return { stopFailed: ['force stop: access denied'] };
      });
      t.mock.restoreAll();
      return { code: 0 };
    });
    assert.equal(res.released.kept, true);
    assert.match(res.released.reason, /has not reported/);
  });
  it('a nested job that THROWS keeps the slot even when the outer job swallows it', async () => {
    const dir = tmpRoot('fleet-nested-throw-');
    const res = await run(dir, async ({ token }) => { await assert.rejects(nested(dir, token, async () => { throw new Error('boom'); })); return { code: 0 }; });
    assert.equal(res.released.kept, true);
    assert.match(res.released.reason, /its job threw \(boom\)/);
  });
  it('a nested run registers inside the lease transaction that validates its token, and the owner reads marks inside its own', async () => {
    const dir = tmpRoot('fleet-nested-lock-');
    const seen = [];
    const marks = () => fs.readdirSync(dir).filter((n) => n.startsWith('nested-')).length;
    const transact = (d, fn, ...rest) => L.transactLease(d, (lease) => { const before = marks(); const out = fn(lease); seen.push([before, marks()]); return out; }, ...rest);
    await runUnderLease({ dir, identity: A, repo: repoOf(A), kind: 'gate', forMin: 30, pid: 4242, now: () => T('08:00'), probe, signals: { install: () => () => {} }, heartbeatMs: 0, hostGate: null, log: () => {}, transact },
      async ({ token }) => { await nested(dir, token, async () => ({ code: 0 })); return { code: 0 }; });
    const res = await run(dir, async ({ token }) => { await runUnderLease({ dir, identity: A, repo: repoOf(A), inheritedToken: token, now: () => T('08:00'), probe, signals: { install: () => () => {} }, hostGate: null, log: () => {}, transact }, async () => ({ code: 0 })); return { code: 0 }; });
    assert.equal(res.released.ok, true);
    assert.ok(seen.some(([before, after_]) => before === 0 && after_ === 1), 'the mark was made inside a transaction');
  });
  it('control: a clean nested run leaves no mark and the slot is released', async () => {
    const dir = tmpRoot('fleet-nested-ok-');
    const res = await run(dir, async ({ token }) => { await nested(dir, token, async () => ({ code: 0 })); return { code: 0 }; });
    assert.equal(res.released.ok, true);
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith('nested-')), []);
  });
  it('control: a clean stop still releases', async () => {
    const dir = tmpRoot('fleet-stopok-');
    const res = await run(dir, async () => ({ code: 0 }));
    assert.equal(res.released.ok, true);
    assert.equal(L.readLease(dir).lease.heavy, null);
  });
});

describe('work retired while its repo held the slot is applied by the plain release', () => {
  it('ends the turn on release', () => {
    const held = ok(acq(L.emptyLease(), A, { forMin: 30 }, '08:00'));
    const withTurn = { ...held, turn: { repoKey: A.repoKey, repo: repoOf(A), startedAt: T('08:00').toISOString(), endsAt: T('09:00').toISOString() } };
    const marked = endTurnWorkGone(withTurn, A.repoKey, T('08:05'));
    assert.equal(marked.deferred, 'holds-slot');
    const released = L.decideRelease(marked.lease, q(A, { token: held.heavy.token }), T('08:10'), probe);
    assert.equal(released.lease.turn, undefined);
    assert.equal(released.lease.workGone, undefined);
  });
});

describe('argv: what follows `lease run --` is the command\'s, not the verb\'s', () => {
  const long = Array.from({ length: 300 }, (_, i) => `a${i}`);
  it('accepts a command longer than the 256-positional cap', () => {
    assert.equal(parseVerbArgs('lease', ['run', '--', 'node', ...long]).positionals.length, 302);
  });
  it('still caps the verb\'s own positionals, and verbs that take no command', () => {
    assert.throws(() => parseVerbArgs('lease', ['run', ...long]), /positional/);
    assert.throws(() => parseVerbArgs('status', ['--', 'x']), /positional/);
  });
});

describe('config: an environment assignment is shell syntax', () => {
  it('keeps `NAME=value cmd` whole for a shell', () => {
    assert.deepEqual(stringToTier('NODE_ENV=test npm test'), { name: 'default', stage: 'pre-land', command: ['NODE_ENV=test npm test'], shell: true });
    assert.deepEqual(stringToTier('npm test --x=1').command, ['npm', 'test', '--x=1']);
  });
});

describe('standing grant: a fence marker inside a comment cannot unfence the grant', () => {
  it('refuses the input that paired a commented fence with a real one', () => {
    const text = `<!--\n\`\`\`\n-->\n\`\`\`\n-->\n\n${CANONICAL_GRANT}\n`;
    const r = parseShipBatchGrant(text);
    assert.equal(r.ok, false);
    assert.match(r.reason, /inside a code fence/);
  });
  it('refuses a grant wholly inside a comment that also holds a fence marker', () => {
    const r = parseShipBatchGrant(`<!--\n\`\`\`\n${CANONICAL_GRANT}\n-->\n`);
    assert.equal(r.ok, false);
    assert.match(r.reason, /inside an HTML comment/);
  });
  it('control: a fence marker inside a closed comment opens nothing, and a fence after it still pairs', () => {
    const r = parseShipBatchGrant(`<!-- note\n\`\`\`\nmore -->\n\n\`\`\`\ncode\n\`\`\`\n\n${CANONICAL_GRANT}\n`);
    assert.equal(r.ok, true, r.reason);
  });
});

describe('stack base: a failed write leaves no record behind', () => {
  it('never publishes a partial file that would read as already written', (t) => {
    const dir = tmpRoot('fleet-stackbase-');
    const real = fs.writeFileSync;
    t.mock.method(fs, 'writeFileSync', (file, data, opts) => { real(file, String(data).slice(0, 5), opts); throw new Error('disk full'); });
    const args = { id: 's1', gen: 1, base: 'main', oid: 'a'.repeat(40), at: '2026-10-15T08:00:00.000Z' };
    assert.throws(() => writeStackBase(dir, args), /disk full/);
    t.mock.restoreAll();
    assert.deepEqual(writeStackBase(dir, args), { created: true });
  });
});

describe('fleet --json: a thrown failure still answers on stdout', () => {
  it('emits an ok:false envelope for an argument error', () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'fleet.mjs'), 'status', '--json', '--nope'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, FLEET_TELEMETRY: 'off' },
    });
    assert.equal(r.status, 2);
    const out = JSON.parse(r.stdout);
    assert.deepEqual([out.ok, out.verb, out.code], [false, 'status', 'argv']);
    assert.match(out.error, /--nope/);
  });
  it('a `--json` after `--` belongs to the wrapped command', () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'fleet.mjs'), 'lease', 'run', '--nope', '--', 'node', '--json'], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, FLEET_TELEMETRY: 'off' },
    });
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
  });
});

describe('check supervisor: stopping it stops the hook it detached (POSIX)', () => {
  it('SIGTERM to the supervisor kills the hook', { skip: process.platform === 'win32' }, async () => {
    const dir = tmpRoot('fleet-sigterm-');
    const pids = path.join(dir, 'pids');
    const hook = path.join(dir, 'hook.cjs');
    fs.writeFileSync(hook, `require('node:fs').writeFileSync(${JSON.stringify(pids)}, process.ppid + ' ' + process.pid); setTimeout(() => {}, 60000);`);
    const checks = pathToFileURL(path.join(ROOT, 'scripts', 'lib', 'fleet', 'checks.mjs')).href;
    const caller = spawn(process.execPath, ['--input-type=module', '-e',
      `import { spawnExec } from ${JSON.stringify(checks)}; spawnExec([process.execPath, ${JSON.stringify(hook)}], { cwd: ${JSON.stringify(dir)}, input: '{}', timeoutMs: 60000 });`], { stdio: 'ignore' });
    const until = async (cond) => { const end = Date.now() + 10000; while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); return cond(); };
    let supervisor; let hookPid;
    try {
      assert.ok(await until(() => fs.existsSync(pids) && fs.readFileSync(pids, 'utf8').includes(' ')));
      [supervisor, hookPid] = fs.readFileSync(pids, 'utf8').split(' ').map(Number);
      process.kill(supervisor, 'SIGTERM');
      assert.ok(await until(() => !pidAlive(hookPid)), 'the hook outlived its supervisor');
    } finally {
      for (const p of [hookPid, supervisor, caller.pid]) if (p) killQuietly(p);
    }
  });
});
