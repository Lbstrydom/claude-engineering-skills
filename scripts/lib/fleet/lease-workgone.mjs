/**
 * @fileoverview The lease side of retiring a repo's last live session (plan docs/plans/fleet-feedback-cluster2-claims-turns.md
 * D1): its turn - and, on merged evidence, its CI window - served work that is gone, so they end now instead of holding
 * other repos off the slot until they expire. One bounded lease transaction; the pure decision is `endTurnWorkGone`.
 *
 * The caller (`lifecycle.mjs` `afterRetire`) holds the registry lock, so no `claim` can register new work between its
 * "no live session left" count and this write. A failure here never un-retires anything and never throws: the result
 * says what happened, and re-running the same `fleet release` is the repair (`endTurnWorkGone` is idempotent).
 *
 * @module scripts/lib/fleet/lease-workgone
 */
import { gitCommonDir } from './git-facts.mjs';
import { renderCommand } from './shell-quote.mjs';
import { defaultProbe, machineDir, readLease, repoKeyOf, transactLease } from './lease.mjs';
import { cancelWorkGone, endTurnWorkGone, settleQueue } from './lease-turns.mjs';
import { withCiMarkers } from './lease-ci-marker.mjs';

/** The lock wait: the registry lock is held across this call, so it is bounded well under the registry's own. */
const WORKGONE_LOCK_WAIT_MS = 2000;

/**
 * @param {{cwd: string, env: object, now: Date}} ctx
 * @param {{clearCi?: boolean}} [opts] clearCi: merged evidence says the repo's CI windows are moot
 * @returns {{lease: 'n/a'|'ended'|'cleared'|'cleared+ended'|'deferred'|'failed', reason?: string, turnEnded?: boolean, windowsCleared?: number}}
 */
export function endRepoWorkGone(ctx, { clearCi = false } = {}) {
  try {
    const common = gitCommonDir(ctx.cwd);
    if (!common.ok) return { lease: 'failed', reason: 'this checkout has no git common dir to attribute a lease to' };
    const repoKey = repoKeyOf(common.dir);
    const dir = machineDir(ctx.env);
    // Marker-aware: this settle persists, so a held-back head must not lapse here either (plan fleet-lease-ci-running-marker D5).
    const probe = withCiMarkers(defaultProbe(), dir, { onUnmeasured: (why) => process.stderr.write(`fleet: same-host CI markers not read (${why}); nothing is held back for them\n`) });
    const tx = transactLease(dir, (read) => {
      if (isUnusable(read)) return { value: { unusable: `the lease file is ${read.state}` } };
      const settled = settleQueue(read.lease, ctx.now, probe);
      const r = endTurnWorkGone(settled, repoKey, ctx.now, { clearCi }, 'fleet release');
      const next = r.lease === settled ? settled : settleQueue(r.lease, ctx.now, probe);
      return { value: { r }, ...(next !== read.lease ? { write: next } : {}) };
    }, { maxWaitMs: WORKGONE_LOCK_WAIT_MS });
    if (!tx.ok) return { lease: 'failed', reason: tx.reason };
    if (tx.value.unusable) return { lease: 'failed', reason: tx.value.unusable };
    const { turnEnded, windowsCleared, windowsKept, deferred } = tx.value.r;
    if (deferred) return { lease: 'deferred', reason: deferred, windowsKept };
    const lease = turnEnded ? (windowsCleared ? 'cleared+ended' : 'ended') : (windowsCleared ? 'cleared' : 'n/a');
    return { lease, turnEnded, windowsCleared, windowsKept };
  } catch (e) {
    return { lease: 'failed', reason: e.message };
  }
}

