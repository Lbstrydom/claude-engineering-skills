/**
 * @fileoverview Which slot a fresh acquire can take (plan docs/plans/fleet-lease-two-slots-and-idle-reclaim.md D3, D4): the free
 * primary, the load-admitted second slot, or an idle holder's. Pure over an injected clock and probe; `decideAcquire` calls it.
 *
 * @module scripts/lib/fleet/lease-grant
 */
import { LIMITS, SECOND_SLOT, admissionCheck, classifyHeavy, ms } from './lease-model.mjs';
import { activeRuns, holdsSlot, reclaimableIdleMin, slotRecords, slotsEnabled, toDormant } from './lease-slots.mjs';
import { endTurn } from './lease-turns.mjs';

/**
 * Where could this request go? Its own slot; else the free primary; else the second slot (plan fleet-lease-two-slots D3).
 * Capacity counts the runs the machine is carrying, so an awake reclaimed run fills a place.
 * @returns {{ok: true, slot: 'heavy'|'heavy2'} | {ok: false, code: string, reason: string}}
 */
export function pickSlot(lease, req, { mineSlot, cur, forMin, now, probe }) {
  if (mineSlot) {
    const adm = admissionCheck({ ...lease, heavy: cur }, req.identity, forMin, now, probe);
    return adm.ok ? { ok: true, slot: mineSlot } : adm;
  }
  const adm = admissionCheck(lease, req.identity, forMin, now, probe);
  if (adm.ok) {
    if (activeRuns(lease, now, probe) < (lease.heavySlots ?? 1)) return { ok: true, slot: 'heavy' };
    return { ok: false, code: 'held', reason: `a reclaimed run that has started working again still counts (${(lease.dormant ?? []).map((d) => `${d.holder} (${d.repo})`).join(', ')})` };
  }
  return adm.code === 'held' ? secondSlot(lease, req, { adm, forMin, now, probe }) : adm;
}

/** The second slot: another repo's live primary, a free second record, and MEASURED headroom taken after the others launched. */
function secondSlot(lease, req, { adm, forMin, now, probe }) {
  const no = (code, why) => ({ ok: false, code, reason: `${adm.reason}; no second slot: ${why}` });
  const first = lease.heavy;
  if (!slotsEnabled(lease) || !first || classifyHeavy(first, now, probe).state !== 'held' || first.repoKey === req.identity.repoKey) return adm;
  if (lease.heavy2 && classifyHeavy(lease.heavy2, now, probe).verdict !== 'pid-dead') return no('held', `held by ${lease.heavy2.holder} (${lease.heavy2.repo})`);
  if (activeRuns(lease, now, probe) >= 2) return no('held', 'a reclaimed run that has started working again already counts');
  const windows = admissionCheck({ ...lease, heavy: null }, req.identity, forMin, now, probe);
  if (!windows.ok) return windows;
  const room = probe.hostRoom;
  if (!room || room.verdict !== 'room') return no('held', room?.reasons?.join('; ') || 'host headroom not measured');
  if (!first.launchedAt) return no('holder-unmeasured', `${first.holder} has not reported when its job started`);
  const starts = [first.launchedAt, ...(lease.dormant ?? []).map((d) => d.awakeAt)].filter(Boolean).map(ms);
  const measuredAt = room.measuredAt.getTime();
  if (now.getTime() - measuredAt > SECOND_SLOT.maxReadingAgeMs || measuredAt < Math.max(...starts) + SECOND_SLOT.settleMs) {
    return no('host-stale', 'the host reading does not yet cover the run already started; it is measured again on the next try');
  }
  return { ok: true, slot: 'heavy2' };
}

/**
 * Preempt an idle holder of ANOTHER repo (plan D4): move it to `dormant` and decide again on that projection under the normal
 * rules, including headroom when another run remains. Returns the grant, or null when nothing can be reclaimed or the
 * projection still refuses.
 */
export function reclaimFrom(lease, req, now, probe, decide) {
  if (req.noReclaim || !slotsEnabled(lease) || (lease.dormant ?? []).length >= LIMITS.maxDormant) return null;
  for (const { slot, rec } of slotRecords(lease)) {
    if (rec.repoKey === req.identity.repoKey) continue;
    const idleMin = reclaimableIdleMin(rec, now, probe);
    if (idleMin === null) continue;
    const info = { holder: rec.holder, repoKey: rec.repoKey, repo: rec.repo, startedAt: rec.startedAt, idleMin };
    let projected = toDormant(lease, slot, now, { reclaimedBy: req.repo, idleMin });
    if (projected.turn?.repoKey === rec.repoKey && !holdsSlot(projected, rec.repoKey)) projected = endTurn(projected, 'idle-reclaim', now, `${req.identity.holder}@${req.repo}`);
    const out = decide(projected, { ...req, noReclaim: true, queue: false, reclaimed: info }, now, probe);
    if (out.ok) return out;
  }
  return null;
}
