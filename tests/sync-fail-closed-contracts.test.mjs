/**
 * Tier 3 (consumer sync): three places the sync used to fail open —
 * a released hold that stayed "held", a folder prune nobody retried, and a
 * restore that discarded an edit made after the file was classified.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { updateManagedBlock, classifyGitignoreTransition } from '../scripts/lib/sync-gitignore.mjs';
import { stampNamesCommit } from '../scripts/skills-hydrate.mjs';

import { createBlockRun } from '../scripts/lib/sync-block-run.mjs';
import { adoptionState } from '../scripts/lib/sync-divergence.mjs';
import { buildReceiptEntry, receiptShouldWrite } from '../scripts/lib/sync-receipt.mjs';
import { executeGarbageCollection, carriedForFailedDeletions, planGarbageCollection } from '../scripts/lib/sync-gc.mjs';
import { enforceBaseLag, spawnRunner, contentId } from '../scripts/lib/sync-base-lag.mjs';
import { git } from './lib/hook-test-helpers.mjs';
import { mkdtemp, rmrf } from './helpers/fixtures.mjs';

const P = '.claude/skills/x/SKILL.md';
const held = { syncedAt: '2026-01-01T00:00:00.000Z', overridesHeld: [{ path: P }] };
const run = (receiptEntries, overrides = []) => createBlockRun({ repoRoot: '.', overridesDoc: { overrides }, receiptEntries, read: () => ({}) });

describe('a released whole-file hold', () => {
  it('is recorded when an unheld, unchanged file lands, and supersedes the hold', () => {
    const r = run([held]);
    r.landed(P, []);
    assert.deepEqual(r.receipt().released, [P]);
    const entry = buildReceiptEntry({ syncedAt: '2026-01-02T00:00:00.000Z', source: {}, ...r.receipt() });
    assert.equal(receiptShouldWrite(held, entry), true, 'a release must reach the committed record');
    assert.equal(adoptionState([entry, held], P, { hasBlocks: true, hasOverride: false }), 'none');
    // Control: without the release the old hold still asks for adoption.
    assert.equal(adoptionState([held], P, { hasBlocks: true, hasOverride: false }), 'pending');
  });

  it('is not recorded for a path that is still declared held, or was never held', () => {
    const stillHeld = run([held], [{ path: P, test: /^\.claude\/skills\/x\/SKILL\.md$/ }]);
    stillHeld.landed(P, []);
    assert.deepEqual(stillHeld.receipt().released, []);
    const never = run([]);
    never.landed(P, []);
    assert.deepEqual(never.receipt().released, []);
  });
});

describe('a folder whose prune failed', () => {
  const rel = '.claude/skills/old/SKILL.md';
  const prior = { [rel]: `sha256:${'a'.repeat(64)}` };

  it('keeps the manifest entry, and the next run prunes it', () => {
    const boom = () => { throw Object.assign(new Error('busy'), { code: 'EACCES' }); };
    const first = executeGarbageCollection({ root: '/r', deletions: [rel], unlink: () => {}, rmdir: boom, contain: ({ relPath }) => relPath, pruneEmptyDirsUnder: ['.claude/skills/'] });
    assert.equal(first.pruneFailed[0].file, rel);
    const carried = carriedForFailedDeletions(first.pruneFailed.map((f) => ({ path: f.file, retry: true })), prior, () => false);
    assert.deepEqual(carried, prior);

    const plan = planGarbageCollection({ priorFiles: carried, intendedDests: new Set(), toolingDir: 'scripts/.claude-skills', retirePrefixes: ['.claude/'], exists: () => false, probe: () => ({ state: 'absent' }) });
    assert.deepEqual(plan.alreadyAbsent, [rel]);
    const removed = [];
    const gone = () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); };
    const second = executeGarbageCollection({ root: '/r', deletions: plan.alreadyAbsent, unlink: gone, rmdir: (d) => removed.push(d), contain: ({ relPath }) => relPath, pruneEmptyDirsUnder: ['.claude/skills/'] });
    assert.deepEqual(second.absent, [rel]);
    assert.deepEqual(removed, ['.claude/skills/old']);
  });

  it('sync-to-repos hands absent paths to gc and carries failed prunes', () => {
    const src = fs.readFileSync('scripts/sync-to-repos.mjs', 'utf8');
    assert.match(src, /\.\.\.gcPlan\.alreadyAbsent, \.\.\.\(OVERWRITE_DIVERGED/);
    assert.match(src, /gcResult\.pruneFailed \?\? \[\]\)\.map\(\(f\) => \(\{ path: f\.file, retry: true \}\)\)/);
  });
});

describe('the fast-forward restore', () => {
  for (const [name, edit] of [
    ['edited before the restore', (file) => fs.writeFileSync(file, 'the user typed this\n')],
    ['staged differently while the bytes stay put', (file, consumer) => {
      fs.writeFileSync(file, 'a staged version\n');
      git(['add', 'synced.md'], consumer);
      fs.writeFileSync(file, 'sync wrote this\n');
    }],
  ]) it(`refuses when a classified file is ${name}`, () => {
    const dir = mkdtemp('ff-recheck-');
    try {
      const origin = path.join(dir, 'origin.git');
      const consumer = path.join(dir, 'consumer');
      const other = path.join(dir, 'other');
      git(['init', '--bare', '-b', 'main', origin], dir);
      git(['clone', origin, consumer], dir);
      const file = path.join(consumer, 'synced.md');
      fs.writeFileSync(file, 'one\n');
      git(['add', 'synced.md'], consumer);
      git(['commit', '-m', 'a'], consumer);
      git(['push', 'origin', 'HEAD:main'], consumer);
      git(['clone', origin, other], dir);
      fs.writeFileSync(path.join(other, 'synced.md'), 'two\n');
      git(['commit', '-am', 'b'], other);
      git(['push', 'origin', 'HEAD:main'], other);
      fs.writeFileSync(file, 'sync wrote this\n');

      const real = spawnRunner;
      const racing = (cmd, args, opts) => {
        // The user's edit lands between the classification and the restore.
        if (args.includes('stash')) edit(file, consumer);
        return real(cmd, args, opts);
      };
      const classify = () => ({ ok: true, clean: false, syncOwned: [{ status: ' M', path: 'synced.md', origPath: null }], needsReview: [], other: [], degraded: false });
      const r = enforceBaseLag({ repoRoot: consumer, run: racing, classify });
      assert.equal(r.ok, false, r.lines.join('\n'));
      assert.match(r.lines.join('\n'), /changed after being classified/);
      assert.equal(git(['rev-list', '--count', 'HEAD'], consumer).trim(), '1', 'nothing was fast-forwarded');
    } finally { rmrf(dir); }
  });
});

describe('the .gitignore ownership question', () => {
  const file = (body, lead = '') => `${lead}node_modules/\n${updateManagedBlock('', [body]).content.trim()}\n`;

  it('a changed block alone is block-only; blank lines added beside it are not', () => {
    const head = file('a/');
    const work = updateManagedBlock(head, ['b/']).content;
    assert.equal(classifyGitignoreTransition(head, work), 'block-only');
    assert.equal(classifyGitignoreTransition(head, `\n\n${work}`), 'mixed');
  });

  it('a first insertion is block-only with its one separator, mixed with any further blank line', () => {
    const work = updateManagedBlock('a\n', ['x/']).content;
    assert.equal(classifyGitignoreTransition('a\n', work), 'block-only');
    assert.equal(classifyGitignoreTransition('a\n', `\n${work}`), 'mixed');
    assert.equal(classifyGitignoreTransition('a\n', `${work}\n`), 'mixed');
    assert.equal(classifyGitignoreTransition('a\n', work.replace('a\n\n', 'a\n\n\n')), 'mixed');
  });

  it('a first insertion is judged against what the writer would produce, for every kind of base', () => {
    for (const base of [null, '', 'a\n', 'a', 'a\n\n\n']) {
      assert.equal(classifyGitignoreTransition(base, updateManagedBlock(base, ['x/']).content), 'block-only', JSON.stringify(base));
    }
    const fresh = updateManagedBlock(null, ['x/']).content;
    assert.equal(classifyGitignoreTransition(null, `\n${fresh}`), 'mixed');
    const noSeparator = `a\n${fresh}`;
    assert.equal(classifyGitignoreTransition('a\n', noSeparator), 'block-only');
    const trimmedTail = updateManagedBlock('a\n', ['x/']).content.replace('a\n\n', 'a\n');
    assert.equal(classifyGitignoreTransition('a\n\n\n', trimmedTail), 'mixed', 'deleted blank lines are an edit');
  });

  it('replacing a block leaves mixed line endings outside it untouched', () => {
    const head = `a\r\nb\n${updateManagedBlock('', ['x/']).content.trim()}\nc\r\n`;
    const out = updateManagedBlock(head, ['y/']).content;
    assert.equal(out.startsWith('a\r\nb\n'), true);
    assert.equal(out.endsWith('\nc\r\n'), true);
  });

  it('replacing a block keeps a lone blank line above it', () => {
    const head = updateManagedBlock('x\n', ['a/']).content.replace(/^x\n/, '');
    assert.equal(head.startsWith('\n'), true, 'fixture: one blank line, then the block');
    const work = updateManagedBlock(head, ['b/']).content;
    assert.equal(work.startsWith('\n'), true);
    assert.equal(classifyGitignoreTransition(head, work), 'block-only');
  });
});

describe('a stamp the bootstrap refuses is not a stamp to the planner', () => {
  it('needs the files map and provenance, not only a commit', () => {
    const dir = mkdtemp('stamp-');
    try {
      const f = path.join(dir, 's.json');
      const full = { generatedAt: 't', repo: 'r', branch: 'b', commitSha: 'abcdef1', files: { a: `sha256:${'a'.repeat(64)}` } };
      fs.writeFileSync(f, JSON.stringify(full));
      assert.equal(stampNamesCommit(f), true);
      fs.writeFileSync(f, JSON.stringify({ commitSha: full.commitSha }));
      assert.equal(stampNamesCommit(f), false);
    } finally { rmrf(dir); }
  });
});

describe('sync-refresh refuses a repeated flag', () => {
  it('names the flag', () => {
    const r = spawnSync(process.execPath, ['scripts/sync-refresh.mjs', '--target', '--target', 'x'], { encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--target given more than once/);
  });
});

describe('the content identity of a symlink', () => {
  it('is its target, not the bytes behind it', (tc) => {
    const dir = mkdtemp('link-id-');
    try {
      fs.writeFileSync(path.join(dir, 'a'), 'same');
      fs.writeFileSync(path.join(dir, 'b'), 'same');
      try { fs.symlinkSync('a', path.join(dir, 'l'), 'file'); } catch (e) { tc.skip(`no symlink permission: ${e.code}`); return; }
      const before = contentId(path.join(dir, 'l'));
      fs.unlinkSync(path.join(dir, 'l'));
      fs.symlinkSync('b', path.join(dir, 'l'), 'file');
      assert.notEqual(contentId(path.join(dir, 'l')), before);
      assert.equal(contentId(path.join(dir, 'a')), contentId(path.join(dir, 'b')), 'control: equal files are equal');
    } finally { rmrf(dir); }
  });
});
