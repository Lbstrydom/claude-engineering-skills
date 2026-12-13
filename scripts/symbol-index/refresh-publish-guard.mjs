/**
 * @fileoverview Default-branch publish guard for `refresh.mjs`.
 *
 * **Why (storyline, 2026-09-29).** Every refresh publishes its snapshot as the
 * repo's ACTIVE index, and the next incremental refresh anchors on it: it diffs
 * from the active snapshot's commit and copies forward every symbol of a file
 * that diff did not touch. A refresh run LOCALLY on a feature branch (3a099f75,
 * a commit that only ever existed on that branch) and an earlier
 * `workflow_dispatch` on a branch (2aea3a7c) each became the active index. The
 * scheduled refresh on `main` then diffed from those non-`main` commits, so
 * files the branch had never seen were never re-extracted, and their stale
 * symbols survived — functions moved out of a file on `main` were still indexed
 * in it. That produced 7 false duplicate clusters and failed the consumer's
 * duplication-policy CI; a full refresh (which does not anchor) reported 3.
 *
 * A workflow can refuse to run off the default branch, but a LOCAL refresh on a
 * branch could still publish, and the publishing code lives here, upstream.
 *
 * **Rule.** Publish only when HEAD is the default branch (attached), or detached
 * at a commit already contained in the default branch's tip (CI checkouts of a
 * `main` SHA). Anything else — a feature branch, a PR merge ref, a detached
 * commit `main` does not contain, or a default branch that cannot be resolved —
 * does NOT publish. The whole refresh is skipped rather than run-and-abandoned:
 * every write it makes goes to the shared store, so there is no "local part"
 * worth paying the summarise/embed cost for, and an unpublished snapshot would
 * only leave an aborted `refresh_runs` row behind.
 *
 * **Fail closed.** A git failure or an unresolvable default branch is a refusal
 * to publish, never a pass: publishing on an unanswered question is exactly
 * the defect above. `--allow-branch-publish` (or
 * `ARCH_REFRESH_ALLOW_BRANCH_PUBLISH=1`) is the explicit, logged override.
 *
 * @module scripts/symbol-index/refresh-publish-guard
 */

import { makeGitRunner, readActualIdentity, isSpawnTimeout, execFailed } from '../lib/worktree-identity.mjs';

/** The env override. `'1'` only, matching this repo's other boolean env flags. */
export const ALLOW_BRANCH_PUBLISH_ENV = 'ARCH_REFRESH_ALLOW_BRANCH_PUBLISH';

/** Fallback names, in order, when `origin/HEAD` is not configured. */
const DEFAULT_BRANCH_FALLBACKS = Object.freeze(['main', 'master']);

/** A spawn that produced no exit status is an execution failure, not an answer. */
/** What a failed git call looked like, for a message the operator can act on. */
function execFailureDetail(what, res) {
  if (res?.error?.code === 'ETIMEDOUT') {
    return `${what} timed out (git did not answer in time — retry; this is not a missing ref)`;
  }
  if (isSpawnTimeout(res)) {
    return `${what} was killed by ${res.signal} before git answered (retry; this is not a missing ref)`;
  }
  return `${what} failed${Number.isInteger(res?.status) ? ` (exit ${res.status})` : ''}`;
}

/** `rev-parse --verify --quiet <ref>^{commit}` → {ok: true|false} | {ok: null, res} (git failed). */
function refResolves(run, ref) {
  const res = run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  // `--verify --quiet` exits 1 for a ref that does not exist; anything else
  // non-zero (128: not a repository, bad object database…) is git failing, not
  // an answer about the ref.
  if (execFailed(res) || (res.status !== 0 && res.status !== 1)) return { ok: null, res };
  return { ok: res.status === 0 };
}

