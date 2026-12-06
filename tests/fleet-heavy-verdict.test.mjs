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
    // The 1 s window reads busy, the 3 s window reads idle (the 21:33Z/22:18Z reports): any caller that sampled its own window disagreed.
    const cpusFor = () => { let n = 0; return () => { n += 1; return [{ times: { user: n === 1 ? 0 : 1, nice: 0, sys: 0, idle: n === 1 ? 0 : 1, irq: 0 } }]; }; };
    let lastWindow = null;
    const sleepFor = (ms) => { lastWindow = ms; };
    const measureWith = (o) => H.measureHostLoad({ ...o, cpus: cpusFor(), sleep: async (ms) => sleepFor(ms), platform: 'linux', readFile: (p) => (p === '/proc/meminfo' ? 'MemTotal: 100000000 kB\nMemAvailable: 90000000 kB\n' : 'x') });
    const env = {};
    let stderr = '';
    const code = await gateRun(parseArgs(['check']), { env, measure: measureWith, err: (s) => { stderr += s; } });
    const gateWindow = lastWindow;
    const leaseAssess = await hostGateFromEnv(env, { measure: measureWith })();
    assert.equal(lastWindow, gateWindow, 'one window');
    assert.equal(gateWindow, H.HOST_LIMIT_DEFAULTS.sampleMs);
    assert.equal(code === H.HOST_BUSY_EXIT ? 'busy' : 'ok', leaseAssess.verdict === 'busy' ? 'busy' : 'ok', 'one verdict');
    assert.match(stderr, /sampled over 3000 ms/);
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
