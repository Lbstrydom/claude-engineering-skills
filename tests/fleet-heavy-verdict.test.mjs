/**
 * @fileoverview Consumer report 60e2ca53: `lease status` printed `heavy slot: FREE` beside a live CI marker and a BUSY host, and the
 * host gate and the lease sampled different windows so they disagreed in the same minute. One conjunctive verdict, one shared
 * measurement and decision.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { heavyStartVerdict } from '../scripts/lib/fleet/lease-verdict.mjs';
import { hostGateFromEnv } from '../scripts/lib/fleet/lease-host.mjs';
import * as H from '../scripts/lib/host-load.mjs';
import { parseArgs, run as gateRun } from '../scripts/fleet-host-gate.mjs';
import { world } from './helpers/fleet-lease-world.mjs';

const free = { state: 'free' };
const clearCi = { measured: true, markers: [], honoured: [] };
const okHost = { verdict: 'ok', reasons: [], text: 't' };

describe('heavyStartVerdict: one conjunctive answer', () => {
  it('slot FREE + a live CI marker = no (the 21:35Z reading)', () => {
    const v = heavyStartVerdict({ slot: free, ciMarkers: { measured: true, markers: [], honoured: [{ repo: 'o/storyline', state: 'live' }] }, host: okHost });
    assert.equal(v.mayStart, false);
    assert.match(v.line, /^may start heavy now: no - CI marker o\/storyline HOLDS BACK/);
  });
  it('slot FREE + host BUSY = no (the 22:38Z reading)', () => {
    const v = heavyStartVerdict({ slot: free, ciMarkers: clearCi, host: { verdict: 'busy', reasons: ['CPU 96% busy'], text: 't' } });
    assert.equal(v.mayStart, false);
    assert.match(v.line, /host load BUSY: CPU 96% busy/);
  });
  it('a held or expired slot = no', () => {
    assert.equal(heavyStartVerdict({ slot: { state: 'held', holder: 'a' }, ciMarkers: clearCi, host: okHost }).mayStart, false);
    assert.equal(heavyStartVerdict({ slot: { state: 'expired' }, ciMarkers: clearCi, host: okHost }).mayStart, false);
  });
  it('a free slot with another repo queued = no (a fresh acquire does not jump the queue)', () => {
    const v = heavyStartVerdict({ slot: free, ciMarkers: clearCi, host: okHost, waiters: [{ repo: 'o/other', repoKey: 'k' }], thisRepo: 'o/me' });
    assert.equal(v.mayStart, false);
    assert.match(v.line, /1 other repo queued for the slot \(o\/other\)/);
  });
  it('everything clear = yes; an unmeasured signal fails open and the line says so', () => {
    assert.match(heavyStartVerdict({ slot: free, ciMarkers: clearCi, host: okHost }).line, /^may start heavy now: yes - /);
    const v = heavyStartVerdict({ slot: free, ciMarkers: { measured: false, reason: 'cannot list' }, host: { verdict: 'unmeasured', text: 'no cpu' } });
    assert.equal(v.mayStart, true);
    assert.match(v.line, /^may start heavy now: yes - .*\[unmeasured: CI markers \(cannot list\); host load \(no cpu\) - an unmeasured signal is not held back \(fails open, by design\)\]/);
    assert.match(heavyStartVerdict({ slot: free, ciMarkers: clearCi, host: null }).line, /unmeasured: host load \(gate OFF/);
  });
});

describe('lease status carries the verdict', () => {
  it('prints the line, annotates FREE, and --json carries the same verdict', () => {
    const w = world();
    const busy = { FLEET_HOST_LOAD_PIN: '{"cpuBusyPct":96,"memFreeMb":60000}' };
    const st = w.runA(['lease', 'status'], busy);
    assert.equal(st.status, 0, st.stderr);
    assert.match(st.stdout, /heavy slot: FREE \(the lease only/);
    assert.match(st.stdout, /may start heavy now: no - host load BUSY/);
    const js = JSON.parse(w.runA(['lease', 'status', '--json'], busy).stdout);
    assert.equal(js.verdict.mayStart, false);
    assert.match(js.verdict.line, /^may start heavy now: no/);
    const idle = JSON.parse(w.runA(['lease', 'status', '--json'], { FLEET_HOST_LOAD_PIN: H.IDLE_HOST_PIN }).stdout);
    assert.equal(idle.verdict.mayStart, true);
  });
});

describe('the gate and the lease share ONE measurement and decision', () => {
  it('a load that swings across the limit gives the gate check and the lease host gate the SAME window and verdict', async () => {
    // The counters depend on the window actually slept: a 1 s window sees a burst (96% busy), the 3 s window the quiet around it
    // (50%) - the 21:33Z/22:18Z reports. A caller sampling its own window lands on the other side of the 90% limit.
    const rig = () => {
      let busy = 0; let idle = 0; const slept = [];
      const cpus = () => [{ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }];
      const sleep = async (ms) => { slept.push(ms); const pct = ms <= 1000 ? 0.96 : 0.5; busy += pct * ms; idle += (1 - pct) * ms; };
      const measure = (o) => H.measureHostLoad({ ...o, cpus, sleep, platform: 'linux', readFile: (p) => (p === '/proc/meminfo' ? 'MemTotal: 100000000 kB\nMemAvailable: 90000000 kB\n' : 'x') });
      return { measure, slept };
    };
    const env = {};
    // The fixture itself separates the windows (the instrument is not blind): 1000 ms is busy, 3000 ms is ok.
    const probe = rig();
    assert.equal(H.assessHostLoad(await probe.measure({ env: { FLEET_HOST_SAMPLE_MS: '1000' } })).verdict, 'busy');
    assert.equal(H.assessHostLoad(await rig().measure({ env })).verdict, 'ok');
    const g = rig(); let stderr = '';
    const code = await gateRun(parseArgs(['check']), { env, measure: g.measure, err: (s) => { stderr += s; } });
    const l = rig();
    const leaseAssess = await hostGateFromEnv(env, { measure: l.measure })();
    assert.deepEqual(g.slept, l.slept, 'one window');
    assert.deepEqual(g.slept, [H.HOST_LIMIT_DEFAULTS.sampleMs]);
    assert.equal(code === H.HOST_BUSY_EXIT ? 'busy' : 'ok', leaseAssess.verdict, 'one verdict');
    assert.match(stderr, /sampled over 3000 ms/);
  });

  it('a pinned FLEET_CPU_BUSY_PCT never reaches the verdict; an unusable host-load variable and a queued waiter both say no', () => {
    const w = world();
    const calm = { FLEET_HOST_LOAD_PIN: H.IDLE_HOST_PIN };
    const pinned = JSON.parse(w.runA(['lease', 'status', '--json'], { ...calm, FLEET_CPU_BUSY_PCT: '99' }).stdout);
    assert.equal(pinned.verdict.mayStart, true, 'the display pin does not make the verdict busy');
    const bad = JSON.parse(w.runA(['lease', 'status', '--json'], { FLEET_HOST_CPU_MAX_PCT: 'nope', FLEET_HOST_LOAD_PIN: '' }).stdout);
    assert.equal(bad.verdict.mayStart, false);
    assert.match(bad.verdict.line, /configuration is unusable/);
  });

  it('lease status states the SAME window the gate uses (red before 60e2ca53: it sampled 1000 ms)', () => {
    const w = world();
    const env = { FLEET_HOST_SAMPLE_MS: '200', FLEET_HOST_LOAD_PIN: '', FLEET_CPU_BUSY_PCT: '' };
    const st = w.runA(['lease', 'status'], env);
    assert.equal(st.status, 0, st.stderr);
    assert.match(st.stdout, /machine CPU: \d+% busy across \d+ cores \(sampled over 200 ms\)/);
    assert.match(st.stdout, /host load: .*sampled over 200 ms/);
    assert.doesNotMatch(st.stdout, /sampled over 1000 ms/);
  });
});

describe('two heavy slots', () => {
  const base = { slot: { state: 'held', holder: 'chip-a' }, ciMarkers: { measured: true, honoured: [] }, host: { verdict: 'ok' } };

  it('a held first slot with a free, admitted second one says yes (slot 2)', () => {
    const v = heavyStartVerdict({ ...base, slots: { ok: true, slot: 'heavy2' } });
    assert.equal(v.mayStart, true);
    assert.match(v.line, /yes \(slot 2\)/);
  });

  it('a refused second slot says why; a busy host still wins', () => {
    assert.match(heavyStartVerdict({ ...base, slots: { ok: false, reason: 'no second slot: CPU 80%' } }).line, /no - .*CPU 80%/);
    assert.equal(heavyStartVerdict({ ...base, host: { verdict: 'busy', reasons: ['x'] }, slots: { ok: true, slot: 'heavy2' } }).mayStart, false);
  });
});
