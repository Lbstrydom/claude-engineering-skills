/**
 * @fileoverview `lib/sync-pr.mjs` against REAL git: a bare "origin", a
 * consumer clone whose local default branch is BEHIND origin, and a consumer
 * pre-push hook that refuses. Pins the 2026-10-12 incident by name — the sync
 * branch forked from wine-cellar-app's stale local `main`, conflicted on
 * `.sync-receipt.json`, the hook refused, and only the vitest summary line was
 * ever printed — so the two rules it produced are tested on git itself, not a
 * recorded runner:
 *   1. the branch forks from the freshly fetched origin head (default branch
 *      asked of the remote), and a stale base whose upstream touched a synced
 *      path is refused by name before any branch exists;
 *   2. a refused push leaves a log naming the failing tests.
 * `gh` is the only stubbed command; nothing here reaches a network.
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  SKIP_REASON, SUPERSEDE_KEEP_REASON, gatherConsumerFacts, planConsumerPr, runConsumerPr, branchNameFor,
} from '../scripts/lib/sync-pr.mjs';
import { createGitAncestry } from '../scripts/lib/sync-rollback-guard.mjs';
import { buildOwnedSidecar } from '../scripts/lib/sync-owned-sidecar.mjs';
import { formatFailure, main } from '../scripts/sync-pr.mjs';
import { MANIFEST_RELATIVE_PATH } from '../scripts/lib/sync-manifest.mjs';
import { RECEIPT_PATH } from '../scripts/lib/sync-receipt.mjs';
import { gitFixtureEnv, makeGitRunner, mkdtemp, rmrfBestEffort } from './helpers/fixtures.mjs';
import { currentScope, decideAcquire, decideRelease, readLease, transactLease } from '../scripts/lib/fleet/lease.mjs';
import { repoIdentity } from '../scripts/lib/fleet/lease-cmd.mjs';
import { writeFileIn as write } from './helpers/write-file.mjs';

const SHA = 'f3991844aa30eb2d3e87bd42f3f31bb1db850083';
const SKILL = '.claude/skills/plan/SKILL.md';
const MANIFEST = { repo: 'Lbstrydom/claude-engineering-skills', commitSha: SHA };

/**
 * Real git through the fixture env; `gh` stubbed — the only thing that would
 * leave the machine. `gh` may script a response per call; unscripted, a create
 * answers a URL and a list answers no open PRs.
 */
function makeRunner(gh = () => undefined) {
  const ghCalls = [];
  const ghInputs = [];
  const run = (cmd, args, { cwd, input } = {}) => {
    if (cmd === 'gh') {
      ghCalls.push(args);
      ghInputs.push(input ?? null);
      const scripted = gh(args);
      if (scripted) return { status: 0, stdout: '', stderr: '', ...scripted };
      const stdout = { create: 'https://github.com/o/r/pull/1\n', list: '[]' }[args[1]] ?? '';
      return { status: 0, stdout, stderr: '' };
    }
    const r = spawnSync(cmd, args, { cwd, input, encoding: 'utf-8', env: gitFixtureEnv(), windowsHide: true });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
  };
  return { run, ghCalls, ghInputs };
}


/**
 * origin (bare, default branch `trunk` — so a hardcoded `main` cannot pass),
 * a publisher clone that moves origin, and the consumer clone left behind.
 */
function makeFixture() {
  const root = mkdtemp('sync-pr-git-');
  const git = makeGitRunner(() => root);
  const origin = path.join(root, 'origin.git');
  git(['init', '-q', '--bare', '-b', 'trunk', origin]);
  const clone = (name) => {
    const dir = path.join(root, name);
    git(['clone', '-q', origin, dir]);
    for (const [k, v] of [['user.email', 'test@example.com'], ['user.name', 'Test'], ['commit.gpgsign', 'false'],
      ['core.autocrlf', 'false'], ['core.hooksPath', path.join(root, `${name}-hooks`)]]) git(['config', k, v], dir);
    return dir;
  };
  const publisher = clone('publisher');
  git(['symbolic-ref', 'HEAD', 'refs/heads/trunk'], publisher);
  write(publisher, RECEIPT_PATH, '{"recentSyncs":["a"]}\n');
  write(publisher, SKILL, 'plan v1\n');
  write(publisher, 'app.js', 'one\n');
  git(['add', '-A'], publisher);
  git(['commit', '-q', '-m', 'seed'], publisher);
  git(['push', '-q', 'origin', 'trunk'], publisher);
  const consumer = clone('consumer');
  /** Land a commit on origin the consumer has not fetched. */
  const advanceOrigin = (rel, content) => {
    write(publisher, rel, content);
    git(['add', '-A'], publisher);
    git(['commit', '-q', '-m', `upstream ${rel}`], publisher);
    git(['push', '-q', 'origin', 'trunk'], publisher);
    return git(['rev-parse', 'HEAD'], publisher).trim();
  };
  /** What the sync leaves in the consumer's working tree. */
  const syncWrites = () => {
    write(consumer, SKILL, 'plan v2\n');
    write(consumer, RECEIPT_PATH, '{"recentSyncs":["a","b"]}\n');
  };
  return { root, origin, publisher, consumer, git, advanceOrigin, syncWrites };
}

