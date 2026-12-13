/**
 * `debt-resolve --accept-permanent` refused every entry the store held but the local cache did not (exit 2, "needs it in the
 * local cache"), though the store reader hands those topicIds out: 14 deliberate acceptances could not be recorded
 * (2026-12-13). A store-only entry is now upserted from the store's own row with the acceptance applied.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acceptanceBaseRow, buildAcceptedPermanentEntry, persistDebtEntries, selectEventSource } from '../scripts/lib/debt-memory.mjs';
import { readDebtLedger, readPersistedDebtEntries } from '../scripts/lib/debt-ledger.mjs';

// The shape readDebtEntriesCloud returns: a persisted row plus the reader's `source` tag.
const storeRow = {
  source: 'debt', topicId: 'storeonly0001', semanticHash: 'sha256:abc', severity: 'HIGH', category: 'lock',
  section: 'maintenance', detailSnapshot: 'the lock is relocated by an env override', affectedFiles: ['scripts/maintenance-checks.mjs'],
  affectedPrinciples: [], pass: 'backend', classification: null, classificationUnavailableReason: 'not classified',
  deferredReason: 'out-of-scope', deferredAt: '2026-11-01T00:00:00.000Z', deferredRun: 'r1', deferredRationale: 'prior text',
  contentAliases: [], sensitive: false,
};

test('a store-only entry yields its store row whole, keeping the source discriminant; a cached one yields its persisted row', () => {
  const fromStore = acceptanceBaseRow('store', storeRow, []);
  assert.equal(fromStore.topicId, 'storeonly0001');
  assert.equal(fromStore.source, 'debt');
  const persisted = { topicId: 'a', deferredReason: 'x' };
  assert.equal(acceptanceBaseRow('local', { topicId: 'a', derived: 1 }, [persisted]), persisted);
  assert.equal(acceptanceBaseRow('local', { topicId: 'a' }, []), null, 'a cached entry with no persisted row stays an error');
});

test('the acceptance is built by the production builder from the store row, then persisted: a store-only row accepted as permanent lands in the ledger, approver and prior rationale kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debt-acc-'));
  const ledgerPath = path.join(dir, 'tech-debt.json');
  try {
    const raw = acceptanceBaseRow('store', storeRow, []);
    const updated = buildAcceptedPermanentEntry(raw, { rationale: 'deliberate acceptance', approver: 'Louis Strydom' }, '2026-12-13T00:00:00.000Z', 4000);
    const ctx = selectEventSource({ repoId: null, cloudEnabled: false });
    const res = await persistDebtEntries(ctx, [updated], { ledgerPath });
    assert.deepEqual(res.rejected, []);
    assert.equal(res.inserted + res.updated, 1);
    const row = readPersistedDebtEntries(ledgerPath).find((e) => e.topicId === 'storeonly0001');
    assert.equal(row.deferredReason, 'accepted-permanent');
    assert.equal(row.approver, 'Louis Strydom');
    assert.match(row.deferredRationale, /Prior deferral/);
    assert.equal(readDebtLedger({ ledgerPath, events: [] }).entries.some((e) => e.topicId === 'storeonly0001'), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});

test('an over-long rationale cuts the PRIOR text, never the new one', () => {
  const long = 'x'.repeat(3990);
  const row = buildAcceptedPermanentEntry({ ...storeRow, deferredRationale: 'PRIOR'.repeat(50) }, { rationale: long, approver: 'a' }, 'now', 4000);
  assert.equal(row.deferredRationale.length, 4000);
  assert.ok(row.deferredRationale.startsWith(long));
});

test('a store row carries timestamptz columns as pg text or Date; the base row must hold ISO strings the ledger schema accepts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debt-acc-'));
  const ledgerPath = path.join(dir, 'tech-debt.json');
  try {
    const live = { ...storeRow, topicId: 'storeonly0002', deferredAt: '2026-11-01 00:00:00.000+00' /* the pg text form, measured on a live store row */, reviewDeadline: new Date('2027-01-01T00:00:00.000Z') /* a Date is the other form a driver may return */ };
    const raw = acceptanceBaseRow('store', live, []);
    assert.equal(raw.deferredAt, '2026-11-01T00:00:00.000Z');
    assert.equal(raw.reviewDeadline, '2027-01-01T00:00:00.000Z');
    const ctx = selectEventSource({ repoId: null, cloudEnabled: false });
    const res = await persistDebtEntries(ctx, [buildAcceptedPermanentEntry(raw, { rationale: 'deliberate acceptance', approver: 'a' }, '2026-12-13T00:00:00.000Z', 4000)], { ledgerPath });
    assert.deepEqual(res.rejected, []);
    assert.equal(res.inserted + res.updated, 1);
    const row = readPersistedDebtEntries(ledgerPath).find((e) => e.topicId === 'storeonly0002');
    assert.equal(row.deferredReason, 'accepted-permanent');
    assert.equal(row.deferredAt, '2026-11-01T00:00:00.000Z');
    assert.equal(row.reviewDeadline, '2027-01-01T00:00:00.000Z');
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});

// A row exactly as readDebtEntriesCloud returned it live for 9c47089ed37b on 2026-12-13 (text trimmed): derived from the store, not hand-written.
const LIVE_ROW = {
  source: 'debt', topicId: '9c47089ed37b', semanticHash: '2b276acc', severity: 'HIGH', category: '[Sustainability] Durability Guarantee Gap',
  section: 'scripts/lib/durable-write.mjs — serialization-failure', detailSnapshot: 'When payload fingerprinting cannot serialize a value',
  affectedFiles: ['scripts/lib/durable-write.mjs'], affectedPrinciples: ['Durability guarantees must hold on error paths'], pass: 'Sustainability',
  classification: null, classificationUnavailableReason: 'not-provided-by-capture-source', deferredReason: 'out-of-scope',
  deferredAt: '2026-09-27 16:44:57.979+00', deferredRun: 'audit-code-ff0927', deferredRationale: 'Pre-existing durableWrite serialization fallback.',
  owner: '@Lbstrydom', contentAliases: [], sensitive: false,
};

test('a row as the live store returned it persists once accepted, and sub-millisecond text keeps its precision', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debt-acc-'));
  const ledgerPath = path.join(dir, 'tech-debt.json');
  try {
    const raw = acceptanceBaseRow('store', LIVE_ROW, []);
    assert.equal(raw.deferredAt, '2026-09-27T16:44:57.979Z');
    assert.equal(acceptanceBaseRow('store', { ...LIVE_ROW, deferredAt: '2026-11-01 00:00:00.123456+00' }, []).deferredAt, '2026-11-01T00:00:00.123456Z');
    const ctx = selectEventSource({ repoId: null, cloudEnabled: false });
    const res = await persistDebtEntries(ctx, [buildAcceptedPermanentEntry(raw, { rationale: 'deliberate acceptance', approver: 'a' }, '2026-12-13T00:00:00.000Z', 4000)], { ledgerPath });
    assert.deepEqual(res.rejected, []);
    assert.equal(readPersistedDebtEntries(ledgerPath).find((e) => e.topicId === '9c47089ed37b').deferredReason, 'accepted-permanent');
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});
