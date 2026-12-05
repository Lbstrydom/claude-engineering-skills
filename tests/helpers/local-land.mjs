/**
 * Test double for `upstreamTransition`'s `landFn`: writes the entry into `repoRoot`'s own ledger and
 * reports a PR outcome, with no git remote or `gh`. For suites exercising the transition's other
 * behaviour. The landing itself is covered with real git in upstream-disposition-pr-landing.test.mjs.
 */
import { DISPOSITION_LEDGER_PATH, upsertDispositionLedgerEntry } from '../../scripts/lib/upstream/disposition-ledger.mjs';

export async function localLand({ repoRoot, entry }) {
  await upsertDispositionLedgerEntry(repoRoot, entry);
  return { outcome: 'pr-opened', prUrl: 'https://example.invalid/pr/1', branch: 'test-branch', path: DISPOSITION_LEDGER_PATH, base: 'origin/main' };
}