const classified = {
  ok: true, clean: false, degraded: false, partial: false, manifestFound: true, blindTo: [], other: [], needsReview: [],
  syncOwned: [{ status: ' M', path: RECEIPT_PATH, origPath: null }, { status: ' M', path: SKILL, origPath: null }],
};
const planFor = (facts) => planConsumerPr({ consumerName: 'fixture', classified, manifest: MANIFEST, ...facts });

describe('sync-pr on real git — a consumer whose local default branch is behind origin', () => {
  let fx, originHead;
  // Each test gets its own stale-consumer / moved-origin fixture: origin
  // gained a commit touching only a path the sync never writes.
  beforeEach(() => { fx = makeFixture(); originHead = fx.advanceOrigin('app.js', 'two\n'); });
  afterEach(() => rmrfBestEffort(fx.root));

  it('asks the REMOTE for its default branch and fetches it fresh (never the stale local ref)', async () => {
    const staleLocal = fx.git(['rev-parse', 'HEAD'], fx.consumer).trim();
    assert.notEqual(staleLocal, originHead, 'fixture: the consumer has not seen origin move');
    const facts = gatherConsumerFacts(makeRunner().run, fx.consumer, { commitSha: SHA });
    assert.equal(facts.ok, true, facts.error);
    assert.equal(facts.baseBranch, 'trunk');
    assert.equal(facts.baseSha, originHead);
    assert.equal(facts.behindCount, 1);
    assert.equal(facts.aheadCount, 0);
    assert.deepEqual(facts.upstreamChanged, ['app.js']);
  });

  it('forks the sync branch from origin\'s head and carries the synced files across', async () => {
    assert.notEqual(fx.git(['rev-parse', 'HEAD'], fx.consumer).trim(), originHead, 'fixture: the consumer is behind');
    fx.syncWrites();
    const { run, ghCalls } = makeRunner();
    const facts = gatherConsumerFacts(run, fx.consumer, { commitSha: SHA });
    const plan = planFor(facts);
    assert.equal(plan.action, 'pr', plan.detail);
    const result = await runConsumerPr({ plan, repoRoot: fx.consumer, baseBranch: facts.baseBranch, currentBranch: facts.currentBranch, merge: false, run });
    assert.equal(result.ok, true, result.error);
    const branch = branchNameFor(SHA);
    const parent = fx.git(['rev-parse', `${branch}^`], fx.consumer).trim();
    assert.equal(parent, originHead, 'the sync commit sits on the fetched origin head, not the stale local trunk');
    assert.equal(fx.git(['show', `${branch}:app.js`], fx.consumer), 'two\n', 'origin\'s newer commit is in the PR base');
    assert.equal(fx.git(['show', `${branch}:${SKILL}`], fx.consumer), 'plan v2\n', 'the synced content is what was committed');
    assert.deepEqual(fx.git(['diff', '--name-only', `${branch}^`, branch], fx.consumer).trim().split('\n').sort(), [RECEIPT_PATH, SKILL].sort());
    assert.equal(fx.git(['rev-parse', '--abbrev-ref', 'HEAD'], fx.consumer).trim(), 'trunk', 'the human\'s checkout is switched back');
    assert.equal(fx.git(['ls-remote', '--heads', 'origin', branch], fx.consumer).trim().split(/\s+/)[0],
      fx.git(['rev-parse', branch], fx.consumer).trim(), 'the pushed branch is the one built on origin\'s head');
    assert.equal(ghCalls.filter((a) => a[1] === 'create').length, 1);
  });
});

describe('sync-pr on real git — the incident: origin already carries a sync this checkout never saw', () => {
  let fx;
  before(() => { fx = makeFixture(); });
  after(() => rmrfBestEffort(fx.root));

  it('refuses by name, before any branch exists, when origin changed a path the sync wrote (the receipt)', async () => {
    fx.advanceOrigin(RECEIPT_PATH, '{"recentSyncs":["a","previous-sync-pr"]}\n');
    fx.syncWrites();
    const facts = gatherConsumerFacts(makeRunner().run, fx.consumer, { commitSha: SHA });
    assert.equal(facts.ok, true, facts.error);
    const plan = planFor(facts);
    assert.equal(plan.action, 'skip');
    assert.equal(plan.reason, SKIP_REASON.STALE_BASE_COLLISION);
    assert.match(plan.detail, /1 commit\(s\) behind origin\/trunk/);
    assert.match(plan.detail, /\.sync-receipt\.json/);
    assert.match(plan.detail, /re-run the sync/);
    assert.equal(spawnSync('git', ['-C', fx.consumer, 'rev-parse', '--verify', '--quiet', `refs/heads/${branchNameFor(SHA)}`], { env: gitFixtureEnv() }).status, 1);
  });

  it('the overrides file is a collision too: the sync honoured an older declared-divergence set', async () => {
    const fy = makeFixture();
    try {
      fy.advanceOrigin('.sync-overrides.json', '{"overrides":[]}\n');
      fy.syncWrites();
      const plan = planFor(gatherConsumerFacts(makeRunner().run, fy.consumer, { commitSha: SHA }));
      assert.equal(plan.reason, SKIP_REASON.STALE_BASE_COLLISION);
      assert.match(plan.detail, /\.sync-overrides\.json/);
    } finally { rmrfBestEffort(fy.root); }
  });
});

