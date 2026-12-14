/**
 * @fileoverview The lease's host gate (plan docs/plans/fleet-lease-host-load-aware.md §2.2): measure the host BEFORE a fresh-grant
 * decision - never inside the `lease.lock` transaction - and hand the assessment to `decideAcquire` on its probe
 * (`probe.hostBusy`, and `probe.hostRoom` for the second slot's stricter headroom). Both production callers of `decideAcquire` (`runUnderLease` and the one-shot `lease acquire`) use this.
 *
 * @module scripts/lib/fleet/lease-host
 */
import { HostLoadConfigError, hostGateDisabled, hostLimits, measureAndAssess, validCpu, validMemory } from '../host-load.mjs';
import { SECOND_SLOT } from './lease-model.mjs';

const SLOT2_VARS = Object.freeze({
  cpuMaxPct: ['FLEET_HOST_SLOT2_CPU_MAX_PCT', 1, 100],
  memMinFreeMb: ['FLEET_HOST_SLOT2_MEM_MIN_FREE_MB', 0, 10_000_000],
});

/** The second slot's headroom limits: the defaults in `SECOND_SLOT`, overridable by whole numbers. A typo throws. */
export function slot2Limits(env = process.env) {
  const out = { cpuMaxPct: SECOND_SLOT.cpuMaxPct, memMinFreeMb: SECOND_SLOT.memMinFreeMb };
  for (const [key, [name, lo, hi]] of Object.entries(SLOT2_VARS)) {
    const raw = env[name];
    if (raw === undefined || raw === '') continue;
    const n = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < lo || n > hi) throw new HostLoadConfigError(`${name} must be a whole number from ${lo} to ${hi} (got ${JSON.stringify(raw)})`);
    out[key] = n;
  }
  return out;
}

/**
 * Is there headroom for a second heavy run? Both figures must be MEASURED: an unmeasured one never admits it (the opposite
 * of the busy gate, which fails open - here the doubt must mean fewer runs).
 */
export function assessRoom(load, limits) {
  const c = load?.cpu; const m = load?.memory;
  if (!validCpu(c) || !validMemory(m)) return { verdict: 'unmeasured', reasons: ['host headroom not measured'] };
  const reasons = [];
  if (!(c.busyPct < limits.cpuMaxPct)) reasons.push(`CPU ${c.busyPct}% busy (second slot needs under ${limits.cpuMaxPct}%)`);
  if (!(m.freeMb >= limits.memMinFreeMb)) reasons.push(`${(m.freeMb / 1024).toFixed(1)} GB commit free (second slot needs ${(limits.memMinFreeMb / 1024).toFixed(1)} GB)`);
  return { verdict: reasons.length ? 'no-room' : 'room', reasons };
}

/**
 * The host gate configured by the environment: null when `FLEET_HOST_LOAD=off`, else `({budgetMs, signal}) => assessment`.
 * Throws `HostLoadConfigError` on an unusable variable (a typo never silently picks a default).
 */
export function hostGateFromEnv(env = process.env, { measure } = {}) {
  if (hostGateDisabled(env)) return null;
  hostLimits(env); // an unusable variable throws HERE, at configuration
  const room = slot2Limits(env);
  return async ({ budgetMs, signal } = {}) => {
    const r = await measureAndAssess({ env, budgetMs, signal, ...(measure ? { measure } : {}) });
    return { ...r.assessment, room: assessRoom(r.load, room) };
  };
}

/**
 * One reading for one decision. Returns the assessment (null when the gate is off). Says ONCE per `state` that the gate is off
 * or that the host could not be measured - an unmeasured host is not held back, and that is never silent.
 * @param {null|((o: {budgetMs?: number, signal?: AbortSignal}) => Promise<object>)} gate
 */
export async function hostAssessmentFor(gate, { budgetMs, signal, log = () => {}, state = {} } = {}) {
  if (!gate) {
    if (!state.saidOff) { state.saidOff = true; log('host load gate OFF (FLEET_HOST_LOAD=off): the host is not measured, so host load holds nothing back'); }
    return null;
  }
  const a = await gate({ budgetMs, signal });
  if (a.verdict === 'unmeasured' && !state.saidUnmeasured) { state.saidUnmeasured = true; log(`host load UNMEASURED (${a.text}): not held back`); }
  return a;
}

/**
 * The probe a decision sees: `hostBusy` only when the host is BUSY (`hostBusyOf` reads nothing else), and `hostRoom` - the
 * second slot's headroom with the time it was measured - whenever a reading carries it. No reading means no second slot.
 */
export function withHost(probe, assessment, measuredAt) {
  if (!assessment) return probe;
  return {
    ...probe,
    ...(assessment.verdict === 'busy' ? { hostBusy: assessment } : {}),
    ...(assessment.room ? { hostRoom: { ...assessment.room, measuredAt } } : {}),
  };
}
