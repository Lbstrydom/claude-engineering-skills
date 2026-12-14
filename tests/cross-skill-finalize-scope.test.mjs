// finalize-outcomes writes against a run id, so it needs a RESOLVED repo scope.
// Regression: its registry policy was 'none', which resolves to {kind:'none'},
// so the repo ownership check refused every cloud finalize (REPO_UNVERIFIED).
import test from 'node:test';
import assert from 'node:assert/strict';
import { getCommand } from '../scripts/lib/cross-skill/registry.mjs';
import { resolveCommandScope } from '../scripts/lib/cross-skill/scope.mjs';

test('the finalize-outcomes scope policy resolves this repo to a scoped id', async () => {
  const scope = await resolveCommandScope(getCommand('finalize-outcomes').scope, {}, {
    resolveRepoForStoreResult: async () => ({ kind: 'resolved', repoRowId: 'row-1' }),
  });
  assert.deepEqual(scope, { kind: 'scoped', repoId: 'row-1' });
});
