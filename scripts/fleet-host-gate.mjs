#!/usr/bin/env node
/**
 * @fileoverview Measure the host, publish it, or wait for it to have capacity (plan docs/plans/fleet-lease-host-load-aware.md).
 *
 *   node fleet-host-gate.mjs check [--json]
 *   node fleet-host-gate.mjs publish --to <dir>
 *   node fleet-host-gate.mjs gate --wait <min> [--snapshot <file>] [--require-host]
 *
 * `gate` is the self-hosted CI pre-job gate. CI in an isolated WSL distro cannot read the machine lease or start Windows
 * programs, and a saturated Windows host is invisible from inside the VM (measured 2026-12-05). So a Windows scheduled task
 * runs `publish` into the distro's own filesystem, and the job runs `gate`, which waits while this machine (the VM) or a fresh
 * host snapshot is busy. On expiry it prints `NOT RUN - machine busy` and exits 75: never a pass. A required host reading that stays
 * missing for 5 minutes ends the wait early with `NOT RUN - the host's load could not be measured`, also 75.
 *
 * Node built-ins only, through `lib/cli-entry.mjs` and `lib/host-load.mjs`: these three files are copied as-is into a CI
 * distro (`skills/fleet/references/lease-run.md` §The host gate).
 *
 * Exit: 0 ok (or unmeasured, said) · 75 busy / not run · 2 bad arguments or variables · 130 stopped.
 *
 * @module scripts/fleet-host-gate
 */
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import {
  HOST_BUSY_EXIT, HOST_UNKNOWN_MAX_MS, HostLoadConfigError, SNAPSHOT_MAX_AGE_MS, assessForGate, assessHostLoad, fullMeasureMs, hostGateDisabled, hostLimits, measureAndAssess, measureHostLoad,
  readSnapshot, waitForHostCapacity, writeSnapshot,
} from './lib/host-load.mjs';

const USAGE = `Usage:
  node fleet-host-gate.mjs check [--json]                 one reading of this machine; exit 0 ok/unmeasured, 75 busy
  node fleet-host-gate.mjs publish --to <dir>             measure and write <dir>/host-load.json (Windows scheduled task)
  node fleet-host-gate.mjs gate --wait <min> [--snapshot <file>] [--require-host]
                                                          CI pre-job gate: wait while this machine or the host snapshot is busy
Limits: FLEET_HOST_CPU_MAX_PCT (90), FLEET_HOST_MEM_MIN_FREE_MB (4096), FLEET_HOST_SAMPLE_MS (3000).
Exit: 0 ok · 75 busy / NOT RUN · 2 bad arguments · 130 stopped.`;

class UsageError extends Error {}

