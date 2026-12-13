/**
 * Store write/read contracts that need no database: each one turns a failure
 * that used to read as "nothing there" into one the caller can see.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizePostgresError } from '../scripts/lib/db/errors.mjs';
import { adviseForMissingMigrations } from '../scripts/lib/db/orphaned-migrations.mjs';
import { assessConstraintDrift } from '../scripts/lib/db/constraint-drift.mjs';
import { readDecisionsForType } from '../scripts/lib/learning/replay.mjs';
import { planWriteActions, mechanicalResolvedAction } from '../scripts/lib/remediation-verification.mjs';
import { writeLocalOutcomesOnce } from '../scripts/lib/outcome-sync.mjs';
import { rmrf } from './helpers/fixtures.mjs';

test('normalizePostgresError reads the code through a rethrow cause', () => {
  const inner = Object.assign(new Error('deadlock'), { code: '40P01' });
  const wrapped = new Error('recordX failed: deadlock', { cause: inner });
  const n = normalizePostgresError(wrapped);
  assert.equal(n.nativeCode, '40P01');
  assert.equal(n.retryable, true);
});

test('a recognised code deep in the chain outranks a wrapper code, and a cycle ends', () => {
  let cur = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
  for (let i = 0; i < 7; i += 1) cur = Object.assign(new Error(`wrap ${i}`, { cause: cur }), { code: 'ERR_STORE_WRITE' });
  assert.equal(normalizePostgresError(cur).nativeCode, 'ECONNRESET');
  const loop = new Error('self');
  loop.cause = loop;
  assert.doesNotThrow(() => normalizePostgresError(loop));
});

test('a replay read failure propagates instead of reading as an empty sample', async () => {
  const store = {
    isCloudEnabled: async () => true,
    readDecisionsPaginated: async () => { throw new Error('connection reset'); },
  };
  await assert.rejects(() => readDecisionsForType({ store, decisionType: 'quickfix_hit' }), /connection reset/);
});

test('mixed orphaned and live migrations name the live ones too', () => {
  const r = adviseForMissingMigrations({
    missing: ['old.sql', 'new.sql'], retired: ['old.sql'], dir: 'x', command: 'migrate-now',
  });
  assert.equal(r.advisesMigrate, false);
  assert.match(r.advice, /Do NOT run `migrate-now`/);
  assert.match(r.advice, /not listed as retired by the last sync \(new\.sql\).*run: migrate-now/);
});

test('an INVALID index is altered, with a drop-and-recreate repair', () => {
  const def = 'CREATE UNIQUE INDEX t_uk ON public.t USING btree (a)';
  const expected = {
    constraints: [{ table_name: 't', constraint_name: 't_pkey', constraint_type: 'PRIMARY KEY', definition: 'PRIMARY KEY (id)' }],
    indexes: [{ tablename: 't', indexname: 't_uk', indexdef: def }],
  };
  const live = { ...expected, indexes: [{ tablename: 't', indexname: 't_uk', indexdef: `${def} /* INVALID */` }] };
  const r = assessConstraintDrift(expected, live);
  assert.equal(r.hasDrift, true);
  assert.equal(r.altered.length, 1);
  assert.match(r.altered[0].repair, /DROP INDEX public\."t_uk"; CREATE UNIQUE INDEX t_uk/);
});

test('verification actions carry the check time they were judged against', () => {
  const at = new Date('2026-12-13T10:00:00.123Z');
  const row = { audit_finding_id: 'id-1', finding_fingerprint: 'fp', remediation_last_checked_commit: 'sha', remediation_last_checked_at: at };
  const [a] = planWriteActions([row], [{ fingerprint: 'fp', verdict: 'resolved' }], 'head');
  assert.equal(a.readCheckedAt, at);
  assert.equal(mechanicalResolvedAction(row, 'head').readCheckedAt, at);
  // A row read without the column asserts nothing about it.
  assert.equal('readCheckedAt' in mechanicalResolvedAction({ audit_finding_id: 'id-2' }, 'head'), false);
});

test('a corrupt finalized marker appends nothing rather than double-counting', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outcome-marker-'));
  const prev = process.cwd();
  process.chdir(dir);
  try {
    fs.mkdirSync('.audit', { recursive: true });
    fs.writeFileSync('.audit/.outcomes-finalized', '["a",');
    const finding = { id: 'H1', severity: 'HIGH', category: 'c', section: 's', adjudicationOutcome: 'accepted' };
    const r = await writeLocalOutcomesOnce([finding], { key: 'k' });
    assert.deepEqual(r, { appended: 0, skipped: true });
    assert.equal(fs.existsSync('.audit/outcomes.jsonl'), false);
    // An array of the wrong shape is as unreadable as broken JSON.
    fs.writeFileSync('.audit/.outcomes-finalized', '[{"key":"k"}]');
    assert.deepEqual(await writeLocalOutcomesOnce([finding], { key: 'k' }), { appended: 0, skipped: true });
    // Control: the same call with a readable marker appends.
    fs.writeFileSync('.audit/.outcomes-finalized', '[]');
    assert.equal((await writeLocalOutcomesOnce([finding], { key: 'k' })).appended, 1);
  } finally {
    process.chdir(prev);
    rmrf(dir);
  }
});

test('the fixture generator asks the live reader\'s queries, with no copy of its own', () => {
  const src = fs.readFileSync('scripts/postgres-parity/generate-expected-schema.mjs', 'utf8');
  assert.match(src, /const QUERIES = SHARED_CATALOG_QUERIES;/);
  assert.doesNotMatch(src, /FROM pg_extension|FROM pg_class/);
});
