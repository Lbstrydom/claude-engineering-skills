/**
 * @fileoverview Fixtures for the two-slot and idle-reclaim lease tests (plan docs/plans/fleet-lease-two-slots-and-idle-reclaim.md).
 */
import { emptyLease } from '../../scripts/lib/fleet/lease.mjs';
import { SECOND_SLOT } from '../../scripts/lib/fleet/lease-model.mjs';

export const NOW = new Date('2026-12-13T10:00:00.000Z');
export const at = (min) => new Date(NOW.getTime() + min * 60_000);
export const A = { repoKey: 'aaaaaaaaaaaa', holder: 'chip-a' };
export const B = { repoKey: 'bbbbbbbbbbbb', holder: 'chip-b' };
export const C = { repoKey: 'cccccccccccc', holder: 'chip-c' };
export const repoOf = (id) => `o/${id.holder.slice(-1)}`;
export const SCOPE = 'win32:box';

export const room = (measuredAt, verdict = 'room') => ({ verdict, reasons: verdict === 'room' ? [] : ['CPU 80% busy (second slot needs under 60%)'], measuredAt });
/** A probe in which pids 42-44 live; `hostRoom` as given (absent = unmeasured). */
export const probeAt = (hostRoom) => ({ scope: SCOPE, isPidAlive: (p) => [42, 43, 44].includes(p), ...(hostRoom ? { hostRoom } : {}) });

export const req = (id, extra = {}) => ({ identity: id, repo: repoOf(id), kind: 'test', forMin: 30, ...extra });

/** A held record for `id`, started at NOW-`ago` minutes, its job launched then. */
export const record = (id, { pid = 42, ago = 10, token = '1111111111111111', launched = true, beat, ...extra } = {}) => ({
  holder: id.holder, repoKey: id.repoKey, repo: repoOf(id), kind: 'test', scope: SCOPE, pid, token,
  startedAt: at(-ago).toISOString(), expiresAt: at(30).toISOString(), ...(launched ? { launchedAt: at(-ago).toISOString() } : {}), ...(beat ? { beat } : {}), ...extra,
});

/** A reclaim-aware beat whose tree has been idle for `idleMin`, sampled just now. */
export const idleBeat = (idleMin, { now = NOW, aware = true } = {}) => ({
  at: now.toISOString(), sampledAt: now.toISOString(), cpuMs: 5000, procs: '42', renewing: true, cpuMovedAt: new Date(now.getTime() - idleMin * 60_000).toISOString(), ...(aware ? { reclaimAware: true } : {}),
});

export const lease = (over = {}) => ({ ...emptyLease(), heavySlots: 2, ...over });
export const settled = () => at(0).getTime() - SECOND_SLOT.settleMs;
