/**
 * @fileoverview The git and PR steps that land a generated change on `origin/main` through a pull request without ever
 * touching the invoking checkout: fetch the base, cut a throwaway worktree and branch from it, commit named files, push,
 * open the PR, clean up.
 *
 * Moved out of `upstream/disposition-landing.mjs` so the requirements refresh (`scripts/requirements-refresh.mjs`) uses the
 * same steps instead of a second copy. Every step that fails throws `code: 'LANDING_FAILED'`. The PR is NEVER merged here.
 *
 * @module scripts/lib/pr-landing
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { spawnRunner, ok, why } from './sync-base-lag.mjs';

export const NET_TIMEOUT_MS = 120_000;
export const LOCAL_TIMEOUT_MS = 30_000;
export const BASE_BRANCH = 'main';
/** The ref the base is fetched into; the invoking checkout's own branches are never moved. */
export const LANDING_BASE_REF = 'refs/remotes/origin/main';

/** An error a landing step throws. */
export function landingError(message) {
  const err = new Error(message);
  err.code = 'LANDING_FAILED';
  return err;
}

/** The last http(s) URL in `gh pr create`'s stdout, or null. PURE. */
export function parsePrUrl(stdout) {
  const urls = String(stdout ?? '').match(/https?:\/\/\S+/g);
  return urls ? urls[urls.length - 1] : null;
}

/** A `git` caller bound to a runner: `git(args, cwd, timeoutMs)`. */
export function gitWith(run) {
  return (args, cwd, timeoutMs = LOCAL_TIMEOUT_MS) => run('git', args, { cwd, timeoutMs });
}

/** Throw `LANDING_FAILED` naming `step` unless the runner result succeeded. Returns the result. */
export function need(r, step) {
  if (!ok(r)) throw landingError(`${step} failed: ${why(r)}`);
  return r;
}

/** Fetch `origin`'s main into `baseRef`, so a change is cut from the current base. */
export function fetchBase({ run, repoRoot, baseBranch = BASE_BRANCH, baseRef = LANDING_BASE_REF, reason }) {
  return need(gitWith(run)(['fetch', 'origin', `+refs/heads/${baseBranch}:${baseRef}`], repoRoot, NET_TIMEOUT_MS),
    `git fetch origin ${baseBranch}${reason ? ` (${reason})` : ''}`);
}

/**
 * Cut a throwaway worktree and a new branch from `baseRef`.
 *
 * `discard({keep})` removes the worktree, the temp directory and the local branch (the branch lives in the shared repo's
 * refs). It never throws over the real outcome. With `keep: true` it removes nothing: the caller leaves the worktree for a
 * human to inspect and says where it is.
 *
 * @param {{run: typeof spawnRunner, repoRoot: string, tmpBase?: string, prefix: string, baseRef?: string, branch: string}} args
 * @returns {{tmp: string, wt: string, branch: string, discard: (o?: {keep?: boolean}) => void}}
 */
export function startBranchWorktree({ run = spawnRunner, repoRoot, tmpBase = os.tmpdir(), prefix, baseRef = LANDING_BASE_REF, branch }) {
  const git = gitWith(run);
  const tmp = fs.mkdtempSync(path.join(tmpBase, prefix));
  const wt = path.join(tmp, 'wt');
  let branchCreated = false;
  const discard = ({ keep = false } = {}) => {
    if (keep) return;
    git(['worktree', 'remove', '--force', wt], repoRoot);
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
    git(['worktree', 'prune'], repoRoot);
    if (branchCreated) git(['branch', '-D', branch], repoRoot);
  };
  try {
    need(git(['worktree', 'add', '--detach', wt, baseRef], repoRoot), 'git worktree add');
    need(git(['checkout', '-b', branch], wt), `git checkout -b ${branch}`);
    branchCreated = true;
  } catch (err) {
    discard();
    throw err;
  }
  return { tmp, wt, branch, discard };
}

/** Stage and commit exactly `paths` in `wt`. `--no-verify`: the throwaway tree has no node_modules, so repo hooks cannot run there; CI validates the files on the PR. */
export function commitOnly({ run, wt, paths, title }) {
  const git = gitWith(run);
  need(git(['add', '--', ...paths], wt), 'git add');
  need(git(['commit', '--no-verify', '-q', '-m', title, '--', ...paths], wt), 'git commit');
}

/** Push `branch` from `wt` to origin under the same name. */
export function pushBranch({ run, wt, branch }) {
  need(gitWith(run)(['push', '--no-verify', 'origin', `${branch}:${branch}`], wt, NET_TIMEOUT_MS), `git push origin ${branch}`);
}

/** Commit exactly `paths` in `wt` and push `branch`. */
export function commitAndPush({ run, wt, branch, paths, title }) {
  commitOnly({ run, wt, paths, title });
  pushBranch({ run, wt, branch });
}

/** Open a PR from `branch` (already pushed) against `base`. Returns the runner result; the caller decides what a failure means. */
export function openPr({ run, cwd, branch, title, body, draft = false, base = BASE_BRANCH }) {
  return run('gh', ['pr', 'create', ...(draft ? ['--draft'] : []), '--base', base, '--head', branch, '--title', title, '--body', body],
    { cwd, timeoutMs: NET_TIMEOUT_MS });
}
