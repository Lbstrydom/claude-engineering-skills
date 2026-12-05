/**
 * @fileoverview CES's own sandbox pre-push (`prepush-check.mjs`) runs its heavy `check` UNDER the machine lease and its host gate
 * (plan docs/plans/fleet-lease-host-load-aware.md §2.3). Before, the pre-push hook never consulted the lease: a push started its
 * suite into whatever the box was doing, and on 2026-12-05 that meant fs-walk tests timing out on a saturated host.
 *
 * Outcomes, never a pass that did not run:
 *  - granted: the checks run; the slot is released afterwards (and synchronously on a stop signal, `releaseNow`);
 *  - not granted (slot held, a turn, host busy) after the bounded wait: `NOT RUN`, exit 1 - the hook refuses the push;
 *  - the lease cannot be USED (`lease-error`): said, and the SAME bounded host gate runs directly before the checks; busy past the
 *    wait is `NOT RUN`, unmeasured or the gate switched off is said and the checks run (the lease is cooperative: an unusable
 *    lease file must not block every push).
 * A push made inside `fleet lease run` (its token inherited) runs within that lease without acquiring.
 *
 * @module scripts/lib/prepush-lease
 */
import { HostLoadConfigError, assessHostLoad, fullMeasureMs, hostLimits, measureHostLoad, waitForHostCapacity } from '../host-load.mjs';
import { LeaseConfigError, decideRelease, defaultProbe, machineDir, transactLease } from './lease.mjs';
import { LEASE_RUN_TOKEN_ENV, runDecision, runUnderLease } from './lease-run.mjs';
import { hostGateFromEnv } from './lease-host.mjs';

/** Minutes a pre-push waits for the heavy slot and host capacity. */
export const PREPUSH_LEASE_WAIT_ENV = 'AUDIT_PREPUSH_LEASE_WAIT_MIN';
export const PREPUSH_LEASE_WAIT_DEFAULT_MIN = 20;
/**
 * The slot is asked for this long. The checks run SYNCHRONOUSLY (spawnSync), so the heartbeat cannot renew during them: the term
 * is the longest a pre-push may take. Past it the slot reads expired with a live pid, which is never taken over (classifyHeavy).
 */
export const PREPUSH_LEASE_FOR_MIN = 120;

export function prepushWaitMin(env = process.env) {
  const raw = env[PREPUSH_LEASE_WAIT_ENV];
  if (raw === undefined || raw === '') return PREPUSH_LEASE_WAIT_DEFAULT_MIN;
  if (!/^\d+$/.test(raw) || Number(raw) > 720) throw new HostLoadConfigError(`${PREPUSH_LEASE_WAIT_ENV} must be a whole number of minutes from 0 to 720 (got ${JSON.stringify(raw)})`);
  return Number(raw);
}

const NOT_RUN = (why) => [
  `✗  pre-push NOT RUN - ${why}`,
  '   The push was NOT verified and is refused; this is not a test failure. Push again when the machine is free,',
  '   or raise the wait with AUDIT_PREPUSH_LEASE_WAIT_MIN.',
];

/**
 * Run `job` (the sandbox checks, synchronous, returning an exit code) under the lease. Effects are injected for tests.
 * @param {object} o
 * @param {{repoKey: string, repo: string}|null} o.repo - this checkout's lease identity (null: unidentifiable -> lease-error path)
 * @param {string} o.branch
 * @param {(ctx: {releaseNow: () => void}) => number} o.job
 * @returns {Promise<number>} the exit code for the hook
 */
export async function runPrepushUnderLease({
  repo, branch, job, env = process.env, log = (l) => process.stderr.write(`${l}\n`), runUnder = runUnderLease, measure = measureHostLoad, sleep,
}) {
  let waitMin; let gate;
  try { waitMin = prepushWaitMin(env); gate = hostGateFromEnv(env); } catch (e) {
    if (!(e instanceof HostLoadConfigError)) throw e;
    for (const l of NOT_RUN(e.message)) log(l);
    return 1;
  }
  let dir = null; let leaseProblem = null;
  try { dir = machineDir(env); } catch (e) { if (e instanceof LeaseConfigError) leaseProblem = e.message; else throw e; }
  if (!repo) leaseProblem = leaseProblem ?? 'this repository could not be identified for the lease';
  if (!leaseProblem) {
    const identity = { repoKey: repo.repoKey, holder: `prepush:${branch}`.slice(0, 80) };
    log(`→ Taking the machine's heavy slot for the pre-push checks (waits up to ${waitMin} min for the slot and host capacity)`);
    const res = await runUnder({
      dir, identity, repo: repo.repo, kind: 'gate', forMin: PREPUSH_LEASE_FOR_MIN, waitMin, endTurn: true, note: 'pre-push checks',
      inheritedToken: env[LEASE_RUN_TOKEN_ENV] || undefined, hostGate: gate, log: (l) => log(`  [lease] ${l}`),
    }, async ({ token, nested }) => {
      // A stop signal in the checks exits the process at once (it must remove the sandbox first): release synchronously then,
      // or the slot would read HELD for the rest of its term with nothing running.
      const releaseNow = () => {
        if (nested) return;
        // Said on failure, synchronously (the process exits right after): the slot then stays held until its term ends.
        const fail = (why) => process.stderr.write(`  [lease] the heavy slot could NOT be released on stop (${why}); it stays held by ${identity.holder} until its term ends - "fleet lease release --force --reason" once the checks are confirmed stopped\n`);
        try {
          const out = runDecision(transactLease, dir, (lease) => decideRelease(lease, { identity, repo: repo.repo, token, endTurn: true }, new Date(), defaultProbe()));
          if (out.status !== 'decided' || out.decision.ok !== true) fail(out.status === 'decided' ? out.decision.reason : out.reason);
        } catch (e) { fail(e.message); }
      };
      return job({ releaseNow });
    });
    if (res.ran) return res.signalled ? 130 : res.result;
    if (res.outcome === 'not-granted') {
      for (const l of NOT_RUN(res.code === 'host-busy' ? `machine busy (${res.reason})` : `the heavy slot was not granted (${res.code}: ${res.reason})`)) log(l);
      return 1;
    }
    if (res.outcome === 'bad-request') { for (const l of NOT_RUN(`the lease refused the request (${res.reason})`)) log(l); return 1; }
    leaseProblem = res.reason ?? 'the lease could not be used';
  }
  // lease-error: the lease is cooperative, but the host gate still applies before heavy work starts.
  log(`  ⚠ the machine lease could not be used (${leaseProblem}); checking host capacity directly before the checks`);
  if (!gate) { log('  host load gate OFF (FLEET_HOST_LOAD=off): the checks start without measuring the host'); return job({ releaseNow: () => {} }); }
  const limits = hostLimits(env);
  const wait = await waitForHostCapacity({
    waitMin, minMeasureMs: fullMeasureMs(env), ...(sleep ? { sleep } : {}), log: (l) => log(`  [host] ${l}`),
    measure: ({ budgetMs }) => measure({ env, budgetMs }), assess: (load) => assessHostLoad(load, limits),
  });
  if (!wait.ok) { for (const l of NOT_RUN(`machine busy (${wait.assessment?.reasons?.join('; ') ?? wait.code})`)) log(l); return 1; }
  if (wait.assessment.verdict === 'unmeasured') log(`  host load UNMEASURED (${wait.assessment.text}): not held back`);
  return job({ releaseNow: () => {} });
}