describe('sync-pr on real git — an unreachable base is an error, never a fall-back', () => {
  it('a remote that cannot be asked fails at "resolve default branch"; with --base it fails at the fetch', async () => {
    const fx = makeFixture();
    try {
      fx.git(['remote', 'set-url', 'origin', path.join(fx.root, 'gone.git')], fx.consumer);
      const run = makeRunner().run;
      const asked = gatherConsumerFacts(run, fx.consumer, { commitSha: SHA });
      assert.equal(asked.ok, false);
      assert.equal(asked.step, 'resolve default branch');
      const named = gatherConsumerFacts(run, fx.consumer, { baseBranch: 'trunk', commitSha: SHA });
      assert.equal(named.ok, false);
      assert.equal(named.step, 'fetch origin trunk');
      assert.ok(!('baseSha' in named), 'no base is offered when the fetch failed');
    } finally { rmrfBestEffort(fx.root); }
  });
});

describe('sync-pr on real git — the consumer\'s pre-push hook refuses', () => {
  it('leaves a log of the full hook output and names the failing tests (not only the summary line)', async () => {
    const fx = makeFixture();
    try {
      const hooks = path.join(fx.root, 'consumer-hooks');
      fs.mkdirSync(hooks, { recursive: true });
      // A vitest-shaped report, coloured as a TTY-less CI reporter still is.
      write(hooks, 'pre-push', [
        '#!/bin/sh',
        'echo " RUN  v3.2.4 /consumer"',
        'echo "   x receipt > keeps both events 4ms"',
        'printf "\\033[41m FAIL \\033[49m tests/unit/receipt.test.js > receipt > keeps both events\\n"',
        'echo "AssertionError: expected 1 to be 2"',
        'echo " FAIL  tests/unit/budget.test.js > domainBudgets > tests line"',
        'echo "      Tests  2 failed | 19805 passed (19807)"',
        'exit 1',
        '',
      ].join('\n'));
      fs.chmodSync(path.join(hooks, 'pre-push'), 0o755);
      fx.syncWrites();
      const { run, ghCalls } = makeRunner();
      const facts = gatherConsumerFacts(run, fx.consumer, { commitSha: SHA });
      const plan = planFor(facts);
      assert.equal(plan.action, 'pr', plan.detail);
      const logDir = path.join(fx.root, 'logs');
      const result = await runConsumerPr({
        plan, repoRoot: fx.consumer, baseBranch: facts.baseBranch, currentBranch: facts.currentBranch, merge: true, run,
        consumerName: 'wine-cellar-app', pushLogDir: logDir,
      });
      assert.equal(result.ok, false);
      assert.equal(result.step, 'push');
      assert.equal(ghCalls.length, 0, 'no PR attempted after a refused push');
      assert.ok(result.pushLog, 'a refused push returns where its log went');
      assert.deepEqual(result.pushLog.failingTests, [
        'tests/unit/receipt.test.js > receipt > keeps both events',
        'tests/unit/budget.test.js > domainBudgets > tests line',
      ]);
      const { logPath } = result.pushLog;
      assert.equal(path.dirname(logPath), logDir);
      const text = fs.readFileSync(logPath, 'utf-8');
      assert.match(text, /keeps both events/);
      assert.match(text, /AssertionError: expected 1 to be 2/, 'the full output is kept, not just the names');
      assert.match(text, /Tests {2}2 failed \| 19805 passed/);
      const printed = formatFailure(result);
      assert.ok(printed.includes(`full push/hook output: ${logPath}`), printed);
      assert.match(printed, /✗.* tests\/unit\/receipt\.test\.js > receipt > keeps both events/);
      assert.match(printed, /✗.* tests\/unit\/budget\.test\.js > domainBudgets > tests line/);
      assert.equal(fx.git(['rev-parse', '--abbrev-ref', 'HEAD'], fx.consumer).trim(), 'trunk');
    } finally { rmrfBestEffort(fx.root); }
  });
});

// ── Supersession on real git (upstream 2f933809). Two sync PRs open at once
// for one consumer, both built on the same fresh origin: the second to merge
// conflicts on the receipt. The newer sync PR closes the older one — only when
// git evidence (one commit, sync-owned files only, a receipt attesting an
// OLDER bundle) proves it. gh is scripted; git, ancestry and the evidence are
// real.
const REPO = 'Lbstrydom/claude-engineering-skills';
const SIDECAR = 'scripts/.sync-owned.json';

/** An upstream repo with three successive bundle commits, for real ancestry. */
function makeUpstream(root) {
  const dir = path.join(root, 'upstream');
  const git = makeGitRunner(() => root);
  git(['init', '-q', '-b', 'main', dir]);
  for (const [k, v] of [['user.email', 'test@example.com'], ['user.name', 'Test'], ['commit.gpgsign', 'false']]) git(['config', k, v], dir);
  const shas = [];
  for (const name of ['old', 'new', 'newer']) {
    git(['commit', '-q', '--allow-empty', '-m', `bundle ${name}`], dir);
    shas.push(git(['rev-parse', 'HEAD'], dir).trim());
  }
  const [old, current, newer] = shas;
  return { dir, old, current, newer };
}

