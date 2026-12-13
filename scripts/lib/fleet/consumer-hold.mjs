/**
 * @fileoverview Is a gate or train of THIS consumer running right now? Asked by
 * `sync-to-repos.mjs` before it writes into a consumer.
 *
 * **Why (2026-11-30).** A consumer re-sync landed at 20:28Z inside a coordinator
 * train that had started at ~20:15Z from the same main checkout, so the train's
 * verdict covered files that changed under it and had to be re-run (the second
 * time this was reported). The sync's own lock (`acquireConsumerLock`) only stops
 * two SYNCS racing; nothing asked whether the consumer itself was mid-run.
 *
 * The answer comes from the machine lease (`fleet lease`), which every gate, train
 * and `sync:pr` run holds while it works: a LIVE heavy slot whose repo is this
 * consumer refuses the sync. A slot held for another repo is not this sync's
 * business: `sync:pr`, which takes the machine slot itself, is the path that
 * queues behind everything. Cooperative like the lease: an unreadable or
 * unconfigured lease is reported and does not block.
 *
 * @module scripts/lib/fleet/consumer-hold
 */
import { machineDir, readLease, classifyHeavy, defaultProbe, repoKeyOf, LeaseConfigError } from './lease.mjs';
import { gitCommonDir } from './git-facts.mjs';
import { provedGone } from './lease-model.mjs';
import { isAwake } from './lease-slots.mjs';

/**
 * The lease's identity for a checkout: the key of its git COMMON dir, so every worktree of a repo shares it. Built from
 * the two primitives, not `lease-cmd.mjs`'s `repoIdentity`, which would pull the whole fleet command layer into the sync.
 */
function repoKeyIdentity(repoPath) {
  const c = gitCommonDir(repoPath);
  if (!c.ok) return null;
  try { return { repoKey: repoKeyOf(c.dir) }; } catch { return null; }
}

/**
 * @param {string} repoPath consumer checkout the sync is about to write into
 * @param {{env?: NodeJS.ProcessEnv, now?: Date, probe?: object, read?: Function, identify?: Function}} [deps]
 * @returns {{refuse: true, reason: string} | {refuse: false, note?: string}}
 *   `note` is set when the question could not be asked: say so, never read it as "nothing running".
 */
export function consumerLeaseHold(repoPath, { env = process.env, now = new Date(), probe = defaultProbe(), read = readLease, identify = repoKeyIdentity } = {}) {
  let dir;
  try { dir = machineDir(env); } catch (e) {
    if (e instanceof LeaseConfigError) return { refuse: false, note: `machine lease not checked (${e.message}): cannot tell whether a gate or train is running in this consumer` };
    throw e;
  }
  const r = read(dir);
  if (r.state === 'unreadable' || r.state === 'newer-version') return { refuse: false, note: `machine lease unreadable (${r.reason ?? 'written by a newer version'}): cannot tell whether a gate or train is running in this consumer` };
  // Every run the lease tracks: both slots, and a run reclaimed while idle (its job is still there).
  const records = [r.lease?.heavy, r.lease?.heavy2].filter(Boolean);
  const parked = r.lease?.dormant ?? [];
  if (!records.length && !parked.length) return { refuse: false }; // a free machine answers for EVERY repository: no need to identify this one
  const id = identify(repoPath);
  if (!id) return { refuse: false, note: 'could not identify this consumer repository, so the machine lease was not checked against it' };
  // An expired record whose pid is still alive is a job that overran its lease, not a free slot.
  const live = records.map((rec) => ({ rec, cls: classifyHeavy(rec, now, probe) })).find(({ rec, cls }) => rec.repoKey === id.repoKey && (cls.state === 'held' || cls.verdict === 'pid-alive'));
  const reclaimed = live ? null : parked.find((rec) => rec.repoKey === id.repoKey && (isAwake(rec, now) || !provedGone(rec, probe)));
  if (!live && !reclaimed) return { refuse: false };
  const heavy = live?.rec ?? reclaimed;
  const until = !live ? 'its slot was reclaimed while idle; the job is still tracked' : live.cls.state === 'held' ? `until ${heavy.expiresAt}` : `expired at ${heavy.expiresAt}, but ${live.cls.reason}`;
  return {
    refuse: true,
    reason: `${heavy.holder} holds the machine lease for this repository (${heavy.kind}${heavy.note ? `: ${heavy.note}` : ''}, ${until}). `
      + 'A sync now would change files under a running gate or train. Re-run when it ends (node scripts/fleet.mjs lease status), '
      + 'or queue with node scripts/sync-pr.mjs --target NAME --lease-wait 30.',
  };
}
