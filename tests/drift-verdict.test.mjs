/**
 * @fileoverview The reads and the verdict behind `arch:drift` when a repo records its known copies
 * (docs/plans/drift-new-copies-rule.md sections 2.2 to 2.4, 2.7). The CLI runs through its injectable
 * `main` with fake store functions; the list is read from a real throwaway git repository, because
 * "read at the snapshot's commit" and "git failed" are properties of git, not of a fake.
 * No test here touches the real store or the real home folder.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from '../scripts/lib/child-process.mjs';

import { decideDriftStatus, readCopiesList, measureCopies, loadCopies, updateCopiesList, gitIndexFile, COPY_READ_LIMIT } from '../scripts/lib/symbol-index/drift-verdict.mjs';
import { serializeCopiesList, COPIES_LIST_PATH } from '../scripts/lib/symbol-index/copy-baseline.mjs';
import { _internals } from '../scripts/symbol-index/drift.mjs';

// ── fixtures ────────────────────────────────────────────────────────────────

const made = [];
afterEach(() => {
  process.exitCode = 0;
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

/** A folder for the run record, so no test writes to the real home. */
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-runs-')); made.push(d); return d; };

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A throwaway repo; `list` (a string) is committed as the copies list when given. */
function makeRepo({ list = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-verdict-'));
  made.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.invalid');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(root, 'README.md'), 'x\n');
  if (list !== null) {
    fs.mkdirSync(path.join(root, '.audit-loop'), { recursive: true });
    fs.writeFileSync(path.join(root, COPIES_LIST_PATH), list);
    git(root, 'add', '.audit-loop', 'README.md');
  } else git(root, 'add', 'README.md');
  git(root, 'commit', '-q', '-m', 'init');
  return { root, sha: git(root, 'rev-parse', 'HEAD') };
}

const listOf = (...copies) => serializeCopiesList({ schemaVersion: 1, copies });
const entry = (name, files, kind = 'function') => ({ kind, name, files });
const cluster = (name, files, hash = `h-${name}`) => ({ signatureHash: hash, kind: 'function', symbolNames: [name], filePaths: files, fileCount: files.length, examplePurpose: null });

/** A store that answers the floor-0 and floor-6 reads. `big` = the groups that survive floor 6. */
const fakeClusters = (all, big = all) => async ({ minLines }) => (minLines ? big : all);

// ── the verdict ─────────────────────────────────────────────────────────────

describe('decideDriftStatus', () => {
  const T = 20;
  it('old backlog alone is GREEN even when the score is far over the threshold (today\'s code exits 1 on this input)', () => {
    assert.deepEqual(decideDriftStatus({ mode: 'list', newCopies: 0, violations: 0, score: 108, threshold: T }), { status: 'GREEN', exitCode: 0 });
    assert.equal(decideDriftStatus({ mode: 'score', score: 108, threshold: T }).exitCode, 1);
  });
  it('a new copy is RED, exit 1', () => {
    assert.deepEqual(decideDriftStatus({ mode: 'list', newCopies: 1, violations: 0, score: 1, threshold: T }), { status: 'RED', exitCode: 1 });
  });
  it('layering alone keeps its power: 2 x violations above the threshold is RED', () => {
    assert.equal(decideDriftStatus({ mode: 'list', newCopies: 0, violations: 11, score: 22, threshold: T }).status, 'RED');
    assert.equal(decideDriftStatus({ mode: 'list', newCopies: 0, violations: 10, score: 20, threshold: T }).status, 'GREEN');
  });
  for (const bad of [null, undefined, NaN, Infinity, '3']) {
    it(`an unreadable score (${String(bad)}) is never GREEN: UNKNOWN, exit 3 in list mode`, () => {
      assert.deepEqual(decideDriftStatus({ mode: 'list', newCopies: 0, violations: 0, score: bad, threshold: T }), { status: 'UNKNOWN', exitCode: 3 });
    });
    it(`an unreadable layering count (${String(bad)}) is never GREEN`, () => {
      assert.deepEqual(decideDriftStatus({ mode: 'list', newCopies: 0, violations: bad, score: 0, threshold: T }), { status: 'UNKNOWN', exitCode: 3 });
    });
    it(`a new copy is still RED when the score (${String(bad)}) cannot be read`, () => {
      assert.equal(decideDriftStatus({ mode: 'list', newCopies: 2, violations: bad, score: bad, threshold: T }).status, 'RED');
    });
  }
  it('score mode keeps today\'s rule, UNKNOWN exits 0', () => {
    assert.deepEqual(decideDriftStatus({ mode: 'score', score: 5, threshold: T }), { status: 'GREEN', exitCode: 0 });
    assert.deepEqual(decideDriftStatus({ mode: 'score', score: 15, threshold: T }), { status: 'AMBER', exitCode: 0 });
    assert.deepEqual(decideDriftStatus({ mode: 'score', score: 25, threshold: T }), { status: 'RED', exitCode: 1 });
    assert.deepEqual(decideDriftStatus({ mode: 'score', score: NaN, threshold: T }), { status: 'UNKNOWN', exitCode: 0 });
  });
});

// ── the list at the snapshot's commit ───────────────────────────────────────

describe('readCopiesList', () => {
  it('no list at the commit: absent', () => {
    const { root, sha } = makeRepo();
    assert.deepEqual(readCopiesList({ root, commitSha: sha }), { state: 'absent' });
  });
  it('reads the list at the commit, not the working tree', () => {
    const { root, sha } = makeRepo({ list: listOf(entry('f', ['a', 'b'])) });
    fs.writeFileSync(path.join(root, COPIES_LIST_PATH), listOf(entry('other', ['x', 'y'])));
    const r = readCopiesList({ root, commitSha: sha });
    assert.equal(r.state, 'present');
    assert.equal(r.list.copies[0].name, 'f');
  });
  it('a list only in the working tree is absent at the commit', () => {
    const { root, sha } = makeRepo();
    fs.mkdirSync(path.join(root, '.audit-loop'));
    fs.writeFileSync(path.join(root, COPIES_LIST_PATH), listOf(entry('f', ['a', 'b'])));
    assert.equal(readCopiesList({ root, commitSha: sha }).state, 'absent');
  });
  it('a git failure is unreadable, never absent: a commit git does not have', () => {
    const { root } = makeRepo();
    const r = readCopiesList({ root, commitSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' });
    assert.equal(r.state, 'unreadable');
    assert.notEqual(r.state, 'absent');
  });
  it('a git failure is unreadable: not a repository', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-nogit-'));
    made.push(dir);
    assert.equal(readCopiesList({ root: dir, commitSha: 'a'.repeat(40) }).state, 'unreadable');
  });
  it('reads this repo even when a hook points git at another one', () => {
    const { root, sha } = makeRepo({ list: listOf(entry('f', ['a', 'b'])) });
    const other = makeRepo();
    const saved = { GIT_DIR: process.env.GIT_DIR, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE };
    process.env.GIT_DIR = path.join(other.root, '.git');
    process.env.GIT_INDEX_FILE = path.join(other.root, '.git', 'index');
    try {
      assert.equal(readCopiesList({ root, commitSha: sha }).state, 'present');
      assert.ok(gitIndexFile(root, COPIES_LIST_PATH).content.includes('"f"'));
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  it('an unsafe revision and a missing commit are unreadable', () => {
    const { root } = makeRepo();
    assert.equal(readCopiesList({ root, commitSha: '--output=x' }).state, 'unreadable');
    assert.equal(readCopiesList({ root, commitSha: null }).state, 'unreadable');
  });
  it('an injected probe that fails is unreadable even if show would say "no such path"', () => {
    const r = readCopiesList({
      root: '.', commitSha: 'abc1234',
      probe: () => ({ ok: false, error: 'boom' }),
      show: () => ({ ok: false, error: { code: 'BAD_REVISION' } }),
    });
    assert.equal(r.state, 'unreadable');
  });
  for (const [name, text] of [
    ['bad JSON', '{not json'],
    ['an unknown version', JSON.stringify({ schemaVersion: 9, copies: [] })],
    ['a duplicate entry', JSON.stringify({ schemaVersion: 1, copies: [entry('f', ['a', 'b']), entry('f', ['a', 'b'])] })],
  ]) {
    it(`${name} is invalid, never empty`, () => {
      const { root, sha } = makeRepo({ list: text });
      assert.equal(readCopiesList({ root, commitSha: sha }).state, 'invalid');
    });
  }
});

// ── the two group reads ─────────────────────────────────────────────────────

describe('measureCopies — each unmeasured reason', () => {
  const base = { repoId: 'r', refreshId: 'x' };
  it('both reads complete: groups come back qualified', async () => {
    const all = [cluster('f', ['src/a.js', 'src/b.js'])];
    const m = await measureCopies({ ...base, getClusters: fakeClusters(all) });
    assert.equal(m.ok, true);
    assert.equal(m.clusters.qualifying.length, 1);
  });
  it('asks floor 0 and floor 6 of one snapshot, with its limit', async () => {
    const calls = [];
    await measureCopies({ ...base, getClusters: async (a) => { calls.push(a); return []; } });
    assert.deepEqual(calls.map((c) => c.minLines), [0, 6]);
    assert.ok(calls.every((c) => c.refreshId === 'x' && c.limit === COPY_READ_LIMIT));
  });
  it('copies-read-failed: the first read throws', async () => {
    const m = await measureCopies({ ...base, getClusters: async () => { throw new Error('rpc down'); } });
    assert.deepEqual([m.ok, m.reason], [false, 'copies-read-failed']);
  });
  it('copies-read-failed: the second read throws', async () => {
    const m = await measureCopies({ ...base, getClusters: async ({ minLines }) => { if (minLines) throw new Error('rpc down'); return []; } });
    assert.equal(m.reason, 'copies-read-failed');
  });
  it('copies-read-failed: a row of the wrong shape', async () => {
    const m = await measureCopies({ ...base, getClusters: async () => [{ nonsense: true }] });
    assert.equal(m.reason, 'copies-read-failed');
  });
  it('copies-list-truncated: a read returns as many rows as its limit', async () => {
    const full = Array.from({ length: 3 }, (_, i) => cluster(`f${i}`, ['src/a.js', 'src/b.js']));
    const m = await measureCopies({ ...base, limit: 3, getClusters: async ({ minLines }) => (minLines ? [] : full) });
    assert.equal(m.reason, 'copies-list-truncated');
    const m2 = await measureCopies({ ...base, limit: 3, getClusters: async ({ minLines }) => (minLines ? full : []) });
    assert.equal(m2.reason, 'copies-list-truncated');
  });
  it('store-not-migrated: the store lacks the floor function', async () => {
    const m = await measureCopies({ ...base, getClusters: async ({ minLines }) => { if (minLines) { const e = new Error('no floor'); e.code = 'FLOOR_UNSUPPORTED'; throw e; } return []; } });
    assert.equal(m.reason, 'store-not-migrated');
  });
});

describe('loadCopies — the branch of section 2.7', () => {
  it('no list: the group reads are never made, so an old store cannot make a working check unmeasured', async () => {
    const { root, sha } = makeRepo();
    let reads = 0;
    const r = await loadCopies({ root, commitSha: sha, repoId: 'r', refreshId: 'x', getClusters: async () => { reads++; throw new Error('no floor'); } });
    assert.equal(r.kind, 'absent');
    assert.equal(reads, 0);
  });
  it('rename hints read the tree once, however many files moved, and a failed read gives no hint', async () => {
    const old = Array.from({ length: 50 }, (_, i) => `src/old${i}.js`);
    const { root, sha } = makeRepo({ list: listOf(entry('f', ['src/a.js', ...old])) });
    const load = (listPaths) => loadCopies({ root, commitSha: sha, repoId: 'r', refreshId: 'x', listPaths, getClusters: fakeClusters([cluster('f', ['src/a.js', 'src/new.js'])]) });
    let calls = 0;
    const r = await load(() => { calls++; return { ok: true, paths: new Set(['src/a.js', 'src/new.js']) }; });
    assert.equal(calls, 1);
    assert.equal(r.assessment.new[0].possibleRenames.length, 50);
    const failed = await load(() => ({ ok: false, error: 'boom' }));
    assert.deepEqual(failed.assessment.new[0].possibleRenames, []);
    assert.equal(failed.assessment.new.length, 1);
  });
  it('an unreadable list is unmeasured with its own reason, not the score rule', async () => {
    const { root } = makeRepo();
    const r = await loadCopies({ root, commitSha: 'f'.repeat(40), repoId: 'r', refreshId: 'x', getClusters: fakeClusters([]) });
    assert.equal(r.kind, 'unmeasured');
    assert.equal(r.reason, 'copies-list-unreadable');
  });
  it('an invalid list is invalid and reads nothing', async () => {
    const { root, sha } = makeRepo({ list: '{nope' });
    let reads = 0;
    const r = await loadCopies({ root, commitSha: sha, repoId: 'r', refreshId: 'x', getClusters: async () => { reads++; return []; } });
    assert.equal(r.kind, 'invalid');
    assert.equal(reads, 0);
  });
  it('a list and complete reads: an assessment, with the rename hint asked of the commit', async () => {
    const { root, sha } = makeRepo({ list: listOf(entry('f', ['src/A.js', 'src/B.js'])) });
    const all = [cluster('f', ['src/A.js', 'src/C.js'])];
    const r = await loadCopies({ root, commitSha: sha, repoId: 'r', refreshId: 'x', getClusters: fakeClusters(all) });
    assert.equal(r.kind, 'list');
    assert.deepEqual(r.assessment.new[0].newFiles, ['src/C.js']);
    assert.deepEqual(r.assessment.new[0].possibleRenames, ['src/A.js'.replace('A', 'B')]);
  });
});

// ── --update-copies-list ────────────────────────────────────────────────────

describe('updateCopiesList', () => {
  const qual = (name, files) => cluster(name, files);

  async function setup({ committed = null, disk = undefined, staged = undefined, groups = [] } = {}) {
    const { root, sha } = makeRepo({ list: committed });
    const file = path.join(root, COPIES_LIST_PATH);
    if (disk !== undefined) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, disk); }
    if (staged !== undefined) { git(root, 'add', '-f', COPIES_LIST_PATH); }
    const loaded = await loadCopies({ root, commitSha: sha, repoId: 'r', refreshId: 'x', getClusters: fakeClusters(groups), readGroupsWhenAbsent: true });
    return { root, sha, file, loaded };
  }

  it('first run: all three absent, duplicates present — writes every qualifying group', async () => {
    const { root, file, loaded } = await setup({ groups: [qual('f', ['src/a.js', 'src/b.js']), qual('g', ['src/x.js', 'src/y.js', 'src/z.js'])] });
    const r = updateCopiesList({ root, loaded });
    assert.equal(r.ok, true);
    assert.equal(r.created, true);
    const written = fs.readFileSync(file, 'utf8');
    assert.ok(written.includes('"f"') && written.includes('"g"'));
    assert.ok(!written.includes('\r'));
  });

  it('first run with a failed group read: unmeasured, no file', async () => {
    const { root, sha } = makeRepo();
    const loaded = await loadCopies({ root, commitSha: sha, repoId: 'r', refreshId: 'x', readGroupsWhenAbsent: true, getClusters: async () => { throw new Error('down'); } });
    assert.equal(loaded.kind, 'unmeasured');
    assert.equal(updateCopiesList({ root, loaded }).ok, false);
    assert.equal(fs.existsSync(path.join(root, COPIES_LIST_PATH)), false);
  });

  it('the tool cannot grow the list: a new copy refuses and the bytes stay', async () => {
    const text = listOf(entry('f', ['src/a.js', 'src/b.js']));
    const { root, file, loaded } = await setup({ committed: text, groups: [qual('f', ['src/a.js', 'src/b.js', 'src/c.js'])] });
    const r = updateCopiesList({ root, loaded });
    assert.equal(r.ok, false);
    assert.match(r.message, /src\/c\.js/);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  });

  it('a refusal over many files and groups stays short and says how many it left out', async () => {
    const text = listOf(entry('f', ['src/a.js', 'src/b.js']));
    const groups = Array.from({ length: 25 }, (_, g) => qual(`g${String(g).padStart(2, '0')}`, Array.from({ length: 300 }, (_, i) => `src/g${g}/${i}.js`)));
    const { root, loaded } = await setup({ committed: text, groups });
    const { message } = updateCopiesList({ root, loaded });
    assert.match(message, /25 new copy group/);
    assert.match(message, /and 290 more files/);
    assert.match(message, /and 5 more groups/);
    assert.equal((message.match(/src\/g\d+\/\d+\.js/g) || []).length, 200);
  });
  it('shrinks: a gone file leaves the list', async () => {
    const text = listOf(entry('f', ['src/a.js', 'src/b.js', 'src/c.js']));
    const { root, file, loaded } = await setup({ committed: text, groups: [qual('f', ['src/a.js', 'src/b.js'])] });
    assert.equal(updateCopiesList({ root, loaded }).ok, true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).copies[0].files.length, 2);
  });

  it('a Windows checkout is not mistaken for an edit: CRLF on disk, LF in git, the update proceeds', async () => {
    const text = listOf(entry('f', ['src/a.js', 'src/b.js', 'src/c.js']));
    const { root, file, loaded } = await setup({ committed: text, disk: text.replaceAll('\n', '\r\n'), groups: [qual('f', ['src/a.js', 'src/b.js'])] });
    const r = updateCopiesList({ root, loaded });
    assert.equal(r.ok, true);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('\r'));
  });

  describe('it never overwrites someone\'s list — bytes unchanged, a refusal each', () => {
    const groups = [qual('f', ['src/a.js', 'src/b.js'])];
    it('a list on disk only', async () => {
      const text = listOf(entry('f', ['src/a.js', 'src/b.js']));
      const { root, file, loaded } = await setup({ disk: text, groups });
      const r = updateCopiesList({ root, loaded });
      assert.equal(r.ok, false);
      assert.match(r.message, /not committed/);
      assert.equal(fs.readFileSync(file, 'utf8'), text);
    });
    it('a list staged only (disk has it too, the commit does not)', async () => {
      const text = listOf(entry('f', ['src/a.js', 'src/b.js']));
      const { root, file, loaded } = await setup({ disk: text, staged: true, groups });
      const r = updateCopiesList({ root, loaded });
      assert.equal(r.ok, false);
      assert.equal(fs.readFileSync(file, 'utf8'), text);
    });
    it('a list edited on disk', async () => {
      const committed = listOf(entry('f', ['src/a.js', 'src/b.js']));
      const edited = listOf(entry('f', ['src/a.js', 'src/b.js']), entry('h', ['src/p.js', 'src/q.js']));
      const { root, file, loaded } = await setup({ committed, disk: edited, groups });
      const r = updateCopiesList({ root, loaded });
      assert.equal(r.ok, false);
      assert.equal(fs.readFileSync(file, 'utf8'), edited);
    });
    it('a snapshot older than the list (the list is committed on disk and in the index, the snapshot\'s commit has none)', async () => {
      const text = listOf(entry('f', ['src/a.js', 'src/b.js']));
      const { root, sha } = makeRepo();
      fs.mkdirSync(path.join(root, '.audit-loop'));
      fs.writeFileSync(path.join(root, COPIES_LIST_PATH), text);
      git(root, 'add', '-f', COPIES_LIST_PATH);
      git(root, 'commit', '-q', '-m', 'list');
      const loaded = await loadCopies({ root, commitSha: sha, repoId: 'r', refreshId: 'x', getClusters: fakeClusters(groups), readGroupsWhenAbsent: true });
      const r = updateCopiesList({ root, loaded });
      assert.equal(r.ok, false);
      assert.match(r.message, /older|refresh/);
      assert.equal(fs.readFileSync(path.join(root, COPIES_LIST_PATH), 'utf8'), text);
    });
    for (const committed of [null, listOf(entry('f', ['src/a.js', 'src/b.js', 'src/c.js']))]) {
      it(`an edit made while the command runs (${committed ? 'a list exists' : 'first run'})`, async () => {
        const { root, file, loaded } = await setup({ committed, groups });
        const mine = listOf(entry('mine', ['src/p.js', 'src/q.js']));
        const readIndex = (...a) => {
          const r = gitIndexFile(...a);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, mine);
          return r;
        };
        const r = updateCopiesList({ root, loaded, readIndex });
        assert.equal(r.ok, false);
        assert.match(r.message, /changed while/);
        assert.equal(fs.readFileSync(file, 'utf8'), mine);
      });
    }
    it('a git failure reading the index refuses', async () => {
      const { root, loaded } = await setup({ groups });
      const r = updateCopiesList({ root, loaded, readIndex: () => ({ ok: false, error: 'index locked' }) });
      assert.equal(r.ok, false);
      assert.equal(fs.existsSync(path.join(root, COPIES_LIST_PATH)), false);
    });
  });
});