/**
 * Push an OPEN sync PR's branch to origin the way sync:pr builds one: one
 * commit on origin's head carrying the synced files, the receipt and the
 * sidecar. `extra` adds hand-made changes; `commits: 2` adds a second commit.
 */
function pushSyncBranch(fx, bundleSha, { receiptSha = bundleSha, extra = {}, commits = 1, remove = [], owned = [SKILL] } = {}) {
  const branch = branchNameFor(bundleSha);
  const { git, publisher } = fx;
  git(['switch', '-q', '-c', branch, 'origin/trunk'], publisher);
  write(publisher, SKILL, `plan from ${bundleSha.slice(0, 8)}\n`);
  write(publisher, RECEIPT_PATH, `${JSON.stringify({
    version: 2, olderSyncsDropped: 0,
    recentSyncs: [{ syncedAt: '2026-10-11T12:00:00.000Z', source: { repo: REPO, commitSha: receiptSha } }],
  })}\n`);
  write(publisher, SIDECAR, `${JSON.stringify(buildOwnedSidecar(owned))}\n`);
  for (const [rel, content] of Object.entries(extra)) write(publisher, rel, content);
  for (const rel of remove) git(['rm', '-q', rel], publisher);
  git(['add', '-A'], publisher);
  git(['commit', '-q', '-m', `chore(sync): bundle sync from ${REPO} ${bundleSha.slice(0, 8)}`], publisher);
  if (commits === 2) {
    write(publisher, 'src/fix.js', 'hand fix\n');
    git(['add', '-A'], publisher);
    git(['commit', '-q', '-m', 'fix the consumer test the sync broke'], publisher);
  }
  git(['push', '-q', 'origin', branch], publisher);
  const head = git(['rev-parse', 'HEAD'], publisher).trim();
  git(['switch', '-q', 'trunk'], publisher);
  return { branch, head };
}

/** gh scripted from the open PRs on the fake host. */
const ghFor = (open) => (args) => {
  if (args[1] === 'list') {
    return { stdout: JSON.stringify(open.map((p) => ({
      number: p.number, url: `https://github.com/o/r/pull/${p.number}`, headRefName: p.branch,
      baseRefName: 'trunk', isCrossRepository: false, headRefOid: p.head,
    }))) };
  }
  if (args[1] === 'view') {
    // The new PR (by URL) is open too; every open PR still targets trunk.
    const p = open.find((x) => String(x.number) === args[2]);
    return { stdout: JSON.stringify({ state: 'OPEN', headRefOid: p?.head ?? 'f'.repeat(40), baseRefName: 'trunk', isCrossRepository: false }) };
  }
  if (args[1] === 'create') return { stdout: 'https://github.com/o/r/pull/9\n' };
  return undefined;
};

/** The newer sync of `bundleSha` runs in the consumer and opens its PR. */
async function runNewSync(fx, bundleSha, open, ancestry) {
  fx.syncWrites();
  const { run, ghCalls } = makeRunner(ghFor(open));
  const facts = gatherConsumerFacts(run, fx.consumer, { commitSha: bundleSha });
  assert.equal(facts.ok, true, facts.error);
  const plan = planConsumerPr({ consumerName: 'fixture', classified, manifest: { repo: REPO, commitSha: bundleSha }, ...facts });
  assert.equal(plan.action, 'pr', plan.detail);
  const result = await runConsumerPr({ plan, repoRoot: fx.consumer, baseBranch: facts.baseBranch, currentBranch: facts.currentBranch, merge: false, run, ancestry });
  assert.equal(result.ok, true, result.error);
  return { result, ghCalls };
}
const closes = (ghCalls) => ghCalls.filter((a) => a[1] === 'close');

