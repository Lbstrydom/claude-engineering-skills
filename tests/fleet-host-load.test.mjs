/**
 * @fileoverview The load-aware machine lease (plan docs/plans/fleet-lease-host-load-aware.md): measure the real host, refuse or
 * wait on a saturated one, never pass a run that did not run. Positive controls (plan §5): a SATURATED host refuses or waits, an
 * IDLE one grants, through the CLI and in-process. Hermetic: pinned or injected readings, temp lease directories, fake clocks.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as H from '../scripts/lib/host-load.mjs';
import * as L from '../scripts/lib/fleet/lease.mjs';
import * as R from '../scripts/lib/fleet/lease-run.mjs';
import { LIMITS } from '../scripts/lib/fleet/lease-model.mjs';
import { hostGateFromEnv } from '../scripts/lib/fleet/lease-host.mjs';
import { auditHostGate } from '../scripts/lib/audit-host-gate.mjs';
import { runPrepushUnderLease } from '../scripts/lib/fleet/prepush-lease.mjs';
import { STEP_DEADLINE_ENV, STEP_DEADLINE_RESERVE_MS, runStep } from '../scripts/lib/prepush-step.mjs';
import { classifyAuditOutcome } from '../scripts/lib/prepush-audit-gate.mjs';
import { parseArgs, run as gateRun } from '../scripts/fleet-host-gate.mjs';
import { world } from './helpers/fleet-lease-world.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LIM = H.HOST_LIMIT_DEFAULTS;
const cpuOk = (pct) => ({ measured: true, busyPct: pct, cores: 32, sampleMs: 3000, scope: 'host' });
const memOk = (mb) => ({ measured: true, kind: 'commit', totalMb: 158_000, freeMb: mb, usedPct: 90 });
const no = (reason = 'x') => ({ measured: false, reason });
const load = (cpu, memory, at = new Date().toISOString()) => ({ v: 1, at, source: 'local', host: 'h', cpu, memory });
const BUSY_PIN = '{"cpuBusyPct":97,"memFreeMb":2000}';
const IDLE_PIN = '{"cpuBusyPct":10,"memFreeMb":60000}';

describe('assessHostLoad: the verdict table (plan §2.1)', () => {
  const rows = [
    ['busy CPU', cpuOk(95), memOk(50_000), 'busy'],
    ['CPU exactly at the limit', cpuOk(LIM.cpuMaxPct), memOk(50_000), 'busy'],
    ['busy CPU, memory unmeasured', cpuOk(95), no(), 'busy'],
    ['short of commit', cpuOk(10), memOk(LIM.memMinFreeMb - 1), 'busy'],
    ['short of commit, CPU unmeasured', no(), memOk(100), 'busy'],
    ['both fine', cpuOk(LIM.cpuMaxPct - 1), memOk(LIM.memMinFreeMb), 'ok'],
    ['CPU fine, memory unmeasured', cpuOk(10), no('ps failed'), 'ok'],
    ['memory fine, CPU unmeasured', no('counters'), memOk(50_000), 'ok'],
    ['nothing measured', no('a'), no('b'), 'unmeasured'],
  ];
  for (const [what, cpu, memory, verdict] of rows) {
    it(what, () => assert.equal(H.assessHostLoad(load(cpu, memory), LIM).verdict, verdict));
  }
  it('names a part that was not measured, and never calls nothing-measured ok', () => {
    assert.match(H.assessHostLoad(load(cpuOk(10), no('ps failed')), LIM).text, /memory NOT measured \(ps failed\)/);
    assert.notEqual(H.assessHostLoad(null, LIM).verdict, 'ok');
  });
});

describe('limits and switches', () => {
  it('reads valid overrides and refuses a typo rather than defaulting', () => {
    assert.deepEqual(H.hostLimits({}), { ...LIM });
    assert.equal(H.hostLimits({ FLEET_HOST_CPU_MAX_PCT: '80' }).cpuMaxPct, 80);
    for (const bad of [{ FLEET_HOST_CPU_MAX_PCT: '90%' }, { FLEET_HOST_MEM_MIN_FREE_MB: '-1' }, { FLEET_HOST_SAMPLE_MS: '0' }]) {
      assert.throws(() => H.hostLimits(bad), H.HostLoadConfigError);
    }
    assert.equal(H.hostGateDisabled({}), false);
    assert.equal(H.hostGateDisabled({ FLEET_HOST_LOAD: 'off' }), true);
    assert.throws(() => H.hostGateDisabled({ FLEET_HOST_LOAD: 'no' }), H.HostLoadConfigError);
    assert.throws(() => H.pinnedLoad({ FLEET_HOST_LOAD_PIN: '{"cpuBusyPct":200}' }), H.HostLoadConfigError);
  });
});

describe('measurement', () => {
  const core = (busy, idle) => ({ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } });
  it('kernel busy share over the window, from synthetic counters', async () => {
    const reads = [[core(100, 100), core(100, 100)], [core(190, 110), core(150, 150)]];
    const r = await H.sampleCpuBusy({ cpus: () => reads.shift(), sleep: async () => {}, sampleMs: 3000 });
    assert.deepEqual(r, { measured: true, busyPct: 70, cores: 2, sampleMs: 3000, scope: 'host' }); // (90 + 50) / (100 + 100)
    assert.equal((await H.sampleCpuBusy({ cpus: () => [core(1, 1)], sleep: async () => {} })).measured, false); // counters did not move
  });
  it('parses Windows commit and /proc/meminfo, and refuses nonsense', () => {
    assert.deepEqual(H.parseCommit('162525184 6428672\r\n'), { kind: 'commit', totalMb: 158716, freeMb: 6278, usedPct: 96 });
    assert.equal(H.parseCommit('garbage'), null);
    assert.equal(H.parseCommit('100 200'), null);
    assert.deepEqual(H.parseMeminfo('MemTotal:       65011712 kB\nMemFree: 1 kB\nMemAvailable:   58159744 kB\n'), { kind: 'available', totalMb: 63488, freeMb: 56797, usedPct: 11 });
  });
  it('a failed or timed-out commit query is unmeasured, never idle; PowerShell is named by absolute path', async () => {
    const failing = (killed) => (file, args, opts, cb) => { setImmediate(() => cb(Object.assign(new Error('boom'), { killed }), '')); return { kill() {} }; };
    assert.match((await H.readMemory({ platform: 'win32', execFile: failing(false) })).reason, /commit query failed/);
    assert.match((await H.readMemory({ platform: 'win32', execFile: failing(true), timeoutMs: 2000 })).reason, /took more than 2 s/);
    let used;
    await H.readMemory({ platform: 'win32', env: { SystemRoot: 'D:\\Win' }, execFile: (file, a, o, cb) => { used = file; cb(null, '100 50'); return {}; } });
    assert.equal(used, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });
  it('the commit query names its two properties: the whole class took 15-37 s on the CI host (2026-12-20)', async () => {
    let script;
    await H.readMemory({ platform: 'win32', execFile: (f, a, o, cb) => { script = a.at(-1); cb(null, '100 50'); return {}; } });
    assert.match(script, /SELECT TotalVirtualMemorySize, FreeVirtualMemory FROM Win32_OperatingSystem/);
    assert.equal(script.match(/Win32_OperatingSystem/g).length, 1, 'no second, unfiltered read');
  });
  it('the real commit query answers with usable figures', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
    const m = await H.readMemory();
    assert.equal(m.measured, true, m.reason);
    assert.equal(m.kind, 'commit');
    assert.ok(m.freeMb > 0 && m.freeMb <= m.totalMb, JSON.stringify(m));
    assert.ok(m.totalMb >= os.totalmem() / 1024 / 1024 * 0.9, `the commit limit is at least the RAM: ${JSON.stringify(m)}`);
  });
  it('a budget under the minimum samples nothing and says why', async () => {
    let sampled = false;
    const r = await H.measureHostLoad({ env: {}, platform: 'win32', cpus: () => { sampled = true; return [core(1, 1)]; }, budgetMs: 50, execFile: () => { sampled = true; return {}; } });
    assert.equal(sampled, false);
    assert.match(r.cpu.reason, /no time left to measure/);
  });
  it('the measurement is capped by the caller budget', async () => {
    let slept; let timeout;
    await H.measureHostLoad({ env: {}, platform: 'win32', cpus: () => [core(1, 1)], sleep: async (ms) => { slept = ms; }, budgetMs: 1500,
      execFile: (f, a, o, cb) => { timeout = o.timeout; cb(null, '100 50'); return {}; } });
    assert.equal(slept, 1500);
    assert.equal(timeout, 1500);
  });
});

describe('waitForHostCapacity: one deadline (plan §2.1)', () => {
  const clock = () => { const c = { t: 0 }; return { c, now: () => c.t, sleep: async (ms) => { c.t += ms; } }; };
  const seq = (verdicts, c, costMs = 0) => async () => { c.t += costMs; return verdicts.shift() ?? 'busy'; };
  const assess = (v) => ({ verdict: v, reasons: [v], text: v });

  it('positive control: busy, busy, ok waits two polls and then admits', async () => {
    const { c, now, sleep } = clock();
    const r = await H.waitForHostCapacity({ waitMin: 5, pollMs: 30_000, measure: seq(['busy', 'busy', 'ok'], c), assess, now, sleep });
    assert.equal(r.ok, true);
    assert.equal(r.waitedMs, 60_000);
  });
  it('all busy until the deadline is host-busy, never ok', async () => {
    const { c, now, sleep } = clock();
    const r = await H.waitForHostCapacity({ waitMin: 1, pollMs: 30_000, measure: seq([], c), assess, now, sleep });
    assert.deepEqual([r.ok, r.code], [false, 'host-busy']);
  });
  it('a late ok after a busy reading is still host-busy', async () => {
    const { c, now, sleep } = clock();
    const r = await H.waitForHostCapacity({ waitMin: 1, pollMs: 50_000, measure: seq(['busy', 'ok'], c, 6_000), assess, now, sleep });
    assert.deepEqual([r.ok, r.code], [false, 'host-busy']); // 6 + 50 + 6 = 62 s > 60 s
  });
  it('one-shot: zero wait decides on one reading; unmeasured proceeds', async () => {
    const { c, now, sleep } = clock();
    let calls = 0;
    const r = await H.waitForHostCapacity({ waitMin: 0, measure: async () => { calls += 1; return 'busy'; }, assess, now, sleep });
    assert.deepEqual([r.ok, r.code, calls], [false, 'host-busy', 1]);
    assert.equal((await H.waitForHostCapacity({ waitMin: 0, measure: seq(['unmeasured'], c), assess, now, sleep })).ok, true);
  });
  it('R3 H1: a positive wait shorter than one measurement keeps its own deadline', async () => {
    const c = { t: 0 }; let budget;
    const r = await H.waitForHostCapacity({ waitMin: 1, minMeasureMs: 75_000, now: () => c.t, measure: async ({ budgetMs }) => { budget = budgetMs; c.t = 61_000; return 'ok'; }, assess });
    assert.deepEqual([r.code, budget], ['host-busy', 60_000]);
  });
  it('an external deadline shorter than one measurement runs one-shot', async () => {
    const { c, now, sleep } = clock();
    let calls = 0;
    const r = await H.waitForHostCapacity({ waitMin: 15, deadlineMs: 2_000, minMeasureMs: 18_000, measure: async () => { calls += 1; return 'busy'; }, assess, now, sleep });
    assert.deepEqual([r.code, calls, c.t], ['host-busy', 1, 0]);
  });
  it('a stop ends the wait as stopped', async () => {
    const ac = new AbortController(); ac.abort();
    const r = await H.waitForHostCapacity({ waitMin: 5, measure: async () => 'busy', assess, signal: ac.signal, sleep: async () => {} });
    assert.equal(r.code, 'stopped');
  });
});

describe('decideAcquire: host-busy (plan §2.2)', () => {
  const SCOPE = 'win32:box';
  const probe = { scope: SCOPE, isPidAlive: () => true };
  const busy = { ...probe, hostBusy: { verdict: 'busy', reasons: ['CPU 97% busy'], text: 'CPU 97% busy' } };
  const A = { repoKey: 'aaaaaaaaaaaa', holder: 'main' };
  const T = (hm) => new Date(`2026-12-05T${hm}:00.000Z`);
  const req = (extra = {}) => ({ identity: A, repo: 'o/a', forMin: 30, pid: 4242, ...extra });

  it('positive control: a saturated host refuses a fresh grant and queues; an idle one grants', () => {
    const d = L.decideAcquire(L.emptyLease(), req(), T('08:00'), busy);
    assert.deepEqual([d.ok, d.code, d.queued], [false, 'host-busy', true]);
    assert.match(d.reason, /the host is saturated: CPU 97% busy/);
    assert.equal(L.decideAcquire(L.emptyLease(), req(), T('08:00'), probe).ok, true);
    assert.equal(L.decideAcquire(L.emptyLease(), req(), T('08:00'), { ...probe, hostBusy: { verdict: 'ok' } }).ok, true);
  });
  it('a CI run is held back too', () => {
    assert.equal(L.decideAcquire(L.emptyLease(), req({ exclusive: true, ci: true }), T('08:00'), busy).code, 'host-busy');
  });
  it('a renewal by the live holder is never refused (nothing live is preempted)', () => {
    const g = L.decideAcquire(L.emptyLease(), req(), T('08:00'), probe);
    const renew = L.decideAcquire(g.lease, req({ token: g.heavy.token }), T('08:10'), busy);
    assert.equal(renew.ok, true, renew.reason);
  });
  it('a busy host restarts the head waiter\'s offer clock instead of lapsing it (Gemini G1)', () => {
    const since = T('08:00').toISOString();
    const lease = { ...L.emptyLease(), waiters: [{ repoKey: A.repoKey, repo: 'o/a', by: 'main', since, forMin: 30, refusals: 1, episode: 'e1', offeredAt: since }] };
    const later = new Date(T('08:00').getTime() + LIMITS.claimMs + 1000);
    const control = L.settleQueue(lease, later, probe);
    assert.notEqual(control.waiters[0].since, since, 'control: without host load the offer lapses to the back');
    const held = L.settleQueue(lease, later, busy);
    assert.equal(held.waiters[0].since, since);
    assert.equal(held.waiters[0].offeredAt, later.toISOString());
  });
});

describe('runUnderLease with a host gate', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-host-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const opts = (hostGate, extra) => {
    const w = { t: new Date('2026-12-05T08:00:00.000Z') };
    return { dir, identity: { repoKey: 'aaaaaaaaaaaa', holder: 'main' }, repo: 'o/a', kind: 'test', forMin: 30, pid: process.pid,
      now: () => w.t, sleep: async (ms) => { w.t = new Date(w.t.getTime() + ms); }, signals: { install: () => () => {} },
      probe: { scope: L.currentScope(), isPidAlive: () => true }, hostGate, ...extra };
  };
  const gateOf = (...verdicts) => async () => { const v = verdicts.shift() ?? 'busy'; return { verdict: v, reasons: [`${v} reading`], text: `${v} reading` }; };

  it('positive control: waits while busy, then runs once the host is idle', async () => {
    let ran = false;
    const res = await R.runUnderLease(opts(gateOf('busy', 'busy', 'ok'), { waitMin: 5 }), async () => { ran = true; });
    assert.equal(res.ran, true);
    assert.equal(ran, true);
  });
  it('busy past the wait: NOT run, host-busy', async () => {
    let ran = false;
    const res = await R.runUnderLease(opts(gateOf(), { waitMin: 1 }), async () => { ran = true; });
    assert.deepEqual([res.ran, res.outcome, res.code, ran], [false, 'not-granted', 'host-busy', false]);
  });
  it('zero wait: refused at once, nothing queued', async () => {
    const res = await R.runUnderLease(opts(gateOf('busy')), async () => {});
    assert.deepEqual([res.ran, res.code, res.queued], [false, 'host-busy', false]);
  });
  it('the gate switched off grants and says so', async () => {
    const lines = [];
    const res = await R.runUnderLease(opts(null, { log: (l) => lines.push(l) }), async () => {});
    assert.equal(res.ran, true);
    assert.match(lines.join('\n'), /host load gate OFF/);
  });
  it('the default gate comes from the environment', async () => {
    const a = await hostGateFromEnv({ FLEET_HOST_LOAD_PIN: BUSY_PIN })();
    assert.equal(a.verdict, 'busy');
    assert.equal(hostGateFromEnv({ FLEET_HOST_LOAD: 'off' }), null);
  });
});

describe('the fleet CLI (positive controls through the real command)', () => {
  it('lease run: a saturated host refuses with 75 and does NOT run the command; an idle host runs it', () => {
    const w = world();
    const marker = path.join(w.machine, 'ran.txt');
    const cmd = ['lease', 'run', '--for', '5', '--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`];
    const busy = w.runA(cmd, { FLEET_HOST_LOAD_PIN: BUSY_PIN });
    assert.equal(busy.status, 75, busy.stderr);
    assert.match(busy.stderr, /REFUSED \(host-busy\): the host is saturated: CPU 97% busy/);
    assert.match(busy.stderr, /did NOT run/);
    assert.equal(fs.existsSync(marker), false);
    const idle = w.runA(cmd, { FLEET_HOST_LOAD_PIN: IDLE_PIN });
    assert.equal(idle.status, 0, idle.stderr);
    assert.equal(fs.existsSync(marker), true);
  });
  it('lease acquire is refused on a saturated host; lease status shows the host line', () => {
    const w = world();
    const r = w.runA(['lease', 'acquire', '--for', '5'], { FLEET_HOST_LOAD_PIN: BUSY_PIN });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /host-busy|the host is saturated/);
    const st = w.runA(['lease', 'status'], { FLEET_HOST_LOAD_PIN: BUSY_PIN });
    assert.match(st.stdout, /host load: BUSY - fresh heavy grants wait \(CPU 97% busy/);
    assert.equal(w.runA(['lease', 'run', '--', process.execPath, '-e', '0'], { FLEET_HOST_LOAD: 'maybe' }).status, 2);
  });
});

describe('fleet-host-gate gate: the CI pre-job gate (plan §2.4)', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-host-gate-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const idleLocal = async () => load(cpuOk(10), memOk(50_000));
  const gate = async (argv, measure = idleLocal) => {
    const lines = [];
    const code = await gateRun(parseArgs(argv), { env: {}, measure, err: (l) => lines.push(l), sleep: async () => {} });
    return { code, text: lines.join('\n') };
  };
  const publish = (l) => H.writeSnapshot(dir, l);
  const snap = () => path.join(dir, H.SNAPSHOT_FILE);

  it('positive control: a busy host snapshot is NOT RUN with 75; a fresh idle one passes', async () => {
    publish(load(cpuOk(99), memOk(50_000)));
    const busy = await gate(['gate', '--wait', '0', '--snapshot', snap()]);
    assert.equal(busy.code, 75);
    assert.match(busy.text, /NOT RUN - machine busy .*host: CPU 99% busy/);
    publish(load(cpuOk(10), memOk(50_000)));
    assert.equal((await gate(['gate', '--wait', '0', '--snapshot', snap()])).code, 0);
  });
  it('this machine busy (the VM) is enough to hold back', async () => {
    publish(load(cpuOk(10), memOk(50_000)));
    assert.equal((await gate(['gate', '--wait', '0', '--snapshot', snap()], async () => load(cpuOk(98), memOk(50_000)))).code, 75);
  });
  it('a stale snapshot is said and fail-open without --require-host, refused with it', async () => {
    publish(load(cpuOk(10), memOk(50_000), new Date(Date.now() - 10 * 60_000).toISOString()));
    const open = await gate(['gate', '--wait', '0', '--snapshot', snap()]);
    assert.equal(open.code, 0);
    assert.match(open.text, /Windows-side load NOT measured: host snapshot is 10 min old/);
    assert.match(open.text, /fail-open without --require-host/);
    assert.equal((await gate(['gate', '--wait', '0', '--snapshot', snap(), '--require-host'])).code, 75);
  });
  it('--require-host refuses a fresh snapshot with a failed part, and a missing one', async () => {
    for (const parts of [[no('cpu'), memOk(50_000)], [cpuOk(10), no('mem')], [no('a'), no('b')]]) {
      publish(load(...parts));
      assert.equal((await gate(['gate', '--wait', '0', '--snapshot', snap(), '--require-host'])).code, 75, JSON.stringify(parts));
    }
    fs.rmSync(snap(), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    const missing = await gate(['gate', '--wait', '0', '--snapshot', snap(), '--require-host']);
    assert.equal(missing.code, 75);
    assert.match(missing.text, /host load unknown \(no host snapshot/);
  });
  describe('a host that cannot be measured ends the wait early, in its own words', () => {
    const T0 = Date.parse('2026-12-20T12:00:00Z');
    // Each poll publishes what `at(minutes)` returns (null = nothing published), on a fake clock the gate sleeps on.
    const waiting = async (at, measure = idleLocal) => {
      const lines = []; let t = T0;
      const put = () => { const l = at((t - T0) / 60_000); if (l) publish({ ...l, at: new Date(t).toISOString() }); };
      put();
      const code = await gateRun(parseArgs(['gate', '--wait', '30', '--snapshot', snap(), '--require-host']), {
        env: {}, measure, err: (l) => lines.push(l), now: () => t, sleep: async (ms) => { t += ms; put(); },
      });
      return { code, text: lines.join('\n'), minutes: (t - T0) / 60_000 };
    };
    it('memory never measured: 75 after 5 minutes, naming the part and not calling the machine busy', async () => {
      const r = await waiting(() => load(cpuOk(10), no('the commit query took more than 15 s')));
      assert.equal(r.code, 75);
      assert.equal(r.minutes, 5);
      assert.match(r.text, /NOT RUN after 300 s - the host's load could not be measured for the last 300 s .*memory: the commit query took more than 15 s/);
      assert.doesNotMatch(r.text, /machine busy|host busy/);
    });
    it('no snapshot at all ends the same way', async () => {
      const r = await waiting(() => null);
      assert.equal(r.code, 75);
      assert.equal(r.minutes, 5);
      assert.match(r.text, /could not be measured .*no host snapshot/);
    });
    it('a busy host is still waited for, all 30 minutes, also when its memory is unmeasured', async () => {
      const r = await waiting(() => load(cpuOk(99), no('mem')));
      assert.equal(r.code, 75);
      assert.equal(r.minutes, 30);
      assert.match(r.text, /NOT RUN - machine busy/);
    });
    it('the 5 minutes are unbroken: a busy reading in between starts them again', async () => {
      const r = await waiting((m) => load(cpuOk(m === 4 ? 99 : 10), no('mem')));
      assert.equal(r.minutes, 9.5);
      assert.match(r.text, /NOT RUN after 570 s - .*could not be measured for the last 300 s/);
    });
    it('busy for 29 minutes, then unmeasured at the deadline: only the last minute is called unmeasured', async () => {
      const r = await waiting((m) => load(cpuOk(m < 29 ? 99 : 10), no('mem')));
      assert.equal(r.code, 75);
      assert.equal(r.minutes, 30);
      assert.match(r.text, /NOT RUN after 1800 s - .*could not be measured for the last 60 s/);
    });
    it('a reading that recovers inside the 5 minutes admits the job', async () => {
      const r = await waiting((m) => load(cpuOk(10), m < 4 ? no('mem') : memOk(50_000)));
      assert.equal(r.code, 0);
      assert.equal(r.minutes, 4);
    });
  });
  it('a snapshot that is not one of ours is unmeasured', () => {
    fs.writeFileSync(snap(), '{"v":2}');
    assert.match(H.readSnapshot(snap()).reason, /not a host-load snapshot/);
  });
  it('arguments: --require-host needs --snapshot; --wait is whole minutes', () => {
    assert.throws(() => parseArgs(['gate', '--wait', '0', '--require-host']), /needs --snapshot/);
    assert.throws(() => parseArgs(['gate', '--wait', '1.5']), /whole number/);
  });
  it('the real CLI: a pinned busy check exits 75; --help reads nothing', () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'fleet-host-gate.mjs'), 'check'], { encoding: 'utf8', env: { ...process.env, FLEET_HOST_LOAD_PIN: BUSY_PIN } });
    assert.equal(r.status, 75, r.stderr);
    assert.match(spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'fleet-host-gate.mjs'), '--help'], { encoding: 'utf8' }).stdout, /Usage:/);
  });
});

describe('the CI copy is a closed, dependency-free set of three files', () => {
  it('fleet-host-gate.mjs, lib/cli-entry.mjs and lib/host-load.mjs import only node: built-ins and each other', () => {
    const files = { 'scripts/fleet-host-gate.mjs': ['./lib/cli-entry.mjs', './lib/host-load.mjs'], 'scripts/lib/cli-entry.mjs': [], 'scripts/lib/host-load.mjs': [] };
    for (const [file, allowed] of Object.entries(files)) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
      const specs = [...src.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm), ...src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
      assert.ok(specs.length > 0, `${file}: the import scan found nothing (instrument check)`);
      for (const s of specs) assert.ok(s.startsWith('node:') || allowed.includes(s), `${file} imports ${s}`);
    }
  });
});

describe('audits wait, then NOT RUN (plan §2.3)', () => {
  const busyMeasure = async () => load(cpuOk(97), memOk(50_000));
  it('positive control: busy past the wait is exit 75 before any spend; idle runs', async () => {
    const lines = [];
    const c = { t: 0 };
    const r = await auditHostGate({ env: { AUDIT_HOST_WAIT_MIN: '1' }, measure: busyMeasure, now: () => c.t, sleep: async (ms) => { c.t += ms; }, log: (l) => lines.push(l) });
    assert.deepEqual(r, { run: false, exitCode: 75 });
    assert.match(lines.join('\n'), /NOT RUN - machine busy .*No provider was called/);
    assert.deepEqual(await auditHostGate({ env: {}, measure: async () => load(cpuOk(10), memOk(50_000)), log: () => {} }), { run: true });
  });
  it('a pre-push step deadline shorter than the audit wait ends the wait first', async () => {
    const c = { t: 1_000_000 };
    const env = { AUDIT_HOST_WAIT_MIN: '15', PREPUSH_STEP_DEADLINE_MS: String(c.t + 120_000) };
    const r = await auditHostGate({ env, measure: busyMeasure, now: () => c.t, sleep: async (ms) => { c.t += ms; }, log: () => {} });
    assert.equal(r.exitCode, 75);
    assert.ok(c.t <= 1_000_000 + 120_000, `waited past the step deadline (${c.t - 1_000_000} ms)`);
  });
  it('a bad wait variable refuses (exit 2) rather than defaulting', async () => {
    assert.deepEqual(await auditHostGate({ env: { AUDIT_HOST_WAIT_MIN: 'soon' }, log: () => {} }), { run: false, exitCode: 2 });
  });
  it('the pre-push audit gate reads exit 75 as did-not-run, naming the busy machine', () => {
    const o = classifyAuditOutcome({ exitCode: 75, report: null });
    assert.equal(o.kind, 'unmeasured');
    assert.match(o.cause, /did NOT RUN: the machine was busy/);
  });
  it('runStep hands the step its own deadline, minus the reserve', async () => {
    let seen;
    await runStep({ step: 's', cmd: 'x', budgetMs: 600_000, progressMs: 0, env: {}, wallClock: () => 5_000, run: async (o) => { seen = o.env; return { code: 0 }; } });
    assert.equal(seen[STEP_DEADLINE_ENV], String(5_000 + 600_000 - STEP_DEADLINE_RESERVE_MS));
  });
});

describe('CES pre-push under the lease (plan §2.3)', () => {
  const repo = { repoKey: 'aaaaaaaaaaaa', repo: 'o/a' };
  const quiet = () => {};
  it('not granted (host busy) is NOT RUN, exit 1, and the checks never start', async () => {
    let ran = false; const lines = [];
    const code = await runPrepushUnderLease({ repo, branch: 'b', env: { FLEET_MACHINE_DIR: os.tmpdir() }, log: (l) => lines.push(l), job: () => { ran = true; return 0; },
      runUnder: async () => ({ ran: false, outcome: 'not-granted', code: 'host-busy', reason: 'the host is saturated: CPU 97% busy' }) });
    assert.deepEqual([code, ran], [1, false]);
    assert.match(lines.join('\n'), /pre-push NOT RUN - machine busy/);
  });
  it('granted runs the checks and returns their code', async () => {
    const code = await runPrepushUnderLease({ repo, branch: 'b', env: { FLEET_MACHINE_DIR: os.tmpdir() }, log: quiet, job: () => 3,
      runUnder: async (o, job) => ({ ran: true, outcome: 'ran', result: await job({ token: 't', nested: true }) }) });
    assert.equal(code, 3);
  });
  it('lease-error: busy host is NOT RUN; unmeasured or gate off runs, said', async () => {
    const leaseError = async () => ({ ran: false, outcome: 'lease-error', reason: 'lease.json unreadable' });
    const busy = await runPrepushUnderLease({ repo, branch: 'b', env: { FLEET_MACHINE_DIR: os.tmpdir(), AUDIT_PREPUSH_LEASE_WAIT_MIN: '0' }, log: quiet, job: () => 0, runUnder: leaseError, measure: async () => load(cpuOk(99), memOk(50_000)) });
    assert.equal(busy, 1);
    const lines = [];
    const unmeasured = await runPrepushUnderLease({ repo, branch: 'b', env: { FLEET_MACHINE_DIR: os.tmpdir(), AUDIT_PREPUSH_LEASE_WAIT_MIN: '0' }, log: (l) => lines.push(l), job: () => 0, runUnder: leaseError, measure: async () => load(no('a'), no('b')) });
    assert.equal(unmeasured, 0);
    assert.match(lines.join('\n'), /host load UNMEASURED/);
    assert.equal(await runPrepushUnderLease({ repo, branch: 'b', env: { FLEET_MACHINE_DIR: os.tmpdir(), FLEET_HOST_LOAD: 'off' }, log: quiet, job: () => 0, runUnder: leaseError }), 0);
  });
});

describe('code audit R1 fixes', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-host-r1-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const snap = () => path.join(dir, H.SNAPSHOT_FILE);
  const gate = async (argv) => gateRun(parseArgs(argv), { env: {}, measure: async () => load(cpuOk(10), memOk(50_000)), err: () => {}, sleep: async () => {} });

  it('H2: a part that claims measured with no figure is unmeasured, and fails --require-host', async () => {
    assert.equal(H.assessHostLoad(load({ measured: true }, { measured: true }), LIM).verdict, 'unmeasured');
    H.writeSnapshot(dir, load({ measured: true }, { measured: true }));
    assert.equal(await gate(['gate', '--wait', '0', '--snapshot', snap(), '--require-host']), 75);
    H.writeSnapshot(dir, load(cpuOk(10), memOk(50_000)));
    assert.equal(await gate(['gate', '--wait', '0', '--snapshot', snap(), '--require-host']), 0, 'control: a valid fresh snapshot passes');
  });
  it('R4 H1: a snapshot published inside a WSL VM is not Windows-host evidence', async () => {
    H.writeSnapshot(dir, load({ ...cpuOk(10), scope: 'wsl-vm' }, { ...memOk(50_000), kind: 'available' }));
    assert.equal(await gate(['gate', '--wait', '0', '--snapshot', snap(), '--require-host']), 75);
  });
  it('R5: a snapshot with no CPU scope is not host evidence; a VM snapshot is never shown as host data', async () => {
    const { scope, ...noScope } = cpuOk(10);
    H.writeSnapshot(dir, load(noScope, memOk(50_000)));
    assert.equal(await gate(['gate', '--wait', '0', '--snapshot', snap(), '--require-host']), 75);
    const a = H.assessForGate({ local: load(cpuOk(10), memOk(50_000)), snapshot: { measured: true, ageMs: 1000, load: load({ ...cpuOk(10), scope: 'wsl-vm' }, memOk(50_000)) } });
    assert.match(a.text, /host: CPU NOT measured \(its CPU reading was not taken on the Windows host\)/);
    assert.doesNotMatch(a.text, /host: CPU 10%/);
  });
  it('R6 H2: a busy host CPU reading still holds back when the memory query failed', () => {
    const a = H.assessForGate({ local: load(cpuOk(10), memOk(50_000)), snapshot: { measured: true, ageMs: 1000, load: load(cpuOk(99), no('ps failed')) } });
    assert.equal(a.verdict, 'busy');
    assert.match(a.reasons.join(), /host: CPU 99% busy/);
  });
  it('R5 H1: an unusable host-load variable refuses a fresh acquire but not the holder renewal', () => {
    const w = world();
    const g = w.runA(['lease', 'acquire', '--for', '5'], { FLEET_HOST_LOAD_PIN: IDLE_PIN });
    const token = /token: ([0-9a-f]{16})/.exec(g.stdout)?.[1];
    assert.ok(token, g.stdout + g.stderr);
    const renew = w.runA(['lease', 'acquire', '--for', '5', '--token', token], { FLEET_HOST_LOAD: 'maybe' });
    assert.equal(renew.status, 0, renew.stdout + renew.stderr);
    const fresh = w.runB(['lease', 'acquire', '--for', '5'], { FLEET_HOST_LOAD: 'maybe' });
    assert.notEqual(fresh.status, 0);
  });
  it('R4 H3: an oversized snapshot is refused from the opened handle', () => {
    fs.writeFileSync(snap(), 'x'.repeat(H.SNAPSHOT_MAX_BYTES + 10));
    assert.match(H.readSnapshot(snap()).reason, /more than a snapshot/);
  });
  it('H6: a snapshot dated beyond the clock-skew allowance is not trusted', () => {
    H.writeSnapshot(dir, load(cpuOk(10), memOk(50_000), new Date(Date.now() + 30_000).toISOString()));
    assert.match(H.readSnapshot(snap()).reason, /in the future/);
    H.writeSnapshot(dir, load(cpuOk(10), memOk(50_000), new Date(Date.now() + 1_000).toISOString()));
    assert.equal(H.readSnapshot(snap()).measured, true, 'control: one second of skew is tolerated');
  });
  it('H3: a self-check flag inside a real gate call is an argument error, never a skip', () => {
    assert.throws(() => parseArgs(['gate', '--wait', '30', '--selfcheck-relocation']), /unknown argument/);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'fleet-host-gate.mjs'), 'check', '--selfcheck-relocation'], { encoding: 'utf8' });
    assert.equal(r.status, 2);
  });
  it('H1: lease acquire with a --token on a FREE slot is a fresh grant and is measured', () => {
    const w = world();
    const r = w.runA(['lease', 'acquire', '--for', '5', '--token', '0123456789abcdef'], { FLEET_HOST_LOAD_PIN: BUSY_PIN });
    assert.match(r.stdout + r.stderr, /host-busy|the host is saturated/);
  });
  it('H5: a first host reading that finishes past the wait\'s deadline does not grant', async () => {
    const w = { t: new Date('2026-12-05T08:00:00.000Z') };
    let ran = false;
    const res = await R.runUnderLease({
      dir, identity: { repoKey: 'aaaaaaaaaaaa', holder: 'main' }, repo: 'o/a', kind: 'test', forMin: 30, pid: process.pid, waitMin: 1,
      now: () => w.t, sleep: async (ms) => { w.t = new Date(w.t.getTime() + ms); }, signals: { install: () => () => {} },
      probe: { scope: L.currentScope(), isPidAlive: () => true },
      hostGate: async () => { w.t = new Date(w.t.getTime() + 61_000); return { verdict: 'ok', reasons: [], text: 'ok' }; },
    }, async () => { ran = true; });
    assert.deepEqual([res.ran, res.code, ran], [false, 'host-busy', false]);
  });
  it('H4: inside a pre-push step sustained busy refuses after exactly the confirming readings and never waits', async () => {
    let calls = 0; let slept = 0; const lines = [];
    const r = await auditHostGate({ env: { AUDIT_HOST_WAIT_MIN: '15', PREPUSH_STEP_DEADLINE_MS: String(Date.now() + 3_600_000) },
      measure: async () => { calls += 1; return load(cpuOk(97), memOk(50_000)); }, sleep: async (ms) => { slept += ms; }, log: (l) => lines.push(l) });
    assert.deepEqual([r.exitCode, calls, slept], [75, 3, 0]);
    const msg = lines.join('\n');
    assert.match(msg, /NOT RUN - machine busy on 3 of 3 readings:/);
    assert.match(msg, /AUDIT_HOST_WAIT_MIN is ignored.*FLEET_HOST_CPU_MAX_PCT/, 'names a knob that works under pre-push');
  });
  it('35eed332: a one-sample spike then quiet passes under pre-push (negative control: a pin that stays busy still refuses)', async () => {
    const seq = [97, 91, 40]; let calls = 0;
    const r = await auditHostGate({ env: { PREPUSH_STEP_DEADLINE_MS: String(Date.now() + 3_600_000) }, measure: async () => load(cpuOk(seq[calls++]), memOk(50_000)), log: () => {} });
    assert.deepEqual([r, calls], [{ run: true }, 3]);
    calls = 0;
    const busy = await auditHostGate({ env: { PREPUSH_STEP_DEADLINE_MS: String(Date.now() + 3_600_000) }, measure: async () => { calls += 1; return load(cpuOk(91), memOk(50_000)); }, log: () => {} });
    assert.deepEqual([busy.exitCode, calls], [75, 3]);
  });
  it('35eed332 M1: busy then an UNMEASURED confirmation still refuses (only a measured reading shows recovery)', async () => {
    let calls = 0;
    const r = await auditHostGate({ env: { PREPUSH_STEP_DEADLINE_MS: String(Date.now() + 3_600_000) }, measure: async () => (calls++ === 0 ? load(cpuOk(97), memOk(50_000)) : { v: 1, cpu: { measured: false, reason: 'x' }, memory: { measured: false, reason: 'x' } }), log: () => {} });
    assert.equal(r.exitCode, 75);
  });
  it('35eed332: confirming readings never eat the audit allowance of a tight step budget', async () => {
    const c = { t: 1_000_000 }; let calls = 0;
    const env = { PREPUSH_STEP_DEADLINE_MS: String(c.t + 125_000) };
    const lines = [];
    const r = await auditHostGate({ env, now: () => c.t, measure: async ({ budgetMs }) => { calls += 1; c.t += Math.min(5000, budgetMs); return load(cpuOk(97), memOk(50_000)); }, log: (l) => lines.push(l) });
    assert.equal(r.exitCode, 75);
    assert.equal(calls, 1, 'no room for a confirming reading: one reading decides, as before');
    assert.match(lines.join('\n'), /busy on 1 of 1 readings \(not confirmed further/);
    assert.ok(c.t <= 1_000_000 + 125_000 - 120_000 + 5000, 'audit allowance untouched');
  });
  it('M2: an already-stopped measurement starts no PowerShell', async () => {
    const ac = new AbortController(); ac.abort();
    let started = false;
    const r = await H.readMemory({ platform: 'win32', signal: ac.signal, execFile: () => { started = true; return {}; } });
    assert.deepEqual([r.measured, started], [false, false]);
  });
});

describe('code audit R2 fixes: no reading or grant at or past a deadline', () => {
  const assess = (v) => ({ verdict: v, reasons: [v], text: v });
  it('H1/M2: a retry whose sleep reached the deadline is not made', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-host-r2-'));
    try {
      const w = { t: new Date('2026-12-05T08:00:00.000Z') };
      let calls = 0; let ran = false;
      const res = await R.runUnderLease({
        dir, identity: { repoKey: 'aaaaaaaaaaaa', holder: 'main' }, repo: 'o/a', kind: 'test', forMin: 30, pid: process.pid, waitMin: 1, pollMs: 60_000, jitter: 0,
        now: () => w.t, sleep: async (ms) => { w.t = new Date(w.t.getTime() + ms); }, signals: { install: () => () => {} },
        probe: { scope: L.currentScope(), isPidAlive: () => true },
        hostGate: async () => { calls += 1; return assess(calls === 1 ? 'busy' : 'ok'); },
      }, async () => { ran = true; });
      assert.deepEqual([res.ran, res.code, calls, ran], [false, 'host-busy', 1, false]);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
  it('H3: an enclosing deadline binds one-shot mode: already past -> nothing measured; crossed -> host-busy; budget finite', async () => {
    let calls = 0;
    const past = await H.waitForHostCapacity({ waitMin: 0, deadlineMs: 1000, now: () => 5000, measure: async () => { calls += 1; return 'ok'; }, assess });
    assert.deepEqual([past.code, calls], ['host-busy', 0]);
    const c = { t: 0 }; let budget;
    const crossed = await H.waitForHostCapacity({ waitMin: 0, deadlineMs: 2000, now: () => c.t, measure: async ({ budgetMs }) => { budget = budgetMs; c.t = 2500; return 'ok'; }, assess });
    assert.deepEqual([crossed.code, budget], ['host-busy', 2000]);
    assert.equal((await H.waitForHostCapacity({ waitMin: 0, deadlineMs: 2000, now: () => 0, measure: async () => 'ok', assess })).ok, true, 'control: in time admits');
  });
  it('H4: an audit whose step deadline has passed does not start', async () => {
    let calls = 0;
    const r = await auditHostGate({ env: { PREPUSH_STEP_DEADLINE_MS: String(Date.now() - 1000) }, measure: async () => { calls += 1; return load(cpuOk(1), memOk(50_000)); }, log: () => {} });
    assert.deepEqual([r.exitCode, calls], [75, 0]);
  });
  it('M4: the fleet test helper pins an idle host even when the ambient environment pins busy', async () => {
    const { scrubbedEnv } = await import('./helpers/fleet-repo.mjs');
    const before = process.env.FLEET_HOST_LOAD_PIN;
    process.env.FLEET_HOST_LOAD_PIN = BUSY_PIN;
    try { assert.equal(scrubbedEnv().FLEET_HOST_LOAD_PIN, H.IDLE_HOST_PIN); assert.equal(scrubbedEnv({ FLEET_HOST_LOAD_PIN: BUSY_PIN }).FLEET_HOST_LOAD_PIN, BUSY_PIN); } finally {
      if (before === undefined) delete process.env.FLEET_HOST_LOAD_PIN; else process.env.FLEET_HOST_LOAD_PIN = before;
    }
  });
});

describe('delta audit (c52cfcae..4b118981) fixes', () => {
  it('H1: a whitespace-only limit is refused, a real zero accepted', () => {
    assert.throws(() => H.hostLimits({ FLEET_HOST_MEM_MIN_FREE_MB: '  ' }), H.HostLoadConfigError);
    assert.equal(H.hostLimits({ FLEET_HOST_MEM_MIN_FREE_MB: '0' }).memMinFreeMb, 0);
  });
  it('H2/M3: a pin with a misspelled key or not an object is refused', () => {
    for (const bad of ['{"cpuBusyPtc":100,"memFreeMb":65536}', '[1,2]', '"x"']) assert.throws(() => H.pinnedLoad({ FLEET_HOST_LOAD_PIN: bad }), H.HostLoadConfigError, bad);
    assert.equal(H.pinnedLoad({ FLEET_HOST_LOAD_PIN: '{"memFreeMb":100}' }).cpu.measured, false, 'control: an omitted field stays allowed');
  });
  it('H3: the CI gate honours FLEET_HOST_LOAD (off passes, said; invalid throws)', async () => {
    const lines = [];
    const busy = async () => load(cpuOk(99), memOk(50_000));
    assert.equal(await gateRun(parseArgs(['gate', '--wait', '0']), { env: { FLEET_HOST_LOAD: 'off' }, measure: busy, err: (l) => lines.push(l) }), 0);
    assert.match(lines.join(), /gate OFF/);
    await assert.rejects(gateRun(parseArgs(['gate', '--wait', '0']), { env: { FLEET_HOST_LOAD: 'of' }, measure: busy, err: () => {} }), H.HostLoadConfigError);
  });
  it('M1: after a busy reading, a final poll with no time to sample refuses instead of admitting', async () => {
    const c = { t: 0 };
    const verdicts = ['busy', 'unmeasured'];
    const r = await H.waitForHostCapacity({ waitMin: 1, pollMs: 59_950, now: () => c.t, sleep: async (ms) => { c.t += ms; }, measure: async () => verdicts.shift(), assess: (v) => ({ verdict: v, reasons: [v], text: v }) });
    assert.deepEqual([r.ok, r.code], [false, 'host-busy']);
  });
  it('M2: an impossible memory reading (free above total) is not measured', () => {
    assert.equal(H.validMemory({ measured: true, kind: 'commit', totalMb: 100, freeMb: 100_000 }), false);
    assert.equal(H.validMemory({ measured: true, kind: 'commit', totalMb: 100_000, freeMb: 100 }), true);
  });
});
