/**
 * @fileoverview The two heavy-slot records and the runs reclaimed from them (plan docs/plans/fleet-lease-two-slots-and-idle-reclaim.md
 * D2-D4). Pure over an injected clock and probe; the decisions in `lease.mjs` call it.
 *
 * `heavy` is the primary record (the only one an older checkout reads) and `heavy2` the second. A `dormant` record is a
 * `lease run` whose slot another repo took because its process tree used no CPU: it is still tracked, and counts again the
 * moment it shows activity. Everything behind `heavySlots: 2` - absent, this module changes nothing.
 *
 * @module scripts/lib/fleet/lease-slots
 */
import { LIMITS, appendJournal, classifyHeavy, ms, provedGone, sameIdentity } from './lease-model.mjs';

export const SLOT_KEYS = Object.freeze(['heavy', 'heavy2']);

/** Are slot 2 and reclaim switched on for this machine? */
export const slotsEnabled = (lease) => lease.heavySlots === 2;
/** The occupied slot records, primary first. */
export const slotRecords = (lease) => SLOT_KEYS.flatMap((slot) => (lease[slot] ? [{ slot, rec: lease[slot] }] : []));
/** Which slot holds `id`, or null. */
export const slotOf = (lease, id) => SLOT_KEYS.find((k) => lease[k] && sameIdentity(lease[k], id)) ?? null;
/** Does `repoKey` hold either slot? */
export const holdsSlot = (lease, repoKey) => slotRecords(lease).some((r) => r.rec.repoKey === repoKey);
/** The record a token names, wherever it is: `{slot}` | `{dormant}` | null. */
export function findByToken(lease, id, token) {
  const slot = SLOT_KEYS.find((k) => lease[k] && sameIdentity(lease[k], id) && lease[k].token === token);
  if (slot) return { slot, rec: lease[slot] };
  const rec = (lease.dormant ?? []).find((d) => sameIdentity(d, id) && d.token === token);
  return rec ? { dormant: true, rec } : null;
}

/** N1: the primary is filled first, so a lone second holder moves into `heavy`. The SAME object when nothing changes. */
export function normalizeSlots(lease) {
  if (lease.heavy || !lease.heavy2) return lease;
  return { ...lease, heavy: lease.heavy2, heavy2: null };
}

/** Is this dormant run counted? It showed activity, or its runner stopped beating (which proves nothing about its job). */
export const isAwake = (rec, now) => rec.awakeAt !== undefined || !rec.beat || now.getTime() - ms(rec.beat.at) > 3 * LIMITS.heartbeatMs
  || now.getTime() - ms(rec.beat.sampledAt ?? rec.beat.at) > 3 * LIMITS.heartbeatMs;

/** Heavy runs the machine is actually carrying: live slot records (an expired one with a dead pid is gone) plus awake dormant runs. */
export function activeRuns(lease, now, probe) {
  const live = slotRecords(lease).filter(({ rec }) => classifyHeavy(rec, now, probe).verdict !== 'pid-dead').length;
  return live + (lease.dormant ?? []).filter((d) => isAwake(d, now)).length;
}

/** Drop dormant runs that are IDLE and whose pid is proved dead. An awake one is never dropped automatically (plan D4). */
export function reapDormant(lease, now, probe) {
  const list = lease.dormant ?? [];
  const keep = list.filter((d) => isAwake(d, now) || d.pid === undefined || !provedGone(d, probe));
  return keep.length === list.length ? lease : { ...lease, dormant: keep };
}

/**
 * May another repo take this record's slot (plan D4)? Only a run this version heartbeats (it can report activity afterwards),
 * whose runner is beating, whose tree sampling works, whose pid can later be proved gone, and which used no CPU for
 * `reclaimIdleMs`. Anything unmeasured is not idle.
 * @returns {number|null} idle minutes, or null when it may not be reclaimed
 */
export function reclaimableIdleMin(rec, now, probe) {
  const b = rec?.beat;
  if (!b || b.reclaimAware !== true || !b.cpuMovedAt || !b.sampledAt) return null;
  if (rec.pid === undefined || rec.scope !== probe.scope) return null;
  const fresh = 3 * LIMITS.heartbeatMs;
  if (now.getTime() - ms(b.at) > fresh || now.getTime() - ms(b.sampledAt) > fresh) return null;
  const idle = ms(b.sampledAt) - ms(b.cpuMovedAt);
  return idle >= LIMITS.reclaimIdleMs ? Math.floor(idle / 60_000) : null;
}

/** Move the record in `slot` to `dormant` (the whole record), then normalise. */
export function toDormant(lease, slot, now, { reclaimedBy, idleMin }) {
  const rec = { ...lease[slot], reclaimedAt: now.toISOString(), reclaimedBy, idleMin };
  return normalizeSlots({ ...lease, [slot]: null, dormant: [...(lease.dormant ?? []), rec] });
}

/** Remove a dormant record (matched by identity and, when given, token). */
export function removeDormant(lease, id, token) {
  return { ...lease, dormant: (lease.dormant ?? []).filter((d) => !(sameIdentity(d, id) && (token === undefined || d.token === token))) };
}

/**
 * The slot an awake dormant run may take back now, or null: the free primary, else the free second slot when two slots are on
 * and the primary is another repo's (N2: one slot per repo).
 */
export function resumeSlot(lease, rec) {
  if (holdsSlot(lease, rec.repoKey)) return null;
  if (!lease.heavy) return 'heavy';
  if (slotsEnabled(lease) && !lease.heavy2 && lease.heavy.repoKey !== rec.repoKey) return 'heavy2';
  return null;
}

/** Put the awake dormant `rec` back into `slot` and journal it. */
export function resumeDormant(lease, rec, slot, now, expiresAt) {
  const { reclaimedAt, reclaimedBy, idleMin, awakeAt, ...holder } = rec;
  const next = removeDormant(lease, rec, rec.token);
  const back = { ...holder, launchedAt: awakeAt ?? now.toISOString(), expiresAt };
  return appendJournal({ ...next, [slot]: back }, {
    at: now.toISOString(), kind: 'acquired', by: `${rec.holder}@${rec.repo}`, repoKey: rec.repoKey, mode: 'resumed', job: { kind: rec.kind },
  });
}
