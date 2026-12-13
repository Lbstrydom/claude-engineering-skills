import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendDebtEventsLocal, readDebtEventsLocal, deriveMetricsFromEvents } from '../scripts/lib/debt-events.mjs';
import { buildDebtEntry } from '../scripts/lib/debt-capture.mjs';
import { staleBundleWarning } from '../scripts/lib/fleet/bundle-stamp.mjs';
import { drainBothOutboxes } from '../scripts/lib/cross-skill/commands/quality.mjs';
import { rmrf } from './helpers/fixtures.mjs';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

describe('debt event log', () => {
  const event = { ts: '2026-12-13T10:00:00.000Z', runId: 'r1', event: 'surfaced', topicId: 't1' };

  it('an event appended after a partial line is still readable', () => {
    const dir = tmp('debt-ev-');
    try {
      const file = path.join(dir, 'e.jsonl');
      fs.writeFileSync(file, '{"ts":');
      appendDebtEventsLocal([event], file);
      assert.equal(readDebtEventsLocal(file).length, 1);
    } finally { rmrf(dir); }
  });

  it('orders events by time, not by the spelling of the timestamp', () => {
    const at = (ts, runId) => ({ ...event, ts, runId });
    const m = deriveMetricsFromEvents([at('2026-12-13T10:00:00.100Z', 'later'), at('2026-12-13T10:00:00Z', 'earlier')]);
    assert.equal(m.get('t1').lastSurfacedRun, 'later');
  });

  it('orders two instants inside one millisecond', () => {
    const at = (ts, runId) => ({ ...event, ts, runId });
    const m = deriveMetricsFromEvents([at('2026-12-13T10:00:00.0002Z', 'later'), at('2026-12-13T10:00:00.0001Z', 'earlier')]);
    assert.equal(m.get('t1').lastSurfacedRun, 'later');
  });
});

describe('debt capture', () => {
  it('falls back to the primary file when affectedFiles is empty', () => {
    const { entry } = buildDebtEntry(
      { _hash: 'abcd1234', severity: 'LOW', category: 'c', section: 's', detail: 'd', affectedFiles: [], _primaryFile: 'src/a.mjs' },
      { deferredReason: 'out-of-scope', deferredRationale: 'pre-existing and independent of this change', deferredRun: 'r1' },
    );
    assert.deepEqual(entry.affectedFiles, ['src/a.mjs']);
  });
});

describe('outbox drains', () => {
  for (const [thrown, error] of [[new Error('boom'), 'boom'], ['down', 'down'], [null, 'unknown error']]) {
    it(`drains annotations when the report drain rejects with ${error}`, async () => {
      const out = await drainBothOutboxes({
        drainOutbox: () => Promise.reject(thrown),
        drainAnnotationOutbox: async () => ({ drained: 2, rejected: 0, failed: 0 }),
      }, { repoRoot: '.' });
      assert.equal(out.reports.error, error);
      assert.equal(out.annotations.drained, 2);
    });
  }
});

describe('bundle stamp', () => {
  for (const commitSha of [undefined, '', ' ']) it(`two stamps naming no commit (${JSON.stringify(commitSha)}), this one older, warn`, () => {
    const root = tmp('stamp-');
    try {
      const main = path.join(root, 'main');
      const wt = path.join(root, 'wt');
      for (const [dir, generatedAt] of [[main, '2026-12-13T00:00:00Z'], [wt, '2026-12-01T00:00:00Z']]) {
        fs.mkdirSync(path.join(dir, 'scripts', '.claude-skills'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'scripts', '.sync-manifest.json'), JSON.stringify({ generatedAt, commitSha }));
      }
      const warning = staleBundleWarning({ scriptDir: path.join(wt, 'scripts', '.claude-skills') }, {
        top: () => ({ ok: true, dir: wt }),
        common: () => ({ ok: true, dir: path.join(main, '.git') }),
      });
      assert.match(String(warning), /older/);
    } finally { rmrf(root); }
  });
});
