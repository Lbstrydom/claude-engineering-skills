/**
 * @fileoverview The architecture map takes its drift status from the same decision as `arch:drift`
 * (docs/plans/drift-new-copies-rule.md section 2.4 table). `resolveMapDriftStatus` never throws or exits;
 * a list or read problem becomes INSUFFICIENT_DATA with a reason on stderr and the render carries on.
 *
 * Not covered here: a full run of the map CLI (it has no injectable store), so "the file is still
 * written, the stale warning is still there" is held by the source guard at the bottom and by the
 * fact that this function sits inside the render's own try-window.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { resolveMapDriftStatus } from '../scripts/symbol-index/render-mermaid.mjs';
import { serializeCopiesList } from '../scripts/lib/symbol-index/copy-baseline.mjs';

const T = 20;
const list = serializeCopiesList({ schemaVersion: 1, copies: [{ kind: 'function', name: 'f', files: ['src/A.js', 'src/B.js'] }] });
const cluster = (files) => ({ signatureHash: 'h', kind: 'function', symbolNames: ['f'], filePaths: files });
const present = () => ({ state: 'present', text: list, list: JSON.parse(list) });
const run = async ({ drift, readList = present, getClusters = async () => [], loadCopiesFn }) => {
  const logs = [];
  const status = await resolveMapDriftStatus({
    drift, threshold: T, log: (m) => logs.push(m), ...(loadCopiesFn ? { loadCopiesFn } : {}),
    load: { root: '.', commitSha: 'abc1234', repoId: 'r', refreshId: 'x', getClusters, readList, probe: () => ({ ok: true, exists: true }) },
  });
  return { status, logs: logs.join('') };
};
const ok = { score: 108, layering_violations: 0 };

describe('resolveMapDriftStatus — the §2.4 table', () => {
  it('list present, reads complete, nothing new: GREEN whatever the score', async () => {
    assert.equal((await run({ drift: ok, getClusters: async () => [cluster(['src/A.js', 'src/B.js'])] })).status, 'GREEN');
  });
  it('list present, reads complete, a new copy: RED', async () => {
    assert.equal((await run({ drift: ok, getClusters: async () => [cluster(['src/A.js', 'src/B.js', 'src/C.js'])] })).status, 'RED');
  });
  it('no list: today\'s score status (GREEN, AMBER, RED), and the group reads are never made', async () => {
    let reads = 0;
    const base = { readList: () => ({ state: 'absent' }), getClusters: async () => { reads++; throw new Error('old store'); } };
    assert.equal((await run({ ...base, drift: { score: 5 } })).status, 'GREEN');
    assert.equal((await run({ ...base, drift: { score: 15 } })).status, 'AMBER');
    assert.equal((await run({ ...base, drift: { score: 25 } })).status, 'RED');
    assert.equal((await run({ ...base, drift: { score: NaN } })).status, 'INSUFFICIENT_DATA');
    assert.equal(reads, 0);
  });
  it('a group read that failed: INSUFFICIENT_DATA, reason on stderr', async () => {
    const r = await run({ drift: ok, getClusters: async () => { throw new Error('down'); } });
    assert.equal(r.status, 'INSUFFICIENT_DATA');
    assert.match(r.logs, /copies-read-failed/);
  });
  it('a group read that was cut off: INSUFFICIENT_DATA', async () => {
    const r = await run({ drift: ok, getClusters: async ({ minLines }) => (minLines ? [] : Array.from({ length: 5000 }, (_, i) => ({ ...cluster(['x', 'y']), signatureHash: `h${i}` }))) });
    assert.equal(r.status, 'INSUFFICIENT_DATA');
    assert.match(r.logs, /copies-list-truncated/);
  });
  it('a store without the floor function (list present): INSUFFICIENT_DATA', async () => {
    const r = await run({ drift: ok, getClusters: async ({ minLines }) => { if (minLines) { const e = new Error('x'); e.code = 'FLOOR_UNSUPPORTED'; throw e; } return []; } });
    assert.equal(r.status, 'INSUFFICIENT_DATA');
    assert.match(r.logs, /store-not-migrated/);
  });
  it('an invalid list: INSUFFICIENT_DATA, reason on stderr, and it does not throw', async () => {
    const r = await run({ drift: ok, readList: () => ({ state: 'invalid', reason: 'bad JSON' }) });
    assert.equal(r.status, 'INSUFFICIENT_DATA');
    assert.match(r.logs, /bad JSON/);
  });
  it('an unreadable list (git failed): INSUFFICIENT_DATA, never the score rule', async () => {
    const r = await run({ drift: { score: 1 }, readList: () => ({ state: 'unreadable', reason: 'git broke' }) });
    assert.equal(r.status, 'INSUFFICIENT_DATA');
    assert.match(r.logs, /copies-list-unreadable/);
  });
  it('a loader that throws is INSUFFICIENT_DATA, not an abort', async () => {
    const r = await run({ drift: ok, loadCopiesFn: async () => { throw new Error('kaboom'); } });
    assert.equal(r.status, 'INSUFFICIENT_DATA');
    assert.match(r.logs, /kaboom/);
  });
});

describe('resolveMapDriftStatus — an unreadable score is never green', () => {
  const fine = async () => [cluster(['src/A.js', 'src/B.js'])];
  const newCopy = async () => [cluster(['src/A.js', 'src/B.js', 'src/C.js'])];
  for (const [name, drift] of [['no drift payload (the RPC failed)', null], ['a null score', { score: null, layering_violations: 0 }], ['a NaN layering count', { score: 1, layering_violations: NaN }], ['a missing layering count', { score: 1 }]]) {
    it(`${name}: INSUFFICIENT_DATA with a list and nothing new`, async () => {
      assert.equal((await run({ drift, getClusters: fine })).status, 'INSUFFICIENT_DATA');
    });
    it(`${name}: still RED with a new copy`, async () => {
      assert.equal((await run({ drift, getClusters: newCopy })).status, 'RED');
    });
  }
  it('no list and a failed score read: INSUFFICIENT_DATA, as today', async () => {
    assert.equal((await run({ drift: null, readList: () => ({ state: 'absent' }) })).status, 'INSUFFICIENT_DATA');
  });
});

describe('the map\'s main wiring (source guard: no execution seam exists for the whole CLI)', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'symbol-index', 'render-mermaid.mjs'), 'utf8');
  it('takes the status from resolveMapDriftStatus, with no second classifier left', () => {
    assert.match(src, /driftStatus = await resolveMapDriftStatus\(/);
    assert.doesNotMatch(src, /function classify\(/);
  });
  it('decides it before the map is rendered, inside the artifact-consistency window', () => {
    const win = src.indexOf('Artifact-consistency window');
    const call = src.indexOf('await resolveMapDriftStatus(');
    const render = src.indexOf('renderArchitectureMap({');
    assert.ok(win > 0 && call > win && render > call);
  });
});
