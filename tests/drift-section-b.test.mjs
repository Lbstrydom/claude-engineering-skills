import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../scripts/lib/canonical-hash.mjs';
import { fmtPct } from '../scripts/lib/cli-io.mjs';
import { compareCodeUnits } from '../scripts/lib/text-normalize.mjs';
import { atomicWriteJsonSync, appendDurably, readTextOrNull, fsyncDirSync, isSameFile, mkdirDurableSync } from '../scripts/lib/file-io.mjs';
import { collectMemory, isOutside, readRegularFile, linkBelow } from '../scripts/lib/fleet/handover-fs.mjs';
import { endTurnWorkGone } from '../scripts/lib/fleet/lease-turns.mjs';
import { workGoneLine } from '../scripts/lib/fleet/lease-workgone.mjs';
import { toAuditLedgerEntries } from '../scripts/lib/audit/step-back-continuation.mjs';
import { writeScoreOnce } from '../scripts/lib/audit/step-back-pilot-dispatch.mjs';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'drift-b-')));
/** A directory link: a junction on win32 (no privilege needed), a symlink elsewhere. */
const linkDir = (target, at) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');

test('the consolidated one-liners keep their contracts', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex(Buffer.from('abc')), sha256Hex('abc'));
  assert.deepEqual([fmtPct(null), fmtPct(undefined), fmtPct(0), fmtPct(0.1234)], ['n/a', 'n/a', '0.0%', '12.3%']);
  assert.deepEqual(['b', 'B', 'a'].sort(compareCodeUnits), ['B', 'a', 'b']);
});

test('file helpers: JSON bytes, durable append, unreadable is null', () => {
  const d = tmp();
  atomicWriteJsonSync(path.join(d, 'x/y.json'), { a: 1 });
  assert.equal(fs.readFileSync(path.join(d, 'x/y.json'), 'utf8'), '{\n  "a": 1\n}\n');
  appendDurably(path.join(d, 'j'), 'one\n');
  appendDurably(path.join(d, 'j'), 'two\n');
  assert.equal(readTextOrNull(path.join(d, 'j')), 'one\ntwo\n');
  assert.equal(readTextOrNull(path.join(d, 'absent')), null);
});

test('directory fsync: skipped on win32, tolerates only "unsupported", propagates the rest', () => {
  const fsWith = (code) => ({ openSync: () => 1, closeSync: () => {}, fsyncSync: () => { throw Object.assign(new Error(code), { code }); } });
  fsyncDirSync('d', { platform: 'win32', fsImpl: fsWith('EIO') });
  fsyncDirSync('d', { platform: 'linux', fsImpl: fsWith('EINVAL') });
  for (const code of ['EPERM', 'EACCES', 'EIO']) assert.throws(() => fsyncDirSync('d', { platform: 'linux', fsImpl: fsWith(code) }), { code });
});

test('isSameFile sees through a linked parent, a hard link, and two not-yet-created outputs', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'real'));
  linkDir(path.join(d, 'real'), path.join(d, 'alias'));
  assert.equal(isSameFile(path.join(d, 'real/new.json'), path.join(d, 'alias/new.json')), true);
  fs.writeFileSync(path.join(d, 'a'), 'x');
  fs.linkSync(path.join(d, 'a'), path.join(d, 'hard'));
  assert.equal(isSameFile(path.join(d, 'a'), path.join(d, 'hard')), true);
  assert.equal(isSameFile(path.join(d, 'a'), path.join(d, 'other')), false);
});

test('isSameFile follows a dangling link to the file a write would create', () => {
  const d = tmp();
  linkDir(path.join(d, 'later'), path.join(d, 'dangling'));
  assert.equal(isSameFile(path.join(d, 'dangling/out.json'), path.join(d, 'later/out.json')), true);
});

