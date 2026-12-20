/**
 * @fileoverview A job that never started is noticed (docs/plans/drift-new-copies-rule.md section 2.5):
 * only a MEASURED `arch:drift` run writes a record, and `drift-run-check` fails on a record that is
 * missing or older than 14 days. Every folder here is a throwaway one; nothing touches the real home.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from '../scripts/lib/child-process.mjs';

import { checkDriftRuns, parseArgs, MAX_AGE_DAYS } from '../scripts/drift-run-check.mjs';
import {
  writeDriftRun, readDriftRun, driftRunFile, defaultDriftRunsDir, DRIFT_RUNS_DIR_ENV,
} from '../scripts/lib/symbol-index/drift-run-record.mjs';
import { _internals } from '../scripts/symbol-index/drift.mjs';

const made = [];
const tmp = (p = 'drift-run-') => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); made.push(d); return d; };
afterEach(() => {
  process.exitCode = 0;
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

const NOW = new Date('2026-12-20T12:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);
const REPO = 'Lbstrydom/ai-organiser';
const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'drift-run-check.mjs');

describe('the run record', () => {
  it('round-trips, replacing the previous one', () => {
    const dir = tmp();
    assert.equal(writeDriftRun({ dir, repo: REPO, status: 'GREEN', refreshId: 'r1', commitSha: 'abc', now: daysAgo(3) }).ok, true);
    assert.equal(writeDriftRun({ dir, repo: REPO, status: 'RED', refreshId: 'r2', commitSha: 'def', now: daysAgo(1) }).ok, true);
    const r = readDriftRun({ dir, repo: REPO });
    assert.equal(r.state, 'ok');
    assert.equal(r.record.status, 'RED');
    assert.equal(r.record.refreshId, 'r2');
    assert.deepEqual(fs.readdirSync(dir), ['Lbstrydom%2Fai-organiser.json']);
  });
  it('a repo name cannot climb out of the folder', () => {
    const dir = tmp();
    for (const evil of ['../escape', '..', 'a/../../b', '/abs/path']) {
      assert.equal(path.dirname(driftRunFile(dir, evil)), dir);
    }
  });
  it('a failed write is reported, not thrown', () => {
    const blocker = path.join(tmp(), 'file');
    fs.writeFileSync(blocker, 'x');
    const r = writeDriftRun({ dir: path.join(blocker, 'sub'), repo: REPO, status: 'GREEN' });
    assert.equal(r.ok, false);
    assert.ok(r.error);
  });
  it('the folder is the home one unless the override says otherwise, and the override wins', () => {
    assert.equal(defaultDriftRunsDir({ env: {}, home: '/h' }), path.join('/h', '.audit-loop', 'drift-runs'));
    assert.equal(defaultDriftRunsDir({ env: { [DRIFT_RUNS_DIR_ENV]: '/elsewhere' }, home: '/h' }), '/elsewhere');
  });
});

describe('checkDriftRuns', () => {
  const put = (dir, when, repo = REPO) => writeDriftRun({ dir, repo, status: 'GREEN', now: when });
  it('13 days old: fresh, exit 0', () => {
    const dir = tmp(); put(dir, daysAgo(13));
    const r = checkDriftRuns({ repos: [REPO], dir, now: NOW });
    assert.equal(r.exitCode, 0);
    assert.equal(r.results[0].verdict, 'fresh');
  });
  it('15 days old: stale, exit 1, the repo is named', () => {
    const dir = tmp(); put(dir, daysAgo(15));
    const r = checkDriftRuns({ repos: [REPO], dir, now: NOW });
    assert.equal(r.exitCode, 1);
    assert.equal(r.results[0].verdict, 'stale');
    assert.equal(r.results[0].repo, REPO);
    assert.equal(MAX_AGE_DAYS, 14);
  });
  it('missing (the job never ran, whatever the index looks like): exit 1', () => {
    const r = checkDriftRuns({ repos: [REPO], dir: tmp(), now: NOW });
    assert.equal(r.exitCode, 1);
    assert.equal(r.results[0].verdict, 'missing');
  });
  it('an unparseable record is exit 2, and wins over a stale one', () => {
    const dir = tmp(); put(dir, daysAgo(40), 'a/stale');
    fs.writeFileSync(driftRunFile(dir, REPO), '{broken');
    const r = checkDriftRuns({ repos: ['a/stale', REPO], dir, now: NOW });
    assert.equal(r.exitCode, 2);
    assert.deepEqual(r.results.map((x) => x.verdict), ['stale', 'unreadable']);
  });
  it('a record dated in the future cannot hide a missed run: exit 2', () => {
    const dir = tmp(); put(dir, daysAgo(-30));
    assert.equal(checkDriftRuns({ repos: [REPO], dir, now: NOW }).exitCode, 2);
  });
  it('similar names keep their own records', () => {
    const dir = tmp(); put(dir, daysAgo(1), 'a/b__c'); put(dir, daysAgo(40), 'a__b/c');
    assert.deepEqual(checkDriftRuns({ repos: ['a/b__c', 'a__b/c'], dir, now: NOW }).results.map((x) => x.verdict), ['fresh', 'stale']);
  });
  it('a file that records another repo cannot vouch for this one: exit 2', () => {
    const dir = tmp(); put(dir, daysAgo(1), 'a/other');
    fs.renameSync(driftRunFile(dir, 'a/other'), driftRunFile(dir, REPO));
    assert.equal(checkDriftRuns({ repos: [REPO], dir, now: NOW }).exitCode, 2);
  });
  it('only a measured status counts: UNKNOWN and UNMEASURED are refused on write and on read', () => {
    for (const status of ['UNKNOWN', 'UNMEASURED', undefined]) {
      const dir = tmp();
      assert.equal(writeDriftRun({ dir, repo: REPO, status, now: daysAgo(1) }).ok, false);
      put(dir, daysAgo(1));
      const f = driftRunFile(dir, REPO);
      fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), status }));
      assert.equal(checkDriftRuns({ repos: [REPO], dir, now: NOW }).exitCode, 2);
    }
  });
  it('a record of the wrong shape is unreadable', () => {
    const dir = tmp();
    fs.writeFileSync(driftRunFile(dir, REPO), JSON.stringify({ schemaVersion: 1, repo: REPO }));
    assert.equal(checkDriftRuns({ repos: [REPO], dir, now: NOW }).exitCode, 2);
  });
});

describe('drift-run-check CLI', () => {
  const run = (args, dir) => spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8', env: { ...process.env, [DRIFT_RUNS_DIR_ENV]: dir },
  });
  it('--help is a pure read: it prints usage, exits 0 and creates nothing', () => {
    const dir = path.join(tmp(), 'never-created');
    const r = run(['--help'], dir);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /--repo/);
    assert.equal(fs.existsSync(dir), false);
  });
  it('exits 1 naming the repo when its record is missing, 0 when it is fresh', () => {
    const dir = tmp();
    const missing = run(['--repo', REPO], dir);
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /ai-organiser: MISSING/);
    writeDriftRun({ dir, repo: REPO, status: 'GREEN' });
    assert.equal(run(['--repo', REPO], dir).status, 0);
    assert.equal(run([`--repo=${REPO}`, '--json'], dir).status, 0);
  });
  it('a usage error is exit 2: no --repo, an unknown flag, a flag without its value', () => {
    const dir = tmp();
    assert.equal(run([], dir).status, 2);
    assert.equal(run(['--repo', REPO, '--nope'], dir).status, 2);
    assert.equal(run(['--repo'], dir).status, 2);
  });
  it('parseArgs collects every --repo', () => {
    assert.deepEqual(parseArgs(['node', 'x', '--repo', 'a/b', '--repo=c/d']).repos, ['a/b', 'c/d']);
  });
});

describe('only a measured arch:drift run writes the record', () => {
  const ACTIVE = 'active-id';
  async function drive({ dir, score = { score: 5, layering_violations: 0 }, latest = { ok: true, run: { id: ACTIVE, status: 'published' } }, argv = [], driftRunsDir, list = null, groups = [] }) {
    await _internals.main({
      argv: ['node', 'drift.mjs', ...argv],
      stdout: () => {}, stderr: () => {},
      driftRunsDir: driftRunsDir ?? dir,
      initLearningStore: async () => {}, isCloudEnabled: async () => true,
      getRepoIdByUuid: async () => ({ id: 'repo' }), getActiveSnapshot: async () => ({ refreshId: ACTIVE, commitSha: 'a'.repeat(40) }),
      getLatestRefreshRun: async () => latest,
      assessFreshness: () => ({ state: 'current', detail: 'x' }),
      computeDriftScore: async () => score, getActiveStoreDescriptor: () => ({ label: 's' }),
      countSymbolsForSnapshot: async () => 1, listSymbolsForSnapshot: async () => [],
      getTopDuplicateClusters: async () => groups,
      // no list: a throwaway git repo is not needed, the list read is answered here
      copiesIo: { readList: () => (list ? { state: 'present', text: '', list } : { state: 'absent' }) },
    });
    const code = process.exitCode ?? 0;
    process.exitCode = 0;
    return code;
  }
  const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

  it('GREEN writes the record, with status, snapshot and commit', async () => {
    const dir = tmp();
    assert.equal(await drive({ dir }), 0);
    assert.equal(files(dir).length, 1);
    const rec = JSON.parse(fs.readFileSync(path.join(dir, files(dir)[0]), 'utf8'));
    assert.equal(rec.status, 'GREEN');
    assert.equal(rec.refreshId, ACTIVE);
    assert.equal(rec.commitSha, 'a'.repeat(40));
  });
  it('RED writes the record too: a red run was measured', async () => {
    const dir = tmp();
    assert.equal(await drive({ dir, score: { score: 99, layering_violations: 0 } }), 1);
    assert.equal(files(dir).length, 1);
  });
  it('UNMEASURED (exit 3) writes nothing', async () => {
    const dir = tmp();
    assert.equal(await drive({ dir, latest: { ok: true, run: { id: 'x', status: 'aborted', error: 'heap' } } }), 3);
    assert.deepEqual(files(dir), []);
  });
  it('an unreadable score (UNKNOWN) writes nothing', async () => {
    const dir = tmp();
    await drive({ dir, score: { score: NaN } });
    assert.deepEqual(files(dir), []);
  });
  it('a new copy is RED without a score or layering count, but that is not a full measurement: writes nothing', async () => {
    const groups = [{ signatureHash: 'h', kind: 'function', symbolNames: ['f'], filePaths: ['src/a.js', 'src/b.js'] }];
    const list = { schemaVersion: 1, copies: [] };
    for (const score of [{ score: null, layering_violations: 0 }, { score: 5, layering_violations: null }]) {
      const dir = tmp();
      assert.equal(await drive({ dir, list, groups, score }), 1);
      assert.deepEqual(files(dir), []);
    }
    const dir = tmp();
    assert.equal(await drive({ dir, list, groups }), 1);
    assert.equal(files(dir).length, 1);
  });
  it('a failed --out write (exit 2) writes nothing', async () => {
    const dir = tmp();
    const blocker = path.join(tmp(), 'file');
    fs.writeFileSync(blocker, 'x');
    assert.equal(await drive({ dir, argv: ['--out', path.join(blocker, 'sub', 'r.md')] }), 2);
    assert.deepEqual(files(dir), []);
  });
  it('a record that cannot be written warns and keeps the result', async () => {
    const blocker = path.join(tmp(), 'file');
    fs.writeFileSync(blocker, 'x');
    assert.equal(await drive({ dir: null, driftRunsDir: path.join(blocker, 'sub'), score: { score: 99, layering_violations: 0 } }), 1);
  });
});