/**
 * A session of this repo was registered or re-claimed: the repo has live work, so a recorded work-gone no longer describes
 * it. Runs inside the registry lock, like {@link endRepoWorkGone}. Never throws: a failure is RETURNED, because the mark
 * left behind would end the repo's turn at a later release, and the caller has to say so. Accepted residual: a release
 * that lands before the retry still applies the mark. It ends the turn (merged evidence: the CI windows too), never a
 * claim, and the repo's next acquire takes the slot again; refusing the claim over a busy machine lock was judged worse.
 * @param {{cwd: string, env: object}} ctx
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function cancelRepoWorkGone(ctx) {
  try {
    const common = gitCommonDir(ctx.cwd);
    if (!common.ok) return { ok: false, reason: 'this checkout has no git common dir to attribute a lease to' };
    const repoKey = repoKeyOf(common.dir);
    const dir = machineDir(ctx.env);
    // The common case has no mark: read without taking the machine lock.
    const peek = readLease(dir);
    if (isUnusable(peek)) return { ok: false, reason: `the lease file is ${peek.state}` };
    if (!peek.lease?.workGone?.some((m) => m.repoKey === repoKey)) return { ok: true };
    const tx = transactLease(dir, (read) => {
      if (isUnusable(read)) return { value: { unusable: `the lease file is ${read.state}` } };
      const next = read.lease ? cancelWorkGone(read.lease, repoKey) : read.lease;
      return { value: {}, ...(next !== read.lease ? { write: next } : {}) };
    }, { maxWaitMs: WORKGONE_LOCK_WAIT_MS });
    if (!tx.ok) return { ok: false, reason: tx.reason };
    return tx.value.unusable ? { ok: false, reason: tx.value.unusable } : { ok: true };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

const isUnusable = (read) => read.state === 'unreadable' || read.state === 'newer-version';

/**
 * The warning, with its repair, for a cancel that failed (null when it did not). Any later `claim` of this repo cancels again.
 * @param {{ok: boolean, reason?: string}|null} res
 * @param {{cmd?: string, ids: string[]}} opts the sessions that were just registered
 */
export function cancelFailedLine(res, { cmd = 'fleet', ids }) {
  if (!res || res.ok) return null;
  return `warning: the lease's pending work-gone mark was not cancelled (${res.reason}); a later release could end this repo's turn while ${ids.join(', ')} is working — re-run \`${cmd} ${renderCommand(['claim', '--id', ids[0]])} --intent ...\` to retry`;
}

/** The one line a release prints about the lease step (null when there is nothing to say). */
export function workGoneLine(res, { cmd = 'fleet', id } = {}) {
  if (!res) return null;
  // A CI window left standing is said out loud (with why), even when the turn itself needed nothing: it still holds other repos off the slot.
  const kept = res.windowsKept ? ` ${res.windowsKept} running CI window(s) were left (${res.keptReason ?? 'no merged evidence'}); if its CI is moot, find its id with \`${cmd} lease status\` and clear it with \`${cmd} lease announce --clear-window ID\`.` : '';
  if (res.lease === 'n/a') return kept ? `lease:${kept}` : null;
  if (res.lease === 'deferred') {
    return res.reason === 'waiter'
      ? `lease: cleanup deferred (this repo has a job waiting); the turn and any CI window stand. Once that job is done, \`${repairCommand(cmd, id)}\` ends them now`
      : `lease: cleanup deferred (this repo still holds the slot); it applies when the slot is released, unless this repo starts a new job first.${kept}`;
  }
  if (res.lease === 'failed') return `warning: the lease was not updated (${res.reason}); the release stands and the turn still expires on its own — re-run \`${repairCommand(cmd, id)}\` to retry`;
  const did = [res.turnEnded ? 'ended this repo\'s turn' : null, res.windowsCleared ? `cleared ${res.windowsCleared} CI window(s) (the work merged)` : null].filter(Boolean).join(' and ');
  return `lease: ${did} (no live session of this repo is left).${kept}`;
}

/** The repair for a failed lease step: the same release, the id quoted as DATA (a branch name may hold shell metacharacters). */
export const repairCommand = (cmd, id) => `${cmd} ${renderCommand(['release', '--id', id])}`;
