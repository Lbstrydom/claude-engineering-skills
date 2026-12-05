/**
 * @fileoverview Which repository a lease request is attributed to: `{repoKey, repo}` for a checkout. Its own small module so a
 * caller outside the fleet CLI (CES's sandbox pre-push, `prepush-check.mjs`) can take the lease without importing the whole
 * `lease-cmd.mjs` command surface and its closure (plan docs/plans/fleet-lease-host-load-aware.md §2.3).
 *
 * @module scripts/lib/fleet/lease-identity
 */
import { gitCommonDir, runGit } from './git-facts.mjs';
import { repoKeyOf, repoLabel } from './lease-model.mjs';

/** `owner/repo` from the origin URL, else the checkout's folder name, else `unknown`. Display only; never compared. */
function repoSlug(cwd) {
  const remote = runGit(['remote', 'get-url', 'origin'], cwd);
  const top = runGit(['rev-parse', '--show-toplevel'], cwd);
  return repoLabel(remote.ok ? remote.stdout : '', top.ok ? top.stdout : '');
}

/** This checkout's `{repoKey, repo}`, or null when git cannot say (a lease needs a repo to attribute to). */
export function repoIdentity(cwd) {
  const c = gitCommonDir(cwd);
  if (!c.ok) return null;
  try { return { repoKey: repoKeyOf(c.dir), repo: repoSlug(cwd) }; } catch { return null; }
}
