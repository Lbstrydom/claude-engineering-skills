/**
 * @fileoverview What a `fleet claim` / `fleet ready` may conclude about the folder it runs in: when a record moves to
 * the claiming branch, when a new claim is in the wrong folder, and what is left uncommitted.
 *
 * @module scripts/lib/fleet/claim-binding
 */
import { runGit } from './git-facts.mjs';
import { samePath as samePathOnPlatform } from '../harness-paths.mjs';
import { isTerminalState } from './overlap.mjs';
import { parsePorcelainZ } from './worktree-status.mjs';

/**
 * May this claim move a live record onto the branch it is made from? Seen live 2026-12-31: a worker claimed in the main
 * folder, moved to its own worktree, claimed again and stayed bound to the base branch. Only a record on the base branch,
 * or one whose branch no worktree holds and whose id names the claiming branch, moves: a record another worktree really
 * owns is never taken, and an unread worktree list moves nothing off a non-base branch.
 */
export function mayRebind(cur, bind, worktrees, baseBranch) {
  if (!cur || isTerminalState(cur.state) || cur.source?.kind !== 'branch') return false;
  const held = cur.source.branch;
  if (!held || !bind.branch || !bind.worktree || bind.branch === held || bind.branch === baseBranch) return false;
  if (held === baseBranch) return true;
  return bind.branch === cur.id && Boolean(worktrees?.queried) && !worktrees.worktrees.some((w) => !w.bare && !w.missing && w.branch === held);
}

/** The other worktree that has branch `id` checked out, when a new claim is being made on the base branch instead. */
export function claimElsewhere(id, bind, worktrees, baseBranch) {
  if (bind.explicit || bind.branch !== baseBranch || id === baseBranch || !worktrees?.queried) return null;
  return worktrees.worktrees.find((w) => !w.bare && !w.missing && w.branch === id && !(bind.worktree && samePathOnPlatform(w.path, bind.worktree))) ?? null;
}

/** Modified and untracked paths of the worktree at `cwd`; empty when git cannot say (the head checks above still apply). */
export function uncommittedFiles(cwd) {
  const r = runGit(['status', '--porcelain', '-z', '--untracked-files=normal'], cwd, { timeoutMs: 30_000 });
  return r.ok ? [...new Set(parsePorcelainZ(r.stdout).map((e) => e.path))] : [];
}
