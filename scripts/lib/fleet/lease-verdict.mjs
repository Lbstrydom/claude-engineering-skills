/**
 * @fileoverview The ONE answer to "may I start a heavy run now?" (consumer report 60e2ca53). `heavy slot: FREE` only says nobody
 * holds the lease; it twice sat beside a live CI marker that HOLDS BACK fresh heavy runs and beside `host load: BUSY` at 96% CPU.
 * The verdict is CONJUNCTIVE: slot AND CI markers AND host load must all allow it. Pure: callers pass what they measured.
 *
 * Policy (kept from the load-aware lease): an UNMEASURED signal is not held back (fails open) and the line says so, never "yes"
 * without the gap.
 *
 * @module scripts/lib/fleet/lease-verdict
 */

/**
 * Advisory: status is a read, so a slot can be taken after it; `lease acquire` stays the only authority on exclusivity.
 * @param {{slot: {state: string, holder?: string|null}, ciMarkers: {measured: boolean, reason?: string, honoured?: object[]}, host: {verdict: string, reasons?: string[], text?: string}|null}} input
 * `host` null means the gate is switched off (FLEET_HOST_LOAD=off).
 * @returns {{mayStart: boolean, reasons: string[], unmeasured: string[], policy: string, line: string}}
 */
export function heavyStartVerdict({ slot, ciMarkers, host, waiters = [], thisRepo = null }) {
  const reasons = [];
  const unmeasured = [];
  if (slot.state === 'held') reasons.push(`the heavy slot is HELD${slot.holder ? ` by ${slot.holder}` : ''}`);
  else if (slot.state !== 'free') reasons.push(`the heavy slot is ${String(slot.state).toUpperCase()} (a previous holder's lease is not yet reclaimed)`);
  // A fresh acquire cannot jump another repo's queue (lease-run.md): a free slot with someone waiting is not this caller's to take.
  if (waiters.length) reasons.push(`${waiters.length} other repo${waiters.length === 1 ? '' : 's'} queued for the slot (${waiters.map((w) => w.repo ?? w.repoKey).join(', ')}); a fresh acquire from ${thisRepo ?? 'this repo'} does not jump the queue`);
  if (ciMarkers?.measured) {
    for (const m of ciMarkers.honoured ?? []) reasons.push(`CI marker${m.repo ? ` ${m.repo}` : ''} HOLDS BACK fresh heavy runs (${m.state})`);
  } else unmeasured.push(`CI markers (${ciMarkers?.reason ?? 'not read'})`);
  if (host === null) unmeasured.push('host load (gate OFF: FLEET_HOST_LOAD=off)');
  else if (host.verdict === 'busy') reasons.push(`host load BUSY: ${(host.reasons ?? []).join('; ') || host.text}`);
  else if (host.verdict === 'unmeasured') unmeasured.push(`host load (${host.text})`);
  const mayStart = reasons.length === 0;
  const policy = 'an unmeasured signal is not held back (fails open, by design)';
  const gap = unmeasured.length ? ` [unmeasured: ${unmeasured.join('; ')} - ${policy}]` : '';
  const line = `may start heavy now: ${mayStart ? 'yes' : 'no'} - ${mayStart ? 'slot free, no CI marker holds back, host not busy' : reasons.join('; ')}${gap}`;
  return { mayStart, reasons, unmeasured, policy, line };
}
