/**
 * @fileoverview Both ledger writers take the file the same way: a lock held by a peer is waited out, never thrown,
 * and the peer's rows survive.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { batchWriteLedger, writeLedgerEntry } from '../scripts/lib/ledger.mjs';

const HOLD_MS = 400;
const entry = (topicId) => ({
  topicId, semanticHash: topicId, severity: 'HIGH', originalSeverity: 'HIGH', category: 'c', section: 'a.mjs:1',
  detailSnapshot: 'd', affectedFiles: ['a.mjs'], affectedPrinciples: [], pass: 'backend', resolvedRound: 1,
  adjudicationOutcome: 'dismissed', remediationState: 'pending', ruling: 'overrule', rulingRationale: 'r',
});

/** A separate process holds the lock: the writers are synchronous, so nothing in THIS process could release it. */
async function holdLock(file, go) {
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import lockfile from 'proper-lockfile';
    const release = lockfile.lockSync(${JSON.stringify(file)}, { stale: 10000 });
    process.stdout.write('locked');
    // Count the hold from the moment the writer says it is starting, so it cannot expire before the writer arrives.
    const timer = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(go)})) return;
      clearInterval(timer);
      setTimeout(release, ${HOLD_MS});
    }, 10);
    setTimeout(() => process.exit(1), 20000).unref();
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  const signal = AbortSignal.timeout(15000);
  await Promise.race([
    once(holder.stdout, 'data', { signal }),
    once(holder, 'exit', { signal }).then(() => { throw new Error('lock holder exited before locking'); }),
  ]);
  return holder;
}

for (const [name, write] of [
  ['batchWriteLedger', (file) => batchWriteLedger(file, [entry('bbbbbbbbbbbb')])],
  ['writeLedgerEntry', (file) => writeLedgerEntry(file, entry('bbbbbbbbbbbb'))],
]) {
  test(`${name} waits for a peer that holds the ledger lock`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-lock-'));
    const file = path.join(dir, 'ledger.json');
    const go = path.join(dir, 'go');
    fs.writeFileSync(file, JSON.stringify({ version: 1, meta: {}, entries: [entry('aaaaaaaaaaaa')] }));
    let holder;
    try {
      holder = await holdLock(file, go);
      fs.writeFileSync(go, '1');
      const started = Date.now();
      write(file);
      assert.ok(Date.now() - started >= HOLD_MS / 2, 'the write returned without waiting for the lock');
      const ids = JSON.parse(fs.readFileSync(file, 'utf8')).entries.map((e) => e.topicId).sort();
      assert.deepEqual(ids, ['aaaaaaaaaaaa', 'bbbbbbbbbbbb']);
    } finally {
      holder?.kill();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
}