/** Parse `argv` (after the node and script paths). Pure; throws UsageError. */
export function parseArgs(argv) {
  const [sub, ...rest] = argv;
  if (!['check', 'publish', 'gate'].includes(sub)) throw new UsageError(`expected check, publish or gate (got ${JSON.stringify(sub ?? '')})`);
  const o = { sub, json: false, requireHost: false };
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    const value = () => { const v = rest[i + 1]; if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value`); i += 1; return v; };
    if (a === '--json' && sub === 'check') o.json = true;
    else if (a === '--to' && sub === 'publish') o.to = value();
    else if (a === '--snapshot' && sub === 'gate') o.snapshot = value();
    else if (a === '--require-host' && sub === 'gate') o.requireHost = true;
    else if (a === '--wait' && sub === 'gate') {
      const v = value(); o.waitMin = Number(v);
      if (!/^\d+$/.test(v) || o.waitMin > 720) throw new UsageError(`--wait must be a whole number of minutes from 0 to 720 (got ${JSON.stringify(v)})`);
    } else throw new UsageError(`${sub}: unknown argument ${JSON.stringify(a)} (or one not valid for ${sub})`);
  }
  if (sub === 'publish' && !o.to) throw new UsageError('publish needs --to <dir>');
  if (sub === 'gate' && o.waitMin === undefined) throw new UsageError('gate needs --wait <min> (0 = decide on one reading)');
  if (o.requireHost && !o.snapshot) throw new UsageError('--require-host needs --snapshot <file>: there is no default path');
  return o;
}

/**
 * Run one sub-command. Effects are injected so the gate is tested without a real host or clock.
 * @returns {Promise<number>} the exit code
 */
export async function run(o, { env = process.env, measure = measureHostLoad, read = readSnapshot, write = writeSnapshot, out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(`${s}\n`), sleep, now = () => Date.now(), signal } = {}) {
  const limits = hostLimits(env);
  if (o.sub === 'check') {
    // The ONE shared measurement + decision (60e2ca53): `lease status` reads host load through the same function.
    const { load, assessment: a, window } = await measureAndAssess({ env, measure, signal });
    if (signal?.aborted) { err('fleet-host-gate: stopped. NOT RUN.'); return 130; }
    if (o.json) out(`${JSON.stringify({ verdict: a.verdict, reasons: a.reasons, text: a.text, window, load })}\n`);
    else err(`host load: ${a.verdict} (${a.text}; ${window})`);
    return a.verdict === 'busy' ? HOST_BUSY_EXIT : 0;
  }
  if (o.sub === 'publish') {
    const load = await measure({ env, signal });
    if (signal?.aborted) { err('fleet-host-gate: stopped; nothing published.'); return 130; }
    const file = write(o.to, load);
    err(`host load published to ${file}: ${assessHostLoad(load, limits).text}`);
    return 0;
  }
  // gate - the shared switch applies here too (delta audit H3): off is said and passes; an invalid value throws HostLoadConfigError.
  if (hostGateDisabled(env)) { err('fleet-host-gate: host load gate OFF (FLEET_HOST_LOAD=off): not measured, not held back'); return 0; }
  const pollMs = Number(env.FLEET_HOST_POLL_MS) > 0 ? Number(env.FLEET_HOST_POLL_MS) : 30_000; // a test seam for the interval only
  const snapshotOf = () => (o.snapshot ? read(o.snapshot, new Date(now()), SNAPSHOT_MAX_AGE_MS) : { measured: false, reason: 'no --snapshot given' });
  const res = await waitForHostCapacity({
    waitMin: o.waitMin, pollMs, signal, now, ...(sleep ? { sleep } : {}), log: (l) => err(`fleet-host-gate: ${l}`), minMeasureMs: fullMeasureMs(env), unknownMaxMs: HOST_UNKNOWN_MAX_MS,
    measure: async ({ budgetMs }) => ({ local: await measure({ env, budgetMs, signal }), snapshot: snapshotOf() }),
    assess: (r) => assessForGate({ ...r, requireHost: o.requireHost, limits }),
  });
  if (res.ok) {
    err(`fleet-host-gate: ${res.assessment.verdict === 'unmeasured' ? 'host load UNMEASURED - not held back' : 'ok'}${o.requireHost ? '' : ' (fail-open without --require-host)'}: ${res.assessment.text}`);
    return 0;
  }
  if (res.code === 'stopped') { err('fleet-host-gate: stopped while waiting. NOT RUN.'); return 130; }
  if (res.assessment.hostUnknown) {
    err(`fleet-host-gate: NOT RUN after ${Math.round(res.waitedMs / 1000)} s - the host's load could not be measured${res.unknownMs ? ` for the last ${Math.round(res.unknownMs / 1000)} s` : ''} (nothing measured was busy then): ${res.assessment.reasons.join('; ')}. Fix the reading, then re-run the job; this is not a test result.`);
    return HOST_BUSY_EXIT;
  }
  err(`fleet-host-gate: NOT RUN - machine busy after ${Math.round(res.waitedMs / 1000)} s: ${res.assessment.reasons.join('; ')}. Re-run the job when the host is free; this is not a test result.`);
  return HOST_BUSY_EXIT;
}

async function main() {
  const argv = process.argv.slice(2);
  // Only as the FIRST argument: a self-check or help flag buried in a real `gate` call must never skip the gate (audit R1 H3).
  if (argv[0] === '--selfcheck-relocation' && argv.length === 1) { process.stdout.write('OK\n'); return; }
  if (argv[0] === '--help' || argv[0] === '-h') { process.stdout.write(`${USAGE}\n`); return; }
  let o;
  try { o = parseArgs(argv); } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    process.stderr.write(`fleet-host-gate: ${e.message}\n${USAGE}\n`); process.exitCode = 2; return;
  }
  const abort = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => abort.abort());
  try { process.exitCode = await run(o, { signal: abort.signal }); } catch (e) {
    if (!(e instanceof HostLoadConfigError)) throw e;
    process.stderr.write(`fleet-host-gate: ${e.message}\n`); process.exitCode = 2;
  }
}

// Natural exit, never process.exit: stdout drains first (a piped stdout is asynchronous on Windows).
if (isInvokedAsScript(import.meta.url)) await main();
