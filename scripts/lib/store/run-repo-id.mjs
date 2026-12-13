/**
 * @fileoverview The ONE resolver first-party entry points use to learn which repo (`audit_repos.id`, the value `audit_runs.repo_id`
 * stores) the current checkout is, so a run-id write/read can be guarded by `store/run-scope.mjs`. Failure is LOUD and non-fatal in v1:
 * the caller proceeds unguarded and says so (docs/plans/store-writer-repo-scoping-and-full-identity.md, audit-plan R1 H1).
 * @module scripts/lib/store/run-repo-id
 */
import { generateRepoProfile } from '../context.mjs';
import { resolveRepoForStoreResult } from './repo.mjs';

/**
 * @param {{profile?: object, resolve?: Function}} [deps]  injectable for tests
 * @returns {Promise<string|null>} the repo row id, or null (after a stderr line) when it did not resolve
 */
export async function resolveScopeRepoId({ profile, resolve = resolveRepoForStoreResult } = {}) {
  try {
    const ref = await resolve({ profile: profile ?? generateRepoProfile() });
    if (ref?.kind === 'resolved' && ref.repoRowId) return ref.repoRowId;
    process.stderr.write(`  [repo-scope] UNVERIFIED — repo identity did not resolve (${ref?.kind ?? 'no-result'}${ref?.error ? `: ${ref.error}` : ''}); run-id writes are unguarded\n`);
  } catch (err) {
    process.stderr.write(`  [repo-scope] UNVERIFIED — repo identity lookup threw (${err.message}); run-id writes are unguarded\n`);
  }
  return null;
}
