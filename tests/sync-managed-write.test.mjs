/**
 * @fileoverview Tier 3 (consumer sync contract): the journal is a precondition of the payload writes, the managed
 * blocks are recomputed from a FRESH read, and a future-version receipt refuses the target before any write.
 * Unit cases drive `scripts/lib/sync-managed-write.mjs`; the e2e cases drive the real CLI against a git fixture.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beginJournal, applyManagedBlock } from '../scripts/lib/sync-managed-write.mjs';
import { seedInstalledDeps, runSyncCli, git } from './helpers/consumer-fixture.mjs';

const strip = (t) => String(t).replace(/\u001B\[[0-9;]*m/g, '');
const IS_WIN = process.platform === 'win32';
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;

describe('beginJournal', () => {
  it('reports ok when the write lands, with the destinations', () => {
    let text = '';
    const r = beginJournal({ write: (t) => { text = t; }, destinations: ['a', 'b'], now: () => new Date('2026-01-01T00:00:00Z') });
    assert.deepEqual(r, { ok: true });
    assert.deepEqual(JSON.parse(text), { startedAt: '2026-01-01T00:00:00.000Z', destinations: ['a', 'b'] });
  });
  it('reports a failed write instead of swallowing it', () => {
    const r = beginJournal({ write: () => { throw new Error('EPERM: nope'); }, destinations: ['a'] });
    assert.equal(r.ok, false);
    assert.match(r.error, /EPERM/);
  });
});

describe('applyManagedBlock', () => {
  const LINES = ['managed-1', 'managed-2'];
  it('builds from the FRESH content, keeping a line added after preflight', () => {
    let written = null;
    const r = applyManagedBlock({
      read: () => ({ state: 'present', content: 'consumer-added-after-preflight\n' }),
      write: (t) => { written = t; }, lines: LINES,
    });
    assert.equal(r.ok, true);
    assert.match(written, /consumer-added-after-preflight/, 'a concurrent edit was overwritten by a stale snapshot');
    assert.match(written, /managed-1/);
  });
  it('creates the file when it is absent', () => {
    let written = null;
    const r = applyManagedBlock({ read: () => ({ state: 'absent' }), write: (t) => { written = t; }, lines: LINES });
    assert.deepEqual([r.ok, r.action], [true, 'create']);
    assert.match(written, /managed-2/);
  });
  it('is a no-op (no write) when the block is already current', () => {
    let content = null;
    applyManagedBlock({ read: () => ({ state: 'absent' }), write: (t) => { content = t; }, lines: LINES });
    let writes = 0;
    const r = applyManagedBlock({ read: () => ({ state: 'present', content }), write: () => { writes++; }, lines: LINES });
    assert.deepEqual([r.ok, r.action, writes], [true, 'noop', 0]);
  });
  it('refuses an existing file that became unreadable — never rebuilt from nothing', () => {
    let writes = 0;
    const r = applyManagedBlock({ read: () => ({ state: 'unreadable', message: 'EACCES' }), write: () => { writes++; }, lines: LINES });
    assert.equal(r.ok, false);
    assert.equal(writes, 0);
  });
  it('surfaces a write failure', () => {
    const r = applyManagedBlock({ read: () => ({ state: 'absent' }), write: () => { throw new Error('EPERM'); }, lines: LINES });
    assert.equal(r.ok, false);
    assert.match(r.error, /EPERM/);
  });
});

describe('sync CLI — journal precondition and receipt version', () => {
  let tmp;
  before(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ces-mwrite-'))); });
  after(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

  function makeConsumer(name) {
    const root = path.join(tmp, name);
    fs.mkdirSync(root, { recursive: true });
    git(['init', '--initial-branch=main'], root);
    git(['config', 'user.email', 'test@example.invalid'], root);
    git(['config', 'user.name', 'Managed Write Test'], root);
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'mwrite-fixture', type: 'module' }, null, 2));
    seedInstalledDeps(root);
    fs.writeFileSync(path.join(root, '.gitignore'), '');
    git(['add', '-A'], root);
    git(['commit', '-q', '-m', 'init', '--no-gpg-sign'], root);
    return root;
  }
  const sync = async (root) => { const r = await runSyncCli(['--target-path', root, '--no-prompt']); return { ...r, text: strip(r.out) }; };

  it('a journal that cannot be written aborts the target before ANY payload write', async (t) => {
    const root = makeConsumer('journal');
    const journal = path.join(root, 'scripts', '.sync-in-progress.json');
    // The tooling dir must exist first: on POSIX a read-only `scripts/` would otherwise stop the run at the lock, not the journal.
    fs.mkdirSync(path.join(root, 'scripts', '.claude-skills'), { recursive: true });
    fs.writeFileSync(journal, JSON.stringify({ startedAt: 'x', destinations: [] }));
    let undo;
    if (IS_WIN) { fs.chmodSync(journal, 0o444); undo = () => fs.chmodSync(journal, 0o644); }
    else if (!IS_ROOT) { fs.chmodSync(path.dirname(journal), 0o555); undo = () => fs.chmodSync(path.dirname(journal), 0o755); }
    else { t.skip('no write-failure injection when running as root'); return; }
    let r;
    try { r = await sync(root); } finally { undo(); }
    assert.match(r.text, /journal write failed/, 'positive control: the injected journal failure did not happen');
    assert.notEqual(r.code, 0, 'a target that could not journal was reported as success');
    assert.equal(fs.existsSync(path.join(root, '.claude', 'skills')), false, 'payload files were written without a journal');
    assert.equal(fs.existsSync(path.join(root, 'scripts', '.claude-skills', 'lib')), false);
  });

  it('a FUTURE-version receipt refuses the target before any write and is left untouched', async () => {
    const root = makeConsumer('future-receipt');
    const body = JSON.stringify({ version: 99, recentSyncs: [{ syncedAt: '2099-01-01T00:00:00.000Z' }] }, null, 2) + '\n';
    fs.writeFileSync(path.join(root, '.sync-receipt.json'), body);
    const r = await sync(root);
    assert.notEqual(r.code, 0, 'a history this bundle cannot read was proceeded past');
    assert.match(r.text, /\.sync-receipt\.json[^\n]*version 99/);
    assert.equal(fs.readFileSync(path.join(root, '.sync-receipt.json'), 'utf-8'), body, 'the newer receipt was rewritten');
    assert.equal(fs.existsSync(path.join(root, 'scripts', '.claude-skills', 'lib')), false, 'payload was written despite the refusal');
  });
});
