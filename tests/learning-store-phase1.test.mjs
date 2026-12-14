/**
 * Integration tests for the Phase 1 learning-store write functions.
 *
 * The graceful-degradation cases assert that a write returns `{ ok: false }`
 * (never crashes) WHEN THE CLOUD STORE IS OFF. They gate on the ACTUAL cloud
 * state via `isCloudEnabled()` — NOT the legacy `SUPABASE_AUDIT_*` vars, which
 * were sunset in M4 (the store now resolves `AUDIT_DB_URL` from process env /
 * local `.env` / `~/.audit-loop.env`). The old guard made these tests flaky:
 * with `AUDIT_DB_URL` reachable the writes SUCCEED (`ok:true`), so the
 * `ok:false` assertion failed intermittently on cloud reachability. Now they
 * deterministically SKIP when the cloud is configured (the no-cloud path is moot)
 * and run only when it's genuinely off.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  insertLearningDecision,
  backfillLearningOutcome,
  recordDiffComplexity,
  recordConvergenceState,
  recordFindingResolution,
  isCloudEnabled,
} from '../scripts/learning-store.mjs';

// ── No-env path: graceful fallback (does not throw) ───────────────────────

describe('learning-store / Phase 1 graceful degradation (cloud off)', () => {
  it('insertLearningDecision declines with { ok: true } when the cloud is off', async (t) => {
    if (await isCloudEnabled()) return t.skip('cloud configured: the cloud-off contract is not exercised here');
    const r = await insertLearningDecision({
      decisionKey: 'test:no-service-role',
      decisionType: 'pass_selection',
      auditRunId: '00000000-0000-0000-0000-000000000000',
      round: 0,
      sequence: 0,
      context: {},
      contextHash: 'a'.repeat(64),
      choice: { chose: 'all' },
    });
    // Cloud off is a supported mode, not a failure: the write declines and says so.
    assert.equal(r.ok, true);
  });

  it('backfillLearningOutcome declines with { ok: true } when the cloud is off', async (t) => {
    if (await isCloudEnabled()) return t.skip('cloud configured: the cloud-off contract is not exercised here');
    const r = await backfillLearningOutcome({
      decisionKey: 'pass_selection:test-1',
      outcome: { totalFindings: 0 },
    });
    assert.equal(r.ok, true);
    assert.equal(r.applied, false);
    assert.equal(r.reason, 'cloud-off');
  });

  it('recordDiffComplexity declines with { ok: true, applied: false } when the cloud is off', async (t) => {
    if (await isCloudEnabled()) return t.skip('cloud configured: the cloud-off contract is not exercised here');
    const r = await recordDiffComplexity('00000000-0000-0000-0000-000000000000', { fileCount: 0 });
    assert.equal(r.ok, true);
    assert.equal(r.applied, false);
  });

  it('recordConvergenceState declines with { ok: true, applied: false } when the cloud is off', async (t) => {
    if (await isCloudEnabled()) return t.skip('cloud configured: the cloud-off contract is not exercised here');
    const r = await recordConvergenceState('00000000-0000-0000-0000-000000000000', { round_converged_after: 1 });
    assert.equal(r.ok, true);
    assert.equal(r.applied, false);
  });

  it('recordFindingResolution declines with { ok: true, applied: false } when the cloud is off', async (t) => {
    if (await isCloudEnabled()) return t.skip('cloud configured: the cloud-off contract is not exercised here');
    const r = await recordFindingResolution('00000000-0000-0000-0000-000000000000', { user_action: 'deferred' });
    assert.equal(r.ok, true);
  });

  // Not a test: a reported skip, so the absence of a real write-path integration test reads as absence rather than as an
  // `assert.ok(true)` pass. Real integration tests need a clean test schema and would touch production tables.
  it('integration: the cloud write path against a disposable database', { skip: 'needs a dedicated test database (none is wired for this suite)' }, () => {});
});

// ── decision_key shape contract ───────────────────────────────────────────

describe('learning-store / Phase 1 per-repo filter contract (H1 fix)', () => {
  it('readPendingTriageFindings throws if repoId omitted', async () => {
    const { readPendingTriageFindings } = await import('../scripts/learning-store.mjs');
    await assert.rejects(
      () => readPendingTriageFindings({}),
      /repoId is required/,
    );
  });

  it('readNoBrainerRecommendations throws if repoId omitted', async () => {
    const { readNoBrainerRecommendations } = await import('../scripts/learning-store.mjs');
    await assert.rejects(
      () => readNoBrainerRecommendations({}),
      /repoId is required/,
    );
  });

  it('readStaleClusters throws if repoId omitted', async () => {
    const { readStaleClusters } = await import('../scripts/learning-store.mjs');
    await assert.rejects(
      () => readStaleClusters({}),
      /repoId is required/,
    );
  });

  it('each weekly-review read scopes its OWN query to repo_id and binds it first (source contract)', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync('scripts/lib/store/learning-decisions.mjs', 'utf-8').replace(/\r\n/g, '\n');
    for (const name of ['readPendingTriageFindings', 'readNoBrainerRecommendations', 'readStaleClusters']) {
      const body = new RegExp(`^export async function ${name}\\b[\\s\\S]*?^}`, 'm').exec(src)?.[0];
      assert.ok(body, `${name}: not found, so its filter was not checked`);
      // One match over one call: the predicate and its binding belong to the same query.
      assert.match(body, /many\(\s*`[^`]*WHERE\s+repo_id\s*=\s*\$1(?=\s+(?:AND|LIMIT|ORDER)\b|\s*`)[^`]*`\s*,\s*\[\s*repoId\s*,/i, `${name}: no query of its own filters repo_id = $1 bound to repoId`);
    }
  });
});

describe('learning-store / Phase 1 decision_key shape', () => {
  it('cloud off: insertLearningDecision declines without error (the decision_key write contract itself is NOT exercised here)', async (t) => {
    if (await isCloudEnabled()) return t.skip('cloud configured: the cloud-off contract is not exercised here');
    const r = await insertLearningDecision({
      decisionKey: 'audit-bound:pass_selection:r0:s0',
      decisionType: 'pass_selection',
      auditRunId: 'audit-bound',
      round: 0,
      sequence: 0,
      context: { x: 1 },
      contextHash: 'b'.repeat(64),
      choice: { chose: 'all' },
    });
    // Cloud off: the call returns { ok: true } before touching the network.
    assert.equal(r.ok, true);
  });
});
