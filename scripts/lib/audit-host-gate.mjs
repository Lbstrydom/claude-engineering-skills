/**
 * @fileoverview An audit waits for host capacity before it spends anything (plan docs/plans/fleet-lease-host-load-aware.md §2.3).
 *
 * On 2026-12-05 audit rounds started on a saturated machine and timed out, burning provider spend on rounds that measured
 * nothing. An audit takes NO lease slot - it is network-bound, and serialising 10-30 minute audits on the one heavy slot would
 * block every repo's tests - but it does not START into a host measured busy: it waits, bounded, and when the wait runs out it
 * says NOT RUN and exits 75 before any provider call or output envelope. 75 is a non-zero exit, so the pre-push audit gate
 * reads it as "did not run" (`prepush-audit-gate.mjs`), never as a pass.
 *
 * Inside the consumer pre-push hook the audit runs under `prepush-step.mjs run --budget-sec N`, which exports
 * `PREPUSH_STEP_DEADLINE_MS`. There nothing waits and AUDIT_HOST_WAIT_MIN is ignored (as the refusal says); a busy verdict is confirmed by up to two more readings while the audit's allowance remains, so a one-sample spike never refuses a push. Why no wait: the step's budget was sized for the audit itself, so
 * a wait would eat the time the audit needs and a late start would be killed mid-spend by the 124 budget (code audit R1 H4).
 * A busy host ends the step at once with this diagnosis; the push is retried when the host is free.
 *
 * @module scripts/lib/audit-host-gate
 */
import {
  HOST_BUSY_EXIT, HostLoadConfigError, assessHostLoad, fullMeasureMs, hostGateDisabled, hostLimits, measureHostLoad, waitForHostCapacity,
} from './host-load.mjs';

/** How long an audit waits for capacity, in whole minutes (0 = one reading decides). */
export const AUDIT_HOST_WAIT_ENV = 'AUDIT_HOST_WAIT_MIN';
export const AUDIT_HOST_WAIT_DEFAULT_MIN = 15;
/** Epoch ms by which a pre-push step must have finished its own work (exported by `runStep`); it can only shorten a wait. */
export const PREPUSH_STEP_DEADLINE_ENV = 'PREPUSH_STEP_DEADLINE_MS';

/** Pre-push: readings a busy verdict needs (one-shot is too noisy: a 1-point spike refused a push, report 35eed332). */
export const PREPUSH_CONFIRM_READINGS = 3;
/** Pre-push: step time that must remain for the audit itself after the last confirming reading. */
export const PREPUSH_AUDIT_ALLOWANCE_MS = 120_000;
/** Pre-push: the most step time all confirming readings together may spend (three ~3 s samples fit; a stuck probe cannot eat the audit). */
export const PREPUSH_CONFIRM_MAX_MS = 30_000;

/** The audit's wait in minutes; a set but unusable value throws (a typo never silently picks the default). */
export function auditWaitMin(env = process.env) {
  const raw = env[AUDIT_HOST_WAIT_ENV];
  if (raw === undefined || raw === '') return AUDIT_HOST_WAIT_DEFAULT_MIN;
  if (!/^\d+$/.test(raw) || Number(raw) > 720) throw new HostLoadConfigError(`${AUDIT_HOST_WAIT_ENV} must be a whole number of minutes from 0 to 720 (got ${JSON.stringify(raw)})`);
  return Number(raw);
}

/** The enclosing pre-push step's deadline, or null when there is none (or it is not a number). */
export function stepDeadlineMs(env = process.env) {
  const n = Number(env[PREPUSH_STEP_DEADLINE_ENV]);
  return env[PREPUSH_STEP_DEADLINE_ENV] && Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Wait for host capacity before an audit. Never throws: an unusable variable is a refusal (exit 2) said on `log`.
 * @returns {Promise<{run: true} | {run: false, exitCode: number}>}
 */
export async function auditHostGate({ env = process.env, measure = measureHostLoad, sleep, now = () => Date.now(), log = (l) => process.stderr.write(`${l}\n`), signal } = {}) {
  try {
    if (hostGateDisabled(env)) { log('  [host] host load gate OFF (FLEET_HOST_LOAD=off): the audit starts without measuring the host'); return { run: true }; }
    const limits = hostLimits(env);
    const stepDeadline = stepDeadlineMs(env);
    const attempt = (deadlineMs) => waitForHostCapacity({
      waitMin: stepDeadline === null ? auditWaitMin(env) : 0, deadlineMs, minMeasureMs: fullMeasureMs(env), now, signal, ...(sleep ? { sleep } : {}),
      measure: ({ budgetMs }) => measure({ env, budgetMs, signal }), assess: (load) => assessHostLoad(load, limits),
      log: (l) => log(`  [host] ${l}`),
    });
    let res = await attempt(stepDeadline);
    let readings = 1; let busyReadings = 1;
    const confirmFrom = now();
    // Pre-push: no wait, but a busy reading is CONFIRMED by up to PREPUSH_CONFIRM_READINGS-1 more, each only while the step still has
    // PREPUSH_AUDIT_ALLOWANCE_MS left after it, so a one-sample spike never refuses a push and the audit's budget is never spent.
    if (stepDeadline !== null) {
      for (let i = 1; i < PREPUSH_CONFIRM_READINGS && !res.ok && res.code === 'host-busy' && res.assessment?.verdict === 'busy'; i += 1) {
        const bound = Math.min(stepDeadline - PREPUSH_AUDIT_ALLOWANCE_MS, confirmFrom + PREPUSH_CONFIRM_MAX_MS);
        if (bound - now() < fullMeasureMs(env)) break;
        log(`  [host] busy reading ${i} of ${PREPUSH_CONFIRM_READINGS}: ${res.assessment.reasons.join('; ')}; confirming`);
        const next = await attempt(bound);
        readings += 1;
        // Only a MEASURED non-busy reading shows recovery: an unmeasured confirmation keeps the busy verdict (fail closed, review M1).
        res = next.ok && next.assessment.verdict === 'unmeasured' ? { ...res, waitedMs: next.waitedMs } : next;
        if (res.ok) break;
        if (next.assessment?.verdict === 'busy') busyReadings += 1;
      }
    }
    if (res.ok) {
      if (res.assessment.verdict === 'unmeasured') log(`  [host] host load UNMEASURED (${res.assessment.text}): not held back`);
      return { run: true };
    }
    if (res.code === 'stopped') { log('  [host] stopped while waiting for host capacity. The audit did NOT RUN.'); return { run: false, exitCode: 130 }; }
    const remedy = stepDeadline === null
      ? `re-run the audit when the host is free (${AUDIT_HOST_WAIT_ENV} sets the wait)`
      : `inside the pre-push hook ${AUDIT_HOST_WAIT_ENV} is ignored (the step budget is the audit's): push again when the host is free, or raise FLEET_HOST_CPU_MAX_PCT for this push`;
    log(`NOT RUN - machine busy${stepDeadline === null ? ` after ${Math.round(res.waitedMs / 1000)} s` : ` on ${busyReadings} of ${readings} readings${busyReadings < PREPUSH_CONFIRM_READINGS ? ' (not confirmed further: the step budget or an unmeasured reading stopped it)' : ''}`}: ${res.assessment.reasons.join('; ')}. No provider was called and no result was written; ${remedy}.`);
    return { run: false, exitCode: HOST_BUSY_EXIT };
  } catch (e) {
    if (!(e instanceof HostLoadConfigError)) throw e;
    log(`NOT RUN - ${e.message}`);
    return { run: false, exitCode: 2 };
  }
}
