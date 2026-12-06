/**
 * @fileoverview `landDispositionEntry` lands a closure's ledger entry on origin/main through a PR
 * and NEVER touches the invoking checkout (plan: docs/plans/upstream-disposition-pr-landing.md).
 *
 * Real git: a bare "origin", and a clone the closer runs from that is DIRTY, including an
 * uncommitted edit to the ledger itself. `gh` is faked (no network); git is real.
 *
 * The negative control runs the LEGACY behaviour (write into the invoking checkout) through the same
 * invariant and requires it to fail. Without it the suite could pass with a vacuous check.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { landDispositionEntry, finalizeLanding, parsePrUrl, landingBranchName } from '../scripts/lib/upstream/disposition-landing.mjs';
import { upsertDispositionLedgerEntry, DISPOSITION_LEDGER_PATH, readLedgerEntriesAtRef } from '../scripts/lib/upstream/disposition-ledger.mjs';
import { spawnRunner } from '../scripts/lib/sync-base-lag.mjs';

const ID_NEW = 'eeeeeeee-1111-4222-8333-444444444444';
const ID_OLD = 'ffffffff-1111-4222-8333-444444444444';
const ENTRY = { issueId: ID_NEW, state: 'fixed', disposition: { kind: 'exempt', value: 'synthetic' }, storeFingerprint: null };

describe('landDispositionEntry (real git, fake gh)', () => {
  let root, origin, clone;
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const ghCalls = [];
  const runWith = (ghResult) => (cmd, args, opts) => {
    if (cmd === 'gh') { ghCalls.push(args); return ghResult; }
    return spawnRunner(cmd, args, opts);
  };

  before(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'disp-pr-landing-'));
    origin = path.join(root, 'origin.git');
    clone = path.join(root, 'clone');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    execFileSync('git', ['clone', '-q', origin, clone], { stdio: 'ignore' });
    g(clone, 'config', 'user.email', 't@example.invalid');
    g(clone, 'config', 'user.name', 'T');
    g(clone, 'config', 'commit.gpgsign', 'false');
    g(clone, 'checkout', '-q', '-b', 'main');
    await upsertDispositionLedgerEntry(clone, { issueId: ID_OLD, state: 'fixed', disposition: { kind: 'exempt', value: 'old' }, storeFingerprint: null });
    g(clone, 'add', '-A');
    g(clone, 'commit', '-q', '-m', 'seed');
    g(clone, 'push', '-q', '-u', 'origin', 'main');
  });
  after(() => { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

  /** Dirty the closer's checkout the way a real working set is dirty, and snapshot it. */
  const dirty = () => {
    fs.writeFileSync(path.join(clone, 'wip.txt'), 'my uncommitted work\n');
    const ledger = path.join(clone, DISPOSITION_LEDGER_PATH);
    fs.writeFileSync(ledger, `${fs.readFileSync(ledger, 'utf8')}\n`); // an uncommitted edit to the ledger itself
    return { status: g(clone, 'status', '--porcelain'), ledger: fs.readFileSync(ledger, 'utf8'), wip: fs.readFileSync(path.join(clone, 'wip.txt'), 'utf8') };
  };
  const snapshot = () => ({
    status: g(clone, 'status', '--porcelain'),
    ledger: fs.readFileSync(path.join(clone, DISPOSITION_LEDGER_PATH), 'utf8'),
    wip: fs.readFileSync(path.join(clone, 'wip.txt'), 'utf8'),
  });

  it('opens a PR whose branch carries the entry; the dirty invoking checkout is byte-identical afterwards', async () => {
    const before = dirty();
    const res = await landDispositionEntry({
      repoRoot: clone, entry: ENTRY, tmpBase: root, stamp: 'T1',
      run: runWith({ status: 0, stdout: 'https://github.com/o/r/pull/9\n', stderr: '' }),
    });
    assert.equal(res.outcome, 'pr-opened');
    assert.equal(res.prUrl, 'https://github.com/o/r/pull/9');
    assert.deepEqual(snapshot(), before, 'the invoking checkout must not change');
    // The pushed branch holds exactly: seed ledger + this entry, and only that one file differs from main.
    const changed = g(origin, 'diff', '--name-only', 'main', res.branch);
    assert.equal(changed, DISPOSITION_LEDGER_PATH.replace(/\\/g, '/'));
    const onBranch = JSON.parse(g(origin, 'show', `${res.branch}:${DISPOSITION_LEDGER_PATH.replace(/\\/g, '/')}`));
    assert.deepEqual(onBranch.entries.map((e) => e.issueId).sort(), [ID_NEW, ID_OLD].sort(), 'cut from origin/main, not from the dirty copy');
    assert.equal(onBranch.entries.length, 2, 'the whitespace-only dirty edit did not leak in');
    // gh was asked for a PR against main from that branch, and was never asked to merge.
    assert.deepEqual(ghCalls.at(-1).slice(0, 3), ['pr', 'create', '--draft'], 'opened as a draft so it cannot merge before the store agrees');
    assert.ok(ghCalls.every((a) => a[1] !== 'merge' && !a.includes('--auto')));
    // main on origin is untouched and no local branch / worktree is left behind.
    assert.equal(g(origin, 'rev-parse', 'main'), g(clone, 'rev-parse', 'origin/main'));
    assert.equal(g(clone, 'branch', '--list', res.branch), '');
    assert.equal(g(clone, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
  });

  it('fails loud, naming the pushed branch, when gh cannot open the PR', async () => {
    await assert.rejects(
      () => landDispositionEntry({
        repoRoot: clone, entry: { ...ENTRY, issueId: 'aaaaaaaa-1111-4222-8333-444444444444' }, tmpBase: root, stamp: 'T2',
        run: runWith({ status: 1, stdout: '', stderr: 'gh: not logged in' }),
      }),
      (err) => err.code === 'LANDING_FAILED' && /gh pr create failed/.test(err.message) && /chore\/upstream-disposition-aaaaaaaa-T2/.test(err.message),
    );
  });

  it('fails loud when the push fails, and leaves nothing behind', async () => {
    g(clone, 'remote', 'set-url', '--push', 'origin', path.join(root, 'nope.git'));
    try {
      await assert.rejects(
        () => landDispositionEntry({
          repoRoot: clone, entry: { ...ENTRY, issueId: 'bbbbbbbb-1111-4222-8333-444444444444' }, tmpBase: root, stamp: 'T3',
          run: runWith({ status: 0, stdout: 'https://x/pr/1', stderr: '' }),
        }),
        (err) => err.code === 'LANDING_FAILED' && /git push/.test(err.message),
      );
    } finally { g(clone, 'remote', 'set-url', '--push', 'origin', origin); }
    assert.equal(g(clone, 'branch', '--list', 'chore/*'), '');
  });

  it('opens no PR when origin/main already carries the same entry', async () => {
    const calls = ghCalls.length;
    const res = await landDispositionEntry({
      repoRoot: clone, entry: { issueId: ID_OLD, state: 'fixed', disposition: { kind: 'exempt', value: 'old' }, storeFingerprint: null },
      tmpBase: root, stamp: 'T4', run: runWith({ status: 1, stdout: '', stderr: 'must not be called' }),
    });
    assert.equal(res.outcome, 'already-landed');
    assert.equal(ghCalls.length, calls);
  });

  it('REUSES an open PR with the same title instead of opening a duplicate (retry after a lost response)', async () => {
    const title = 'chore(upstream): record 11111111 disposition (fixed)';
    const calls = [];
    const run = (cmd, args, opts) => {
      if (cmd !== 'gh') return spawnRunner(cmd, args, opts);
      calls.push(args);
      return args[1] === 'list'
        ? { status: 0, stdout: JSON.stringify([{ title, url: 'https://github.com/o/r/pull/77', headRefName: 'chore/x' }]), stderr: '' }
        : { status: 1, stdout: '', stderr: 'must not create' };
    };
    const res = await landDispositionEntry({ repoRoot: clone, entry: { ...ENTRY, issueId: '11111111-1111-4222-8333-444444444444' }, tmpBase: root, stamp: 'T8', run });
    assert.equal(res.prUrl, 'https://github.com/o/r/pull/77');
    assert.equal(res.reused, true);
    assert.ok(calls.every((a) => a[1] !== 'create'));
    assert.equal(g(origin, 'branch', '--list', '*T8*'), '', 'nothing was pushed');
  });

  it('refuses (LANDING_FAILED) when origin cannot be fetched, rather than landing from a stale base', async () => {
    g(clone, 'remote', 'set-url', 'origin', path.join(root, 'gone.git'));
    try {
      await assert.rejects(
        () => landDispositionEntry({ repoRoot: clone, entry: ENTRY, tmpBase: root, stamp: 'T5', run: runWith({ status: 0, stdout: 'https://x/1', stderr: '' }) }),
        (err) => err.code === 'LANDING_FAILED' && /git fetch/.test(err.message),
      );
    } finally { g(clone, 'remote', 'set-url', 'origin', origin); }
  });

  it('refuses when origin carries no ledger (a consumer repo) rather than creating one there', async () => {
    const other = path.join(root, 'other.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', other]);
    const c2 = path.join(root, 'consumer');
    execFileSync('git', ['clone', '-q', other, c2], { stdio: 'ignore' });
    g(c2, 'config', 'user.email', 't@example.invalid'); g(c2, 'config', 'user.name', 'T'); g(c2, 'config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(c2, 'README'), 'x\n');
    g(c2, 'checkout', '-q', '-b', 'main'); g(c2, 'add', 'README'); g(c2, 'commit', '-q', '-m', 'r'); g(c2, 'push', '-q', '-u', 'origin', 'main');
    await assert.rejects(
      () => landDispositionEntry({ repoRoot: c2, entry: ENTRY, tmpBase: root, stamp: 'T6', run: runWith({ status: 0, stdout: 'https://x/1', stderr: '' }) }),
      (err) => err.code === 'LANDING_FAILED' && /not the repository that owns the ledger/.test(err.message),
    );
    assert.ok(!/chore\//.test(g(other, 'branch', '--list')), 'nothing was pushed to the consumer origin');
  });

  it('never deletes a pre-existing branch of the same name it did not create', async () => {
    g(clone, 'branch', 'chore/upstream-disposition-dddddddd-T7', 'HEAD');
    try {
      await assert.rejects(() => landDispositionEntry({
        repoRoot: clone, entry: { ...ENTRY, issueId: 'dddddddd-1111-4222-8333-444444444444' }, tmpBase: root, stamp: 'T7',
        run: runWith({ status: 0, stdout: 'https://x/1', stderr: '' }),
      }), (err) => err.code === 'LANDING_FAILED');
      assert.equal(g(clone, 'branch', '--list', 'chore/upstream-disposition-dddddddd-T7') !== '', true, 'the existing branch survives');
    } finally { g(clone, 'branch', '-D', 'chore/upstream-disposition-dddddddd-T7'); }
  });

  it('NEGATIVE CONTROL: the legacy behaviour (write into the invoking checkout) violates the invariant', async () => {
    const before = snapshot();
    await upsertDispositionLedgerEntry(clone, { ...ENTRY, issueId: 'cccccccc-1111-4222-8333-444444444444' });
    assert.notDeepEqual(snapshot(), before, 'if this passes the invariant check above is vacuous');
    // ...and the entry exists only locally: origin/main does not carry it.
    const onBase = readLedgerEntriesAtRef({ ref: 'refs/remotes/origin/main', repoRoot: clone });
    assert.ok(!onBase.entries.some((e) => e.issueId === 'cccccccc-1111-4222-8333-444444444444'));
  });
});

describe('finalizeLanding', () => {
  const landing = { outcome: 'pr-opened', prUrl: 'https://github.com/o/r/pull/9' };
  const rec = (status) => { const calls = []; return { calls, run: (c, a) => { calls.push([c, ...a]); return { status, stdout: '', stderr: 'denied' }; } }; };
  it('store ok: gh pr ready; never merge', () => {
    const r = rec(0);
    assert.deepEqual(finalizeLanding({ repoRoot: '.', landing, storeOk: true, run: r.run }), { prState: 'ready' });
    assert.deepEqual(r.calls, [['gh', 'pr', 'ready', landing.prUrl]]);
  });
  it('store ok but ready fails: throws LANDING_FAILED naming the draft', () => {
    assert.throws(() => finalizeLanding({ repoRoot: '.', landing, storeOk: true, run: rec(1).run }),
      (e) => e.code === 'LANDING_FAILED' && /DRAFT/.test(e.message));
  });
  it('store failed: closes the PR unmerged, deleting the branch; reports close-failed honestly', () => {
    const r = rec(0);
    assert.equal(finalizeLanding({ repoRoot: '.', landing, storeOk: false, run: r.run }).prState, 'closed');
    assert.deepEqual(r.calls[0].slice(0, 5), ['gh', 'pr', 'close', landing.prUrl, '--delete-branch']);
    assert.equal(finalizeLanding({ repoRoot: '.', landing, storeOk: false, run: rec(1).run }).prState, 'close-failed');
  });
  it('ambiguous store outcome: touches nothing (no ready, no close)', () => {
    const r = rec(0);
    assert.equal(finalizeLanding({ repoRoot: '.', landing, storeOk: false, ambiguous: true, run: r.run }).prState, 'draft-ambiguous');
    assert.deepEqual(r.calls, []);
  });
  it('a REUSED PR is never closed on this run store failure (it may already be ready and awaiting merge)', () => {
    const r = rec(0);
    assert.equal(finalizeLanding({ repoRoot: '.', landing: { ...landing, reused: true }, storeOk: false, run: r.run }).prState, 'reused-untouched');
    assert.deepEqual(r.calls, []);
  });
  it('nothing to settle when no PR was opened', () => {
    assert.equal(finalizeLanding({ repoRoot: '.', landing: { outcome: 'already-landed', prUrl: null }, storeOk: true, run: rec(1).run }).prState, 'none');
  });
});

describe('pure helpers', () => {
  it('parsePrUrl takes the last URL, null when none', () => {
    assert.equal(parsePrUrl('Creating pull request\nhttps://github.com/o/r/pull/3\n'), 'https://github.com/o/r/pull/3');
    assert.equal(parsePrUrl('nothing'), null);
  });
  it('landingBranchName keys on the 8-char issue prefix', () => {
    assert.equal(landingBranchName('12345678-aaaa', 'S'), 'chore/upstream-disposition-12345678-S');
  });
});