describe('sync-pr on real git — a newer sync PR supersedes an older OPEN one', () => {
  let fx, up;
  beforeEach(() => { fx = makeFixture(); up = makeUpstream(fx.root); });
  afterEach(() => rmrfBestEffort(fx.root));

  it('closes the older sync PR with a comment naming its successor, and keeps its branch', async () => {
    const older = pushSyncBranch(fx, up.old);
    const { result, ghCalls } = await runNewSync(fx, up.current, [{ number: 4, ...older }], createGitAncestry(up.dir));
    assert.equal(result.supersede.status, 'complete', JSON.stringify(result.supersede));
    assert.deepEqual(result.supersede.superseded.map((p) => p.number), [4]);
    const [close] = closes(ghCalls);
    assert.equal(close[2], '4');
    assert.match(close[close.indexOf('--comment') + 1], /Superseded by https:\/\/github\.com\/o\/r\/pull\/9/);
    assert.ok(!close.includes('--delete-branch'));
    assert.notEqual(fx.git(['ls-remote', '--heads', 'origin', older.branch], fx.consumer).trim(), '', 'the branch stays, so the PR can be reopened');
  });

  it('nothing is superseded when no other sync PR is open', async () => {
    const { result, ghCalls } = await runNewSync(fx, up.current, [], createGitAncestry(up.dir));
    assert.equal(result.supersede.status, 'none');
    assert.deepEqual(closes(ghCalls), []);
  });

  it('a NEWER open sync PR is kept — this sync may be the stale one', async () => {
    const newer = pushSyncBranch(fx, up.newer);
    const { result, ghCalls } = await runNewSync(fx, up.current, [{ number: 5, ...newer }], createGitAncestry(up.dir));
    assert.equal(result.supersede.kept[0].reason, SUPERSEDE_KEEP_REASON.NOT_OLDER);
    assert.deepEqual(closes(ghCalls), []);
  });

  it('a hand-made change outside the synced surface, or a second commit, is kept', async () => {
    const edited = pushSyncBranch(fx, up.old, { extra: { 'app.js': 'hand edit\n' } });
    let out = await runNewSync(fx, up.current, [{ number: 6, ...edited }], createGitAncestry(up.dir));
    assert.equal(out.result.supersede.kept[0].reason, SUPERSEDE_KEEP_REASON.HAND_EDITED);
    assert.match(out.result.supersede.kept[0].detail, /app\.js/);
    assert.deepEqual(closes(out.ghCalls), []);

    const fy = makeFixture();
    try {
      const twice = pushSyncBranch(fy, up.old, { commits: 2 });
      out = await runNewSync(fy, up.current, [{ number: 7, ...twice }], createGitAncestry(up.dir));
      assert.equal(out.result.supersede.kept[0].reason, SUPERSEDE_KEEP_REASON.HAND_EDITED);
      assert.deepEqual(closes(out.ghCalls), []);
    } finally { rmrfBestEffort(fy.root); }
  });

  it('a file the older sync RETIRED is authorised by the merge-base sidecar; a change to it is not', async () => {
    // origin's own sidecar owns RETIRED; the older sync drops it from ownership.
    const RETIRED = '.claude/skills/retired/SKILL.md';
    fx.advanceOrigin(RETIRED, 'retired skill\n');
    fx.advanceOrigin(SIDECAR, `${JSON.stringify(buildOwnedSidecar([SKILL, RETIRED]))}\n`);
    fx.git(['pull', '-q', '--ff-only'], fx.consumer);
    const deleted = pushSyncBranch(fx, up.old, { remove: [RETIRED] });
    let out = await runNewSync(fx, up.current, [{ number: 10, ...deleted }], createGitAncestry(up.dir));
    assert.deepEqual(out.result.supersede.superseded.map((p) => p.number), [10], JSON.stringify(out.result.supersede));

    const fy = makeFixture();
    try {
      fy.advanceOrigin(RETIRED, 'retired skill\n');
      fy.advanceOrigin(SIDECAR, `${JSON.stringify(buildOwnedSidecar([SKILL, RETIRED]))}\n`);
      fy.git(['pull', '-q', '--ff-only'], fy.consumer);
      const changed = pushSyncBranch(fy, up.old, { extra: { [RETIRED]: 'hand edit to a retired file\n' } });
      out = await runNewSync(fy, up.current, [{ number: 11, ...changed }], createGitAncestry(up.dir));
      assert.equal(out.result.supersede.kept[0].reason, SUPERSEDE_KEEP_REASON.HAND_EDITED);
      assert.deepEqual(closes(out.ghCalls), []);
    } finally { rmrfBestEffort(fy.root); }
  });

  it('an old-named branch whose receipt attests another bundle is kept (provenance-mismatch)', async () => {
    const amended = pushSyncBranch(fx, up.old, { receiptSha: up.newer });
    const { result, ghCalls } = await runNewSync(fx, up.current, [{ number: 8, ...amended }], createGitAncestry(up.dir));
    assert.equal(result.supersede.kept[0].reason, SUPERSEDE_KEEP_REASON.PROVENANCE_MISMATCH);
    assert.deepEqual(closes(ghCalls), []);
  });
});

