/**
 * @fileoverview Tier 3 (consumer sync seam) - an UNMERGED sync PR must stop the next sync up front (137f312d, event fff42de3).
 * The red repro is the sequence that stranded storyline: sync, then sync again with the first PR still open. Before the guard
 * the second sync proceeded and wrote hashes the first PR's files could not match.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { askOpenSyncPrs, describeOpenPredecessor, parseOpenSyncPrs } from '../scripts/lib/sync-open-predecessor.mjs';
import { formatRefusalReport } from '../scripts/lib/sync-divergence.mjs';

const pr = (n, head, cross = false) => ({ number: n, headRefName: head, url: `https://github.com/o/r/pull/${n}`, isCrossRepository: cross });
const runner = (stdout, status = 0) => (cmd, args) => (args[0] === 'pr' && args[1] === 'list' ? { status, stdout: JSON.stringify(stdout), stderr: '' } : { status: 1, stdout: '', stderr: 'no' });
const ask = (rows, status) => askOpenSyncPrs('C:/consumer', { run: runner(rows, status), repoSlug: 'o/r' });

describe('parseOpenSyncPrs', () => {
  it('keeps same-repo chore/sync-* PRs only, sorted; a full page or a malformed row is null, never "none"', () => {
    const rows = [pr(9, 'chore/sync-bbbb'), pr(3, 'feature/x'), pr(5, 'chore/sync-aaaa'), pr(6, 'chore/sync-fork', true)];
    assert.deepEqual(parseOpenSyncPrs(JSON.stringify(rows)).map((p) => p.number), [5, 9]);
    assert.equal(parseOpenSyncPrs('not json'), null);
    assert.equal(parseOpenSyncPrs(JSON.stringify([{ number: 1 }])), null);
    assert.equal(parseOpenSyncPrs(JSON.stringify([pr(1, 'feature/a'), pr(2, 'feature/b')]), { limit: 2 }), null, 'full page, no sync PR: absence is unprovable');
  });
});

describe('the second sync with the first PR still open (the storyline strand)', () => {
  it('RED before the guard: the open predecessor is found and the target is STOPPED, naming the PR', () => {
    const a = ask([pr(666, 'chore/sync-5da326d7')]);
    assert.equal(a.state, 'open');
    const d = describeOpenPredecessor(a, { name: 'storyline' });
    assert.equal(d.stop, true);
    const text = d.lines.join('\n');
    assert.match(text, /#666 \(chore\/sync-5da326d7\)/);
    assert.match(text, /Merge it first/);
    assert.match(text, /--allow-open-sync-pr/);
  });

  it('no open sync PR: proceeds silently', () => {
    const d = describeOpenPredecessor(ask([pr(3, 'feature/x')]), { name: 's' });
    assert.deepEqual([d.stop, d.lines], [false, []]);
  });

  it('--allow-open-sync-pr proceeds but SAYS the paths will be refused next sync', () => {
    const d = describeOpenPredecessor(ask([pr(666, 'chore/sync-a')]), { name: 's', allow: true });
    assert.equal(d.stop, false);
    assert.match(d.lines.join(' '), /WILL be refused/);
  });

  it('a dry run says WOULD SKIP', () => {
    assert.match(describeOpenPredecessor(ask([pr(1, 'chore/sync-a')]), { name: 's', dryRun: true }).lines[0], /WOULD SKIP/);
  });

  it('FAIL CLOSED: an unanswerable ask (gh down / unreadable page) STOPS the target with the reason, and --allow-open-sync-pr overrides', () => {
    const full = JSON.stringify(Array.from({ length: 3 }, (_, i) => pr(i + 1, `feature/${i}`)));
    const cases = [ask([], 1), askOpenSyncPrs('C:/c', { run: (c, a) => ({ status: 0, stdout: full, stderr: '' }), repoSlug: 'o/r' }), askOpenSyncPrs('C:/c', { run: () => ({ status: 0, stdout: 'garbage', stderr: '' }), repoSlug: 'o/r' })];
    for (const a of cases.filter((c) => c.state === 'unknown')) {
      const d = describeOpenPredecessor(a, { name: 's' });
      assert.equal(d.stop, true);
      assert.match(d.lines.join(' '), /could not check whether an earlier sync PR is still unmerged (.+)/);
      assert.match(d.lines.join(' '), /--allow-open-sync-pr/);
      assert.equal(describeOpenPredecessor(a, { name: 's', allow: true }).stop, false);
      assert.match(describeOpenPredecessor(a, { name: 's', dryRun: true }).lines[0], /WOULD SKIP/);
    }
    assert.ok(cases.filter((c) => c.state === 'unknown').length >= 2, 'vacuous-pass guard: gh failure and unreadable output are both unknown');
  });

  it('an origin that is not a github.com remote cannot have a sync PR: none, not unknown', () => {
    const a = askOpenSyncPrs('C:/c', { run: runner([]), repoSlug: null });
    assert.equal(a.state, 'none');
    assert.equal(describeOpenPredecessor(a, { name: 's' }).stop, false);
  });
});

describe('refusal prose (137f312d)', () => {
  const ctx = { repoPath: 'C:/c', receiptPath: '.sync-receipt.json', overridesPath: '.sync-overrides.json' };
  it('a stale-checkout refusal no longer claims the file was "changed in this repo"', () => {
    const head = formatRefusalReport([{ path: 'a.md', reason: 'diverged-stale-checkout', staleSyncRef: 'chore/sync-x' }], ctx)[0];
    assert.doesNotMatch(head, /changed in this repo/);
    assert.match(head, /not merged into this checkout/);
  });
  it('a genuine divergence keeps a heading that admits both causes', () => {
    const head = formatRefusalReport([{ path: 'a.md', reason: 'diverged' }], ctx)[0];
    assert.match(head, /differ from what the last sync recorded/);
  });
});

describe('audit round 1 fixes', () => {
  it('a FULL page that contains an open sync PR is still `open` (presence is evidence); a full page without one is unknown, never none (M7)', () => {
    const full = (n, withSync) => Array.from({ length: n }, (_, i) => pr(i + 1, withSync && i === 3 ? 'chore/sync-x' : `feature/${i}`));
    assert.deepEqual(parseOpenSyncPrs(JSON.stringify(full(10, true)), { limit: 10 }).map((p) => p.number), [4]);
    assert.equal(parseOpenSyncPrs(JSON.stringify(full(10, false)), { limit: 10 }), null);
  });

  it('WIRING: sync-to-repos asks the guard before it takes the consumer lock or writes (M12)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../scripts/sync-to-repos.mjs', import.meta.url), 'utf8');
    const guard = src.indexOf('guardOpenSyncPr(repo');
    const lock = src.indexOf('await acquireConsumerLock(repo.path)');
    assert.ok(guard > 0 && lock > 0, 'both call sites exist (vacuous-pass guard)');
    assert.ok(guard < lock, 'the guard runs before the lock and any write');
    assert.match(src.slice(guard, guard + 400), /op\.stop/);
  });
});
