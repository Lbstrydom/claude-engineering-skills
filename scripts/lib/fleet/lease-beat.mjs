/**
 * @fileoverview The `lease run` heartbeat: the job tree's CPU, the renewal it earns, and the reclaimed run that wakes up
 * (plans fleet-lease-run-heartbeat and fleet-lease-two-slots-and-idle-reclaim D4). Pure over an injected clock.
 *
 * @module scripts/lib/fleet/lease-beat
 */
import { LIMITS, ms, refuse, sameIdentity } from './lease-model.mjs';
import { findByToken, resumeDormant, resumeSlot, slotOf } from './lease-slots.mjs';

/**
 * How long the holder's process tree has used no CPU, per its `lease run` heartbeats (ms), or null when nothing measured it:
 * no heartbeat, or CPU never read. The idle clock runs from the last beat that saw CPU move; past the last beat it is not
 * extended (a runner that stopped beating proves nothing about its tree).
 */
export function treeIdleMs(heavy, now) {
  const b = heavy?.beat;
  if (!b || !b.cpuMovedAt) return null;
  // Measured up to the last beat that actually SAMPLED the tree: a beat whose sample failed proves nothing about idleness.
  return Math.max(0, Math.min(now.getTime(), ms(b.sampledAt ?? b.at)) - ms(b.cpuMovedAt));
}

/**
 * `lease run`'s heartbeat (fenced by token): record the job tree's CPU and, while the tree is not idle for `treeIdleMs`,
 * renew the lease to now + `heartbeatRenewMs`, never past `ceilingAt`. A long run therefore never reads EXPIRED; a run whose
 * whole tree has gone quiet stops renewing and expires, where a PERSON can judge it (`lease status`). It never journals a beat
 * (one entry a minute would flood the ring). A run reclaimed while idle (`dormant`) keeps beating: activity marks it
 * counted again, and it takes a free slot back.
 * @param {{identity: object, token: string, cpuMs?: number|null}} req
 * @param {Date} now
 * @param {{ceilingAt: Date}} opts
 */
export function decideHeartbeat(lease, req, now, { ceilingAt }) {
  const found = findByToken(lease, req.identity, req.token);
  if (!found) {
    const cur = lease.heavy;
    if (!cur) return refuse('free', 'nothing is held');
    if (!sameIdentity(cur, req.identity) && !slotOf(lease, req.identity)) return refuse('not-holder', `the slot is held by ${cur.holder} (${cur.repo}), not by this run`);
    return refuse('stale-token', 'this run\'s token is no longer the slot\'s (it was released or forced)');
  }
  const cur = found.rec;
  const { beat, expiresAt, moved } = nextBeat(cur, req, now, ceilingAt);
  const heavy = { ...cur, expiresAt, beat };
  if (!found.dormant) return { ok: true, lease: { ...lease, [found.slot]: heavy }, heavy, renewed: expiresAt !== cur.expiresAt, renewing: beat.renewing };
  const rec = { ...cur, beat, ...(moved && !cur.awakeAt ? { awakeAt: now.toISOString() } : {}) };
  const next = { ...lease, dormant: lease.dormant.map((d) => (d.token === rec.token && sameIdentity(d, rec) ? rec : d)) };
  const slot = rec.awakeAt ? resumeSlot(next, rec) : null;
  if (!slot) return { ok: true, lease: next, heavy: rec, dormant: true, renewed: false, renewing: true };
  const until = new Date(Math.min(now.getTime() + LIMITS.heartbeatRenewMs, ceilingAt.getTime())).toISOString();
  const back = resumeDormant(next, rec, slot, now, until);
  return { ok: true, lease: back, heavy: back[slot], resumed: true, renewed: true, renewing: true };
}

/** The beat a sample produces for `cur`, the expiry it renews to, and whether the tree showed activity since the last one. */
function nextBeat(cur, req, now, ceilingAt) {
  const at = now.toISOString();
  const prev = cur.beat;
  const want = Math.min(now.getTime() + LIMITS.heartbeatRenewMs, ceilingAt.getTime());
  const renew = (beat) => (beat.renewing && want > ms(cur.expiresAt) ? new Date(want).toISOString() : cur.expiresAt);
  // A beat whose sample failed keeps the last GOOD sample (audit R2 M4): dropping it would make the next good sample read as
  // "first seen" and restart the idle clock, so a run whose sampling flickers could never be judged idle.
  const sampled = Number.isFinite(req.cpuMs);
  if (!sampled && prev) {
    // `sampledAt` pinned to the last sampled beat (falling back to that beat's own time), so the idle clock never advances here.
    const beat = { ...prev, at, sampledAt: prev.sampledAt ?? prev.at, renewing: prev.renewing };
    return { beat, expiresAt: renew(beat), moved: false };
  }
  const cpu = sampled ? req.cpuMs : undefined;
  const procs = typeof req.procs === 'string' ? req.procs : undefined;
  // Activity is CPU that grew OR a tree whose membership changed: a worker that starts and exits between two beats takes its CPU
  // out of the total with it (the total can even fall), but it changes the set of processes (audit R1 H7/H10).
  const moved = cpu !== undefined && (prev?.cpuMs === undefined || cpu > prev.cpuMs || (procs !== undefined && procs !== prev.procs));
  const cpuMovedAt = moved ? at : prev?.cpuMovedAt;
  const beat = { at, reclaimAware: true, ...(cpu !== undefined ? { cpuMs: cpu, sampledAt: at } : {}), ...(procs !== undefined ? { procs } : {}), ...(cpuMovedAt ? { cpuMovedAt } : {}), renewing: true };
  const idle = treeIdleMs({ beat }, now);
  beat.renewing = !(idle !== null && idle >= LIMITS.treeIdleMs);
  // The first sample only sets the baseline: it is not evidence that the tree moved.
  return { beat, expiresAt: renew(beat), moved: moved && prev?.cpuMs !== undefined };
}
