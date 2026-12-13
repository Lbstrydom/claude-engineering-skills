/**
 * @fileoverview The default-branch publish guard (refresh-publish-guard.mjs).
 *
 * Incident (storyline, 2026-09-29): a local refresh on a feature branch
 * (3a099f75) and a `workflow_dispatch` on a branch (2aea3a7c) each became the
 * ACTIVE index; the scheduled `main` refresh then anchored its incremental diff
 * on those non-`main` commits and copied stale symbols forward — 7 false
 * duplicate clusters against 3 real ones.
 *
 * Every case runs against a real `git` fixture repo, never a mocked answer:
 * the defect was in which commit git said HEAD was, so the thing under test is
 * git's own answer. The runner strips GIT_DIR & co. (`gitFixtureEnv`) so a run
 * from inside the pre-push hook cannot redirect to the real repo.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assessPublishEligibility, assessIndexFreshness, checkRefreshPublishEligibility, resolveDefaultBranch, skipReasonFor, ALLOW_BRANCH_PUBLISH_ENV,
} from '../scripts/symbol-index/refresh-publish-guard.mjs';
import { makeGitRunner as makeIdentityRunner, isSpawnTimeout } from '../scripts/lib/worktree-identity.mjs';
import { parseArgs, KNOWN_FLAGS } from '../scripts/symbol-index/refresh-args.mjs';
import { gitInit, commit, gitFixtureEnv, makeGitRunner as makeCheckedGit, makeRepoTemplate } from './helpers/fixtures.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '..', '..');

/** Unchecked runner in the shape the guard expects ({status, stdout}). */
const runnerFor = (dir) => (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf-8', env: gitFixtureEnv() });

const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });

/** A repo on `main` (named explicitly — init.defaultBranch varies by host) with two commits. */
function initMainRepo(dir) {
  gitInit(dir);
  makeCheckedGit(() => dir)(['symbolic-ref', 'HEAD', 'refs/heads/main']);
  commit(dir, 'a.txt', 'one\n', 'first');
  commit(dir, 'a.txt', 'two\n', 'second');
}

/** `git rev-parse` of a rev in `dir` (copies of a template share their shas). */
const revParse = (dir, rev) => makeCheckedGit(() => dir)(['rev-parse', rev]).trim();

// Built once per file, copied per test (makeRepoTemplate: ~20x cheaper than
// re-running git init + commits in every beforeEach).
const mainRepo = makeRepoTemplate(initMainRepo);
const clonedRepo = makeRepoTemplate((root) => {
  const remote = path.join(root, 'remote');
  fs.mkdirSync(remote);
  initMainRepo(remote);
  makeCheckedGit(() => root)(['clone', '-q', remote, path.join(root, 'clone')]);
});