/**
 * Resolve the repository's default branch and the refs that carry its tip.
 *
 * `origin/HEAD` first (the remote's own answer); when it is not configured —
 * `actions/checkout` does not set it, and plenty of clones lack it — fall back
 * to `main`, then `master`, whichever exists as a remote-tracking or local ref.
 *
 * `tips` lists every ref for that name that resolves, remote-tracking first. A
 * detached HEAD contained in EITHER is a commit of the default branch: the
 * remote ref is what CI fetched, the local ref is what a developer committed.
 *
 * @param {{run: Function}} opts
 * @returns {{ok: true, name: string, tips: string[], source: 'origin-head'|'fallback'}
 *          | {ok: false, reason: 'git-exec-failed'|'no-default-branch', detail: string}}
 */
export function resolveDefaultBranch({ run }) {
  const sym = run(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  if (execFailed(sym) || (sym.status !== 0 && sym.status !== 1)) {
    return { ok: false, reason: 'git-exec-failed', detail: execFailureDetail('symbolic-ref refs/remotes/origin/HEAD', sym) };
  }

  let name = null;
  let source = null;
  const target = sym.status === 0 ? String(sym.stdout || '').trim() : '';
  if (target.startsWith('refs/remotes/origin/')) {
    name = target.slice('refs/remotes/origin/'.length);
    source = 'origin-head';
  }

  const candidates = name ? [name] : DEFAULT_BRANCH_FALLBACKS;
  for (const candidate of candidates) {
    const tips = [];
    for (const ref of [`refs/remotes/origin/${candidate}`, `refs/heads/${candidate}`]) {
      const probe = refResolves(run, ref);
      if (probe.ok === null) return { ok: false, reason: 'git-exec-failed', detail: execFailureDetail(`rev-parse ${ref}`, probe.res) };
      if (probe.ok) tips.push(ref);
    }
    if (tips.length > 0) return { ok: true, name: candidate, tips, source: source ?? 'fallback' };
    // origin/HEAD named a branch that resolves nowhere: a broken remote state,
    // not permission to guess a different branch.
    if (source === 'origin-head') {
      return { ok: false, reason: 'no-default-branch', detail: `origin/HEAD points at ${target}, which does not resolve` };
    }
  }
  return {
    ok: false,
    reason: 'no-default-branch',
    detail: `origin/HEAD is not set and none of ${DEFAULT_BRANCH_FALLBACKS.join('/')} exists`,
  };
}

/**
 * Decide whether this refresh may publish its snapshot as the active index.
 *
 * @param {object} opts
 * @param {Function} opts.run   git runner (`makeGitRunner(repoRoot)`); injectable
 * @param {boolean} [opts.override=false]  `--allow-branch-publish` or the env flag
 * @returns {{publish: boolean, reason: string, detail: string,
 *            head: string|null, branch: string|null, defaultBranch: string|null}}
 *   `reason` is one of: `default-branch`, `detached-on-default-branch`,
 *   `override` (publish) · `not-default-branch`, `detached-off-default-branch`,
 *   `default-branch-unresolvable` (no such default branch), `git-exec-failed` (git
 *   did not answer, e.g. a timeout — retry), `head-unresolvable` (no publish).
 */
export function assessPublishEligibility({ run, override = false }) {
  const identity = readActualIdentity({ run });
  const head = identity.ok ? identity.identity.head : null;
  const branch = identity.ok && identity.identity.ref.kind === 'attached' ? identity.identity.ref.name : null;
  const def = resolveDefaultBranch({ run });
  const defaultBranch = def.ok ? def.name : null;
  const base = { head, branch, defaultBranch };
  const where = branch ? `branch ${branch}` : (head ? `detached HEAD ${head.slice(0, 8)}` : 'HEAD');

  if (override) {
    return { ...base, publish: true, reason: 'override', detail: `publish override set — publishing from ${where}` };
  }
  if (!identity.ok) {
    return { ...base, publish: false, reason: 'head-unresolvable', detail: `could not read HEAD (${identity.reason})` };
  }
  if (!def.ok) {
    // def.reason is carried through: `git-exec-failed` (git did not answer — a
    // timeout, say; RETRY) must never surface as `default-branch-unresolvable`
    // (no such branch), which sends the operator hunting a ref that exists.
    return {
      ...base, publish: false,
      reason: def.reason === 'git-exec-failed' ? 'git-exec-failed' : 'default-branch-unresolvable',
      detail: def.detail,
    };
  }
  if (branch !== null) {
    return branch === def.name
      ? { ...base, publish: true, reason: 'default-branch', detail: `on ${def.name}` }
      : { ...base, publish: false, reason: 'not-default-branch', detail: `on ${where}, not ${def.name}` };
  }

  // Detached: publish only when the default branch already CONTAINS this commit.
  // `--is-ancestor` exits 1 for a legitimate "no"; anything else is "could not
  // tell" (a shallow clone missing the history, say), and that is a refusal too.
  for (const tip of def.tips) {
    const res = run(['merge-base', '--is-ancestor', head, tip]);
    if (!execFailed(res) && res.status === 0) {
      return { ...base, publish: true, reason: 'detached-on-default-branch', detail: `${where} is contained in ${tip}` };
    }
  }
  return {
    ...base,
    publish: false,
    reason: 'detached-off-default-branch',
    detail: `${where} is not contained in ${def.tips.join(' or ')}`,
  };
}

/**
 * CLI-facing wrapper: read the override from args + env and assess `repoRoot`.
 *
 * @param {{repoRoot: string, allowBranchPublish?: boolean, env?: NodeJS.ProcessEnv, run?: Function}} opts
 */
/**
 * How far the ACTIVE index's commit trails the default branch.
 *
 * The publish guard above keeps a feature branch from becoming the active
 * index; its cost is that the index only moves when a refresh runs ON the
 * default branch. Measured 2026-10-11: with every push a feature-branch push,
 * the index sat at a6b035b3 for two weeks, 40 first-parent commits behind
 * origin/main, and the drift report printed that commit with no hint it was
 * not the current code. This is the hint.
 *
 * Decided by IDENTITY and ANCESTRY, never by a count alone: `rev-list --count
 * <index>..<tip>` is also 0 when the index is AHEAD of the tip (published from
 * a feature branch that contains it), which is exactly the snapshot the guard
 * exists to keep out. So:
 *   index === tip                       → `current` (needs no history)
 *   index is an ancestor of tip         → `behind` (N = rev-list --count)
 *   anything else (ahead, diverged)     → `off-branch`
 *   shallow clone / commit absent / git
 *   could not run / no default branch   → `unknown` (never `current`)
 * The tip is `origin/<default>` as last fetched — a local branch of the same
 * name can be stale — EXCEPT when the local branch strictly contains it
 * (unpushed commits on the default branch, which the guard lets publish).
 *
 * @param {object} opts
 * @param {Function} opts.run - git runner (`makeGitRunner(repoRoot)`); injectable
 * @param {string|null|undefined} opts.indexCommit - the active snapshot's commit
 * @returns {{state: 'current'|'behind'|'off-branch'|'unknown', behind: number|null,
 *            defaultBranch: string|null, tip: string|null, detail: string}}
 */
export function assessIndexFreshness({ run, indexCommit }) {
  const unknown = (detail, def = null, tip = null) => ({ state: 'unknown', behind: null, defaultBranch: def, tip, detail });
  if (!indexCommit) return unknown('the active snapshot carries no commit');
  const def = resolveDefaultBranch({ run });
  if (!def.ok) return unknown(def.detail);
  const tip = authoritativeTip(run, def.tips);
  if (tip === null) return unknown(`git could not decide whether local ${def.name} is ahead of its remote`, def.name);
  const short = tip.replace(/^refs\/(?:remotes|heads)\//, '');
  const result = (state, behind, detail) => ({ state, behind, defaultBranch: def.name, tip, detail });

  const sha = (rev) => {
    const r = run(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
    if (execFailed(r)) return { ok: false, detail: `git could not run (rev-parse ${rev})` };
    return r.status === 0 ? { ok: true, sha: String(r.stdout ?? '').trim() } : { ok: false, detail: null };
  };
  const index = sha(indexCommit);
  const head = sha(tip);
  // Equality needs no history, so it is answered before the shallow refusal.
  if (index.ok && head.ok && index.sha === head.sha) return result('current', 0, `at the tip of ${short}`);

  const shallow = run(['rev-parse', '--is-shallow-repository']);
  if (execFailed(shallow) || shallow.status !== 0) return result('unknown', null, 'git could not report whether this clone is shallow');
  if (String(shallow.stdout ?? '').trim() === 'true') {
    return result('unknown', null, 'this clone is shallow, so its history cannot prove where the index sits');
  }

  if (!index.ok) return result('unknown', null, index.detail ?? `${String(indexCommit).slice(0, 8)} is not in this clone's history`);
  if (!head.ok) return result('unknown', null, head.detail ?? `${short} does not resolve`);

  const anc = run(['merge-base', '--is-ancestor', index.sha, head.sha]);
  if (execFailed(anc) || (anc.status !== 0 && anc.status !== 1)) return result('unknown', null, 'git could not decide ancestry');
  if (anc.status === 1) {
    return result('off-branch', null, `${index.sha.slice(0, 8)} is not on ${short} (published from another branch)`);
  }
  const count = run(['rev-list', '--count', `${index.sha}..${head.sha}`]);
  const behind = !execFailed(count) && count.status === 0 ? Number.parseInt(String(count.stdout ?? '').trim(), 10) : Number.NaN;
  if (!Number.isInteger(behind) || behind < 1) return result('unknown', null, 'git rev-list returned no usable count');
  return result('behind', behind, `${behind} commit${behind === 1 ? '' : 's'} behind ${short}`);
}

/**
 * Which of `tips` (remote-tracking first) the index is measured against. The
 * local ref wins only when it provably contains the remote one. A probe git
 * could not answer — or a "no" a shallow clone cannot prove — is `null`: falling
 * back to origin there would read an index behind local main as current.
 *
 * @returns {string|null}
 */
function authoritativeTip(run, tips) {
  const [remote, local] = tips;
  if (!local) return remote;
  const contains = (from, to) => {
    const res = run(['merge-base', '--is-ancestor', from, to]);
    return execFailed(res) || (res.status !== 0 && res.status !== 1) ? null : res.status === 0;
  };
  const ahead = contains(remote, local);
  const behind = contains(local, remote);
  if (ahead === null || behind === null) return null;
  if (behind) return remote;
  if (ahead) return local;
  // Neither contains the other: diverged, unless the history is simply not there.
  const shallow = run(['rev-parse', '--is-shallow-repository']);
  return !execFailed(shallow) && shallow.status === 0 && String(shallow.stdout ?? '').trim() === 'false' ? remote : null;
}

/**
 * The top-level `reason` of the machine-readable skip line. Consumers read
 * `not-default-branch` as "you are somewhere the default branch is not", so it is
 * kept only for the reasons that MEAN that; every other refusal (git did not
 * answer, no default branch, unreadable HEAD) names itself rather than telling a
 * developer on `main` that they are not on the default branch.
 *
 * @param {{reason: string}} eligibility
 * @returns {string}
 */
export function skipReasonFor(eligibility) {
  return eligibility.reason === 'not-default-branch' || eligibility.reason === 'detached-off-default-branch'
    ? 'not-default-branch'
    : eligibility.reason;
}

export function checkRefreshPublishEligibility({ repoRoot, allowBranchPublish = false, env = process.env, run = makeGitRunner(repoRoot) }) {
  const override = allowBranchPublish === true || env[ALLOW_BRANCH_PUBLISH_ENV] === '1';
  return assessPublishEligibility({ run, override });
}
