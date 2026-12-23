/**
 * @fileoverview The journal containment check must judge the path the later
 * rename/unlink acts on, not a tidied-up spelling of it.
 *
 * Every rejection case asserts on the FILESYSTEM after a real recovery run, so a
 * check that returns the right boolean but guards the wrong path still fails.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { executeTransaction, recoverFromJournal, _internals } from '../../scripts/lib/install/transaction.mjs';
import { hasParentStep } from '../../scripts/lib/install/safe-destination.mjs';
import { globalSurfaceRoot } from '../../scripts/lib/install/surface-paths.mjs';

const tmpDirs = [];
/** A scratch base holding `repo/` (the allowed root) and `outside/sub/`. */
function mkLayout() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'txn-contain-')));
  tmpDirs.push(base);
  const repo = path.join(base, 'repo');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(repo);
  fs.mkdirSync(path.join(outside, 'sub'), { recursive: true });
  return { base, repo, outside };
}
afterEach(() => {
  while (tmpDirs.length) {
    try { fs.rmSync(tmpDirs.pop(), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best-effort */ }
  }
});

/** Create a link, or skip LOUDLY where the host forbids links. Any other error is a broken fixture and fails. */
function linkOrSkip(t, target, link, type) {
  try { fs.symlinkSync(target, link, type); return true; } catch (err) {
    if (!['EPERM', 'EACCES', 'ENOSYS'].includes(err.code)) throw err;
    t.skip(`symlink creation unavailable (${err.code}) — case NOT verified on this host`);
    return false;
  }
}

function recover(repo, body) {
  const journal = path.join(repo, '.audit-loop-install-txn.json');
  fs.writeFileSync(journal, JSON.stringify({ version: 1, ...body }));
  return recoverFromJournal(journal, { repoRoot: repo });
}

const s = path.sep;

describe('journal containment judges the path that is acted on', () => {
  it('delete: a parent step after a directory link does not leave the root', (t) => {
    const { repo, outside } = mkLayout();
    const victim = path.join(outside, 'victim');
    fs.writeFileSync(victim, 'keep');
    if (!linkOrSkip(t, path.join(outside, 'sub'), path.join(repo, 'link'), 'junction')) return;

    const r = recover(repo, { stage: 'renaming', deletes: [{ absPath: `${repo}${s}link${s}..${s}victim` }] });

    assert.equal(fs.readFileSync(victim, 'utf8'), 'keep');
    assert.equal(r.recovered, false);
    assert.match(r.error, /escapes allowed roots/);
    assert.ok(r.quarantined, 'an unacceptable journal is quarantined, not dropped');
  });

  it('roll-forward: a parent step after a directory link does not leave the root', (t) => {
    const { repo, outside } = mkLayout();
    const victim = path.join(outside, 'victim');
    fs.writeFileSync(victim, 'keep');
    fs.writeFileSync(`${victim}.tmp.1`, 'replaced');
    if (!linkOrSkip(t, path.join(outside, 'sub'), path.join(repo, 'link'), 'junction')) return;

    const absPath = `${repo}${s}link${s}..${s}victim`;
    const r = recover(repo, { stage: 'renaming', staged: [{ absPath, tmpPath: `${absPath}.tmp.1` }] });

    assert.equal(fs.readFileSync(victim, 'utf8'), 'keep');
    assert.match(r.error, /escapes allowed roots/);
  });

  it('delete: a link OUTSIDE the root is not removed because it points inside', (t) => {
    const { repo, outside } = mkLayout();
    const inside = path.join(repo, 'inside');
    fs.mkdirSync(inside);
    const link = path.join(outside, 'link');
    if (!linkOrSkip(t, inside, link, 'junction')) return;

    const r = recover(repo, { stage: 'renaming', deletes: [{ absPath: link }] });

    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.match(r.error, /escapes allowed roots/);
  });

  it('refuses a path that runs through a dangling link', (t) => {
    const { repo, outside } = mkLayout();
    const link = path.join(repo, 'link');
    if (!linkOrSkip(t, path.join(outside, 'absent'), link, 'junction')) return;
    assert.equal(fs.existsSync(link), false, 'precondition: the link dangles');

    assert.equal(_internals.isWithinAllowedRoots(path.join(link, 'x.md'), [repo]), false);
    assert.equal(_internals.isWithinAllowedRoots(link, [repo]), false);
  });
});

describe('the stricter check does not break ordinary transactions', () => {
  it('control: the same recovery shape still acts on an ordinary in-root path', () => {
    const { repo } = mkLayout();
    const target = path.join(repo, 'a.md');
    fs.writeFileSync(`${target}.tmp.1`, 'new');
    const old = path.join(repo, 'old.md');
    fs.writeFileSync(old, 'x');

    const r = recover(repo, {
      stage: 'renaming', staged: [{ absPath: target, tmpPath: `${target}.tmp.1` }], deletes: [{ absPath: old }],
    });

    assert.equal(r.recovered, true, r.error);
    assert.equal(fs.readFileSync(target, 'utf8'), 'new');
    assert.equal(fs.existsSync(old), false);
  });

  it('a caller path with a parent step is journalled in its resolved form', () => {
    // Otherwise a crash would leave a journal that recovery itself refuses.
    const { repo } = mkLayout();
    const journalPath = path.join(repo, '.audit-loop-install-txn.json');
    fs.mkdirSync(path.join(repo, 'busy'));   // unlink of a directory fails → journal is retained
    const r = executeTransaction({
      writes: [{ absPath: `${repo}${s}sub${s}..${s}a.md`, content: 'a' }],
      deletes: [{ absPath: `${repo}${s}sub${s}..${s}busy` }],
      journalPath, repoRoot: repo,
    });

    assert.equal(r.success, true, r.error);
    const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    assert.equal(journal.staged[0].absPath, path.join(repo, 'a.md'));
    assert.equal(journal.deletes[0].absPath, path.join(repo, 'busy'));
    assert.equal(_internals.validateJournal(journal, [repo]).ok, true);
  });

  it('a child NAMED with leading dots is inside; the root\'s parent is not', () => {
    const { base, repo } = mkLayout();
    assert.equal(_internals.isWithinAllowedRoots(path.join(repo, '..meta'), [repo]), true);
    assert.equal(_internals.isWithinAllowedRoots(base, [repo]), false);
  });
});

describe('a parent step is found by the separators of the host', () => {
  it('Windows: either slash separates', () => {
    for (const p of ['C:\\r\\..\\x', 'C:/r/../x', 'C:\\r/..\\x']) assert.equal(hasParentStep(p, '\\'), true, p);
    assert.equal(hasParentStep('C:\\r\\..meta\\x', '\\'), false);
  });

  it('POSIX: a backslash is part of the name', () => {
    assert.equal(hasParentStep('/r/a\\..\\b/x', '/'), false);
    assert.equal(hasParentStep('/r/../x', '/'), true);
  });

  it('POSIX: a repo folder named with backslashes can still be recovered', { skip: s !== '/' && 'POSIX-only file name' }, () => {
    const repo = path.join(mkLayout().repo, 'a\\..\\b');
    fs.mkdirSync(repo);
    const old = path.join(repo, 'old.md');
    fs.writeFileSync(old, 'x');
    const r = recover(repo, { stage: 'renaming', deletes: [{ absPath: old }] });
    assert.equal(r.recovered, true, r.error);
    assert.equal(fs.existsSync(old), false);
  });
});

describe('the shared-surface test follows the entry that changes', () => {
  /** Run `fn(surfaceRoot, layout)` with the global surface under a scratch home, created unless `create` is false. */
  function withScratchHome(fn, { create = true } = {}) {
    const layout = mkLayout();
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = layout.base;
    process.env.USERPROFILE = layout.base;
    try {
      const root = globalSurfaceRoot();
      assert.ok(root.startsWith(layout.base), 'precondition: the surface is under the scratch home');
      if (create) fs.mkdirSync(root, { recursive: true });
      fn(root, layout);
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  }
  const touches = (absPath) => _internals.touchesGlobalSurface({ writes: [{ absPath }], deletes: [] });

  it('counts a link entry on the surface wherever it leads, by any route', (t) => {
    withScratchHome((root, { base, outside }) => {
      if (!linkOrSkip(t, path.join(outside, 'absent'), path.join(root, 'dangling'), 'junction')) return;
      fs.symlinkSync(path.join(outside, 'sub'), path.join(root, 'outward'), 'junction');
      const alias = path.join(base, 'alias');
      fs.symlinkSync(root, alias, 'junction');
      for (const dir of [root, alias]) {
        for (const name of ['dangling', 'outward', '..meta', 'plain.md']) {
          assert.equal(touches(path.join(dir, name)), true, path.join(dir, name));
        }
      }
    });
  });

  it('counts a path it cannot resolve, and not an ordinary repo path', (t) => {
    withScratchHome((root, { repo, outside }) => {
      assert.equal(touches(path.join(repo, 'a', 'b.md')), false);
      const link = path.join(repo, 'link');
      if (!linkOrSkip(t, path.join(outside, 'absent'), link, 'junction')) return;
      assert.equal(touches(path.join(link, 'x.md')), true);
    });
  });

  it('counts a first install, when the surface is missing below a linked folder', (t) => {
    withScratchHome((root, { base, repo, outside }) => {
      if (!linkOrSkip(t, outside, path.join(base, '.claude'), 'junction')) return;
      assert.equal(fs.existsSync(root), false, 'precondition: the surface does not exist yet');
      assert.equal(touches(path.join(root, 'plan', 'SKILL.md')), true);
      assert.equal(touches(path.join(outside, 'skills', 'plan')), true, 'the same place by its real path');
      assert.equal(touches(path.join(repo, 'a.md')), false);
    }, { create: false });
  });

  it('a surface root that cannot be resolved takes the lock, and does not block repo recovery', (t) => {
    withScratchHome((root, { base, repo, outside }) => {
      if (!linkOrSkip(t, path.join(outside, 'absent'), path.join(base, '.claude'), 'junction')) return;
      const target = path.join(repo, 'a.md');
      assert.equal(touches(target), true);
      assert.equal(_internals.isWithinAllowedRoots(target, [root, repo]), true);
      assert.equal(_internals.isWithinAllowedRoots(target, [root]), false);
    }, { create: false });
  });
});