describe('publish guard — no remote (main/master fallback)', () => {
  let dir; let git; let shas;
  beforeEach(() => {
    dir = mainRepo('publish-guard-');
    git = makeCheckedGit(() => dir);
    shas = { first: revParse(dir, 'HEAD~1'), second: revParse(dir, 'HEAD') };
  });
  afterEach(() => rm(dir));

  it('publishes on the default branch', () => {
    const r = assessPublishEligibility({ run: runnerFor(dir) });
    assert.equal(r.publish, true);
    assert.equal(r.reason, 'default-branch');
    assert.equal(r.defaultBranch, 'main');
    assert.equal(r.branch, 'main');
  });

  it('does NOT publish from a feature branch — even one whose tip equals main', () => {
    // Freshly cut, zero commits of its own: SHA-equality would wrongly say yes.
    git(['checkout', '-q', '-b', 'feature/x']);
    let r = assessPublishEligibility({ run: runnerFor(dir) });
    assert.equal(r.publish, false);
    assert.equal(r.reason, 'not-default-branch');
    assert.equal(r.branch, 'feature/x');

    commit(dir, 'b.txt', 'branch-only\n', 'branch commit');
    r = assessPublishEligibility({ run: runnerFor(dir) });
    assert.equal(r.publish, false);
    assert.equal(r.reason, 'not-default-branch');
  });

  it('publishes when detached at the main tip or at an older main commit (CI checks out a SHA)', () => {
    git(['checkout', '-q', '--detach', shas.second]);
    let r = assessPublishEligibility({ run: runnerFor(dir) });
    assert.equal(r.publish, true, r.detail);
    assert.equal(r.reason, 'detached-on-default-branch');
    assert.equal(r.branch, null);
    assert.equal(r.head, shas.second);

    git(['checkout', '-q', '--detach', shas.first]);
    r = assessPublishEligibility({ run: runnerFor(dir) });
    assert.equal(r.publish, true, r.detail);
  });

  it('does NOT publish when detached at a commit main does not contain (e.g. a branch-only SHA)', () => {
    git(['checkout', '-q', '-b', 'feature/y']);
    const branchOnly = commit(dir, 'c.txt', 'x\n', 'branch-only');
    git(['checkout', '-q', '--detach', branchOnly]);
    const r = assessPublishEligibility({ run: runnerFor(dir) });
    assert.equal(r.publish, false);
    assert.equal(r.reason, 'detached-off-default-branch');
  });

  it('the override publishes from a feature branch — flag and env var', () => {
    git(['checkout', '-q', '-b', 'feature/z']);
    const viaFlag = checkRefreshPublishEligibility({ repoRoot: dir, allowBranchPublish: true, env: {}, run: runnerFor(dir) });
    assert.equal(viaFlag.publish, true);
    assert.equal(viaFlag.reason, 'override');

    const viaEnv = checkRefreshPublishEligibility({ repoRoot: dir, env: { [ALLOW_BRANCH_PUBLISH_ENV]: '1' }, run: runnerFor(dir) });
    assert.equal(viaEnv.publish, true);
    assert.equal(viaEnv.reason, 'override');

    // Only '1' opts in; anything else is the default refusal.
    for (const v of ['0', 'false', '', 'yes']) {
      const r = checkRefreshPublishEligibility({ repoRoot: dir, env: { [ALLOW_BRANCH_PUBLISH_ENV]: v }, run: runnerFor(dir) });
      assert.equal(r.publish, false, `env=${JSON.stringify(v)} must not opt in`);
    }
  });

  it('falls back to master when there is no main', () => {
    git(['branch', '-q', '-m', 'main', 'master']);
    const r = assessPublishEligibility({ run: runnerFor(dir) });
    assert.equal(r.defaultBranch, 'master');
    assert.equal(r.publish, true);
  });

  it('fails CLOSED when no default branch can be resolved', () => {
    git(['branch', '-q', '-m', 'main', 'trunk']);
    const r = assessPublishEligibility({ run: runnerFor(dir) });
    assert.equal(r.publish, false);
    assert.equal(r.reason, 'default-branch-unresolvable');
  });
});