// ── the CLI ─────────────────────────────────────────────────────────────────

describe('arch:drift entry point with a recorded list', () => {
  const ACTIVE = 'active-id';
  const CURRENT = { state: 'current', detail: 'at the tip of origin/main' };
  const latest = { ok: true, run: { id: ACTIVE, status: 'published' } };

  async function drive(argv, { root, sha, score = { score: 108, layering_violations: 0, duplication_pairs: 108, generated_at: 'now', refresh_id: ACTIVE }, all = [], big = all, getTopDuplicateClusters, copiesIo } = {}) {
    const out = [];
    const err = [];
    const calls = { score: 0, clusters: [] };
    await _internals.main({
      argv: ['node', 'drift.mjs', ...argv],
      root,
      driftRunsDir: tmpDir(),
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      initLearningStore: async () => {},
      isCloudEnabled: async () => true,
      getRepoIdByUuid: async () => ({ id: 'repo' }),
      getActiveSnapshot: async () => ({ refreshId: ACTIVE, commitSha: sha }),
      getLatestRefreshRun: async () => latest,
      assessFreshness: () => CURRENT,
      computeDriftScore: async () => { calls.score++; return score; },
      getActiveStoreDescriptor: () => ({ label: 'store-x' }),
      countSymbolsForSnapshot: async () => 100,
      listSymbolsForSnapshot: async () => [],
      getTopDuplicateClusters: getTopDuplicateClusters ?? (async (a) => { calls.clusters.push(a.minLines); return a.minLines ? big : all; }),
      ...(copiesIo ? { copiesIo } : {}),
    });
    return { out: out.join(''), err: err.join(''), code: process.exitCode ?? 0, calls };
  }

  const A = 'src/A.js'; const B = 'src/B.js'; const C = 'src/C.js';
  const pairList = listOf(entry('f', [A, B]));

  it('a new production copy: exit 1, naming C; the same input without C: exit 0', async () => {
    const { root, sha } = makeRepo({ list: pairList });
    const red = await drive([], { root, sha, all: [cluster('f', [A, B, C])] });
    assert.equal(red.code, 1);
    assert.match(red.out, /src\/C\.js/);
    process.exitCode = 0;
    const green = await drive([], { root, sha, all: [cluster('f', [A, B])] });
    assert.equal(green.code, 0);
  });

  it('an old backlog alone: GREEN, exit 0, the score is still printed', async () => {
    const { root, sha } = makeRepo({ list: pairList });
    const r = await drive([], { root, sha, all: [cluster('f', [A, B])] });
    assert.equal(r.code, 0);
    assert.match(r.out, /`GREEN`/);
    assert.match(r.out, /Drift score:\*\* 108 \/ threshold/);
    assert.match(r.out, /trend only/);
  });

  it('removing one copy does not pay for another: A, C with B still on disk is red', async () => {
    const { root } = makeRepo({ list: pairList });
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, B), 'changed\n');
    git(root, 'add', B);
    git(root, 'commit', '-q', '-m', 'B still exists');
    const sha = git(root, 'rev-parse', 'HEAD');
    const r = await drive([], { root, sha, all: [cluster('f', [A, C])] });
    assert.equal(r.code, 1);
    assert.doesNotMatch(r.out, /possible rename/);
  });

  it('a rename is red, with the hint', async () => {
    const { root, sha } = makeRepo({ list: pairList });
    const r = await drive([], { root, sha, all: [cluster('f', [A, C])] });
    assert.equal(r.code, 1);
    assert.match(r.out, /possible rename of `src\/B\.js`/);
  });

  it('editing both copies the same way (a different hash) is not new', async () => {
    const { root, sha } = makeRepo({ list: pairList });
    const r = await drive([], { root, sha, all: [cluster('f', [A, B], 'a-new-hash')] });
    assert.equal(r.code, 0);
  });

  it('--json keeps its keys and gains copies', async () => {
    const { root, sha } = makeRepo({ list: pairList });
    const r = await drive(['--json'], { root, sha, all: [cluster('f', [A, B, C])] });
    const body = JSON.parse(r.out);
    for (const k of ['drift', 'threshold', 'status', 'stalePragmas', 'symbolCount', 'store', 'freshness']) assert.ok(k in body, k);
    assert.equal(body.copies.mode, 'list');
    assert.equal(body.copies.new.length, 1);
    assert.equal(body.copies.listed, 1);
    assert.deepEqual(body.copies.new[0].newFiles, [C]);
  });

  for (const [reason, getTop] of [
    ['copies-read-failed', async () => { throw new Error('rpc down'); }],
    ['copies-list-truncated', async ({ minLines }) => (minLines ? [] : Array.from({ length: COPY_READ_LIMIT }, (_, i) => cluster(`n${i}`, [A, B])))],
    ['store-not-migrated', async ({ minLines }) => { if (minLines) { const e = new Error('x'); e.code = 'FLOOR_UNSUPPORTED'; throw e; } return []; }],
  ]) {
    it(`${reason}: exit 3, the reason in stdout, --json and --out`, async () => {
      const { root, sha } = makeRepo({ list: pairList });
      const text = await drive([], { root, sha, getTopDuplicateClusters: getTop });
      assert.equal(text.code, 3);
      assert.match(text.out, new RegExp(reason));
      assert.doesNotMatch(text.out, /GREEN|`RED`/);
      process.exitCode = 0;
      const json = await drive(['--json'], { root, sha, getTopDuplicateClusters: getTop });
      assert.equal(JSON.parse(json.out).reason, reason);
      assert.equal(JSON.parse(json.out).status, 'UNMEASURED');
      process.exitCode = 0;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-out-'));
      made.push(dir);
      const out = path.join(dir, 'r.md');
      const withOut = await drive(['--out', out], { root, sha, getTopDuplicateClusters: getTop });
      assert.equal(withOut.code, 3);
      assert.match(fs.readFileSync(out, 'utf8'), new RegExp(reason));
    });
  }

  it('an unreadable list (git failed) is unmeasured, never the score rule', async () => {
    const { root } = makeRepo({ list: pairList });
    const r = await drive([], { root, sha: 'e'.repeat(40) });
    assert.equal(r.code, 3);
    assert.match(r.out, /copies-list-unreadable/);
    assert.equal(r.calls.score, 0);
  });

  for (const [name, text] of [
    ['bad JSON', '{not json'],
    ['an unknown version', JSON.stringify({ schemaVersion: 2, copies: [] })],
    ['a duplicate entry', JSON.stringify({ schemaVersion: 1, copies: [entry('f', [A, B]), entry('f', [A, B])] })],
  ]) {
    it(`an invalid list (${name}) is exit 2, never treated as empty`, async () => {
      const { root, sha } = makeRepo({ list: text });
      const r = await drive([], { root, sha, all: [cluster('f', [A, B, C])] });
      assert.equal(r.code, 2);
      assert.match(r.err, /invalid/);
      assert.equal(r.out, '');
    });
  }

  for (const [name, score] of [
    ['a null score', { score: null, layering_violations: 0 }],
    ['a NaN score', { score: NaN, layering_violations: 0 }],
    ['a missing layering count', { score: 3 }],
    ['a NaN layering count', { score: 3, layering_violations: NaN }],
  ]) {
    it(`${name}, no new copy: UNKNOWN, exit 3, never green`, async () => {
      const { root, sha } = makeRepo({ list: pairList });
      const r = await drive([], { root, sha, score, all: [cluster('f', [A, B])] });
      assert.equal(r.code, 3);
      assert.match(r.out, /`UNKNOWN`/);
    });
    it(`${name}, with a new copy: still RED`, async () => {
      const { root, sha } = makeRepo({ list: pairList });
      const r = await drive([], { root, sha, score, all: [cluster('f', [A, B, C])] });
      assert.equal(r.code, 1);
    });
  }

  it('layering violations alone still turn it red (D8)', async () => {
    const { root, sha } = makeRepo({ list: pairList });
    const r = await drive([], { root, sha, score: { score: 22, layering_violations: 11 }, all: [cluster('f', [A, B])] });
    assert.equal(r.code, 1);
  });

  it('--update-copies-list: first run writes, a failed read writes nothing, a new copy refuses', async () => {
    const first = makeRepo();
    const ok = await drive(['--update-copies-list'], { root: first.root, sha: first.sha, all: [cluster('f', [A, B])] });
    assert.equal(ok.code, 0);
    assert.ok(fs.existsSync(path.join(first.root, COPIES_LIST_PATH)));
    assert.equal(ok.calls.score, 0);
    process.exitCode = 0;
    const failed = makeRepo();
    const bad = await drive(['--update-copies-list'], { root: failed.root, sha: failed.sha, getTopDuplicateClusters: async () => { throw new Error('down'); } });
    assert.equal(bad.code, 3);
    assert.equal(fs.existsSync(path.join(failed.root, COPIES_LIST_PATH)), false);
    process.exitCode = 0;
    const grown = makeRepo({ list: pairList });
    const refused = await drive(['--update-copies-list'], { root: grown.root, sha: grown.sha, all: [cluster('f', [A, B, C])] });
    assert.equal(refused.code, 2);
    assert.equal(fs.readFileSync(path.join(grown.root, COPIES_LIST_PATH), 'utf8'), pairList);
  });
});

