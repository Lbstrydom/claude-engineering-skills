/**
 * @fileoverview `arch:drift` must not print a score it cannot stand behind
 * (upstream a8b53b6b: after an out-of-memory refresh it reported
 * `status=RED score=82/20` from an index 5 commits old, with the same exit code
 * as a current RED). Unmeasured has its own status, its own exit code (3) and
 * no figure — and the score RPC is never even asked.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { assessDriftMeasurability } from '../scripts/lib/symbol-index/drift-measurability.mjs';
import { _internals } from '../scripts/symbol-index/drift.mjs';

const NOW = new Date('2026-12-13T12:00:00Z');
const ACTIVE = 'active-id';
const CURRENT = { state: 'current', detail: 'at the tip of origin/main' };
const run = (over) => ({ ok: true, run: { id: ACTIVE, status: 'published', ...over } });
const verdict = (latest, freshness = CURRENT) =>
  assessDriftMeasurability({ latest, freshness, activeRefreshId: ACTIVE, now: NOW });

describe('assessDriftMeasurability — the decision table', () => {
  const rows = [
    ['the latest run is the published one', run(), CURRENT, null],
    ['history could not be read', { ok: false, error: 'boom' }, CURRENT, 'refresh-state-unknown'],
    ['a snapshot but no history', { ok: true, run: null }, CURRENT, 'refresh-state-unknown'],
    ['a later run aborted', run({ id: 'x', status: 'aborted', error: 'heap' }), CURRENT, 'last-refresh-failed'],
    ['a later run stopped beating', run({ id: 'x', status: 'running', last_heartbeat_at: '2026-12-13T11:00:00Z' }), CURRENT, 'last-refresh-failed'],
    ['a later running run with no timestamps', run({ id: 'x', status: 'running' }), CURRENT, 'last-refresh-failed'],
    ['a later run is live', run({ id: 'x', status: 'running', last_heartbeat_at: '2026-12-13T11:59:50Z' }), CURRENT, null],
    ['a later run published', run({ id: 'x', status: 'published' }), CURRENT, null],
    ['behind', run(), { state: 'behind', detail: '5 commits behind origin/main' }, 'index-behind'],
    ['off-branch', run(), { state: 'off-branch', detail: 'x' }, 'index-off-branch'],
    ['unprovable', run(), { state: 'unknown', detail: 'x' }, 'index-freshness-unknown'],
  ];
  for (const [name, latest, freshness, reason] of rows) {
    it(name, () => {
      const v = verdict(latest, freshness);
      assert.equal(v.measured, reason === null);
      if (reason) assert.equal(v.reason, reason);
    });
  }
});

describe('arch:drift entry point — unmeasured', () => {
  const made = [];
  afterEach(() => {
    process.exitCode = 0;
    for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  async function drive(argv, latest = run({ id: 'x', status: 'aborted', error: 'heap out of memory' })) {
    const out = [];
    const err = [];
    let scored = 0;
    await _internals.main({
      argv: ['node', 'drift.mjs', ...argv],
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      initLearningStore: async () => {},
      isCloudEnabled: async () => true,
      getRepoIdByUuid: async () => ({ id: 'repo' }),
      getActiveSnapshot: async () => ({ refreshId: ACTIVE, commitSha: null }),
      getLatestRefreshRun: async () => latest,
      assessFreshness: () => CURRENT,
      computeDriftScore: async () => { scored++; return { score: 82 }; },
      getActiveStoreDescriptor: () => 'store-x',
    });
    return { out: out.join(''), err: err.join(''), code: process.exitCode, scored };
  }

  it('text: status UNMEASURED, exit 3, no score anywhere, score never computed', async () => {
    const r = await drive([]);
    assert.equal(r.code, 3);
    assert.equal(r.scored, 0);
    assert.match(r.err, /status=UNMEASURED reason=last-refresh-failed/);
    assert.match(r.out, /UNMEASURED/);
    assert.doesNotMatch(r.out + r.err, /score=|82|GREEN|AMBER|\bRED\b/);
  });

  it('--json: no drift key to read a figure from', async () => {
    const r = await drive(['--json']);
    const body = JSON.parse(r.out);
    assert.equal(body.status, 'UNMEASURED');
    assert.equal(body.measured, false);
    assert.equal(body.reason, 'last-refresh-failed');
    assert.ok(!('drift' in body));
    assert.equal(r.code, 3);
  });

  it('--out: the file says UNMEASURED too, so no stale report survives it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-unmeasured-'));
    made.push(dir);
    const file = path.join(dir, 'report.md');
    fs.writeFileSync(file, 'score=82 RED');
    const r = await drive(['--out', file]);
    assert.equal(r.code, 3);
    assert.match(fs.readFileSync(file, 'utf8'), /UNMEASURED/);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /82/);
  });
});