describe('publish guard — cloned repo (origin/HEAD)', () => {
  let root; let remote; let clone; let git;
  beforeEach(() => {
    root = clonedRepo('publish-guard-clone-');
    remote = path.join(root, 'remote');
    clone = path.join(root, 'clone');
    // The clone recorded the remote's path at template-build time; point it at this copy.
    git = makeCheckedGit(() => clone);
    git(['remote', 'set-url', 'origin', remote]);
  });
  afterEach(() => rm(root));

  it('resolves the default branch from origin/HEAD, not from a branch merely named main', () => {
    // The remote's default is `trunk`; a local `main` is then just a branch.
    makeCheckedGit(() => remote)(['branch', '-q', 'trunk']);
    git(['fetch', '-q', 'origin']);
    git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
    const def = resolveDefaultBranch({ run: runnerFor(clone) });
    assert.equal(def.ok, true);
    assert.equal(def.name, 'trunk');
    assert.equal(def.source, 'origin-head');
    const r = assessPublishEligibility({ run: runnerFor(clone) });
    assert.equal(r.publish, false);
    assert.equal(r.reason, 'not-default-branch');
  });

  it('CI shape: detached at the main SHA with no local main — publishes against origin/main', () => {
    const sha = git(['rev-parse', 'HEAD']).trim();
    git(['checkout', '-q', '--detach', sha]);
    git(['branch', '-q', '-D', 'main']);
    const r = assessPublishEligibility({ run: runnerFor(clone) });
    assert.equal(r.publish, true, r.detail);
    assert.equal(r.reason, 'detached-on-default-branch');
    assert.match(r.detail, /refs\/remotes\/origin\/main/);
  });

  it('a PR merge-style detached commit on top of main does NOT publish', () => {
    git(['checkout', '-q', '--detach']);
    commit(clone, 'pr.txt', 'pr\n', 'merge-ish');
    const r = assessPublishEligibility({ run: runnerFor(clone) });
    assert.equal(r.publish, false);
    assert.equal(r.reason, 'detached-off-default-branch');
  });

  it('a dangling origin/HEAD is a refusal, not a guess at main', () => {
    fs.writeFileSync(path.join(clone, '.git', 'refs', 'remotes', 'origin', 'HEAD'), 'ref: refs/remotes/origin/gone\n');
    const r = assessPublishEligibility({ run: runnerFor(clone) });
    assert.equal(r.publish, false);
    assert.equal(r.reason, 'default-branch-unresolvable');
  });
});