// ── Retrying a failed supersession (audit M2). A same-bundle re-run stops at
// BRANCH_EXISTS before runConsumerPr, so a first run whose close failed left
// the older PR open and the new PR's auto-merge withheld, with nothing that
// would ever try again. Driven through the CLI's `main` against the fixture
// (never a registered consumer): real git, real ancestry, gh scripted.
describe('sync-pr CLI on real git — a same-bundle re-run retries a failed supersession', () => {
  let fx, up;
  beforeEach(() => { fx = makeFixture(); up = makeUpstream(fx.root); });
  afterEach(() => rmrfBestEffort(fx.root));

  /** gh as the host sees it: A (#4, older) and, once pushed, B (#9, this bundle). */
  function scriptedGh(older, { closeFails }) {
    const newBranch = branchNameFor(up.current);
    const bHead = () => fx.git(['ls-remote', '--heads', 'origin', newBranch], fx.consumer).trim().split(/\s+/)[0] || null;
    const bUrl = 'https://github.com/o/r/pull/9';
    const view = (state, headRefOid) => ({ stdout: JSON.stringify({ state, headRefOid, baseRefName: 'trunk', isCrossRepository: false, url: bUrl }) });
    return (args) => {
      const [, verb, ref] = args;
      if (verb === 'create') return { stdout: `${bUrl}\n` };
      if (verb === 'list') {
        const open = [{ number: 4, url: 'https://github.com/o/r/pull/4', headRefName: older.branch, headRefOid: older.head }];
        if (bHead()) open.push({ number: 9, url: bUrl, headRefName: newBranch, headRefOid: bHead() });
        return { stdout: JSON.stringify(open.map((p) => ({ ...p, baseRefName: 'trunk', isCrossRepository: false }))) };
      }
      if (verb === 'view' && ref === '4') return view('OPEN', older.head);
      if (verb === 'view' && (ref === newBranch || ref === bUrl)) return view('OPEN', bHead());
      if (verb === 'close') return closeFails ? { status: 1, stderr: 'GraphQL: something broke' } : { stdout: '' };
      return undefined;
    };
  }

  /**
   * One `npm run sync` (same bundle) followed by `npm run sync:pr`, through the
   * CLI. `resync: false` is a bare `sync:pr` re-run: no sync rewrote anything,
   * so the classification is the clean tree the first run left behind.
   */
  async function syncThenSyncPr(gh, flags = [], { resync = true, leaseDeps = null, entry = {} } = {}) {
    if (resync) {
      fx.syncWrites();
      // A real receipt event for this bundle: the retry proves the existing PR
      // carries it before superseding anything in its favour.
      write(fx.consumer, RECEIPT_PATH, `${JSON.stringify({
        version: 2, olderSyncsDropped: 0,
        recentSyncs: [{ syncedAt: '2026-10-13T12:00:00.000Z', source: { repo: REPO, commitSha: up.current } }],
      })}\n`);
    }
    write(fx.consumer, MANIFEST_RELATIVE_PATH, `${JSON.stringify({ repo: REPO, commitSha: up.current })}\n`);
    const { run, ghCalls, ghInputs } = makeRunner(gh);
    let printed = '';
    const clean = { ...classified, clean: true, syncOwned: [] };
    const code = await main(['node', 'sync-pr.mjs', ...flags], { write: (s) => { printed += s; } }, {
      run, resolve: () => [{ name: 'fixture', path: fx.consumer, ...entry }], classify: () => (resync ? classified : clean), ancestry: createGitAncestry(up.dir),
      lease: leaseDeps, // null: these tests are about sync-pr's git sequence and must never touch the machine's real lease
    });
    return { code, ghCalls, ghInputs, printed: printed.replace(/\x1b\[\d+m/g, '') };
  }

  const verbs = (ghCalls) => ghCalls.map((a) => a[1]);
  const snapshot = () => ({
    refs: fx.git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'], fx.consumer),
    remoteB: fx.git(['ls-remote', '--heads', 'origin', branchNameFor(up.current)], fx.consumer),
    commits: fx.git(['rev-list', '--count', '--all'], fx.consumer).trim(),
  });

  it('first run: the close fails and auto-merge is withheld; the re-run supersedes, creating nothing and arming nothing', async () => {
    const older = pushSyncBranch(fx, up.old);

    const first = await syncThenSyncPr(scriptedGh(older, { closeFails: true }));
    assert.equal(first.code, 0, first.printed);
    assert.equal(verbs(first.ghCalls).filter((v) => v === 'create').length, 1);
    assert.ok(!verbs(first.ghCalls).includes('merge'), 'auto-merge withheld while #4 is still open');
    assert.match(first.printed, /close-failed/);
    assert.match(first.printed, /auto-merge withheld/);

    const before = snapshot();
    const second = await syncThenSyncPr(scriptedGh(older, { closeFails: false }));
    assert.equal(second.code, 0, second.printed);
    assert.match(second.printed, /skip.*branch-exists/);
    assert.ok(!verbs(second.ghCalls).includes('create'), 'no second PR');
    assert.ok(!verbs(second.ghCalls).includes('merge'), 'the retry never arms auto-merge');
    const closed = second.ghCalls.filter((a) => a[1] === 'close');
    assert.deepEqual(closed.map((a) => a[2]), ['4'], 'the older sync PR is superseded on the retry');
    assert.match(closed[0][closed[0].indexOf('--comment') + 1], /Superseded by https:\/\/github\.com\/o\/r\/pull\/9/);
    assert.match(second.printed, /supersession retried for https:\/\/github\.com\/o\/r\/pull\/9: complete/);
    assert.deepEqual(snapshot(), before, 'no commit, branch or push: the existing PR is untouched');
    assert.equal(fx.git(['rev-parse', '--abbrev-ref', 'HEAD'], fx.consumer).trim(), 'trunk');
  });

  it('a bare sync:pr re-run on the clean tree the first run left also retries (code audit R1 M2)', async () => {
    const older = pushSyncBranch(fx, up.old);
    await syncThenSyncPr(scriptedGh(older, { closeFails: true }));
    assert.equal(fx.git(['status', '--porcelain', '--', SKILL, RECEIPT_PATH], fx.consumer), '',
      'fixture: the first run committed the synced files onto its branch, so the base tree is clean');

    const before = snapshot();
    const bare = await syncThenSyncPr(scriptedGh(older, { closeFails: false }), [], { resync: false });
    assert.equal(bare.code, 0, bare.printed);
    assert.match(bare.printed, /skip.*clean/);
    assert.deepEqual(bare.ghCalls.filter((a) => a[1] === 'close').map((a) => a[2]), ['4']);
    assert.ok(!verbs(bare.ghCalls).some((v) => v === 'create' || v === 'merge'));
    assert.match(bare.printed, /supersession retried for https:\/\/github\.com\/o\/r\/pull\/9: complete/);
    assert.deepEqual(snapshot(), before);
  });

  describe('who merges: the consumer registry decides, a flag overrides, the output names the source (wine#1380)', () => {
    const createBody = (r) => { const i = r.ghCalls.findIndex((a) => a[1] === 'create'); return i === -1 ? null : r.ghInputs[i]; };
    it('a merge: "manual" consumer gets NO auto-merge without any flag, and the PR body does not claim one', async () => {
      const r = await syncThenSyncPr(() => undefined, [], { entry: { merge: 'manual' } });
      assert.equal(r.code, 0, r.printed);
      assert.equal(verbs(r.ghCalls).filter((v) => v === 'create').length, 1, r.printed);
      assert.ok(!verbs(r.ghCalls).includes('merge'), 'auto-merge must not be armed for a manual-merge consumer');
      assert.ok(r.printed.includes('merge: manual — no auto-merge (decided by consumer registry (merge: "manual"))'), r.printed);
      assert.ok(r.printed.includes('— no auto-merge (decided by consumer registry (merge: "manual"))'), r.printed);
      assert.doesNotMatch(createBody(r) ?? '', /auto-merge is armed/);
    });
    it('negative control: an entry with no merge policy still arms auto-merge, and says the default decided', async () => {
      const r = await syncThenSyncPr(() => undefined, []);
      assert.ok(verbs(r.ghCalls).includes('merge'), r.printed);
      assert.match(r.printed, /decided by default/);
      assert.match(createBody(r) ?? '', /auto-merge is armed/);
    });
    it('--merge overrides a manual registry entry, and the output says the flag decided', async () => {
      const r = await syncThenSyncPr(() => undefined, ['--merge'], { entry: { merge: 'manual' } });
      assert.ok(verbs(r.ghCalls).includes('merge'), r.printed);
      assert.match(r.printed, /decided by --merge flag/);
    });
  });

  it('--dry-run on a same-bundle re-run asks gh nothing', async () => {
    const older = pushSyncBranch(fx, up.old);
    await syncThenSyncPr(scriptedGh(older, { closeFails: true }));
    const dry = await syncThenSyncPr(scriptedGh(older, { closeFails: false }), ['--dry-run']);
    assert.equal(dry.code, 0, dry.printed);
    assert.deepEqual(dry.ghCalls, []);
    assert.match(dry.printed, /dry run: supersession retry not attempted/);
  });

  describe('under the machine lease (plan fleet-lease-turns-and-journal D7): every consumer push runs the consumer heavy pre-push hook', () => {
    let leaseDir;
    beforeEach(() => { leaseDir = mkdtemp('sync-pr-lease-'); });
    afterEach(() => rmrfBestEffort(leaseDir));
    const lease = () => ({ dir: leaseDir });
    const refs = () => fx.git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'], fx.consumer);
    /** Another repo holds the slot for 30 minutes, with a pid that reads as alive. */
    const otherRepoHolds = () => transactLease(leaseDir, (read) => {
      const d = decideAcquire(read.lease, { identity: { repoKey: 'bbbbbbbbbbbb', holder: 'main' }, repo: 'o/other', forMin: 30, pid: 1 }, new Date(), { scope: currentScope(), isPidAlive: () => true });
      return { value: d.ok, write: d.lease };
    });

    it('a REFUSED acquire defers the consumer: nothing is created, pushed or asked of gh, the consumer is queued, exit 3', async () => {
      assert.equal(otherRepoHolds().value, true);
      const before = refs();
      const r = await syncThenSyncPr(() => undefined, [], { leaseDeps: lease() });
      assert.equal(r.code, 3, r.printed);
      assert.match(r.printed, /deferred/);
      assert.match(r.printed, /the machine lease was not granted \(held\)/);
      assert.deepEqual(r.ghCalls, [], 'the incident of 2026-10-14: a refused acquire must never reach the push');
      assert.equal(refs(), before, 'no branch was created');
      assert.equal(readLease(leaseDir).lease.waiters.length, 1, 'the consumer waits its turn in the queue (sync:pr opts in to queueOnRefusal even at --lease-wait 0)');
      assert.equal(readLease(leaseDir).lease.heavy.holder, 'main', 'the other repo slot is untouched');
    });

    it('an INVALID lease request is an error, never "deferred": nothing is acquired, queued, pushed or asked of gh', async () => {
      const before = refs();
      const r = await syncThenSyncPr(() => undefined, [], { leaseDeps: { dir: leaseDir, inject: { kind: 'bogus' } } });
      assert.doesNotMatch(r.printed, /deferred/, 'a bad request must not read as a wait for the slot');
      assert.match(r.printed, /the lease request was invalid \(--kind must be one of/);
      assert.notEqual(r.code, 0);
      assert.deepEqual(r.ghCalls, []);
      assert.equal(refs(), before);
      const l = readLease(leaseDir);
      assert.ok(l.state === 'absent' || (!l.lease.heavy && (l.lease.waiters ?? []).length === 0), 'nothing written to the lease');
    });

    it('D13: the lease belongs to the SOURCE repo (holder sync-pr:<target>), the CI window stays with the TARGET', async () => {
      const src = repoIdentity(up.dir);
      const target = repoIdentity(fx.consumer);
      assert.notEqual(src.repoKey, target.repoKey, 'fixture: two different repos');
      const r = await syncThenSyncPr(() => undefined, ['--ci-window', '25'], { leaseDeps: { dir: leaseDir, sourceRoot: up.dir } });
      assert.equal(r.code, 0, r.printed);
      const l = readLease(leaseDir).lease;
      const acquired = l.journal.find((e) => e.kind === 'acquired');
      assert.equal(acquired.repoKey, src.repoKey, 'it queued and was granted as the source repo');
      assert.equal(acquired.by, `sync-pr:fixture@${src.repo}`);
      assert.equal(l.windows[0].repoKey, target.repoKey, 'the window protects the runner of the target');
      assert.equal(l.windows[0].repo, target.repo);
    });
    it('D13: without a sourceRoot seam the source repo is the checkout the script lives in (the production default has its own test)', async () => {
      const here = repoIdentity(path.resolve(import.meta.dirname, '..'));
      const r = await syncThenSyncPr(() => undefined, [], { leaseDeps: { dir: leaseDir } });
      assert.equal(r.code, 0, r.printed);
      assert.equal(readLease(leaseDir).lease.journal.find((e) => e.kind === 'acquired').repoKey, here.repoKey);
    });
    it('D13: a worker of the TARGET repo holding the slot no longer starves the sync by identity - it is a plain other-repo hold (refused held, queued as the source)', async () => {
      const target = repoIdentity(fx.consumer);
      transactLease(leaseDir, (read) => {
        const d = decideAcquire(read.lease, { identity: { repoKey: target.repoKey, holder: 'worker' }, repo: target.repo, forMin: 30, pid: 1 }, new Date(), { scope: currentScope(), isPidAlive: () => true });
        return { value: d.ok, write: d.lease };
      });
      const r = await syncThenSyncPr(() => undefined, [], { leaseDeps: { dir: leaseDir, sourceRoot: up.dir } });
      assert.equal(r.code, 3, r.printed);
      assert.equal(readLease(leaseDir).lease.waiters[0].repoKey, repoIdentity(up.dir).repoKey, 'queued as the SOURCE repo');
    });

    it('granted with --ci-window: the PR is opened, the slot is freed AND a ci window for the consumer is recorded in the same write', async () => {
      const r = await syncThenSyncPr(() => undefined, ['--ci-window', '25'], { leaseDeps: lease() });
      assert.equal(r.code, 0, r.printed);
      assert.match(r.printed, /PR opened/);
      assert.match(r.printed, /lease: CI window recorded until \d\d:\d\dZ/);
      const l = readLease(leaseDir).lease;
      assert.equal(l.heavy, null, 'the slot was released');
      assert.equal(l.windows.length, 1);
      assert.equal(l.windows[0].kind, 'ci');
      assert.equal(Date.parse(l.windows[0].until) - Date.parse(l.windows[0].from), 25 * 60_000);
      assert.deepEqual(l.journal.map((e) => e.kind).filter((k) => ['acquired', 'released', 'announced'].includes(k)), ['acquired', 'released', 'announced']);
      assert.equal(l.turn, undefined, 'sync-pr yields the turn: it has nothing further to batch for this consumer');
    });

    it('granted without --ci-window: a plain release and a line saying the PR\'s CI is not recorded', async () => {
      const r = await syncThenSyncPr(() => undefined, [], { leaseDeps: lease() });
      assert.equal(r.code, 0, r.printed);
      assert.match(r.printed, /the PR's CI is not recorded on the lease/);
      const l = readLease(leaseDir).lease;
      assert.equal(l.heavy, null);
      assert.equal(l.windows.length, 0);
    });

    it('a push the consumer\'s hook refused and that did NOT land: exit 1, a plain release, no CI window', async () => {
      const hooks = path.join(fx.root, 'consumer-hooks');
      fs.mkdirSync(hooks, { recursive: true });
      fs.writeFileSync(path.join(hooks, 'pre-push'), '#!/bin/sh\necho refused\nexit 1\n');
      fs.chmodSync(path.join(hooks, 'pre-push'), 0o755);
      const r = await syncThenSyncPr(() => undefined, ['--ci-window', '25'], { leaseDeps: lease() });
      assert.equal(r.code, 1, r.printed);
      const l = readLease(leaseDir).lease;
      assert.equal(l.heavy, null, 'released even though the push failed');
      assert.equal(l.windows.length, 0, 'ls-remote showed the branch did not land, so no CI can be running');
    });

    it('--lease-wait waits in the queue and pushes once the holder is gone', async () => {
      assert.equal(otherRepoHolds().value, true);
      // The holder finishes the way a real one does - a release that yields its turn - so the queue moves at once.
      setTimeout(() => transactLease(leaseDir, (read) => ({ value: 1, write: decideRelease(read.lease, { identity: { repoKey: 'bbbbbbbbbbbb', holder: 'main' }, repo: 'o/other', endTurn: true }, new Date(), { scope: currentScope(), isPidAlive: () => true }).lease })), 1500);
      const r = await syncThenSyncPr(() => undefined, ['--lease-wait', '1'], { leaseDeps: { dir: leaseDir, inject: { pollMs: 300, jitter: 0 } } });
      assert.equal(r.code, 0, r.printed);
      assert.match(r.printed, /PR opened/);
    });
  });
});