describe('arch:drift entry point without a list: exactly today', () => {
  const ACTIVE = 'active-id';
  async function driveNoList(score, getTop) {
    const { root, sha } = makeRepo();
    const out = [];
    let clusterReads = [];
    await _internals.main({
      argv: ['node', 'drift.mjs', '--json'], root, driftRunsDir: tmpDir(), stdout: (s) => out.push(s), stderr: () => {},
      initLearningStore: async () => {}, isCloudEnabled: async () => true,
      getRepoIdByUuid: async () => ({ id: 'repo' }), getActiveSnapshot: async () => ({ refreshId: ACTIVE, commitSha: sha }),
      getLatestRefreshRun: async () => ({ ok: true, run: { id: ACTIVE, status: 'published' } }),
      assessFreshness: () => ({ state: 'current', detail: 'x' }),
      computeDriftScore: async () => score, getActiveStoreDescriptor: () => ({ label: 's' }),
      countSymbolsForSnapshot: async () => 1, listSymbolsForSnapshot: async () => [],
      getTopDuplicateClusters: async (a) => { clusterReads.push(a); return getTop(a); },
    });
    return { body: JSON.parse(out.join('')), code: process.exitCode ?? 0, clusterReads };
  }

  it('score 108 over 20 is RED and exits 1, as today; copies.mode is score with null arrays', async () => {
    const r = await driveNoList({ score: 108, layering_violations: 0 }, async () => []);
    assert.equal(r.body.status, 'RED');
    assert.equal(r.code, 1);
    assert.deepEqual(r.body.copies, { mode: 'score', new: null, gone: null, belowRule: null, listed: null });
  });
  it('a score of 15 is AMBER, exit 0; NaN is UNKNOWN, exit 0 (score mode keeps its exit 0)', async () => {
    assert.equal((await driveNoList({ score: 15 }, async () => [])).body.status, 'AMBER');
    process.exitCode = 0;
    const u = await driveNoList({ score: NaN }, async () => []);
    assert.equal(u.body.status, 'UNKNOWN');
    assert.equal(u.code, 0);
  });
  it('the only group read is the report\'s own (limit 20), and the floor-less store path is untouched', async () => {
    const r = await driveNoList({ score: 5 }, async () => []);
    assert.deepEqual(r.clusterReads.map((c) => c.limit), [20]);
  });
  it('a store without the floor function does not make a repo with no list unmeasured', async () => {
    const r = await driveNoList({ score: 5 }, async () => { const e = new Error('x'); e.code = 'FLOOR_UNSUPPORTED'; throw e; });
    assert.equal(r.body.status, 'GREEN');
    assert.equal(r.code, 0);
  });
});