// Measured 2026-10-11: the active index was anchored at a6b035b3 (2026-09-27)
// while origin/main was 40 first-parent commits ahead — every refresh since
// #134 had run on a feature branch and skipped — and `arch:drift` printed
// `Commit: a6b035b3` with nothing saying that is not the current code.
describe('index freshness — how far the active index trails the default branch', () => {
  let root; let remote; let clone; let git;
  beforeEach(() => {
    root = clonedRepo('index-freshness-');
    remote = path.join(root, 'remote');
    clone = path.join(root, 'clone');
    git = makeCheckedGit(() => clone);
    git(['remote', 'set-url', 'origin', remote]);
  });
  afterEach(() => rm(root));

  it('an index at the default-branch tip is current', () => {
    const tip = git(['rev-parse', 'origin/main']).trim();
    const f = assessIndexFreshness({ run: runnerFor(clone), indexCommit: tip });
    assert.equal(f.state, 'current');
    assert.equal(f.behind, 0);
    assert.equal(f.defaultBranch, 'main');
  });

  it('local main ahead of origin: an index at the local tip is current', () => {
    const local = commit(clone, 'a.txt', 'unpushed\n', 'unpushed');
    const f = assessIndexFreshness({ run: runnerFor(clone), indexCommit: local });
    assert.equal(f.state, 'current', f.detail);
  });

  it('local main ahead of origin: an index still at origin is BEHIND it', () => {
    const atOrigin = git(['rev-parse', 'origin/main']).trim();
    commit(clone, 'a.txt', 'unpushed\n', 'unpushed');
    const f = assessIndexFreshness({ run: runnerFor(clone), indexCommit: atOrigin });
    assert.equal(f.state, 'behind', f.detail);
    assert.equal(f.behind, 1);
  });

  for (const [name, failingPair] of [['remote-in-local', 0], ['local-in-remote', 1]]) {
    it(`a failed ancestry probe (${name}) is UNKNOWN, never "origin is the tip"`, () => {
      const atOrigin = git(['rev-parse', 'origin/main']).trim();
      commit(clone, 'a.txt', 'unpushed\n', 'unpushed');
      const real = runnerFor(clone);
      let probes = 0;
      const run = (args) => (args[0] === 'merge-base' && probes++ === failingPair
        ? { status: null, error: new Error('spawn ETIMEDOUT'), stdout: '' } : real(args));
      const f = assessIndexFreshness({ run, indexCommit: atOrigin });
      assert.equal(f.state, 'unknown', f.detail);
    });
  }

  it('a shallow clone AT the tip is current — equality needs no history', () => {
    const shallow = path.join(root, 'shallow-tip');
    makeCheckedGit(() => root)(['clone', '-q', '--depth', '1', `file://${remote.replace(/\\/g, '/')}`, shallow]);
    const tip = makeCheckedGit(() => shallow)(['rev-parse', 'origin/main']).trim();
    assert.equal(assessIndexFreshness({ run: runnerFor(shallow), indexCommit: tip }).state, 'current');
  });

  it('counts the default-branch commits the index does not contain', () => {
    const indexed = git(['rev-parse', 'origin/main']).trim();
    commit(remote, 'a.txt', 'three\n', 'third');
    commit(remote, 'a.txt', 'four\n', 'fourth');
    git(['fetch', '-q', 'origin']);
    const f = assessIndexFreshness({ run: runnerFor(clone), indexCommit: indexed });
    assert.equal(f.state, 'behind');
    assert.equal(f.behind, 2);
    assert.match(f.detail, /2 commits behind/);
  });

  it('measures against origin/<default>, not a stale local branch of the same name', () => {
    const indexed = git(['rev-parse', 'HEAD']).trim();
    commit(remote, 'a.txt', 'three\n', 'third');
    git(['fetch', '-q', 'origin']); // local main stays at `indexed`; origin/main moved
    const f = assessIndexFreshness({ run: runnerFor(clone), indexCommit: indexed });
    assert.equal(f.behind, 1);
    assert.equal(f.tip, 'refs/remotes/origin/main');
  });

  it('an index AHEAD of the tip (published from a feature branch containing it) is off-branch, never current', () => {
    // rev-list --count <index>..<tip> is 0 here — the count alone read this as current.
    git(['checkout', '-q', '-b', 'feature']);
    const featureTip = commit(clone, 'b.txt', 'feature\n', 'feature work');
    const f = assessIndexFreshness({ run: runnerFor(clone), indexCommit: featureTip });
    assert.equal(f.state, 'off-branch');
    assert.equal(f.behind, null);
    assert.match(f.detail, /not on origin\/main/);
  });

  it('a DIVERGED index (on a branch that forked before the tip) is off-branch, never behind', () => {
    const base = git(['rev-parse', 'origin/main']).trim();
    git(['checkout', '-q', '-b', 'feature', base]);
    const featureTip = commit(clone, 'b.txt', 'feature\n', 'feature work');
    commit(remote, 'a.txt', 'three\n', 'third');
    git(['fetch', '-q', 'origin']);
    const f = assessIndexFreshness({ run: runnerFor(clone), indexCommit: featureTip });
    assert.equal(f.state, 'off-branch');
  });

  it('a shallow clone is UNKNOWN — its history cannot prove ancestry', () => {
    const shallow = path.join(root, 'shallow');
    makeCheckedGit(() => root)(['clone', '-q', '--depth', '1', `file://${remote.replace(/\\/g, '/')}`, shallow]);
    const older = git(['rev-parse', 'origin/main~1']).trim();
    const f = assessIndexFreshness({ run: runnerFor(shallow), indexCommit: older });
    assert.equal(f.state, 'unknown');
    assert.match(f.detail, /shallow/);
  });

  it('git that cannot run is UNKNOWN and says so — not "not in this clone\'s history"', () => {
    const dead = () => ({ status: null, error: new Error('spawn ENOENT'), stdout: '' });
    const f = assessIndexFreshness({ run: dead, indexCommit: 'a'.repeat(40) });
    assert.equal(f.state, 'unknown');
    assert.doesNotMatch(f.detail, /history/);
  });

  it('an index commit this clone does not have is UNKNOWN, never current', () => {
    const f = assessIndexFreshness({ run: runnerFor(clone), indexCommit: 'deadbeef'.repeat(5) });
    assert.equal(f.state, 'unknown');
    assert.equal(f.behind, null);
  });

  it('a snapshot with no commit is UNKNOWN', () => {
    for (const indexCommit of [null, undefined, '']) {
      const f = assessIndexFreshness({ run: runnerFor(clone), indexCommit });
      assert.equal(f.state, 'unknown');
      assert.equal(f.behind, null);
    }
  });

});

