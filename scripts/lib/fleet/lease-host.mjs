/**
 * @fileoverview The lease's host gate (plan docs/plans/fleet-lease-host-load-aware.md §2.2): measure the host BEFORE a fresh-grant
 * decision - never inside the `lease.lock` transaction - and hand the assessment to `decideAcquire` on its probe
 * (`probe.hostBusy`). Both production callers of `decideAcquire` (`runUnderLease` and the one-shot `lease acquire`) use this.
 *
 * @module scripts/lib/fleet/lease-host
 */
import { hostGateDisabled, hostLimits, measureAndAssess } from '../host-load.mjs';

/**
 * The host gate configured by the environment: null when `FLEET_HOST_LOAD=off`, else `({budgetMs, signal}) => assessment`.
 * Throws `HostLoadConfigError` on an unusable variable (a typo never silently picks a default).
 */
export function hostGateFromEnv(env = process.env, { measure } = {}) {
  if (hostGateDisabled(env)) return null;
  hostLimits(env); // an unusable variable throws HERE, at configuration
  return async ({ budgetMs, signal } = {}) => (await measureAndAssess({ env, budgetMs, signal, ...(measure ? { measure } : {}) })).assessment;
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

/** The probe a decision sees: the host assessment attached only when it is BUSY (`hostBusyOf` reads nothing else). */
export const withHostBusy = (probe, assessment) => (assessment?.verdict === 'busy' ? { ...probe, hostBusy: assessment } : probe);
