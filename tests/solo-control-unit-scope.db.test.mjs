/**
 * @fileoverview The unit-identity read, on real Postgres: `model_ab_finding_scores` exposes
 * audited_sha/audited_tree and `EXTERNAL_FINDINGS_SQL` keeps two rounds on ONE HEAD apart.
 * Pure half: tests/solo-control-unit-scope.test.mjs. Enrolled in db-test-container.mjs AND postgres-parity.yml.
 * INC-002: gated on `assertDisposableDbUrl`, never on "is AUDIT_DB_TEST_URL set".
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EXTERNAL_FINDINGS_SQL } from '../scripts/lib/solo-control/store-queries.mjs';
import { oidOf as hex } from './helpers/fixtures.mjs';

const TEST_URL = process.env.AUDIT_DB_TEST_URL;
const skip = TEST_URL ? false : 'AUDIT_DB_TEST_URL not set (integration block)';

describe('unit identity on model_ab_finding_scores (DB integration)', { skip }, () => {
  let q, repoId, savedUrl;
  const runs = [];
  const HEAD = crypto.randomBytes(20).toString('hex'); // isolates this suite's rows
  const STAGE = 'audit-code'; // audit_runs_stage_type_chk allows no invented value

  before(async () => {
    const client = await import('../scripts/lib/db/client.mjs');
    savedUrl = process.env.AUDIT_DB_URL;
    client.assertDisposableDbUrl(TEST_URL, { productionUrl: savedUrl });
    process.env.AUDIT_DB_URL = TEST_URL;
    await client._resetForTest?.();
    q = await import('../scripts/lib/db/query.mjs');
    repoId = crypto.randomUUID();
    await q.query('INSERT INTO audit_repos (id, name) VALUES ($1, $2)', [repoId, `solo-unit-${repoId.slice(0, 8)}`]);
    // Two audit rounds on ONE HEAD (distinct trees) raising the SAME canonical finding, plus a legacy row with no identity.
    for (const [i, tree] of [[0, hex('a')], [1, hex('b')], [2, null]]) {
      const id = crypto.randomUUID();
      runs.push(id);
      await q.query(
        `INSERT INTO audit_runs (id, repo_id, plan_file, mode, stage_type, commit_sha, audited_sha, audited_tree, created_at)
         VALUES ($1, $2, 'docs/plans/x.md', 'code', $3, $4, $5, $6, now() - ($7 || ' minutes')::interval)`,
        [id, repoId, STAGE, HEAD, tree ? hex('9') : null, tree, String(10 - i)]);
      await q.query(
        `INSERT INTO audit_findings (run_id, finding_fingerprint, pass_name, severity, category)
         VALUES ($1, $2, 'structure', 'HIGH', 'test')`, [id, `fp-${HEAD}`]); // ONE fingerprint, so one canonical_id: only the unit identity keeps the rounds apart
    }
  });

  after(async () => {
    if (!q) return;
    await q.query('DELETE FROM audit_findings WHERE run_id = ANY($1::uuid[])', [runs]);
    await q.query('DELETE FROM audit_runs WHERE id = ANY($1::uuid[])', [runs]);
    await q.query('DELETE FROM audit_repos WHERE id = $1', [repoId]);
    const { closePool } = await import('../scripts/lib/db/client.mjs');
    await closePool();
    if (savedUrl === undefined) delete process.env.AUDIT_DB_URL; else process.env.AUDIT_DB_URL = savedUrl;
  });

  test('the view exposes the audited identity of each finding', async () => {
    const r = await q.query('SELECT run_id, audited_sha, audited_tree FROM model_ab_finding_scores WHERE run_id = ANY($1::uuid[]) ORDER BY audited_tree NULLS LAST', [runs]);
    assert.deepEqual(r.rows.map((x) => x.audited_tree), [hex('a'), hex('b'), null]);
  });

  test('EXTERNAL_FINDINGS_SQL returns one row per unit, not one per HEAD', async () => {
    const r = await q.query(EXTERNAL_FINDINGS_SQL, [STAGE, [HEAD]]);
    assert.deepEqual(r.rows.map((x) => x.audited_tree).sort((a, b) => String(a).localeCompare(String(b), 'en')), [hex('a'), hex('b'), null].sort((a, b) => String(a).localeCompare(String(b), 'en')));
  });
});