describe('publish guard — git failure fails closed', () => {
  it('a runner that never produced a status never yields publish', () => {
    const dead = () => ({ status: null, error: new Error('spawn ENOENT'), stdout: '' });
    const r = assessPublishEligibility({ run: dead });
    assert.equal(r.publish, false);
    assert.equal(r.reason, 'head-unresolvable');
  });
});

describe('refresh-args — --allow-branch-publish', () => {
  const argv = (...rest) => ['node', 'refresh.mjs', ...rest];
  it('is allow-listed and parsed; off by default', () => {
    assert.ok(KNOWN_FLAGS.includes('--allow-branch-publish'));
    assert.equal(parseArgs(argv()).allowBranchPublish, false);
    assert.equal(parseArgs(argv('--allow-branch-publish')).allowBranchPublish, true);
  });
  it('rejects an inline value', () => {
    assert.throws(() => parseArgs(argv('--allow-branch-publish=true')), /does not take a value/);
  });
});

describe('refresh.mjs wiring (source inspection)', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'symbol-index', 'refresh.mjs'), 'utf-8');
  const main = src.slice(src.indexOf('async function main()'));
  it('checks eligibility BEFORE taking the lock or publishing, and exits without either', () => {
    const guard = main.indexOf('checkRefreshPublishEligibility(');
    assert.ok(guard > 0, 'refresh.mjs must call checkRefreshPublishEligibility in main()');
    assert.ok(guard < main.indexOf('acquireRefreshLock('), 'guard must run before the per-repo lock');
    assert.ok(guard < main.indexOf('publishRefreshRun('), 'guard must run before publish');
    assert.match(main, /allowBranchPublish: args\.allowBranchPublish/, 'the CLI flag must reach the guard');
    assert.ok(main.includes('reason: skipReasonFor(eligibility)'),'the skip must be machine-readable on stdout');
  });
});

describe('a git spawn timeout is not a missing ref', () => {
  const TIMEOUT = { error: { code: 'ETIMEDOUT' }, signal: 'SIGTERM', status: null, stdout: '', stderr: '' };
  const hangingRunner = (hangOn) => {
    const real = (dir) => runnerFor(dir);
    return (dir) => (args) => (args.join(' ').includes(hangOn) ? TIMEOUT : real(dir)(args));
  };

  it('timeout on rev-parse of the default branch: git-exec-failed + retry wording, never default-branch-unresolvable', () => {
    const dir = mainRepo('publish-guard-timeout-');
    try {
      const r = assessPublishEligibility({ run: hangingRunner('refs/heads/main')(dir) });
      assert.equal(r.publish, false);
      assert.equal(r.reason, 'git-exec-failed');
      assert.notEqual(r.reason, 'default-branch-unresolvable');
      assert.match(r.detail, /timed out/);
      assert.match(r.detail, /retry/);
      assert.equal(skipReasonFor(r), 'git-exec-failed', 'the stdout skip reason must not read not-default-branch either');
    } finally { rm(dir); }
  });

  it('timeout on symbolic-ref carries through the same way', () => {
    const dir = mainRepo('publish-guard-timeout-sym-');
    try {
      const r = assessPublishEligibility({ run: hangingRunner('refs/remotes/origin/HEAD')(dir) });
      assert.equal(r.reason, 'git-exec-failed');
      assert.match(r.detail, /timed out/);
    } finally { rm(dir); }
  });

  it('CONTROL — a genuinely missing default branch is still default-branch-unresolvable', () => {
    const dir = mainRepo('publish-guard-missing-');
    try {
      makeCheckedGit(() => dir)(['branch', '-q', '-m', 'main', 'trunk']);
      const r = assessPublishEligibility({ run: runnerFor(dir) });
      assert.equal(r.reason, 'default-branch-unresolvable');
      assert.doesNotMatch(r.detail, /timed out/);
    } finally { rm(dir); }
  });

  it('CONTROL — a healthy main publishes', () => {
    const dir = mainRepo('publish-guard-healthy-');
    try {
      const r = assessPublishEligibility({ run: runnerFor(dir) });
      assert.equal(r.publish, true);
      assert.equal(r.reason, 'default-branch');
    } finally { rm(dir); }
  });

  it('skipReasonFor keeps not-default-branch only where it is true', () => {
    assert.equal(skipReasonFor({ reason: 'not-default-branch' }), 'not-default-branch');
    assert.equal(skipReasonFor({ reason: 'detached-off-default-branch' }), 'not-default-branch');
    assert.equal(skipReasonFor({ reason: 'default-branch-unresolvable' }), 'default-branch-unresolvable');
    assert.equal(skipReasonFor({ reason: 'head-unresolvable' }), 'head-unresolvable');
  });
});

