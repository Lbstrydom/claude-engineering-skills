/**
 * A rename is two paths. Judging only the new name sends a `.env`'s content to a model under an innocent filename.
 * Plan: docs/plans/debt-section-d-audit-engine.md.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractDiff, extractAuditedDiff } from '../scripts/lib/solo-control/diff-extraction.mjs';

// Not a credential: nothing here matches a secret pattern, so only the PATH rule can keep it out.
const MARKER = 'PRIVATE_SETTING_MARKER';
const body = (tag) => Array.from({ length: 12 }, (_, i) => `${tag}_${i}=value number ${i}`).join('\n') + '\n';

describe('solo-control diff extraction: renames across the sensitive boundary', () => {
  let dir; let sha;
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rename-egress-'));
    git('init', '-q');
    git('config', 'user.email', 't@example.invalid');
    git('config', 'user.name', 't');
    git('config', 'core.autocrlf', 'false');
    write('.env', body(`${MARKER}_OUT`));
    write('source.mjs', body(`${MARKER}_IN`));
    write('plain.mjs', body('plain'));
    git('add', '.env', 'source.mjs', 'plain.mjs');
    git('commit', '-qm', 'base');
    git('mv', '.env', 'settings.mjs');
    fs.mkdirSync(path.join(dir, 'config'));
    git('mv', 'source.mjs', 'config/.env');
    write('plain.mjs', `${body('plain')}changed=1\n`);
    git('add', 'plain.mjs');
    git('commit', '-qm', 'rename both ways');
    sha = git('rev-parse', 'HEAD');
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

  const check = (out) => {
    assert.ok(!out.diff.includes(MARKER), 'neither side of a sensitive rename may reach the diff');
    assert.match(out.diff, /changed=1/, 'the ordinary file is still extracted');
    assert.deepEqual(out.files, ['plain.mjs']);
    assert.deepEqual(out.skippedSensitive.map((s) => s.split(' ')[0]).sort(), ['.env', 'config/.env', 'settings.mjs', 'source.mjs']);
  };

  it('for a committed change (git show)', () => check(extractDiff(dir, sha)));
  it('for an audited tree (git diff)', () => {
    write('plain.mjs', `${body('plain')}changed=1\nlater=1\n`);
    git('add', 'plain.mjs');
    const tree = git('write-tree');
    const out = extractAuditedDiff(dir, { auditedSha: git('rev-parse', 'HEAD~1'), auditedTree: tree });
    check(out);
  });
});

describe('solo-control diff extraction: a copy of an unchanged sensitive file', () => {
  let dir; let base;
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-egress-'));
    git('init', '-q');
    git('config', 'user.email', 't@example.invalid');
    git('config', 'user.name', 't');
    git('config', 'core.autocrlf', 'false');
    write('.env', body(`${MARKER}_COPY`));
    write('plain.mjs', body('plain'));
    git('add', '.env', 'plain.mjs');
    git('commit', '-qm', 'base');
    base = git('rev-parse', 'HEAD');
    write('settings.mjs', body(`${MARKER}_COPY`)); // .env itself is not touched
    write('plain.mjs', `${body('plain')}changed=1\n`);
    git('add', 'settings.mjs', 'plain.mjs');
    git('commit', '-qm', 'copy out');
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

  const check = (out) => {
    assert.ok(!out.diff.includes(MARKER), 'the copied content may not reach the diff');
    assert.match(out.diff, /changed=1/, 'the ordinary file is still extracted');
    assert.deepEqual(out.files, ['plain.mjs']);
    assert.deepEqual(out.skippedSensitive.map((s) => s.split(' ')[0]).sort(), ['.env', 'settings.mjs']);
  };

  it('for a committed change (git show)', () => check(extractDiff(dir, git('rev-parse', 'HEAD'))));
  it('for an audited tree (git diff)', () => check(extractAuditedDiff(dir, { auditedSha: base, auditedTree: git('rev-parse', 'HEAD^{tree}') })));
  // A large change must not push git over its rename limit and silently turn copy detection off.
  it('when the configured rename limit is tiny', () => {
    git('config', 'diff.renameLimit', '1');
    check(extractDiff(dir, git('rev-parse', 'HEAD')));
  });
});
