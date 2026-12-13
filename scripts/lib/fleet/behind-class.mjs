/**
 * @fileoverview Why is a ship-batch member BEHIND the base? (docs/plans/coordinator-aggregate-ship.md section 2.4, debt 46d326c512af.)
 *
 * GitHub's `mergeStateStatus: BEHIND` says only "the head is out of date"; it is reported when the base requires up-to-date
 * branches (strict). In a batch the base legitimately advances through the batch's OWN squash commits (the recorded
 * `baseChain`: `B0`, then each `Mi`), so a member can be BEHIND for two different reasons and the operator needs to know which:
 *
 *  - `own-batch`: the merge-base of the head and the base tip is on the chain, and every commit between it and the tip is on
 *    the chain too. Nothing foreign is on the base; the member is behind only by merges this batch made. A strict repo
 *    cannot merge it without a branch update, which a batch never does (G2), so the remedy is a rebuild or a rollup.
 *  - `foreign`: a commit that is not the batch's own is between the head's merge-base and the base tip.
 *  - `diverged`: the base tip is not the chain tail (a foreign landing, or a rollback: which one is not established).
 *  - `no-lag`: git sees the head's merge-base AT the tip, so GitHub's BEHIND is not explained by commits (a stale read, or a
 *    rule git cannot see): never blamed on the batch.
 *  - `unmeasured`: the objects could not be read. Fails closed to the `behind-base` refusal.
 *
 * Pure of policy: it reads, it never writes a remote ref, and its only local writes are the run-scoped fetch refs.
 */

import { OID_RE } from './contracts.mjs';

/**
 * @param {{deps: {git: Function}, cwd: string, run: {trainId: string, remote: string, base: string, policy?: {baseChain?: string[]}},
 *   s: {prNumber: number}, h: string, tip: string|null}} a
 * @returns {{kind: 'own-batch'|'foreign'|'diverged'|'no-lag'|'unmeasured', reason: string}}
 */
export function classifyBehind({ deps, cwd, run, s, h, tip }) {
  const chain = run.policy?.baseChain ?? [];
  if (!tip || !chain.length) return { kind: 'unmeasured', reason: 'the base tip or the batch chain is not known' };
  if (tip !== chain.at(-1)) return { kind: 'diverged', reason: `the base is ${tip.slice(0, 12)}, not the batch's own last commit ${chain.at(-1).slice(0, 12)}: it moved by something other than this batch` };
  const scope = `refs/fleet/serial/${run.trainId}`;
  const prRef = `${scope}/pr-${s.prNumber}`;
  const baseRef = `${scope}/base`;
  const f = deps.git(['fetch', '--no-tags', run.remote, `+refs/pull/${s.prNumber}/head:${prRef}`, `+refs/heads/${run.base}:${baseRef}`], cwd, { timeoutMs: 120_000 });
  if (!f.ok) return { kind: 'unmeasured', reason: `could not fetch the PR head and base: ${f.reason}` };
  const got = deps.git(['rev-parse', prRef, baseRef], cwd);
  const [prOid, baseOid] = got.ok ? got.stdout.trim().split(/\s+/) : [];
  if (prOid !== h || baseOid !== tip) return { kind: 'unmeasured', reason: `the fetched refs (${String(prOid).slice(0, 12)}, ${String(baseOid).slice(0, 12)}) are not the observed head and base tip` };
  const mb = deps.git(['merge-base', h, tip], cwd);
  const mbOid = mb.ok ? mb.stdout.trim() : '';
  if (!OID_RE.test(mbOid)) return { kind: 'unmeasured', reason: `no merge-base of the head and the base: ${mb.reason ?? 'none'}` };
  if (mbOid === tip) return { kind: 'no-lag', reason: `git sees the head already contains the base tip ${tip.slice(0, 12)}, so GitHub's BEHIND is not explained by any commit` };
  const between = deps.git(['rev-list', `${mbOid}..${tip}`], cwd);
  if (!between.ok) return { kind: 'unmeasured', reason: `cannot list the commits between the merge-base and the base: ${between.reason}` };
  const own = new Set(chain);
  const foreign = between.stdout.split('\n').map((l) => l.trim()).filter(Boolean).filter((o) => !own.has(o));
  if (foreign.length) return { kind: 'foreign', reason: `${foreign.length} commit(s) on ${run.base} that are not this batch's own (first ${foreign[0].slice(0, 12)})` };
  if (!own.has(mbOid)) return { kind: 'foreign', reason: `the head's merge-base ${mbOid.slice(0, 12)} is not on this batch's chain` };
  return { kind: 'own-batch', reason: `every commit between the head's merge-base ${mbOid.slice(0, 12)} and ${run.base} is one of this batch's own squash commits` };
}
