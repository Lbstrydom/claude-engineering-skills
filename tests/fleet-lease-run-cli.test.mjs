/**
 * @fileoverview `fleet lease run -- <cmd>` through the REAL CLI with REAL child processes (plan D7): the command's exit code
 * comes back, a refused acquire never runs the command, a wait in the queue works, the process TREE is stopped, and the slot is
 * free afterwards. Also `runChild` directly (timeout, abort, a command that cannot start).
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { cleanupFleetRoots, runFleetAsync, FLEET_CLI } from './helpers/fleet-repo.mjs';
import { deadPid, world } from './helpers/fleet-lease-world.mjs';
import { currentScope } from '../scripts/lib/fleet/lease.mjs';
import { runChild, stopTree } from '../scripts/lib/fleet/lease-spawn.mjs';
import { readProcessTable } from '../scripts/lib/fleet/lease-cpu.mjs';
import { pidAlive as alive } from './helpers/fixtures.mjs';

after(cleanupFleetRoots);
const tmpDirs = [];
after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

const NODE = process.execPath;
const POSIX = process.platform !== 'win32';
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-run-cli-')); tmpDirs.push(d); return d; };
/** A published --outcome-file record, minus its random invocation id (checked for shape). */
const outcomeOf = (p) => { const { invocation, ...rest } = JSON.parse(fs.readFileSync(p, 'utf8')); assert.match(invocation, /^[0-9a-f]{16}$/); return rest; };
const until = async (fn, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

describe('lease run: exit codes and the refused acquire', () => {
  it('returns the command\'s exit code, passes its argv verbatim, and leaves the slot free', () => {
    const w = world();
    const r = w.runA(['lease', 'run', '--for', '5', '--', NODE, '-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)));process.exit(7)', 'a b', '--flag', "x'y"]);
    assert.equal(r.status, 7, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), ['a b', '--flag', "x'y"], 'the child owns stdout and its argv arrives untouched');
    assert.equal(w.read().heavy, null);
    const kinds = w.read().journal.map((e) => e.kind);
    assert.ok(kinds.indexOf('acquired') < kinds.indexOf('released'));
  });

  it('REFUSED means the command did NOT run: exit 75, a marker file is never written, stderr says so, and --wait 0 does NOT queue', () => {
    const w = world();
    assert.equal(w.runB(['lease', 'acquire', '--for', '30']).status, 0);
    const marker = path.join(tmp(), 'ran.txt');
    const before = w.read().waiters ?? [];
    const r = w.runA(['lease', 'run', '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`]);
    assert.equal(r.status, 75, r.stdout + r.stderr);
    assert.equal(fs.existsSync(marker), false, 'the 2026-10-14 incident: a refused acquire must never run the command');
    assert.match(r.stderr, /REFUSED \(held\)/);
    assert.match(r.stderr, /The command did NOT run/);
    assert.match(r.stderr, /Not queued/);
    assert.deepEqual(w.read().waiters ?? [], before, 'a zero-wait refusal leaves the waiter queue unchanged');
    assert.equal(w.read().heavy.holder, 'main', 'the other repo\'s slot is untouched');
    // Positive control: the same command with the slot free runs.
    assert.equal(w.runB(['lease', 'release']).status, 0);
    assert.equal(w.runA(['lease', 'run', '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`]).status, 0);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'ran');
  });

  it('waits in the queue (--wait) and runs once the holder releases', async () => {
    const w = world();
    assert.equal(w.runB(['lease', 'acquire', '--for', '30']).status, 0);
    const marker = path.join(tmp(), 'ran.txt');
    const running = runFleetAsync(['lease', 'run', '--wait', '2', '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`], { cwd: w.a.repo, env: w.env({ FLEET_LEASE_POLL_MS: '300' }) });
    assert.equal(await until(() => w.read().waiters?.length === 1), true, 'it queued while the other repo held the slot');
    assert.equal(fs.existsSync(marker), false);
    assert.equal(w.runB(['lease', 'release', '--end-turn']).status, 0);
    const r = await running;
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'ran');
    assert.equal(w.read().heavy, null);
  });

  it('a wait that runs out is still a refusal: exit 75 and no command', async () => {
    const w = world();
    assert.equal(w.runB(['lease', 'acquire', '--for', '30']).status, 0);
    const marker = path.join(tmp(), 'ran.txt');
    const r = await runFleetAsync(['lease', 'run', '--wait', '1', '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`], { cwd: w.a.repo, env: w.env({ FLEET_LEASE_POLL_MS: '400' }), timeoutMs: 120_000 });
    assert.equal(r.status, 75);
    assert.equal(fs.existsSync(marker), false);
  });

  it('argument errors are exit 2 before anything is acquired: --json, no --, nothing after --, bad numbers', () => {
    const w = world();
    assert.equal(w.runA(['lease', 'run', '--json', '--', NODE, '-v']).status, 2);
    assert.equal(w.runA(['lease', 'run', NODE, '-v']).status, 2);
    assert.equal(w.runA(['lease', 'run', '--']).status, 2);
    assert.equal(w.runA(['lease', 'run', '--wait', '9999', '--', NODE, '-v']).status, 2);
    assert.equal(w.runA(['lease', 'run', '--timeout', '0', '--', NODE, '-v']).status, 2);
    assert.equal(fs.existsSync(w.leaseFile), false, 'nothing was acquired or written');
  });

  it('a command that cannot start is 127, the slot is freed, and --end-turn yields the turn', () => {
    const w = world();
    const r = w.runA(['lease', 'run', '--end-turn', '--', 'definitely-not-a-command-xyz-123']);
    assert.equal(r.status, 127, r.stderr);
    assert.match(r.stderr, /could not start/);
    assert.equal(w.read().heavy, null);
    assert.equal(w.read().turn, undefined);
  });
});

/** A script for the outer run's child: it runs `fleet lease run -- <write marker>` and exits with that run's code. */
const nestedScript = (marker, { dropToken = false, thenExit } = {}) => [
  "const {spawnSync}=require('child_process');",
  `const env={...process.env};${dropToken ? 'delete env.FLEET_LEASE_RUN_TOKEN;' : ''}`,
  `const r=spawnSync(process.execPath,[${JSON.stringify(FLEET_CLI)},'lease','run','--end-turn','--',process.execPath,'-e',${JSON.stringify(`require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`)}],{env,stdio:'inherit'});`,
  `process.exit(${thenExit === undefined ? 'r.status' : thenExit});`,
].join('');

describe('lease run: a lease run inside a leased command (re-entry by the live token)', () => {
  it('passes through with the LIVE token: the inner command runs, ONE acquire and ONE release, and the inner run says why', () => {
    const w = world();
    const marker = path.join(tmp(), 'inner.txt');
    const r = w.runA(['lease', 'run', '--for', '10', '--', NODE, '-e', nestedScript(marker)]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'ran');
    assert.match(r.stderr, /running inside the lease this process tree already holds/);
    assert.match(r.stderr, /--end-turn do not apply here/);
    const kinds = w.read().journal.map((e) => e.kind);
    assert.equal(kinds.filter((k) => k === 'acquired').length, 1, kinds.join(','));
    assert.equal(kinds.filter((k) => k === 'released').length, 1);
    assert.equal(w.read().heavy, null, 'the OUTER run released it');
    assert.ok(fs.statSync(marker).mtimeMs <= fs.statSync(w.leaseFile).mtimeMs, 'the release came after the nested command finished');
  });

  it('positive control: the same nested run WITHOUT the token is refused (held), never runs, and --outcome-file still says the OUTER command ran', () => {
    const w = world();
    const marker = path.join(tmp(), 'inner.txt');
    const outcome = path.join(tmp(), 'outcome.json');
    const r = w.runA(['lease', 'run', '--outcome-file', outcome, '--', NODE, '-e', nestedScript(marker, { dropToken: true })]);
    assert.equal(r.status, 75, 'the child propagated its nested refusal');
    assert.equal(fs.existsSync(marker), false);
    assert.match(r.stderr, /REFUSED \(held\)[\s\S]*The command did NOT run/, 'the nested run\'s marker reaches the same stderr');
    assert.deepEqual(outcomeOf(outcome), { v: 1, state: 'done', ran: true, outcome: 'ran', exitCode: 75, released: true }, 'the file names THIS invocation: its command ran');
  });

  it('a nested run\'s --outcome-file says nested, released:null - it released nothing of its own', () => {
    const w = world();
    const inner = path.join(tmp(), 'inner.json');
    const script = [
      "const {spawnSync}=require('child_process');",
      `const r=spawnSync(process.execPath,[${JSON.stringify(FLEET_CLI)},'lease','run','--outcome-file',${JSON.stringify(inner)},'--',process.execPath,'-e','0'],{stdio:'inherit'});`,
      'process.exit(r.status);',
    ].join('');
    const r = w.runA(['lease', 'run', '--', NODE, '-e', script]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(outcomeOf(inner), { v: 1, state: 'done', ran: true, outcome: 'ran', exitCode: 0, nested: true, released: null });
  });

  it('a stale token in the environment reads as unleased: the run acquires and releases its own lease', () => {
    const w = world();
    const marker = path.join(tmp(), 'ran.txt');
    const r = w.runA(['lease', 'run', '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`], { FLEET_LEASE_RUN_TOKEN: 'abcdefabcdefabcd' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /inherited lease token was not honoured/);
    assert.equal(w.read().journal.filter((e) => e.kind === 'acquired').length, 1);
    assert.equal(w.read().heavy, null);
  });
});

describe('lease run: outcomes - bad-request, the child\'s own 75, and --outcome-file', () => {
  it('a bad --kind or --priority is the argument error (exit 2): nothing runs, nothing is written, never REFUSED', () => {
    const w = world();
    const marker = path.join(tmp(), 'ran.txt');
    const outcome = path.join(tmp(), 'outcome.json');
    for (const flag of [['--kind', 'bogus'], ['--priority', 'urgent']]) {
      const r = w.runA(['lease', 'run', ...flag, '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`]);
      assert.equal(r.status, 2, flag.join(' ') + r.stderr);
      assert.doesNotMatch(r.stderr, /REFUSED|did NOT run/);
    }
    const r = w.runA(['lease', 'run', '--kind', 'bogus', '--outcome-file', outcome, '--', NODE, '-e', '0']);
    assert.equal(r.status, 2);
    assert.deepEqual(outcomeOf(outcome), { v: 1, state: 'done', ran: false, outcome: 'bad-request', code: 'bad-request', exitCode: 2 });
    assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.existsSync(w.leaseFile), false, 'nothing acquired or queued');
  });

  it('a command that runs and exits 75 (or 70) itself stays the command\'s result: no REFUSED line, the slot released, ran:true', () => {
    const w = world();
    for (const code of [75, 70]) {
      const outcome = path.join(tmp(), 'outcome.json');
      const r = w.runA(['lease', 'run', '--outcome-file', outcome, '--', NODE, '-e', `process.exit(${code})`]);
      assert.equal(r.status, code);
      assert.doesNotMatch(r.stderr, /REFUSED|did NOT run/);
      assert.equal(w.read().heavy, null);
      assert.deepEqual(outcomeOf(outcome), { v: 1, state: 'done', ran: true, outcome: 'ran', exitCode: code, released: true });
    }
  });

  it('--outcome-file: a refusal records ran:false; a command that PRINTS the marker still ran; an existing path is refused untouched', () => {
    const w = world();
    const o1 = path.join(tmp(), 'o.json');
    const printer = w.runA(['lease', 'run', '--outcome-file', o1, '--', NODE, '-e', "process.stderr.write('fleet lease run: The command did NOT run.\\n');process.exit(75)"]);
    assert.equal(printer.status, 75);
    assert.equal(JSON.parse(fs.readFileSync(o1, 'utf8')).ran, true, 'text on stderr is not the channel; the file is');
    assert.equal(w.runB(['lease', 'acquire', '--for', '30']).status, 0);
    const o2 = path.join(tmp(), 'o.json');
    const refused = w.runA(['lease', 'run', '--outcome-file', o2, '--', NODE, '-e', '0']);
    assert.equal(refused.status, 75);
    assert.deepEqual(outcomeOf(o2), { v: 1, state: 'done', ran: false, outcome: 'not-granted', code: 'held', exitCode: 75 });
    const stale = path.join(tmp(), 'old.json');
    fs.writeFileSync(stale, 'an earlier run');
    const marker = path.join(tmp(), 'ran.txt');
    const again = w.runA(['lease', 'run', '--outcome-file', stale, '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`]);
    assert.equal(again.status, 2);
    assert.match(again.stderr, /already exists; pass a fresh path/);
    assert.equal(fs.readFileSync(stale, 'utf8'), 'an earlier run', 'never removed or overwritten');
    assert.equal(fs.existsSync(marker), false);
  });
});

describe('lease run: --outcome-file reservation and start failures', () => {
  it('the path is RESERVED for the whole run: a second run given the same path while the first runs is exit 2 and never runs; the first publishes its own record', () => {
    const w = world();
    const shared = path.join(tmp(), 'shared.json');
    const marker = path.join(tmp(), 'inner.txt');
    const inner = [
      "const {spawnSync}=require('child_process');",
      `const r=spawnSync(process.execPath,[${JSON.stringify(FLEET_CLI)},'lease','run','--outcome-file',${JSON.stringify(shared)},'--',process.execPath,'-e',${JSON.stringify(`require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`)}],{stdio:'inherit'});`,
      "process.exit(r.status===2?0:9);",
    ].join('');
    const r = w.runA(['lease', 'run', '--outcome-file', shared, '--', NODE, '-e', inner]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /already exists; pass a fresh path/);
    assert.equal(fs.existsSync(marker), false, 'the second run never ran');
    assert.deepEqual(outcomeOf(shared), { v: 1, state: 'done', ran: true, outcome: 'ran', exitCode: 0, released: true }, 'the record is the FIRST run');
  });

  it('a reservation replaced mid-run is left as found: the runner refuses to publish over it and says so', () => {
    const w = world();
    const o = path.join(tmp(), 'o.json');
    const r = w.runA(['lease', 'run', '--outcome-file', o, '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(o)}, '{"v":1,"state":"done","ran":true}')`]);
    assert.equal(r.status, 0);
    assert.match(r.stderr, /no longer holds this run's reservation/);
    assert.equal(fs.readFileSync(o, 'utf8'), '{"v":1,"state":"done","ran":true}');
  });

  it('a command that cannot start did NOT run: exit 127, outcome not-started, ran:false', () => {
    const w = world();
    const o = path.join(tmp(), 'o.json');
    const r = w.runA(['lease', 'run', '--outcome-file', o, '--', 'definitely-not-a-command-xyz-123']);
    assert.equal(r.status, 127);
    assert.deepEqual(outcomeOf(o), { v: 1, state: 'done', ran: false, outcome: 'not-started', exitCode: 127 });
  });

  it('an outcome path that cannot be created (its parent is a file) is an argument error before anything runs', () => {
    const w = world();
    const marker = path.join(tmp(), 'ran.txt');
    const notADir = path.join(tmp(), 'plain-file');
    fs.writeFileSync(notADir, 'x');
    const r = w.runA(['lease', 'run', '--outcome-file', path.join(notADir, 'o.json'), '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /cannot be created/);
    assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.existsSync(w.leaseFile), false);
  });
});

describe('a nested run command: the enclosing group, and a tree-walking stop (POSIX)', () => {
  it('ownGroup:false spawns into the calling group and its stops ask for a tree walk; by default a group of its own', async () => {
    const seen = [];
    for (const ownGroup of [undefined, false]) {
      const child = new EventEmitter(); child.pid = 4321;
      const ac = new AbortController();
      const stops = [];
      const done = runChild({ cmd: 'x', args: [], platform: 'linux', exists: () => true, signal: ac.signal, graceMs: 5, ...(ownGroup === undefined ? {} : { ownGroup }), spawn: (c, a2, o) => { seen.push(o.detached); return child; }, stop: (pid, o) => { stops.push(Boolean(o.tree)); return { ok: true }; } });
      ac.abort();
      await new Promise((r) => setTimeout(r, 20));
      child.emit('close', null, 'SIGTERM');
      await done;
      assert.ok(stops.length >= 2 && stops.every((x) => x === (ownGroup === false)), JSON.stringify(stops));
    }
    assert.deepEqual(seen, [true, false]);
  });

  it('stopTree tree mode: descendants deepest first then the root; a later call still reaches them after the root is gone', () => {
    const table = [{ pid: 10, ppid: 1 }, { pid: 11, ppid: 10 }, { pid: 12, ppid: 11 }, { pid: 13, ppid: 10 }, { pid: 99, ppid: 1 }].map((r) => ({ ...r, startedAt: '2026-11-28T10:00:00Z' }));
    const killed = [];
    const kill = (p, s) => { killed.push([p, s]); };
    const known = new Map();
    assert.deepEqual(stopTree(10, { tree: true, known, platform: 'linux', readTable: () => table, kill }), { ok: true });
    assert.deepEqual(killed.map((k) => k[0]).sort(), [10, 11, 12, 13], 'never pid 99, which is not in the tree');
    assert.equal(killed[killed.length - 1][0], 10, 'the root last');
    assert.ok(killed.findIndex((k) => k[0] === 12) < killed.findIndex((k) => k[0] === 11), 'deepest first');
    killed.length = 0;
    // the root has exited: the table no longer has it, yet the forced call reaches what was found earlier
    const gone = (p, s) => { if (p === 10) { const e = new Error('gone'); e.code = 'ESRCH'; throw e; } killed.push([p, s]); };
    assert.deepEqual(stopTree(10, { tree: true, known, force: true, rootAlive: false, platform: 'linux', readTable: () => table.filter((r) => r.pid !== 10), kill: gone }), { ok: true });
    assert.deepEqual(killed.map((k) => k[0]).sort(), [11, 12, 13]);
    assert.ok(killed.every((k) => k[1] === 'SIGKILL'));
  });

  it('stopTree tree mode never signals a REUSED pid, and extends the walk from every known process still alive', () => {
    const at = (s) => `2026-11-28T10:00:${String(s).padStart(2, '0')}.000Z`;
    const first = [{ pid: 10, ppid: 1, startedAt: at(0) }, { pid: 11, ppid: 10, startedAt: at(1) }, { pid: 12, ppid: 10, startedAt: at(2) }];
    const known = new Map();
    const killed = [];
    stopTree(10, { tree: true, known, platform: 'linux', readTable: () => first, kill: (p) => { killed.push(p); } });
    killed.length = 0;
    // root gone; 11 exited and its pid now names an unrelated process started 30 s later; 12 still lives (start read 1 s off) and has a new child 14
    const later = [{ pid: 11, ppid: 1, startedAt: at(31) }, { pid: 12, ppid: 1, startedAt: at(3) }, { pid: 14, ppid: 12, startedAt: at(40) }];
    const r = stopTree(10, { tree: true, known, force: true, rootAlive: false, platform: 'linux', readTable: () => later, kill: (p) => { killed.push(p); } });
    assert.deepEqual(r, { ok: true });
    assert.ok(!killed.includes(11), 'a reused pid is never killed');
    assert.ok(!killed.includes(10), 'nor a reaped root');
    assert.deepEqual(killed.sort(), [12, 14], 'the surviving descendant and the child it started since');
  });

  it('stopTree tree mode: a REAPED root is never signalled nor walked from (its pid may be reused); an unreadable table signals nothing remembered', () => {
    const startedAt = '2026-11-28T10:00:00Z';
    const known = new Map([[11, startedAt]]);
    const killed = [];
    const reusedRootTable = [{ pid: 10, ppid: 1 }, { pid: 50, ppid: 10 }, { pid: 11, ppid: 1, startedAt }];
    stopTree(10, { tree: true, known, rootAlive: false, force: true, platform: 'linux', readTable: () => reusedRootTable, kill: (p) => { killed.push(p); } });
    assert.deepEqual(killed, [11], 'neither the reused root 10 nor its unrelated child 50');
    killed.length = 0;
    const r = stopTree(10, { tree: true, known: new Map([[11, null]]), rootAlive: true, force: true, platform: 'linux', readTable: () => null, kill: (p) => { killed.push(p); } });
    assert.deepEqual(killed, [10], 'only the live root: remembered pids are not signalled unverified');
    assert.equal(r.ok, false);
  });

  it('stopTree tree mode never reports a quiet ok: an unreadable table or a kill that fails says so', () => {
    const r1 = stopTree(10, { tree: true, force: true, platform: 'linux', readTable: () => null, kill: () => {} });
    assert.equal(r1.ok, false);
    assert.match(r1.why, /process table could not be read, so only the root \(10\) was signalled/);
    const eperm = () => { const e = new Error('no'); e.code = 'EPERM'; throw e; };
    const r2 = stopTree(10, { tree: true, platform: 'linux', readTable: () => [{ pid: 10, ppid: 1 }], kill: eperm });
    assert.equal(r2.ok, false);
    assert.match(r2.why, /SIGTERM failed for 10 \(EPERM\)/);
  });

  it('real processes (POSIX): a command that is not a group leader still has its grandchild stopped', { skip: process.platform === 'win32' && 'POSIX process groups' }, async () => {
    const pidFile = path.join(tmp(), 'g.pid');
    const script = `const {spawn}=require('child_process');const g=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(g.pid));setInterval(()=>{},1000)`;
    const ac = new AbortController();
    const done = runChild({ cmd: NODE, args: ['-e', script], ownGroup: false, signal: ac.signal, graceMs: 500, stdio: 'ignore' });
    assert.equal(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').length > 0), true);
    const g = Number(fs.readFileSync(pidFile, 'utf8'));
    ac.abort();
    await done;
    assert.equal(await until(() => !alive(g), 10_000), true, 'the grandchild is gone');
  });
});

describe('a bad look at the process table must not orphan the tree', () => {
  const at = (sec) => `2026-12-24T10:00:${String(sec).padStart(2, '0')}.000Z`;
  const root = [{ pid: 10, ppid: 1, startedAt: at(0) }, { pid: 11, ppid: 10, startedAt: at(1) }];
  const noRoot = [{ pid: 11, ppid: 10, startedAt: at(1) }, { pid: 99, ppid: 1 }];
  /** One stop: the signals it sent, how many looks it took. `alive` are the pids that still exist when probed with signal 0. */
  const stopOnce = (table, { alive: living = [], ...o } = {}) => {
    const sent = []; let looks = 0;
    const kill = (p, sig) => {
      if (sig !== 0) { sent.push(p); return; }
      if (!living.includes(p)) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    };
    const r = stopTree(10, { tree: true, platform: 'linux', readTable: () => { looks++; if (table === 'throws') throw new Error('ps'); return table; }, kill, ...o });
    return { r, sent, looks };
  };

  it('a look that fails or misses the live root signals NOTHING before the grace is over, and asks for another', () => {
    for (const bad of [null, 'throws', noRoot]) {
      const { r, sent, looks } = stopOnce(bad, { known: new Map([[11, null]]) });
      assert.deepEqual([sent, looks, r.ok, r.retry], [[], 1, false, true], JSON.stringify(bad));
      assert.match(r.why, /nothing was signalled; its workers may still be running/);
    }
    assert.deepEqual(stopOnce(root), { r: { ok: true }, sent: [11, 10], looks: 1 }, 'control: a good look stops the tree');
  });

  it('the forced stop on a bad look signals only the root, says workers may still run, and is final', () => {
    for (const bad of [null, noRoot]) {
      const { r, sent } = stopOnce(bad, { force: true, known: new Map([[11, null]]) });
      assert.deepEqual([sent, r.ok, r.retry], [[10], false, undefined]);
      assert.match(r.why, /only the root \(10\) was signalled; its workers may still be running/);
    }
  });

  it('a known worker the look lacks but which still exists is reported and kept, not signalled; one that is gone is dropped', () => {
    const known = new Map([[11, at(1)], [12, at(1)]]);
    const partial = [{ pid: 11, ppid: 1, startedAt: at(1) }];
    const o = { force: true, rootAlive: false, known };
    const { r, sent } = stopOnce(partial, { ...o, alive: [12] });
    assert.deepEqual([sent, r.ok, r.retry, [...known.keys()]], [[11], false, true, [11, 12]]);
    assert.match(r.why, /did not identify 12, found earlier and still present/);
    assert.deepEqual(stopOnce(partial, o).r, { ok: true });
    assert.deepEqual([...known.keys()], [11]);
  });

  it('a remembered worker whose start time cannot be compared is reported, not signalled; under the live root it needs no comparison', () => {
    for (const [seenAt, startedAt] of [[at(1), null], [null, at(1)], [at(1), 'garbage']]) {
      const table = [{ pid: 11, ppid: 1, startedAt }];
      const { r, sent } = stopOnce(table, { force: true, rootAlive: false, known: new Map([[11, seenAt]]) });
      assert.deepEqual([sent, r.ok, r.retry], [[], false, true], `${seenAt} / ${startedAt}`);
    }
    const live = stopOnce([{ pid: 10, ppid: 1 }, { pid: 11, ppid: 10 }], { force: true, known: new Map([[11, null]]) });
    assert.deepEqual([live.r, live.sent], [{ ok: true }, [11, 10]]);
  });

  /** A fake child whose stops take `looks` in turn (the last repeats); a signal to the root closes it after `exitMs`. */
  const runFake = async (looks, { exitMs = 5, exitsItself = false, ...o } = {}) => {
    const child = new EventEmitter(); child.pid = 10;
    const sent = []; let n = 0; let gone = false;
    const close = () => setTimeout(() => { if (gone) return; gone = true; child.emit('exit', null, 'SIGTERM'); child.emit('close', null, 'SIGTERM'); }, exitMs);
    const kill = (p, sig) => {
      if (sig === 0) return;
      sent.push([p, sig]); if (p === 10) close();
    };
    const ac = new AbortController();
    const done = runChild({ cmd: 'x', platform: 'linux', exists: () => true, ownGroup: false, signal: ac.signal, graceMs: 1_500, abandonMs: 1_000, spawn: () => child,
      stop: (pid, opts) => stopTree(pid, { ...opts, platform: 'linux', kill, readTable: () => looks[Math.min(n++, looks.length - 1)] }), ...o });
    ac.abort();
    if (exitsItself) close();
    return { r: await done, sent, n };
  };

  it('runChild looks again until the root is shown; a stop that then works is not a failure', async () => {
    const gone = [{ pid: 99, ppid: 1 }];
    const known = [{ pid: 11, ppid: 1, startedAt: at(1) }];
    const { r, sent } = await runFake([null, noRoot, root, known, gone]);
    assert.equal(r.stopFailed, undefined, JSON.stringify(r.stopFailed));
    assert.deepEqual(sent.slice(0, 2), [[11, 'SIGTERM'], [10, 'SIGTERM']], 'the worker first, and nothing before the root was shown');
  });

  it('runChild: when no look ever shows the root it is force-stopped alone at the end of the grace, and reported', async () => {
    const t0 = Date.now();
    const { r, sent, n } = await runFake([noRoot]);
    assert.ok(Date.now() - t0 >= 1_400, 'not before the grace is over');
    assert.ok(n >= 3, `looked again (${n})`);
    assert.deepEqual(sent[0], [10, 'SIGKILL']);
    assert.ok(!sent.some(([p]) => p === 99), 'a stranger is never signalled');
    assert.ok(r.stopFailed.some((w) => /only the root \(10\) was signalled; its workers may still be running/.test(w)), JSON.stringify(r.stopFailed));
  });

  it('runChild: a command that exits before any look showed it is never a quiet stop', async () => {
    const { r, sent } = await runFake([null], { exitsItself: true });
    assert.deepEqual(sent, []);
    assert.ok(r.stopFailed?.some((w) => /exited before any look at the process table showed it/.test(w)), JSON.stringify(r));
  });

  it('runChild: the sweep after the root closed looks again too, and force-stops the worker the bad look hid', async () => {
    const hidden = [{ pid: 99, ppid: 1 }];
    const { r, sent } = await runFake([root, null, hidden, [{ pid: 11, ppid: 1, startedAt: at(1) }]]);
    assert.equal(r.stopFailed, undefined, JSON.stringify(r.stopFailed));
    assert.deepEqual(sent.at(-1), [11, 'SIGKILL']);
    const never = await runFake([root, hidden]);
    assert.ok(never.r.stopFailed.some((w) => /did not identify 11/.test(w)), 'and it is reported when no look ever shows it');
  });

  it('slow looks do not stack past the grace: a look before the deadline is capped by what is left of it', async () => {
    const child = new EventEmitter(); child.pid = 10;
    const caps = []; const t0 = Date.now(); let killedAt = 0;
    const readTable = (ms) => { caps.push(ms); const end = Date.now() + ms; while (Date.now() < end) { /* a ps that hangs until its timeout */ } return null; };
    const kill = (p, sig) => { if (p === 10 && sig === 'SIGKILL') { killedAt = Date.now() - t0; child.emit('exit', null, sig); child.emit('close', null, sig); } };
    const ac = new AbortController();
    const done = runChild({ cmd: 'x', platform: 'linux', exists: () => true, ownGroup: false, signal: ac.signal, graceMs: 2_000, spawn: () => child,
      stop: (pid, o) => stopTree(pid, { ...o, lookMs: o.force ? 100 : o.lookMs, platform: 'linux', kill, readTable }) });
    ac.abort();
    const r = await done;
    assert.ok(caps[0] > 1_000 && caps[0] <= 2_000, `the first look is capped by the grace (${caps})`);
    assert.ok(killedAt < 4_500, `the root was forced ${killedAt} ms after the stop`);
    assert.ok(r.stopFailed.length > 0);
  });

  it('a pid that names another process on the acting look is not signalled, whatever earlier looks said', async () => {
    const first = [{ pid: 10, ppid: 1, startedAt: at(0) }, { pid: 11, ppid: 10, startedAt: at(1) }];
    const { r, sent } = await runFake([first, null, [{ pid: 11, ppid: 1, startedAt: at(40) }]]);
    assert.equal(r.stopFailed, undefined);
    assert.deepEqual(sent, [[11, 'SIGTERM'], [10, 'SIGTERM']], 'no SIGKILL to the reused pid 11');
  });

  for (const [name, spoil] of [['fail', () => null], ['miss the root', (rows, pid) => rows.filter((r) => r.pid !== pid)]]) {
    it(`real processes: the worker is stopped although the first looks ${name}`, async () => {
      const pidFile = path.join(tmp(), 'w.pid');
      // detached: on Windows a plain child dies with its parent, which would hide an orphan
      const script = `const g=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore',detached:true});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(g.pid));setTimeout(()=>{},60000)`;
      const ac = new AbortController(); let reads = 0;
      const readTable = (pid) => () => { const rows = readProcessTable(); return reads++ < 2 ? (rows && spoil(rows, pid)) : rows; };
      const done = runChild({ cmd: NODE, args: ['-e', script], ownGroup: false, signal: ac.signal, graceMs: 30_000, stdio: 'ignore', platform: 'linux',
        stop: (pid, o) => stopTree(pid, { ...o, platform: 'linux', readTable: readTable(pid) }) });
      let worker = 0;
      try {
        assert.equal(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').length > 0), true);
        worker = Number(fs.readFileSync(pidFile, 'utf8'));
        assert.equal(alive(worker), true, 'vacuous-pass guard: the worker runs before the stop');
        ac.abort();
        const r = await done;
        assert.equal(await until(() => !alive(worker), 5_000), true, 'the worker outlived the stop');
        assert.equal(r.stopFailed, undefined, JSON.stringify(r.stopFailed));
      } finally {
        ac.abort(); await done;
        if (worker) try { process.kill(worker, 'SIGKILL'); } catch { /* gone */ }
      }
    });
  }
});

describe('runChild env', () => {
  it('the child gets exactly the env passed, and process.env is not mutated; omitted, it inherits', async () => {
    const out = path.join(tmp(), 'env.txt');
    const script = `require('fs').writeFileSync(${JSON.stringify(out)}, String(process.env.LEASE_ENV_PROBE))`;
    const original = process.env.LEASE_ENV_PROBE;
    await runChild({ cmd: NODE, args: ['-e', script], env: { ...process.env, LEASE_ENV_PROBE: 'given' }, stdio: 'ignore' });
    assert.equal(fs.readFileSync(out, 'utf8'), 'given');
    assert.equal(process.env.LEASE_ENV_PROBE, original, 'the caller\'s environment is untouched');
    await runChild({ cmd: NODE, args: ['-e', script], stdio: 'ignore' });
    assert.equal(fs.readFileSync(out, 'utf8'), String(original), 'omitted: inherited as before');
  });
});

describe('lease run: stopping the whole process tree', () => {
  it('SIGTERM to the runner stops the command AND a grandchild, frees the slot, and exits 143 (POSIX)', { skip: !POSIX && 'signals reach the runner differently on Windows; the tree stop is covered by the runChild tests below' }, async () => {
    const w = world();
    const dir = tmp();
    const pidFile = path.join(dir, 'grandchild.pid');
    const script = `const {spawn}=require('child_process');const g=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(g.pid));setInterval(()=>{},1000)`;
    const runner = spawn(NODE, [FLEET_CLI, 'lease', 'run', '--for', '5', '--', NODE, '-e', script], { cwd: w.a.repo, env: w.env(), stdio: 'ignore' });
    const exited = new Promise((resolve) => runner.once('exit', (code, sig) => resolve({ code, sig })));
    try {
      assert.equal(await until(() => fs.existsSync(pidFile)), true, 'the grandchild started');
      const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
      assert.equal(alive(grandchild), true);
      runner.kill('SIGTERM');
      const { code } = await exited;
      assert.equal(code, 143);
      assert.equal(await until(() => !alive(grandchild), 15_000), true, 'the grandchild was stopped with the command (the process group), not left behind');
      assert.equal(w.read().heavy, null);
    } finally {
      // Teardown that runs even when an assertion above fails: a leaked runner and its process group would run forever.
      try { runner.kill('SIGKILL'); } catch { /* gone */ }
      try { const g = Number(fs.readFileSync(pidFile, 'utf8')); if (g) process.kill(g, 'SIGKILL'); } catch { /* gone */ }
    }
  });
});

describe('stopTree (the platform branches, with fakes)', () => {
  it('POSIX signals the whole GROUP (negative pid): SIGTERM, then SIGKILL when forced; a group that cannot be signalled falls back to the pid', () => {
    const sent = [];
    stopTree(4242, { platform: 'linux', kill: (p, s) => sent.push([p, s]) });
    stopTree(4242, { platform: 'linux', force: true, kill: (p, s) => sent.push([p, s]) });
    assert.deepEqual(sent, [[-4242, 'SIGTERM'], [-4242, 'SIGKILL']]);
    const fallback = [];
    stopTree(7, { platform: 'linux', kill: (p, s) => { fallback.push([p, s]); if (p < 0) throw new Error('ESRCH'); } });
    assert.deepEqual(fallback, [[-7, 'SIGTERM'], [7, 'SIGTERM']]);
  });
  it('Windows forces the whole TREE in ONE call, whether or not "force" was asked (audit R2 H1/H2: once the root exits, its descendants cannot be found by pid)', () => {
    for (const force of [false, true]) {
      const calls = [];
      stopTree(99, { platform: 'win32', force, spawnSync: (cmd, args) => calls.push([cmd, ...args]) });
      assert.deepEqual(calls, [['taskkill', '/PID', '99', '/T', '/F']], `force=${force}`);
    }
  });
  it('a pid that is not a positive integer signals nothing, and a process that is already gone is not an error', () => {
    const calls = [];
    for (const bad of [0, -1, NaN, undefined, '12']) stopTree(bad, { platform: 'linux', kill: (...a) => calls.push(a) });
    assert.deepEqual(calls, []);
    assert.doesNotThrow(() => stopTree(5, { platform: 'linux', kill: () => { throw new Error('ESRCH'); } }));
    assert.doesNotThrow(() => stopTree(5, { platform: 'win32', spawnSync: () => { throw new Error('gone'); } }));
  });
});

describe('runChild (the tree stop, timeout and abort, with real processes)', () => {
  const sleeper = ['-e', 'setInterval(()=>{},1000)'];
  it('stops a command that runs past its timeout: timedOut, stopped, and it returns promptly', async () => {
    const t0 = Date.now();
    const r = await runChild({ cmd: NODE, args: sleeper, timeoutMs: 400, graceMs: 2000 });
    assert.equal(r.timedOut, true);
    assert.equal(r.stopped, true);
    assert.ok(Date.now() - t0 < 15_000);
  });
  it('stops a command when the AbortSignal fires', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const r = await runChild({ cmd: NODE, args: sleeper, signal: ac.signal, graceMs: 2000 });
    assert.equal(r.stopped, true);
    assert.equal(r.timedOut, false);
  });
  it('a stop also takes down a grandchild', async () => {
    const dir = tmp();
    const pidFile = path.join(dir, 'g.pid');
    const script = `const {spawn}=require('child_process');const g=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(g.pid));setInterval(()=>{},1000)`;
    const ac = new AbortController();
    const done = runChild({ cmd: NODE, args: ['-e', script], signal: ac.signal, graceMs: 2000 });
    assert.equal(await until(() => fs.existsSync(pidFile)), true);
    const g = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.equal(alive(g), true);
    ac.abort();
    await done;
    assert.equal(await until(() => !alive(g), 15_000), true, 'the whole tree is gone');
  });
  it('a parent that exits GRACEFULLY on the stop still takes its stubborn worker with it (audit R2 H1/H2)', async () => {
    const dir = tmp();
    const pidFile = path.join(dir, 'w.pid');
    // The WORKER writes the pid file, and only after its SIGTERM handler is installed: seeing the file proves the worker is
    // already stubborn, so an early abort cannot let a default-disposition SIGTERM kill it and pass the test for the wrong reason.
    const worker = 'process.on("SIGTERM",()=>{});require("fs").writeFileSync(' + JSON.stringify(pidFile) + ',String(process.pid));setInterval(()=>{},1000)';
    const script = `const {spawn}=require('child_process');process.on('SIGTERM',()=>process.exit(0));`
      + `spawn(process.execPath,['-e',${JSON.stringify(worker)}],{stdio:'ignore'});setInterval(()=>{},1000)`;
    const ac = new AbortController();
    const done = runChild({ cmd: NODE, args: ['-e', script], signal: ac.signal, graceMs: 2000 });
    let w = 0;
    try {
      assert.equal(await until(() => fs.existsSync(pidFile)), true);
      w = Number(fs.readFileSync(pidFile, 'utf8'));
      assert.equal(alive(w), true);
      ac.abort();
      const r = await done;
      assert.equal(r.stopped, true);
      assert.equal(await until(() => !alive(w), 15_000), true, 'the worker did not outlive the parent that exited on the stop');
    } finally {
      if (w) { try { process.kill(w, 'SIGKILL'); } catch { /* gone */ } }
    }
  });
  it('a controller aborted AFTER the child finished does not reach it (audit R1 H2)', async () => {
    const stops = [];
    const ac = new AbortController();
    const r = await runChild({ cmd: NODE, args: ['-e', 'process.exit(0)'], signal: ac.signal, stop: (pid, o) => stops.push([pid, o]) });
    assert.equal(r.code, 0);
    ac.abort();
    assert.deepEqual(stops, [], 'no stop call for a child that is already gone (its pid could now belong to another process)');
  });
  it('reports a command that cannot start, and a normal exit code', async () => {
    const bad = await runChild({ cmd: 'definitely-not-a-command-xyz-123', args: [] });
    assert.ok(bad.spawnError);
    const seven = await runChild({ cmd: NODE, args: ['-e', 'process.exit(7)'] });
    assert.equal(seven.code, 7);
    assert.equal(seven.timedOut, false);
  });
});

describe('lease run --ci (plan docs/plans/fleet-lease-ci-cross-repo-holdback.md)', () => {
  it('--ci without a wait of at least 1 minute is exit 2 before anything is acquired', () => {
    const w = world();
    assert.equal(w.runA(['lease', 'run', '--ci', '--', NODE, '-v']).status, 2);
    assert.equal(w.runA(['lease', 'run', '--ci', '--wait', '0', '--', NODE, '-v']).status, 2);
    assert.equal(fs.existsSync(w.leaseFile), false, 'nothing was acquired or written');
  });

  it('CI is declared by --ci only: CI=true and GITHUB_ACTIONS=true record a plain runner, --ci a CI one', async () => {
    for (const [flags, env, ci] of [[[], { CI: 'true', GITHUB_ACTIONS: 'true' }, undefined], [['--ci'], {}, true]]) {
      const w = world();
      assert.equal(w.runB(['lease', 'acquire', '--for', '30']).status, 0);
      const running = runFleetAsync(['lease', 'run', ...flags, '--wait', '2', '--', NODE, '-e', '0'], { cwd: w.a.repo, env: w.env({ FLEET_LEASE_POLL_MS: '300', ...env }) });
      assert.equal(await until(() => (w.read().waiters ?? []).some((x) => x.runners?.length)), true, 'it queued behind the holder');
      const runner = w.read().waiters.find((x) => x.runners?.length).runners[0];
      assert.equal(runner.ci, ci, JSON.stringify(runner));
      assert.equal(w.runB(['lease', 'release', '--end-turn']).status, 0);
      const done = await running;
      assert.equal(done.status, 0, done.stderr);
    }
  });

  it('a local run held back by a waiting CI job exits 75, did NOT run, and its outcome file says ci-waiting; a dead CI waiter holds nothing back', () => {
    for (const [pid, expectHeld] of [[process.pid, true], [deadPid(), false]]) {
      const w = world();
      assert.equal(w.runB(['lease', 'wait', '--for', '30']).status, 0); // gives B a waiter entry, whose repoKey we reuse
      const lease = w.read();
      const entry = lease.waiters[0];
      delete entry.pidless;
      entry.runners = [{ holder: 'gha', pid, scope: currentScope(), priority: 'normal', forMin: 30, since: entry.since, at: entry.since, ci: true }];
      fs.writeFileSync(w.leaseFile, JSON.stringify(lease));
      const marker = path.join(tmp(), 'ran.txt');
      const out = path.join(tmp(), 'outcome.json');
      const r = w.runA(['lease', 'run', '--outcome-file', out, '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`]);
      if (expectHeld) {
        assert.equal(r.status, 75, r.stderr);
        assert.match(r.stderr, /a CI job of .* \(gha, waiting since .*\) goes first/);
        assert.match(r.stderr, /The command did NOT run/);
        assert.equal(fs.existsSync(marker), false);
        assert.deepEqual(outcomeOf(out), { v: 1, state: 'done', ran: false, outcome: 'not-granted', code: 'ci-waiting', exitCode: 75 });
      } else {
        assert.equal(r.status, 0, `control: a dead CI waiter is reaped and the run goes\n${r.stderr}`);
        assert.equal(fs.readFileSync(marker, 'utf8'), 'ran');
      }
    }
  });
});
