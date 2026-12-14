/**
 * @fileoverview The writers of `ledger.mjs`: single-entry upsert, batch merge and meta, quarantine of unrecognised
 * residents, fix-lifecycle application, Stage-2 outcome planning, finding metadata, topic ids and the impact set.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  writeLedgerEntry, writeStage1MechanicalLedgerEntry, batchWriteLedger, classifyLedgerEntry, applyLifecycleUpdates,
  finalizeLedgerOutcomes, populateFindingMetadata, generateTopicId, computeImpactSet, matchesLedgerEntry, suppressReRaises,
} from '../scripts/lib/ledger.mjs';

let dir; let file;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-writers-')); file = path.join(dir, 'ledger.json'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

const read = (p = file) => JSON.parse(fs.readFileSync(p, 'utf8'));
const put = (body) => fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
const full = (topicId, over = {}) => ({
  topicId, semanticHash: 'h', severity: 'HIGH', category: 'c', section: 's', detailSnapshot: 'd', affectedFiles: ['a.js'],
  affectedPrinciples: [], pass: 'backend', adjudicationOutcome: 'accepted', remediationState: 'pending',
  originalSeverity: 'HIGH', ruling: 'sustain', rulingRationale: 'r', resolvedRound: 1, ...over,
});
const batch = (topicId, over = {}) => ({ topicId, severity: 'HIGH', findingId: 'H1', category: 'c', section: 's', detail: 'first', round: 1, adjudicationOutcome: 'pending', remediationState: 'pending', ...over });

describe('writeLedgerEntry / writeStage1MechanicalLedgerEntry', () => {
  it('creates the ledger, appends, and replaces by topic id without touching its neighbours', () => {
    writeLedgerEntry(file, full('a'));
    writeLedgerEntry(file, full('b'));
    writeLedgerEntry(file, full('a', { rulingRationale: 'again' }));
    const l = read();
    assert.equal(l.version, 1);
    assert.deepEqual(l.entries.map((x) => [x.topicId, x.rulingRationale, x.source]), [['a', 'again', 'session'], ['b', 'r', 'session']]);
  });
  it('writes nothing for an invalid entry', () => {
    writeLedgerEntry(file, { topicId: 'a' });
    writeStage1MechanicalLedgerEntry(file, full('a', { source: 'stage1-mechanical', adjudicationOutcome: 'dismissed' }));
    assert.equal(fs.existsSync(file), false, 'the stage-1 shape needs a disproof');
  });
  it('writes a stage-1 mechanical dismissal under its own source', () => {
    writeStage1MechanicalLedgerEntry(file, { ...full('m', { adjudicationOutcome: 'dismissed' }), source: 'stage1-mechanical', disproof: 'no such function' });
    assert.equal(read().entries[0].source, 'stage1-mechanical');
    assert.equal(classifyLedgerEntry(read().entries[0]).source, 'stage1-mechanical');
  });
  it('refuses a damaged ledger, names it and leaves it byte for byte', () => {
    put('{"nope":true}');
    assert.throws(() => writeLedgerEntry(file, full('a')), (err) => err.message.includes('[ledger] refusing to write') && err.message.includes(path.resolve(file)) && /missing entries array/.test(err.message));
    assert.equal(fs.readFileSync(file, 'utf8'), '{"nope":true}');
    assert.equal(fs.existsSync(`${file}.lock`), false, 'the lock is released on failure');
  });
});

describe('classifyLedgerEntry', () => {
  it('separates the four shapes', () => {
    assert.deepEqual(classifyLedgerEntry(full('a')), { kind: 'adjudicated', source: 'session' });
    assert.deepEqual(classifyLedgerEntry(batch('a')), { kind: 'incomplete' });
    const bad = classifyLedgerEntry({ severity: 'HIGH' });
    assert.equal(bad.kind, 'unrecognised');
    assert.match(bad.reason, /^topicId: /);
  });
});

describe('batchWriteLedger', () => {
  it('counts inserted, updated and rejected, and merges a re-raise without losing the ruling', () => {
    const first = batchWriteLedger(file, [batch('a', { detailSnapshot: 'snap-1', pass: 'backend' }), { topicId: 'bad' }]);
    assert.deepEqual([first.inserted, first.updated, first.total, first.rejected.length, first.prunedResident.length], [1, 0, 1, 1, 0]);
    assert.equal(first.rejected[0].entry.topicId, 'bad');
    assert.ok(first.rejected[0].reason.length > 0 && first.rejected[0].reason.length <= 200);
    assert.deepEqual([read().entries[0].firstSeenRound, read().entries[0].lastSeenRound, read().entries[0].pass], [1, 1, 'backend']);

    const l = read();
    Object.assign(l.entries[0], { adjudicationOutcome: 'accepted', remediationState: 'fixed', ruling: 'sustain', rulingRationale: 'kept' });
    put(l);
    const second = batchWriteLedger(file, [batch('a', { round: 3, findingId: 'H9', detail: 'second', severity: 'LOW' })]);
    assert.deepEqual([second.inserted, second.updated, second.total], [0, 1, 1]);
    const x = read().entries[0];
    assert.deepEqual(
      [x.lastSeenRound, x.firstSeenRound, x.latestFindingId, x.detail, x.detailSnapshot, x.severity, x.adjudicationOutcome, x.remediationState, x.ruling, x.rulingRationale],
      [3, 1, 'H9', 'second', 'snap-1', 'LOW', 'accepted', 'fixed', 'sustain', 'kept'],
    );
    batchWriteLedger(file, [batch('a', { detailSnapshot: 'snap-2' })]);
    assert.equal(read().entries[0].detailSnapshot, 'snap-2');
  });
  it('dates a re-raised entry that had no first-seen round from its own round', () => {
    put({ version: 1, entries: [batch('a', { round: 2 })] });
    batchWriteLedger(file, [batch('a', { round: 5 })]);
    assert.equal(read().entries[0].firstSeenRound, 2);
  });
  it('quarantines an unrecognised resident once, appending to earlier rescues', () => {
    put({ version: 1, entries: [{ junk: 1 }, batch('a')] });
    const r = batchWriteLedger(file, []);
    assert.equal(r.prunedResident.length, 1);
    assert.equal(r.total, 1);
    const q = () => read(`${file}.quarantine.json`);
    assert.deepEqual(q().quarantined.map((x) => x.entry), [{ junk: 1 }]);
    assert.ok(q().quarantined[0].reason && !Number.isNaN(Date.parse(q().quarantined[0].ts)));
    put({ version: 1, entries: [{ junk: 2 }] });
    batchWriteLedger(file, []);
    assert.deepEqual(q().quarantined.map((x) => x.entry), [{ junk: 1 }, { junk: 2 }]);
  });
  it('prunes nothing when the quarantine cannot be written', () => {
    fs.mkdirSync(`${file}.quarantine.json`);
    put({ version: 1, entries: [{ topicId: 'junk' }] });
    const r = batchWriteLedger(file, [batch('a')]);
    assert.deepEqual(r.prunedResident, []);
    assert.deepEqual(read().entries.map((x) => x.topicId), ['junk', 'a']);
  });
  it('refuses to write a ledger holding an entry with no topic id it could not quarantine', () => {
    fs.mkdirSync(`${file}.quarantine.json`);
    put({ version: 1, entries: [{ junk: 1 }] });
    const before = fs.readFileSync(file, 'utf8');
    assert.throws(() => batchWriteLedger(file, []), /Ledger integrity check failed: entry without topicId/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  });
  it('keeps a corrupt quarantine file aside instead of appending into it', () => {
    fs.writeFileSync(`${file}.quarantine.json`, 'not json');
    put({ version: 1, entries: [{ junk: 1 }] });
    batchWriteLedger(file, []);
    assert.equal(fs.readFileSync(`${file}.quarantine.json.bak`, 'utf8'), 'not json');
    assert.equal(read(`${file}.quarantine.json`).quarantined.length, 1);
  });
  it('merges meta into the same file, preferring the updater and passing it the current block', () => {
    put({ version: 1, meta: { runs: 1, keep: true }, entries: [] });
    batchWriteLedger(file, [], { meta: { runs: 100 }, metaUpdater: (m) => ({ runs: m.runs + 1 }), targetMetaPath: file });
    assert.deepEqual(read().meta, { runs: 2, keep: true });
    batchWriteLedger(file, [], { meta: { added: 1 }, targetMetaPath: file });
    assert.deepEqual(read().meta, { runs: 2, keep: true, added: 1 });
    batchWriteLedger(file, [], { meta: { ignored: 1 } });
    assert.equal(read().meta.ignored, undefined, 'no target path, no meta write');
  });
  it('writes meta to a different file, creating it, and survives a corrupt one', () => {
    const meta = path.join(dir, 'session.json');
    batchWriteLedger(file, [batch('a')], { metaUpdater: (m) => ({ n: (m.n ?? 0) + 1 }), targetMetaPath: meta });
    assert.deepEqual(read(meta), { version: 1, meta: { n: 1 }, entries: [] });
    batchWriteLedger(file, [], { meta: { m: 2 }, targetMetaPath: meta });
    assert.deepEqual(read(meta).meta, { n: 1, m: 2 });
    fs.writeFileSync(meta, 'garbage');
    batchWriteLedger(file, [], { meta: { m: 3 }, targetMetaPath: meta });
    assert.deepEqual(read(meta).meta, { m: 3 }, 'the new patch is written');
    assert.equal(read().meta && read().meta.m, undefined, 'the entries ledger is not given the other file’s meta');
    assert.equal(fs.existsSync(`${meta}.lock`), false);
  });
  it('a corrupt ledger throws and releases the lock', () => {
    put('{"entries": 3}');
    assert.throws(() => batchWriteLedger(file, []), /missing entries array/);
    assert.equal(fs.existsSync(`${file}.lock`), false);
  });
});

describe('applyLifecycleUpdates', () => {
  const seed = (entries) => put({ version: 1, entries });
  it('does nothing for no updates or no ledger', () => {
    assert.deepEqual(applyLifecycleUpdates(file, []), { committed: [] });
    assert.deepEqual(applyLifecycleUpdates(file, null), { committed: [] });
    assert.deepEqual(applyLifecycleUpdates(file, [{ topicId: 'a', action: 'mark-fixed' }]), { committed: [] });
    assert.equal(fs.existsSync(file), false);
  });
  it('marks fixed only a real, open session finding', () => {
    seed([
      full('open'), full('adj', { adjudicationOutcome: 'severity_adjusted', remediationState: 'regressed' }),
      full('dis', { adjudicationOutcome: 'dismissed' }), full('done', { remediationState: 'fixed' }), full('debt', { source: 'debt' }),
    ]);
    const updates = ['open', 'adj', 'dis', 'done', 'debt', 'missing'].map((topicId) => ({ topicId, action: 'mark-fixed', resolvedRound: 4 }));
    assert.deepEqual(applyLifecycleUpdates(file, updates).committed.map((u) => u.topicId), ['open', 'adj']);
    assert.deepEqual(read().entries.map((x) => [x.remediationState, x.resolvedRound]),
      [['fixed', 4], ['fixed', 4], ['pending', 1], ['fixed', 1], ['pending', 1]]);
    assert.equal(fs.existsSync(`${file}.lock`), false);
  });
  it('marks regressed only what was fixed or verified, leaving the ruling alone', () => {
    seed([full('f', { remediationState: 'fixed', adjudicationOutcome: 'severity_adjusted' }), full('v', { remediationState: 'verified' }), full('p')]);
    const updates = ['f', 'v', 'p'].map((topicId) => ({ topicId, action: 'mark-regressed', resolvedRound: 7 }));
    assert.deepEqual(applyLifecycleUpdates(file, updates).committed.map((u) => u.topicId), ['f', 'v']);
    assert.deepEqual(read().entries.map((x) => [x.remediationState, x.adjudicationOutcome, x.resolvedRound]),
      [['regressed', 'severity_adjusted', 7], ['regressed', 'accepted', 7], ['pending', 'accepted', 1]]);
  });
  it('rewrites nothing when nothing commits or the action is unknown', () => {
    seed([full('a')]);
    const before = fs.readFileSync(file, 'utf8');
    assert.deepEqual(applyLifecycleUpdates(file, [{ topicId: 'a', action: 'mark-other' }]).committed, []);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  });
  it('reports nothing committed for a damaged ledger and releases the lock', () => {
    put('not json');
    assert.deepEqual(applyLifecycleUpdates(file, [{ topicId: 'a', action: 'mark-fixed' }]), { committed: [] });
    assert.equal(fs.existsSync(`${file}.lock`), false);
  });
});

describe('finalizeLedgerOutcomes', () => {
  it('plans one update per reversed and confirmed envelope and passes new candidates through', () => {
    const env = (t, f) => ({ canonicalFinding: { _stage1LedgerTopicId: t }, fingerprint: f });
    const out = finalizeLedgerOutcomes({ reversed: [env('r', 'f1'), {}], confirmedDismissal: [env('c', 'f2'), {}], missedCandidates: [{ file: 'x' }] });
    assert.deepEqual(out.ledgerUpdates, [
      { action: 'mark-regressed', topicId: 'r', fingerprint: 'f1' },
      { action: 'mark-regressed', topicId: null, fingerprint: null },
      { action: 'confirm-dismissal', topicId: 'c', fingerprint: 'f2' },
      { action: 'confirm-dismissal', topicId: null, fingerprint: null },
    ]);
    assert.deepEqual(out.newCandidates, [{ file: 'x' }]);
    assert.deepEqual(finalizeLedgerOutcomes({}), { ledgerUpdates: [], newCandidates: [] });
  });
});

describe('populateFindingMetadata and generateTopicId', () => {
  it('takes the files from the section, keeps the display case and fills the defaults', () => {
    const f = populateFindingMetadata({ section: 'Scripts/Lib/A.mjs:12 and scripts/lib/b.mjs', category: 'c', detail: 'd' }, 'backend');
    assert.equal(f._primaryFile, 'Scripts/Lib/A.mjs');
    assert.deepEqual(f.affectedFiles, ['scripts/lib/a.mjs', 'scripts/lib/b.mjs']);
    assert.equal(f._pass, 'backend');
    assert.equal(f.principle, 'unknown');
    assert.match(f._hash, /^[0-9a-f]+$/);
  });
  it('falls back to the section prose, and keeps what the finding already carries', () => {
    const f = populateFindingMetadata({ section: 'The Locking Plan (part 2): x', _pass: 'frontend', principle: 'p', _hash: 'mine' });
    assert.equal(f._primaryFile, 'the locking plan');
    assert.deepEqual(f.affectedFiles, ['the locking plan']);
    assert.deepEqual([f._pass, f.principle, f._hash], ['frontend', 'p', 'mine']);
    assert.equal(populateFindingMetadata({})._pass, 'unknown');
  });
  it('a topic id ignores pass tags, case and the principle suffix, and follows file, pass and content', () => {
    const base = { _primaryFile: 'a.js', principle: 'DRY/one', category: '[Backend] Shared State', _pass: 'backend', _hash: 'h' };
    const id = generateTopicId(base);
    assert.match(id, /^[0-9a-f]{12}$/);
    assert.equal(generateTopicId({ ...base, principle: 'dry — two', category: 'shared   state' }), id);
    for (const over of [{ _primaryFile: 'b.js' }, { principle: 'SRP' }, { category: 'other' }, { _pass: 'frontend' }, { _hash: 'i' }]) {
      assert.notEqual(generateTopicId({ ...base, ...over }), id, JSON.stringify(over));
    }
    assert.equal(generateTopicId({ section: 'a.js:9', principle: 'DRY', category: 'shared state', _pass: 'backend', _hash: 'h' }), id);
  });
});

describe('matchesLedgerEntry', () => {
  const d = { pass: 'backend', affectedFiles: ['a.js'], category: 'c', section: 'a.js', detailSnapshot: 'alpha beta gamma delta' };
  const f = { _primaryFile: 'a.js', _pass: 'backend', category: 'c', section: 'a.js', detail: 'alpha beta gamma delta' };
  it('needs file overlap, then the threshold on the same pass and more than 0.8 across passes', () => {
    assert.equal(matchesLedgerEntry(f, d, { threshold: 0.99 }), true);
    assert.equal(matchesLedgerEntry(f, d, { threshold: 1 }), false, 'the threshold is exclusive');
    assert.equal(matchesLedgerEntry({ ...f, _primaryFile: 'z.js' }, d, { threshold: 0 }), false);
    assert.equal(matchesLedgerEntry(f, { ...d, affectedFiles: undefined }, { threshold: 0 }), false);
    assert.equal(matchesLedgerEntry({ ...f, _pass: 'frontend' }, d, { threshold: 1 }), true, 'cross-pass ignores the same-pass threshold');
    assert.equal(matchesLedgerEntry({ ...f, _pass: 'frontend', detail: 'alpha omega sigma' }, d, { threshold: 0 }), false);
  });
});

describe('suppressReRaises — a ruling whose cited code is gone', () => {
  const raise = () => ({ category: 'c', section: 'a.js', detail: 'alpha beta gamma delta', _primaryFile: 'a.js', _pass: 'backend' });
  const run = (remediationState) => suppressReRaises([raise()], { entries: [full('a', { section: 'a.js', detailSnapshot: 'alpha beta gamma delta', remediationState, adjudicationOutcome: 'dismissed' })] },
    { recheck: () => ({ survives: 'no', evidence: 'gone' }) });
  it('keeps an open one and marks it stale, but never a fixed or verified one', () => {
    const open = run('pending');
    assert.equal(open.kept[0]._rulingStale, true);
    assert.deepEqual(open.kept[0]._priorRuling, { topicId: 'a', survives: 'no', evidence: 'gone' });
    for (const state of ['fixed', 'verified']) {
      const out = run(state);
      assert.deepEqual([out.kept.length, out.suppressed.length], [0, 1], state);
    }
  });
});

describe('computeImpactSet', () => {
  it('adds only files that import a changed one', () => {
    const at = (n, body) => { const p = path.join(dir, n); fs.writeFileSync(p, body); return p; };
    const importer = at('importer.mjs', "import x from './changed.mjs';\n");
    const other = at('other.mjs', "import y from './unrelated.mjs';\n");
    const changed = at('changed.mjs', '');
    const out = computeImpactSet([changed], [importer, other, path.join(dir, 'absent.mjs'), changed]);
    assert.equal(out.length, 2);
    assert.ok(out.some((p) => p.endsWith('importer.mjs')));
    assert.ok(out.some((p) => p.endsWith('changed.mjs')));
  });
});
