/**
 * Tier 3 (consumer sync): three places the sync used to fail open —
 * a released hold that stayed "held", a folder prune nobody retried, and a
 * restore that discarded an edit made after the file was classified.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createBlockRun } from '../scripts/lib/sync-block-run.mjs';
import { adoptionState } from '../scripts/lib/sync-divergence.mjs';
import { buildReceiptEntry, receiptShouldWrite } from '../scripts/lib/sync-receipt.mjs';
import { executeGarbageCollection, carriedForFailedDeletions, planGarbageCollection } from '../scripts/lib/sync-gc.mjs';
import { enforceBaseLag, spawnRunner } from '../scripts/lib/sync-base-lag.mjs';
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
  it('refuses when a classified file is edited before it is restored', () => {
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
        if (args.includes('stash')) fs.writeFileSync(file, 'the user typed this\n');
        return real(cmd, args, opts);
      };
      const classify = () => ({ ok: true, clean: false, syncOwned: [{ status: ' M', path: 'synced.md', origPath: null }], needsReview: [], other: [], degraded: false });
      const r = enforceBaseLag({ repoRoot: consumer, run: racing, classify });
      assert.equal(r.ok, false, r.lines.join('\n'));
      assert.match(r.lines.join('\n'), /changed after being classified/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'the user typed this\n');
    } finally { rmrf(dir); }
  });
});