describe('makeGitRunner — one retry for a timed-out spawn', () => {
  const TIMEOUT = { error: { code: 'ETIMEDOUT' }, signal: 'SIGTERM', status: null };
  const OK = { status: 0, stdout: 'x' };
  const fakeSpawn = (...results) => { const calls = []; const f = () => { calls.push(1); return results[Math.min(calls.length - 1, results.length - 1)]; }; f.calls = calls; return f; };

  it('retries once after a timeout and returns the second answer', () => {
    const spawn = fakeSpawn(TIMEOUT, OK);
    assert.equal(makeIdentityRunner('.', { spawn })(['status']).status, 0);
    assert.equal(spawn.calls.length, 2);
  });
  it('two timeouts in a row stay a timeout — never an exit status', () => {
    const spawn = fakeSpawn(TIMEOUT, TIMEOUT);
    const res = makeIdentityRunner('.', { spawn })(['status']);
    assert.equal(isSpawnTimeout(res), true);
    assert.equal(spawn.calls.length, 2);
  });
  it('CONTROL — an ordinary non-zero exit is an answer and is NOT retried', () => {
    const spawn = fakeSpawn({ status: 1, stdout: '' }, OK);
    assert.equal(makeIdentityRunner('.', { spawn })(['rev-parse']).status, 1);
    assert.equal(spawn.calls.length, 1);
  });
  it('isSpawnTimeout: ETIMEDOUT or a signal; not a plain exit', () => {
    assert.equal(isSpawnTimeout({ error: { code: 'ETIMEDOUT' } }), true);
    assert.equal(isSpawnTimeout({ signal: 'SIGTERM', status: null }), true);
    assert.equal(isSpawnTimeout({ status: 0, signal: null }), false);
    assert.equal(isSpawnTimeout(null), false);
  });
});

describe('git failing is not a missing ref (beyond timeouts)', () => {
  const FATAL = { status: 128, stdout: '', stderr: 'fatal: not a git repository' };
  const failingRunner = (failOn, res) => (dir) => (args) => (args.join(' ').includes(failOn) ? res : runnerFor(dir)(args));

  it('rev-parse exiting 128 is git-exec-failed, not default-branch-unresolvable', () => {
    const dir = mainRepo('publish-guard-128-');
    try {
      const r = assessPublishEligibility({ run: failingRunner('refs/heads/main', FATAL)(dir) });
      assert.equal(r.reason, 'git-exec-failed');
      assert.match(r.detail, /exit 128/);
    } finally { rm(dir); }
  });

  it('a signal kill says it was killed (and to retry), distinct from the timeout wording', () => {
    const dir = mainRepo('publish-guard-kill-');
    try {
      const r = assessPublishEligibility({ run: failingRunner('refs/heads/main', { error: null, signal: 'SIGKILL', status: null })(dir) });
      assert.equal(r.reason, 'git-exec-failed');
      assert.match(r.detail, /killed by SIGKILL/);
      assert.match(r.detail, /retry/);
    } finally { rm(dir); }
  });
});