test('handover reads never follow a link, and a `..name` child is inside its root', () => {
  const d = tmp();
  assert.equal(isOutside(path.join('..notes', 'MEMORY.md')), false);
  assert.equal(isOutside(path.join('..', 'x')), true);
  assert.equal(linkBelow(d, path.join(d, '..notes', 'MEMORY.md')), null);
  fs.writeFileSync(path.join(d, 'f'), 'body');
  assert.equal(readRegularFile(path.join(d, 'f')).toString(), 'body');
  linkDir(d, path.join(d, 'l'));
  assert.throws(() => readRegularFile(path.join(d, 'l')), { code: 'link' });
  const swapped = { ...fs, constants: fs.constants, fstatSync: (fd, o) => Object.assign(fs.fstatSync(fd, o), { ino: -1n }) };
  assert.throws(() => readRegularFile(path.join(d, 'f'), { fsImpl: swapped }), { code: 'changed-during-read' });
});

test('a linked projects directory is reported as unmeasured, never traversed', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'elsewhere/slug/memory'), { recursive: true });
  fs.writeFileSync(path.join(d, 'elsewhere/slug/memory/MEMORY.md'), 'x');
  fs.mkdirSync(path.join(d, 'cfg'));
  linkDir(path.join(d, 'elsewhere'), path.join(d, 'cfg/projects'));
  assert.deepEqual(collectMemory(path.join(d, 'cfg')), { memory: [], anomalies: [], errors: [{ dirName: 'projects', reason: 'link' }] });
});

test('a turn left standing is reported as deferred, not as nothing to do', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  const lease = { turn: { repoKey: 'r' }, waiters: [{ repoKey: 'r' }] };
  assert.equal(endTurnWorkGone(lease, 'r', now).deferred, 'waiter');
  assert.equal(endTurnWorkGone({ waiters: [{ repoKey: 'r' }] }, 'r', now).deferred, undefined);
  assert.match(workGoneLine({ lease: 'deferred', reason: 'waiter' }, { id: 'b' }), /deferred \(this repo has a job waiting\).*release/);
});

test('a store topic shared by two different live findings is not resolved last-wins', () => {
  const finding = (id, section) => ({ id, topicId: 'aaaaaaaa', category: 'c', section, affectedFiles: [section] });
  const entry = { topicId: 'aaaaaaaa', findingId: 'gone', severity: 'HIGH', affectedFiles: ['x'], firstSeenRound: 1 };
  const [out] = toAuditLedgerEntries({ rounds: [{ findings: [finding('1', 'x'), finding('2', 'y')] }], ledgerEntries: [entry] });
  assert.equal(out.topicId, 'aaaaaaaa');
});

test('a pilot score is created once; an identical re-run passes, a different one refuses', () => {
  const f = path.join(tmp(), 'pilot1-score.json');
  assert.equal(writeScoreOnce(f, { a: 1 }), true);
  assert.equal(writeScoreOnce(f, { a: 1 }), false);
  assert.throws(() => writeScoreOnce(f, { a: 2 }), /not overwritten/);
  assert.match(fs.readFileSync(f, 'utf8'), /"a": 1/);
});

test('isSameFile reads `..` as the atomic writer does, so a check and a write name one file', { skip: process.platform === 'win32' }, () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'data', 'dir'), { recursive: true });
  fs.symlinkSync(path.join(root, 'data', 'dir'), path.join(root, 'link'));
  assert.equal(isSameFile(`${root}/link/../results.jsonl`, path.join(root, 'results.jsonl')), true);
});

test('a durable mkdir syncs the parent of every directory it created', () => {
  const root = tmp();
  const synced = [];
  const fsImpl = { mkdirSync: fs.mkdirSync, openSync: (d) => { synced.push(d); return 1; }, fsyncSync: () => {}, closeSync: () => {} };
  mkdirDurableSync(path.join(root, 'a', 'b'), { platform: 'linux', fsImpl });
  assert.deepEqual(synced, [path.join(root, 'a'), root].map((d) => path.resolve(d)));
  synced.length = 0;
  mkdirDurableSync(path.join(root, 'a', 'b'), { platform: 'linux', fsImpl });
  assert.deepEqual(synced, []);
});

test('two not-yet-created outputs that differ only by case are one file', () => {
  const root = tmp();
  assert.equal(isSameFile(path.join(root, 'results.jsonl'), path.join(root, 'RESULTS.jsonl')), true);
});
