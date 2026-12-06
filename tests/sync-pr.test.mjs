/**
 * @fileoverview `lib/sync-pr.mjs` — the planner's decision table and the
 * executor's command sequence, both against a recorded fake runner. The two
 * rules that carry the design are pinned by name: a receipt-only change earns
 * no PR (else every upstream push spawns a consumer PR), and a checkout that
 * is off its base branch or ahead of origin is refused, never "handled".
 * The fresh-base and refused-push rules are pinned on REAL git in
 * sync-pr-git.test.mjs; here, their pure halves.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  SKIP_REASON, branchNameFor, buildPrText, planConsumerPr, runConsumerPr,
  parseGhAccounts, isRepoNotResolvable, parseSymrefHead, parseFailingTests,
  SUPERSEDE_KEEP_REASON, SUPERSEDE_LIST_LIMIT, parseOpenSyncPrs, parseNameStatus, decideSupersession, supersedeOlderSyncPrs,
  SUPERSEDE_RETRY_SKIP, retrySupersession, supersessionRetryTarget, classifyBundleFreshness,
} from '../scripts/lib/sync-pr.mjs';
import { parseArgs, resolveMergeDecision } from '../scripts/sync-pr.mjs';
import { CONSUMER_REPOS, mergePolicyOf, _internals as registryInternals } from '../scripts/lib/consumer-repos.mjs';
const { mergeRegistries } = registryInternals;
import { RECEIPT_PATH } from '../scripts/lib/sync-receipt.mjs';
import { OWNED_SIDECAR_RELATIVE_PATH, buildOwnedSidecar } from '../scripts/lib/sync-owned-sidecar.mjs';

const SHA = 'cb0903cfaa30eb2d3e87bd42f3f31bb1db850083';
const MANIFEST = { repo: 'Lbstrydom/claude-engineering-skills', commitSha: SHA };
const entry = (p, origPath = null) => ({ status: ' M', path: p, origPath });
const classified = (syncOwned, needsReview = [], extra = {}) => ({
  ok: true, clean: false, syncOwned, needsReview, other: [], manifestFound: true, degraded: false, partial: false, blindTo: [], ...extra,
});
const ORIGIN_SHA = '1e538526d0000000000000000000000000000000';
// The source is at the consumer's stamp and clean unless a case says otherwise (da9a).
const facts = { sourceSha: SHA, sourceDirty: false, baseBranch: 'main', baseSha: ORIGIN_SHA, currentBranch: 'main', aheadCount: 0, behindCount: 0, upstreamChanged: [], branchExists: false };
const plan = (over = {}) => planConsumerPr({
  consumerName: 'wine-cellar-app',
  classified: classified([entry(RECEIPT_PATH), entry('.claude/skills/plan/SKILL.md')]),
  manifest: MANIFEST,
  ...facts,
  ...over,
});

describe('branchNameFor', () => {
  it('is deterministic from the manifest sha, so a re-run cannot open a second PR for the same sync', async () => {
    assert.equal(branchNameFor(SHA), 'chore/sync-cb0903cf');
    assert.equal(branchNameFor(SHA), branchNameFor(SHA));
  });
});

describe('planConsumerPr — decision table', () => {
  it('opens a PR when the tracked surface changed, adding the receipt alongside', async () => {
    const p = plan();
    assert.equal(p.action, 'pr');
    assert.equal(p.branch, 'chore/sync-cb0903cf');
    assert.deepEqual(p.addPaths, ['.claude/skills/plan/SKILL.md', RECEIPT_PATH]);
    assert.deepEqual(p.surface, ['.claude/skills/plan/SKILL.md']);
    assert.match(p.title, /^chore\(sync\): bundle sync from Lbstrydom\/claude-engineering-skills cb0903cf$/);
    assert.equal(p.startPoint, ORIGIN_SHA, 'the branch forks from the fetched origin sha, never "HEAD"');
  });

  it('a receipt-only change earns NO PR (the receipt changes on every sync run)', async () => {
    const p = plan({ classified: classified([entry(RECEIPT_PATH)]) });
    assert.deepEqual(p, { action: 'skip', reason: SKIP_REASON.RECEIPT_ONLY });
  });

  it('the receipt is matched by comparison key, not spelling (Windows case)', async () => {
    const p = plan({ classified: classified([entry(RECEIPT_PATH.toUpperCase())]) });
    assert.equal(p.reason, SKIP_REASON.RECEIPT_ONLY);
  });

  it('the ownership sidecar alone IS surface (it is what makes ownership answerable offline)', async () => {
    const p = plan({ classified: classified([entry(RECEIPT_PATH), entry(OWNED_SIDECAR_RELATIVE_PATH)]) });
    assert.equal(p.action, 'pr');
    assert.deepEqual(p.surface, [OWNED_SIDECAR_RELATIVE_PATH]);
  });

  it('a clean tree, or no sync-owned paths, skips as clean', async () => {
    assert.equal(plan({ classified: classified([]) }).reason, SKIP_REASON.CLEAN);
    assert.equal(plan({ classified: { ...classified([]), clean: true } }).reason, SKIP_REASON.CLEAN);
  });

  it('a clean consumer whose bundle stamp DIFFERS from the source is not "clean": it names the sync to run first (da9a)', async () => {
    const p = plan({ classified: classified([]), sourceSha: 'a'.repeat(40) });
    assert.equal(p.reason, SKIP_REASON.CLEAN_BUNDLE_DIFFERS);
    assert.match(p.detail, /bundle stamp cb0903cf differs from the source aaaaaaaa/);
    assert.match(p.detail, /npm run sync -- --target wine-cellar-app/);
  });

  it('a clean consumer whose stamp cannot be compared is UNVERIFIED, never clean (negative control: a matching clean source stays clean)', async () => {
    for (const over of [{ sourceDirty: true }, { sourceDirty: undefined }, { sourceSha: undefined }, { manifest: { ...MANIFEST, commitSha: 'cb0903cf' } }]) {
      assert.equal(plan({ classified: classified([]), ...over }).reason, SKIP_REASON.CLEAN_UNVERIFIED, JSON.stringify(over));
    }
    assert.equal(plan({ classified: classified([]) }).reason, SKIP_REASON.CLEAN, 'current + clean source still reads clean');
  });

  it('refuses when classification failed or is degraded — never commits on a guess', async () => {
    assert.equal(plan({ classified: { ok: false, error: 'git status failed' } }).reason, SKIP_REASON.UNCLASSIFIABLE);
    assert.equal(plan({ classified: classified([entry('x')], [], { degraded: true }) }).reason, SKIP_REASON.UNCLASSIFIABLE);
  });

  it('refuses without a manifest commitSha (the branch name and PR body need it)', async () => {
    assert.equal(plan({ manifest: null }).reason, SKIP_REASON.NO_MANIFEST);
    assert.equal(plan({ manifest: { commitSha: null } }).reason, SKIP_REASON.NO_MANIFEST);
  });

  it('refuses when the checkout is not on the base branch (a feature branch would leak into the PR)', async () => {
    const p = plan({ currentBranch: 'feat/thing' });
    assert.equal(p.reason, SKIP_REASON.NOT_ON_BASE);
    assert.match(p.detail, /on feat\/thing, expected main/);
  });

  it('refuses when local base is ahead of origin, or the distance is unknown', async () => {
    assert.equal(plan({ aheadCount: 2 }).reason, SKIP_REASON.AHEAD);
    assert.equal(plan({ aheadCount: null }).reason, SKIP_REASON.AHEAD);
    assert.equal(plan({ behindCount: null }).reason, SKIP_REASON.AHEAD);
    assert.equal(plan({ baseSha: null }).reason, SKIP_REASON.AHEAD, 'no fetched base, no plan — never a fall-back to the local branch');
  });

  it('behind origin: proceeds when origin left every synced path alone, from origin\'s sha', async () => {
    const p = plan({ behindCount: 30, upstreamChanged: ['server/app.js', 'docs/x.md'] });
    assert.equal(p.action, 'pr');
    assert.equal(p.startPoint, ORIGIN_SHA);
    assert.equal(p.behindCount, 30);
  });

  it('behind origin: refuses by name when origin changed a path the sync wrote (incident 2026-10-12: the receipt)', async () => {
    const p = plan({ behindCount: 30, upstreamChanged: ['server/app.js', RECEIPT_PATH] });
    assert.equal(p.reason, SKIP_REASON.STALE_BASE_COLLISION);
    assert.match(p.detail, /30 commit\(s\) behind origin\/main/);
    assert.match(p.detail, /\.sync-receipt\.json/);
    assert.doesNotMatch(p.detail, /server\/app\.js/, 'only the colliding paths are named');
  });

  it('behind origin: a collision is matched by comparison key, and covers a rename\'s source and the overrides file', async () => {
    assert.equal(plan({ behindCount: 1, upstreamChanged: ['.CLAUDE/Skills/plan/SKILL.md'] }).reason, SKIP_REASON.STALE_BASE_COLLISION);
    const renamed = classified([entry(RECEIPT_PATH), entry('.claude/skills/new/SKILL.md', '.claude/skills/old/SKILL.md')]);
    assert.equal(plan({ classified: renamed, behindCount: 1, upstreamChanged: ['.claude/skills/old/SKILL.md'] }).reason, SKIP_REASON.STALE_BASE_COLLISION);
    const p = plan({ behindCount: 1, upstreamChanged: ['.sync-overrides.json'] });
    assert.equal(p.reason, SKIP_REASON.STALE_BASE_COLLISION, 'the sync honoured the overrides it saw; origin has since declared others');
  });

  it('refuses when the branch already exists (a prior run, possibly with an open PR)', async () => {
    const p = plan({ branchExists: true });
    assert.equal(p.reason, SKIP_REASON.BRANCH_EXISTS);
    assert.equal(p.detail, 'chore/sync-cb0903cf');
  });

  it('needs-review paths are reported as left behind and never enter the commit', async () => {
    const p = plan({ classified: classified([entry(RECEIPT_PATH), entry('.claude/skills/plan/SKILL.md')], [entry('.audit-loop/expected-schema.json')]) });
    assert.equal(p.action, 'pr');
    assert.deepEqual(p.leftBehind, ['.audit-loop/expected-schema.json']);
    assert.ok(!p.addPaths.includes('.audit-loop/expected-schema.json'));
    assert.match(p.body, /Left uncommitted \(needs review\)/);
  });

  it('a rename contributes BOTH sides to the commit pathspecs and only the destination to add', async () => {
    const p = plan({ classified: classified([entry(RECEIPT_PATH), entry('.claude/skills/new/SKILL.md', '.claude/skills/old/SKILL.md')]) });
    assert.deepEqual(p.addPaths, ['.claude/skills/new/SKILL.md', RECEIPT_PATH]);
    assert.deepEqual(p.commitPathspecs, ['.claude/skills/new/SKILL.md', '.claude/skills/old/SKILL.md', RECEIPT_PATH]);
  });
});

describe('buildPrText', () => {
  it('links the upstream commit and lists every committed path', async () => {
    const t = buildPrText({ repo: 'o/r', commitSha: SHA, surface: ['a.md', 'b.md'], leftBehind: [], consumerName: 'c' });
    assert.match(t.body, new RegExp(`https://github.com/o/r/commit/${SHA}`));
    assert.match(t.body, /- `a.md`\n- `b.md`/);
    assert.doesNotMatch(t.body, /Left uncommitted/);
    assert.match(t.message, /never commits here/);
  });

  it('every body carries an audit statement: \ by default, a pointer to the upstream PRs when given', async () => {
    const t = buildPrText({ repo: 'o/r', commitSha: 'a'.repeat(40), surface: ['x'], leftBehind: [], consumerName: 'c' });
    assert.match(t.body, /^no audit: .{20,}$/m);
    assert.match(t.body, new RegExp('github.com/o/r/commit/' + 'a'.repeat(40)));
    const u = buildPrText({ repo: 'o/r', commitSha: 'b'.repeat(40), surface: ['x'], leftBehind: [], consumerName: 'c', upstreamPrs: [{ number: 9, url: 'https://github.com/o/r/pull/9' }] });
    assert.ok(!/^no audit:/m.test(u.body), 'a pointer replaces the no-audit line, never both');
    assert.match(u.body, /^Audited upstream in: https:\/\/github\.com\/o\/r\/pull\/9$/m);
  });

  it('declares AI-Models: none in the body (matches wine-cellar-app\'s check pattern), never as a commit trailer', async () => {
    const t = buildPrText({ repo: 'o/r', commitSha: SHA, surface: ['a.md'], leftBehind: ['x.md'], consumerName: 'c' });
    // The consumer check greps for a line-anchored `AI-Models:` with tokens ^[a-z][a-z0-9.-]*$.
    assert.match(t.body, /^AI-Models: none$/m);
    assert.doesNotMatch(t.message, /AI-Models/);
  });
});

describe('sync-pr parseArgs', () => {
  const argv = (...a) => ['node', 'sync-pr.mjs', ...a];
  it('reads the flags; --base defaults to null (the remote\'s default branch is asked, not assumed)', async () => {
    assert.deepEqual(parseArgs(argv('--target', 'wine', '--no-merge')), { dryRun: false, mergeFlag: false, baseOverride: null, target: 'wine', leaseFor: 45, leaseWait: 0, ciWindow: 0 });
    assert.equal(parseArgs(argv('--base', 'develop')).baseOverride, 'develop');
  });
  it('options end at `--`: nothing after it is read as a flag (assertKnownFlags already stops there)', async () => {
    assert.deepEqual(parseArgs(argv('--dry-run', '--', '--target', 'wine', '--no-merge', '--base')),
      { dryRun: true, mergeFlag: null, baseOverride: null, target: undefined, leaseFor: 45, leaseWait: 0, ciWindow: 0 });
  });
  it('reads the lease flags as whole numbers within their limits and refuses the rest', () => {
    const p = parseArgs(argv('--lease-for', '60', '--lease-wait', '30', '--ci-window', '25'));
    assert.deepEqual([p.leaseFor, p.leaseWait, p.ciWindow], [60, 30, 25]);
    for (const bad of [['--lease-for', '0'], ['--lease-for', '181'], ['--lease-wait', '721'], ['--ci-window', '181'], ['--lease-for', 'abc'], ['--lease-wait', '-1']]) {
      assert.throws(() => parseArgs(argv(...bad)), /whole number/, bad.join(' '));
    }
  });
});

describe('sync-pr merge decision (registry default, flag override)', () => {
  const argv = (...a) => ['node', 'sync-pr.mjs', ...a];
  it('no flag reads as null (the registry decides); --merge true; both together is refused', () => {
    assert.equal(parseArgs(argv()).mergeFlag, null);
    assert.equal(parseArgs(argv('--merge')).mergeFlag, true);
    assert.throws(() => parseArgs(argv('--merge', '--no-merge')), /contradict/);
  });
  it('the registry entry decides when no flag is passed, and every decision names its source', () => {
    assert.deepEqual(resolveMergeDecision({ mergeFlag: null, entry: { merge: 'manual' } }), { merge: false, source: 'consumer registry (merge: "manual")' });
    assert.deepEqual(resolveMergeDecision({ mergeFlag: null, entry: { merge: 'auto' } }), { merge: true, source: 'consumer registry (merge: "auto")' });
    assert.deepEqual(resolveMergeDecision({ mergeFlag: null, entry: {} }), { merge: true, source: 'default (registry entry sets no merge policy)' });
    assert.deepEqual(resolveMergeDecision({ mergeFlag: true, entry: { merge: 'manual' } }), { merge: true, source: '--merge flag' });
    assert.deepEqual(resolveMergeDecision({ mergeFlag: false, entry: {} }), { merge: false, source: '--no-merge flag' });
  });
  it('an unrecognised merge value fails CLOSED, never reads as auto (whatever built the entry)', () => {
    assert.throws(() => resolveMergeDecision({ mergeFlag: null, entry: { name: 'x', merge: 'manul' } }), /expected one of auto, manual/);
    assert.throws(() => mergePolicyOf({ merge: 'MANUAL' }), /expected one of/);
    assert.equal(mergePolicyOf({}), 'auto');
  });
  it('a local repoint inherits the base entry\'s manual policy unless it declares one; a new local entry has none', () => {
    const base = [{ name: 'wine-cellar-app', alias: 'wine', path: '/a', merge: 'manual' }, { name: 'ai-organiser', alias: 'ai', path: '/b' }];
    const by = (list, alias) => list.find((r) => r.alias === alias);
    // matched by alias, by name, and with an explicit override
    assert.equal(by(mergeRegistries(base, [{ name: 'wine-fork', alias: 'wine', path: '/x' }]), 'wine').merge, 'manual');
    assert.equal(mergeRegistries(base, [{ name: 'wine-cellar-app', alias: 'w2', path: '/x' }]).find((r) => r.name === 'wine-cellar-app').merge, 'manual');
    assert.equal(by(mergeRegistries(base, [{ name: 'wine-cellar-app', alias: 'wine', path: '/x', merge: 'auto' }]), 'wine').merge, 'auto');
    assert.equal(by(mergeRegistries(base, [{ name: 'storyline', alias: 'story', path: '/s' }]), 'story').merge, undefined);
    assert.equal(by(mergeRegistries(base, []), 'wine').path, '/a', 'no local file: the base entry stands');
    // Ambiguity is refused, never resolved by guessing: two local entries repointing one base entry (by alias and by name),
    // two local entries colliding with each other, and one local entry naming two base entries.
    assert.throws(() => mergeRegistries(base, [{ name: 'other', alias: 'wine', path: '/o', merge: 'auto' }, { name: 'wine-cellar-app', alias: 'w2', path: '/w' }]), /repoints "wine", which an earlier local entry already repoints/);
    assert.throws(() => mergeRegistries(base, [{ name: 's1', alias: 'story', path: '/1' }, { name: 's2', alias: 'story', path: '/2' }]), /collides with an earlier local entry/);
    assert.throws(() => mergeRegistries(base, [{ name: 'ai-organiser', alias: 'wine', path: '/x' }]), /matches 2 registered consumers/);
  });
  it('wine is registered as a manual-merge consumer (its coordinator merges its sync PRs)', () => {
    const wine = CONSUMER_REPOS.find((r) => r.alias === 'wine');
    assert.ok(wine, 'wine is registered');
    assert.equal(mergePolicyOf(wine), 'manual');
  });
});

describe('parseSymrefHead', () => {
  it('reads the default branch out of `ls-remote --symref origin HEAD`', async () => {
    assert.equal(parseSymrefHead('ref: refs/heads/main\tHEAD\n1e538526d\tHEAD\n'), 'main');
    assert.equal(parseSymrefHead('ref: refs/heads/release/v2\tHEAD\r\nabc\tHEAD\r\n'), 'release/v2');
    assert.equal(parseSymrefHead('1e538526d\tHEAD\n'), null, 'no symref advertised');
    assert.equal(parseSymrefHead(''), null);
  });
});

describe('parseFailingTests', () => {
  it('vitest: the FAIL summary lines, ANSI-coloured, each once — never the bare summary count', async () => {
    const text = [
      ' \x1b[31m×\x1b[39m receipt > keeps both events 4ms',
      ' \x1b[41m FAIL \x1b[49m tests/unit/receipt.test.js > receipt > keeps both events',
      ' FAIL  tests/unit/budget.test.js > domainBudgets > tests line',
      ' FAIL  tests/unit/budget.test.js > domainBudgets > tests line',
      '      Tests  2 failed | 19805 passed (19807)',
    ].join('\n');
    assert.deepEqual(parseFailingTests(text), [
      'tests/unit/receipt.test.js > receipt > keeps both events',
      'tests/unit/budget.test.js > domainBudgets > tests line',
    ]);
  });

  it('node:test tap, jest, and per-test marks', async () => {
    assert.deepEqual(parseFailingTests('ok 1 - a\nnot ok 2 - writes the receipt # TODO\n'), ['writes the receipt']);
    assert.deepEqual(parseFailingTests('  ● Console\n  ● Sync › keeps order\n'), ['Sync › keeps order']);
    assert.deepEqual(parseFailingTests('✖ keeps order (3.2ms)\n✔ other (1ms)\n'), ['keeps order']);
  });

  it('jest: the `●` test names win over the file-level `FAIL path` header printed above them', async () => {
    const text = [
      'FAIL tests/receipt.test.js',
      '  Receipt',
      '    ✕ keeps both events (5 ms)',
      '    ✓ rotates (1 ms)',
      '  ● Receipt › keeps both events',
      '    expect(received).toBe(expected)',
      'Tests:       1 failed, 1 passed, 2 total',
    ].join('\n');
    assert.deepEqual(parseFailingTests(text), ['Receipt › keeps both events']);
  });

  it('a hook running two runners lists BOTH runners\' failures, each once', async () => {
    const text = [
      '   × receipt > keeps both events 4ms',
      ' FAIL  tests/unit/receipt.test.js > receipt > keeps both events',
      '      Tests  1 failed | 30 passed (31)',
      '✖ guard › rejects stale base (2.1ms)',
      '✖ guard › rejects stale base (2.1ms)',
      'ℹ fail 1',
    ].join('\n');
    assert.deepEqual(parseFailingTests(text), [
      'tests/unit/receipt.test.js > receipt > keeps both events',
      'guard › rejects stale base',
    ]);
  });

  it('a file-level FAIL alone (suite failed to load) still names the file', async () => {
    assert.deepEqual(parseFailingTests(' FAIL  tests/broken.test.js [ tests/broken.test.js ]\nError: Cannot find module'),
      ['tests/broken.test.js [ tests/broken.test.js ]']);
  });

  it('nothing parseable is an empty list (the caller then says so and points at the log)', async () => {
    assert.deepEqual(parseFailingTests('error: failed to push some refs\n Tests  2 failed | 5 passed'), []);
    assert.deepEqual(parseFailingTests(undefined), []);
  });
});

describe('gh account fallback helpers', () => {
  it('parses `gh auth status` into accounts with the active flag', async () => {
    const text = [
      'github.com',
      '  ✓ Logged in to github.com account work-user (keyring)',
      '  - Active account: true',
      '  - Git operations protocol: https',
      '  ✓ Logged in to github.com account home-user (keyring)',
      '  - Active account: false',
    ].join('\n');
    assert.deepEqual(parseGhAccounts(text), [
      { host: 'github.com', login: 'work-user', active: true },
      { host: 'github.com', login: 'home-user', active: false },
    ]);
  });

  it('only a repo-not-visible failure is retryable with another account', async () => {
    assert.equal(isRepoNotResolvable("GraphQL: Could not resolve to a Repository with the name 'o/r'. (repository)"), true);
    assert.equal(isRepoNotResolvable('gh: Not Found (HTTP 404)'), true);
    assert.equal(isRepoNotResolvable('pull request create failed: validation failed'), false);
    assert.equal(isRepoNotResolvable(''), false);
  });
});

/**
 * Recording runner: `script` maps a `cmd args…` prefix to a response. With no
 * open PRs scripted, `gh pr list` answers an empty list — the common case.
 */
function fakeRunner(script = {}) {
  const calls = [];
  const full = { 'gh pr list': { stdout: '[]' }, ...script };
  const run = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, input: opts.input });
    const key = Object.keys(full).find((k) => `${cmd} ${args.join(' ')}`.startsWith(k));
    const r = key ? full[key] : {};
    return { status: 0, stdout: '', stderr: '', ...r };
  };
  return { run, calls };
}
const prPlan = plan();
const exec = (run, over = {}) => runConsumerPr({
  plan: prPlan, repoRoot: 'C:/consumer', baseBranch: 'main', currentBranch: 'main', merge: true, run, ...over,
});
const gitArgs = (c) => c.args.filter((a) => a !== '--literal-pathspecs' && a !== '-C' && a !== 'C:/consumer');

describe('runConsumerPr — step-wise cancellation (plan D7: a signal can only be handled BETWEEN synchronous steps)', () => {
  /** A runner that aborts `ac` as soon as it sees `trigger`, as a caught SIGTERM would between two steps. */
  const abortingRunner = (ac, trigger) => {
    const { run, calls } = fakeRunner({ 'gh pr create': { stdout: 'https://github.com/o/r/pull/7\n' } });
    const wrapped = (cmd, args, opts) => { const r = run(cmd, args, opts); if (`${cmd} ${args.join(' ')}`.includes(trigger)) ac.abort(); return r; };
    return { run: wrapped, calls };
  };
  const verbs = (calls) => calls.map((c) => (c.cmd === 'git' ? gitArgs(c)[0] : `gh ${c.args[1]}`));

  it('aborted before anything runs: no git or gh call at all', async () => {
    const ac = new AbortController(); ac.abort();
    const { run, calls } = fakeRunner();
    const r = await exec(run, { signal: ac.signal });
    assert.equal(r.ok, false);
    assert.equal(r.step, 'aborted');
    assert.equal(r.pushed, false);
    assert.deepEqual(calls, []);
  });
  it('aborted after the commit: it stops BEFORE the push, switches back, and says nothing reached the remote', async () => {
    const ac = new AbortController();
    const { run, calls } = abortingRunner(ac, 'commit -q');
    const r = await exec(run, { signal: ac.signal });
    assert.equal(r.step, 'aborted');
    assert.equal(r.pushed, false);
    assert.ok(!verbs(calls).includes('push'), verbs(calls).join(','));
    assert.equal(verbs(calls).at(-1), 'switch', 'the checkout is put back where it was');
  });
  it('aborted after the push: it stops before the PR is created and says the branch IS on the remote', async () => {
    const ac = new AbortController();
    const { run, calls } = abortingRunner(ac, 'push -u');
    const r = await exec(run, { signal: ac.signal });
    assert.equal(r.step, 'aborted');
    assert.equal(r.pushed, true);
    assert.ok(!verbs(calls).includes('gh create'), 'no PR after the abort');
  });
  it('an AbortSignal that never fires changes nothing', async () => {
    const { run } = fakeRunner({ 'gh pr create': { stdout: 'https://github.com/o/r/pull/7\n' } });
    const r = await exec(run, { signal: new AbortController().signal });
    assert.equal(r.ok, true);
  });
});

describe('runConsumerPr — command sequence', () => {
  it('switch -c <origin sha> → add → commit (scoped) → push → pr create → merge --auto → switch back', async () => {
    const { run, calls } = fakeRunner({ 'gh pr create': { stdout: 'https://github.com/o/r/pull/7\n' } });
    const r = await exec(run);
    assert.equal(r.ok, true);
    assert.equal(r.url, 'https://github.com/o/r/pull/7');
    assert.equal(r.merged, 'armed');
    const seq = calls.map((c) => (c.cmd === 'git' ? gitArgs(c).slice(0, 2).join(' ') : `${c.cmd} ${c.args.slice(0, 2).join(' ')}`));
    assert.deepEqual(seq, ['switch --no-track', 'add --', 'commit -q', 'push -u', 'gh pr create', 'gh pr list', 'gh pr merge', 'switch main']);
    assert.deepEqual(gitArgs(calls[0]), ['switch', '--no-track', '-c', 'chore/sync-cb0903cf', ORIGIN_SHA]);
    const commit = calls.find((c) => gitArgs(c)[0] === 'commit');
    assert.deepEqual(gitArgs(commit).slice(-3), ['--', '.claude/skills/plan/SKILL.md', RECEIPT_PATH]);
    const create = calls.find((c) => c.cmd === 'gh' && c.args[1] === 'create');
    assert.equal(create.input, prPlan.body, 'the body travels on stdin, never argv');
    const merge = calls.find((c) => c.cmd === 'gh' && c.args[1] === 'merge');
    assert.deepEqual(merge.args, ['pr', 'merge', 'https://github.com/o/r/pull/7', '--auto', '--squash', '--delete-branch']);
  });

  it('--literal-pathspecs rides ONLY add and commit — as a global flag it leaks GIT_LITERAL_PATHSPECS into the consumer hook (first live run, ai-organiser)', async () => {
    const { run, calls } = fakeRunner({ 'gh pr create': { stdout: 'https://github.com/o/r/pull/7\n' } });
    await exec(run);
    const literal = calls.filter((c) => c.cmd === 'git' && c.args[0] === '--literal-pathspecs').map((c) => gitArgs(c)[0]);
    const plain = calls.filter((c) => c.cmd === 'git' && c.args[0] !== '--literal-pathspecs').map((c) => gitArgs(c)[0]);
    assert.deepEqual(literal, ['add', 'commit']);
    assert.deepEqual(plain, ['switch', 'push', 'switch']);
  });

  it('--no-merge opens the PR and stops', async () => {
    const { run, calls } = fakeRunner({ 'gh pr create': { stdout: 'https://github.com/o/r/pull/8\n' } });
    const r = await exec(run, { merge: false });
    assert.equal(r.merged, 'skipped');
    assert.ok(!calls.some((c) => c.cmd === 'gh' && c.args[1] === 'merge'));
  });

  it('a push failure (consumer hook rejected) switches the checkout back and names the step', async () => {
    const { run, calls } = fakeRunner({ 'git -C C:/consumer push': { status: 1, stderr: '[pre-push] unit tests failed' } });
    const r = await exec(run);
    assert.equal(r.ok, false);
    assert.equal(r.step, 'push');
    assert.match(r.error, /unit tests failed/);
    assert.deepEqual(gitArgs(calls.at(-1)), ['switch', 'main']);
    assert.ok(!calls.some((c) => c.cmd === 'gh'), 'no PR attempted after a failed push');
    assert.equal(r.pushLog, undefined, 'no log directory given, no log written');
  });

  it('a push whose runner reported a spawn error still logs the partial output, not the error message alone', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-pr-log-'));
    try {
      const { run } = fakeRunner({
        'git -C C:/consumer push': { status: null, error: new Error('spawnSync git ENOBUFS'), stderr: ' FAIL  t.test.js > s > late failure\n', stdout: '' },
      });
      const r = await exec(run, { pushLogDir: dir, consumerName: 'wine-cellar-app' });
      assert.equal(r.step, 'push');
      assert.match(r.error, /ENOBUFS/);
      const text = fs.readFileSync(r.pushLog.logPath, 'utf-8');
      assert.match(text, /\[spawn error\] spawnSync git ENOBUFS/);
      assert.match(text, /late failure/, 'the output that did come back is kept');
      assert.deepEqual(r.pushLog.failingTests, ['t.test.js > s > late failure']);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });

  it('a failed switch -c leaves the checkout alone and does nothing else', async () => {
    const { run, calls } = fakeRunner({ 'git -C C:/consumer switch --no-track -c': { status: 128, stderr: 'fatal: a branch named x already exists' } });
    const r = await exec(run);
    assert.equal(r.ok, false);
    assert.equal(r.step, 'switch -c');
    assert.equal(calls.length, 1);
  });

  it('auto-merge refusal is a warning, not a failure — the PR stays open', async () => {
    const { run } = fakeRunner({
      'gh pr create': { stdout: 'https://github.com/o/r/pull/9\n' },
      'gh pr merge': { status: 1, stderr: 'auto-merge is not allowed for this repository' },
    });
    const r = await exec(run);
    assert.equal(r.ok, true);
    assert.equal(r.merged, 'not-armed');
    assert.match(r.warnings[0], /Allow auto-merge/);
  });

  it('retries gh with another signed-in account when the active one cannot see the repo, then restores it', async () => {
    let switched = null;
    const calls = [];
    const run = (cmd, args, opts = {}) => {
      calls.push({ cmd, args });
      if (cmd === 'gh' && args[0] === 'auth' && args[1] === 'status') {
        return { status: 0, stdout: '', stderr: '  ✓ Logged in to github.com account work (keyring)\n  - Active account: true\n  ✓ Logged in to github.com account home (keyring)\n  - Active account: false\n' };
      }
      if (cmd === 'gh' && args[0] === 'auth' && args[1] === 'switch') { switched = args[3]; return { status: 0, stdout: '', stderr: '' }; }
      if (cmd === 'gh' && args[1] === 'create') {
        return switched === 'home'
          ? { status: 0, stdout: 'https://github.com/home/r/pull/1\n', stderr: '' }
          : { status: 1, stdout: '', stderr: "GraphQL: Could not resolve to a Repository with the name 'home/r'. (repository)" };
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    const r = await exec(run);
    assert.equal(r.ok, true);
    assert.equal(r.url, 'https://github.com/home/r/pull/1');
    const switches = calls.filter((c) => c.cmd === 'gh' && c.args[1] === 'switch').map((c) => c.args[3]);
    assert.deepEqual(switches, ['home', 'work'], 'switched to the other account for the call, then restored the original');
    const merge = calls.find((c) => c.cmd === 'gh' && c.args[1] === 'merge');
    const restoreIdx = calls.findIndex((c) => c.cmd === 'gh' && c.args[1] === 'switch' && c.args[3] === 'work');
    assert.ok(calls.indexOf(merge) < restoreIdx, 'merge ran under the account that can see the repo');
  });
});

// ── Supersession (upstream 2f933809): two sync PRs open at once for one
// consumer both prepend to .sync-receipt.json, so the second to merge is
// DIRTY. Opening a newer sync PR closes the older one — but only one whose
// replacement git EVIDENCE proves, never on its branch name alone.
const OLD_SHA = 'aaaa1111bbbb2222cccc3333dddd4444eeee5555';
const OLD_BRANCH = 'chore/sync-aaaa1111';
const OLD_HEAD = 'b'.repeat(40);
const MERGE_BASE = 'c'.repeat(40);
const REPO = 'Lbstrydom/claude-engineering-skills';
const prRecord = (over = {}) => ({
  number: 5, url: 'https://github.com/o/r/pull/5', headRefName: OLD_BRANCH, baseRefName: 'main',
  isCrossRepository: false, headRefOid: OLD_HEAD, ...over,
});
const receiptOf = (commitSha, repo = REPO) => JSON.stringify({
  version: 2, olderSyncsDropped: 0, recentSyncs: [{ syncedAt: '2026-10-11T12:00:00.000Z', source: { repo, commitSha } }],
});
const sidecarOf = (paths) => JSON.stringify(buildOwnedSidecar(paths));
const SKILL_PATH = '.claude/skills/plan/SKILL.md';
const goodEvidence = (over = {}) => ({
  fetchedOid: OLD_HEAD, commitCount: 1, changes: [{ status: 'M', path: SKILL_PATH }, { status: 'M', path: RECEIPT_PATH }],
  headSidecar: buildOwnedSidecar([SKILL_PATH]), baseSidecar: null,
  receiptEntry: { syncedAt: '2026-10-11T12:00:00.000Z', source: { repo: REPO, commitSha: OLD_SHA } },
  ancestry: 'yes', ...over,
});
const CTX = { baseBranch: 'main', repo: REPO };

describe('parseOpenSyncPrs — the gh list is validated, never trusted', () => {
  it('keeps sync-shaped records, ignores other heads, and excludes the new PR\'s own branch', async () => {
    const text = JSON.stringify([
      prRecord(),
      prRecord({ number: 6, headRefName: 'feature/x' }),
      prRecord({ number: 7, headRefName: 'chore/sync-handmade' }),
      prRecord({ number: 8, headRefName: 'chore/sync-cb0903cf' }),
    ]);
    const r = parseOpenSyncPrs(text, { excludeBranch: 'chore/sync-cb0903cf' });
    assert.deepEqual(r.records.map((x) => x.number), [5]);
    assert.deepEqual(r.invalid, []);
    assert.equal(r.full, false);
  });

  it('a sync-shaped record with a malformed field is INVALID (kept open), not dropped and not closed', async () => {
    const bad = [
      prRecord({ number: '5' }),
      prRecord({ number: 0 }),
      prRecord({ headRefOid: 'abc' }),
      prRecord({ isCrossRepository: 'false' }),
      prRecord({ baseRefName: null }),
    ];
    const r = parseOpenSyncPrs(JSON.stringify(bad), { excludeBranch: 'x' });
    assert.equal(r.records.length, 0);
    assert.equal(r.invalid.length, 5);
  });

  it('unparseable or non-array output is null — an unread list is never an empty one', async () => {
    assert.equal(parseOpenSyncPrs('', {}), null);
    assert.equal(parseOpenSyncPrs('not json', {}), null);
    assert.equal(parseOpenSyncPrs('{"a":1}', {}), null);
    assert.deepEqual(parseOpenSyncPrs('[]', {}), { records: [], invalid: [], full: false });
  });

  it('a page that hit the limit is flagged full (discovery may be incomplete)', async () => {
    const many = Array.from({ length: SUPERSEDE_LIST_LIMIT }, (_, i) => prRecord({ number: i + 1, headRefName: `feature/${i}` }));
    assert.equal(parseOpenSyncPrs(JSON.stringify(many), {}).full, true);
  });
});

describe('parseNameStatus', () => {
  it('reads -z status/path pairs; a malformed stream is null, never a short list', async () => {
    assert.deepEqual(parseNameStatus('M\0a.md\0D\0b c.md\0'), [{ status: 'M', path: 'a.md' }, { status: 'D', path: 'b c.md' }]);
    assert.deepEqual(parseNameStatus(''), []);
    assert.equal(parseNameStatus('M\0a.md\0D\0'), null);
  });
});

describe('decideSupersession — decision table', () => {
  // The decision sees PARSED records (`branch`), as parseOpenSyncPrs returns them.
  const keep = (record, evidence) => decideSupersession({ ...record, branch: record.headRefName }, evidence, CTX);
  it('supersedes a pure older sync PR', async () => {
    assert.deepEqual(keep(prRecord(), goodEvidence()), { supersede: true });
  });
  it('a fork or another base is not ours', async () => {
    assert.equal(keep(prRecord({ isCrossRepository: true }), goodEvidence()).reason, SUPERSEDE_KEEP_REASON.NOT_OURS);
    assert.equal(keep(prRecord({ baseRefName: 'develop' }), goodEvidence()).reason, SUPERSEDE_KEEP_REASON.NOT_OURS);
  });
  it('no evidence, or a head that is not the listed one, is evidence-unavailable', async () => {
    assert.equal(keep(prRecord(), null).reason, SUPERSEDE_KEEP_REASON.EVIDENCE_UNAVAILABLE);
    assert.equal(keep(prRecord(), goodEvidence({ fetchedOid: 'd'.repeat(40) })).reason, SUPERSEDE_KEEP_REASON.EVIDENCE_UNAVAILABLE);
    assert.equal(keep(prRecord(), goodEvidence({ changes: null })).reason, SUPERSEDE_KEEP_REASON.EVIDENCE_UNAVAILABLE);
  });
  it('a second commit is hand-edited', async () => {
    const r = keep(prRecord(), goodEvidence({ commitCount: 2 }));
    assert.equal(r.reason, SUPERSEDE_KEEP_REASON.HAND_EDITED);
    assert.match(r.detail, /2 commits/);
  });
  it('a changed file outside the sync-owned set is hand-edited, and named', async () => {
    const r = keep(prRecord(), goodEvidence({ changes: [{ status: 'M', path: SKILL_PATH }, { status: 'M', path: 'src/app.js' }] }));
    assert.equal(r.reason, SUPERSEDE_KEEP_REASON.HAND_EDITED);
    assert.match(r.detail, /src\/app\.js/);
  });
  it('a file the PR\'s own sync retired (a DELETION) is owned via the merge-base sidecar (final-gate G1)', async () => {
    const ev = goodEvidence({ changes: [{ status: 'D', path: '.claude/skills/old/SKILL.md' }, { status: 'M', path: RECEIPT_PATH }], baseSidecar: buildOwnedSidecar(['.claude/skills/old/SKILL.md']) });
    assert.deepEqual(keep(prRecord(), ev), { supersede: true });
  });
  it('the merge-base sidecar never authorises a CHANGE to a path the PR\'s own sidecar dropped (audit R1 H1)', async () => {
    for (const status of ['M', 'A']) {
      const ev = goodEvidence({ changes: [{ status, path: '.claude/skills/old/SKILL.md' }], baseSidecar: buildOwnedSidecar(['.claude/skills/old/SKILL.md']) });
      assert.equal(keep(prRecord(), ev).reason, SUPERSEDE_KEEP_REASON.HAND_EDITED, status);
    }
  });
  it('the receipt and the sidecar themselves are always sync-owned, matched by comparison key', async () => {
    const ev = goodEvidence({ changes: [{ status: 'M', path: RECEIPT_PATH.toUpperCase() }, { status: 'M', path: OWNED_SIDECAR_RELATIVE_PATH }] });
    assert.deepEqual(keep(prRecord(), ev), { supersede: true });
  });
  it('no usable sidecar at the head is ownership-unknown', async () => {
    assert.equal(keep(prRecord(), goodEvidence({ headSidecar: null })).reason, SUPERSEDE_KEEP_REASON.OWNERSHIP_UNKNOWN);
  });
  it('the receipt must attest a full bundle sha matching the branch, from the producing repo', async () => {
    for (const receiptEntry of [
      null,
      { syncedAt: 'x', source: { repo: REPO, commitSha: 'f'.repeat(40) } },
      { syncedAt: 'x', source: { repo: REPO, commitSha: 'aaaa1111' } },
      { syncedAt: 'x', source: { repo: 'someone/else', commitSha: OLD_SHA } },
    ]) {
      assert.equal(keep(prRecord(), goodEvidence({ receiptEntry })).reason, SUPERSEDE_KEEP_REASON.PROVENANCE_MISMATCH, JSON.stringify(receiptEntry));
    }
  });
  it('a bundle that is not strictly older is kept — the NEW PR may be the stale one', async () => {
    assert.equal(keep(prRecord(), goodEvidence({ ancestry: 'no' })).reason, SUPERSEDE_KEEP_REASON.NOT_OLDER);
    assert.equal(keep(prRecord(), goodEvidence({ ancestry: 'equal' })).reason, SUPERSEDE_KEEP_REASON.NOT_OLDER);
    assert.equal(keep(prRecord(), goodEvidence({ ancestry: 'unknown' })).reason, SUPERSEDE_KEEP_REASON.BUNDLE_ORDER_UNKNOWN);
  });
});

/** Every git/gh answer an older, pure sync PR #5 produces. */
const supersedeScript = (over = {}) => ({
  'gh pr list': { stdout: JSON.stringify([prRecord(), prRecord({ number: 6, headRefName: 'feature/x' })]) },
  'git -C C:/consumer fetch': {},
  'git -C C:/consumer rev-parse --verify --quiet refs/remotes/origin/chore/sync-aaaa1111': { stdout: `${OLD_HEAD}\n` },
  'git -C C:/consumer rev-list --count': { stdout: '1\n' },
  'git -C C:/consumer merge-base': { stdout: `${MERGE_BASE}\n` },
  'git -C C:/consumer diff --name-status': { stdout: `M\0${SKILL_PATH}\0M\0${RECEIPT_PATH}\0` },
  [`git -C C:/consumer show ${OLD_HEAD}:${OWNED_SIDECAR_RELATIVE_PATH}`]: { stdout: sidecarOf([SKILL_PATH]) },
  [`git -C C:/consumer show ${MERGE_BASE}:${OWNED_SIDECAR_RELATIVE_PATH}`]: { status: 128, stderr: 'fatal: path does not exist' },
  [`git -C C:/consumer show ${OLD_HEAD}:${RECEIPT_PATH}`]: { stdout: receiptOf(OLD_SHA) },
  'gh pr view 5': { stdout: JSON.stringify({ state: 'OPEN', headRefOid: OLD_HEAD, baseRefName: 'main', isCrossRepository: false }) },
  'gh pr view https://github.com/o/r/pull/7': { stdout: JSON.stringify({ state: 'OPEN', headRefOid: 'f'.repeat(40), baseRefName: 'main', isCrossRepository: false }) },
  'gh pr create': { stdout: 'https://github.com/o/r/pull/7\n' },
  ...over,
});
const olderAncestry = (a, b) => (a === OLD_SHA && b === SHA ? 'yes' : 'unknown');

describe('runConsumerPr — supersedes an older open sync PR', () => {
  it('closes the older sync PR after creating the new one and before arming its merge; never deletes or merges it', async () => {
    const { run, calls } = fakeRunner(supersedeScript());
    const r = await exec(run, { ancestry: olderAncestry });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.supersede.status, 'complete');
    assert.deepEqual(r.supersede.superseded.map((p) => p.number), [5]);
    const gh = calls.filter((c) => c.cmd === 'gh').map((c) => c.args.slice(0, 2).join(' '));
    assert.deepEqual(gh, ['pr create', 'pr list', 'pr view', 'pr view', 'pr close', 'run list', 'pr merge']);
    assert.equal(calls.filter((c) => c.cmd === 'gh' && c.args[1] === 'view')[0].args[2], 'https://github.com/o/r/pull/7', 'the successor is confirmed open first');
    const close = calls.find((c) => c.cmd === 'gh' && c.args[1] === 'close');
    assert.equal(close.args[2], '5');
    assert.ok(!close.args.includes('--delete-branch'), 'the branch is kept, so the PR can be reopened');
    assert.match(close.args[close.args.indexOf('--comment') + 1], /Superseded by https:\/\/github\.com\/o\/r\/pull\/7/);
    const merge = calls.find((c) => c.cmd === 'gh' && c.args[1] === 'merge');
    assert.ok(merge.args.includes('https://github.com/o/r/pull/7'), 'only the NEW PR is ever merged');
  });

  it('cancels the queued and in-progress CI runs, never a finished one (fb1cb13e)', async () => {
    const runs = [{ databaseId: 11, status: 'in_progress', headSha: OLD_HEAD }, { databaseId: 12, status: 'queued', headSha: OLD_HEAD }, { databaseId: 13, status: 'completed', headSha: OLD_HEAD },
      { databaseId: 14, status: 'queued', headSha: 'f'.repeat(40) }]; // 14: same branch name elsewhere / another head - never ours to cancel
    const { run, calls } = fakeRunner(supersedeScript({ 'gh run list': { stdout: JSON.stringify(runs) } }));
    const r = await exec(run, { ancestry: olderAncestry });
    assert.equal(r.supersede.status, 'complete');
    assert.deepEqual(r.supersede.cancelledRuns.map((c) => c.runId), [11, 12]);
    const cancels = calls.filter((c) => c.cmd === 'gh' && c.args[1] === 'cancel').map((c) => c.args[2]);
    assert.deepEqual(cancels, ['11', '12']);
    const list = calls.find((c) => c.cmd === 'gh' && c.args[1] === 'list' && c.args[0] === 'run');
    assert.equal(list.args[list.args.indexOf('--branch') + 1], 'chore/sync-aaaa1111', 'runs are listed by the closed PR branch');
    const order = calls.filter((c) => c.cmd === 'gh').map((c) => c.args.slice(0, 2).join(' '));
    assert.ok(order.indexOf('pr close') < order.indexOf('run cancel'), 'cancel only after the close');
  });

  it('a run that will not cancel is a warning naming the manual command; the supersession still completes', async () => {
    const { run } = fakeRunner(supersedeScript({ 'gh run list': { stdout: JSON.stringify([{ databaseId: 11, status: 'in_progress', headSha: OLD_HEAD }]) }, 'gh run cancel': { status: 1, stderr: 'HTTP 403' } }));
    const r = await exec(run, { ancestry: olderAncestry });
    assert.equal(r.supersede.status, 'complete');
    assert.deepEqual(r.supersede.cancelledRuns, []);
    assert.ok(r.supersede.warnings.some((w) => /gh run cancel 11/.test(w)));
  });

  it('a PR that is KEPT open has its CI left alone', async () => {
    const { run, calls } = fakeRunner(supersedeScript());
    await exec(run, { ancestry: () => 'no' });
    assert.ok(!calls.some((c) => c.cmd === 'gh' && c.args[0] === 'run'));
  });

  it('nothing is superseded when no older sync PR is open', async () => {
    const { run, calls } = fakeRunner({ 'gh pr create': { stdout: 'https://github.com/o/r/pull/7\n' } });
    const r = await exec(run, { ancestry: olderAncestry });
    assert.equal(r.ok, true);
    assert.deepEqual(r.supersede, { status: 'none', superseded: [], kept: [], cancelledRuns: [], warnings: [] });
    assert.ok(!calls.some((c) => c.cmd === 'gh' && ['view', 'close'].includes(c.args[1])));
  });

  it('--no-merge still supersedes, and still merges nothing', async () => {
    const { run, calls } = fakeRunner(supersedeScript());
    const r = await exec(run, { ancestry: olderAncestry, merge: false });
    assert.deepEqual(r.supersede.superseded.map((p) => p.number), [5]);
    assert.ok(!calls.some((c) => c.cmd === 'gh' && c.args[1] === 'merge'));
  });

  it('a head that moved between evidence and close is kept (changed-before-close)', async () => {
    const { run, calls } = fakeRunner(supersedeScript({ 'gh pr view 5': { stdout: JSON.stringify({ state: 'OPEN', headRefOid: 'e'.repeat(40), baseRefName: 'main', isCrossRepository: false }) } }));
    const r = await exec(run, { ancestry: olderAncestry });
    assert.equal(r.supersede.status, 'partial');
    assert.equal(r.supersede.kept[0].reason, SUPERSEDE_KEEP_REASON.CHANGED_BEFORE_CLOSE);
    assert.ok(!calls.some((c) => c.cmd === 'gh' && c.args[1] === 'close'));
  });

  it('a newer open sync PR is kept, and the warning says this one may be stale', async () => {
    const { run } = fakeRunner(supersedeScript());
    const r = await exec(run, { ancestry: () => 'no' });
    assert.equal(r.supersede.kept[0].reason, SUPERSEDE_KEEP_REASON.NOT_OLDER);
    assert.ok(r.warnings.some((w) => /#5/.test(w) && /stale/.test(w)), r.warnings.join('\n'));
  });

  it('a successor that is no longer open supersedes nothing', async () => {
    const { run, calls } = fakeRunner(supersedeScript({
      'gh pr view https://github.com/o/r/pull/7': { stdout: JSON.stringify({ state: 'CLOSED', headRefOid: 'f'.repeat(40), baseRefName: 'main', isCrossRepository: false }) },
    }));
    const r = await exec(run, { ancestry: olderAncestry, merge: false });
    assert.equal(r.supersede.kept[0].reason, SUPERSEDE_KEEP_REASON.SUCCESSOR_UNAVAILABLE);
    assert.ok(!calls.some((c) => c.cmd === 'gh' && c.args[1] === 'close'));
  });

  it('a PR retargeted to another base between evidence and close is kept (the same decision, re-applied)', async () => {
    const { run, calls } = fakeRunner(supersedeScript({
      'gh pr view 5': { stdout: JSON.stringify({ state: 'OPEN', headRefOid: OLD_HEAD, baseRefName: 'release', isCrossRepository: false }) },
    }));
    const r = await exec(run, { ancestry: olderAncestry, merge: false });
    assert.equal(r.supersede.kept[0].reason, SUPERSEDE_KEEP_REASON.CHANGED_BEFORE_CLOSE);
    assert.ok(!calls.some((c) => c.cmd === 'gh' && c.args[1] === 'close'));
  });

  it('auto-merge is WITHHELD while another sync PR may still be open (audit R1 H5)', async () => {
    for (const [label, over, ancestry] of [
      ['newer PR open', {}, () => 'no'],
      ['close failed', { 'gh pr close 5': { status: 1, stderr: 'boom' } }, olderAncestry],
      ['list failed', { 'gh pr list': { status: 1, stderr: 'HTTP 502' } }, olderAncestry],
    ]) {
      const { run, calls } = fakeRunner(supersedeScript(over));
      const r = await exec(run, { ancestry });
      assert.equal(r.ok, true, label);
      assert.equal(r.merged, 'not-armed', label);
      assert.ok(!calls.some((c) => c.cmd === 'gh' && c.args[1] === 'merge'), `${label}: no merge is ever issued`);
      assert.ok(r.warnings.some((w) => /auto-merge withheld/.test(w)), label);
    }
  });

  it('a list failure is a warning — the new PR still opened, ok:true', async () => {
    const { run } = fakeRunner(supersedeScript({ 'gh pr list': { status: 1, stderr: 'HTTP 502' } }));
    const r = await exec(run, { ancestry: olderAncestry });
    assert.equal(r.ok, true);
    assert.equal(r.supersede.status, 'failed');
    assert.ok(r.warnings.some((w) => /HTTP 502/.test(w)));
  });

  it('a failed close is partial, and the warning carries the exact command to finish by hand', async () => {
    const { run } = fakeRunner(supersedeScript({ 'gh pr close 5': { status: 1, stderr: 'GraphQL: something broke' } }));
    const r = await exec(run, { ancestry: olderAncestry });
    assert.equal(r.ok, true);
    assert.equal(r.supersede.status, 'partial');
    assert.equal(r.supersede.kept[0].reason, SUPERSEDE_KEEP_REASON.CLOSE_FAILED);
    assert.ok(r.warnings.some((w) => w.includes('gh pr close 5 --comment')), r.warnings.join('\n'));
  });
});

describe('supersedeOlderSyncPrs — exported for a retry path', () => {
  it('reports incomplete discovery when the list hit its limit, still deciding what it found', async () => {
    const many = [prRecord(), ...Array.from({ length: SUPERSEDE_LIST_LIMIT - 1 }, (_, i) => prRecord({ number: 100 + i, headRefName: `feature/${i}` }))];
    const { run } = fakeRunner(supersedeScript({ 'gh pr list': { stdout: JSON.stringify(many) } }));
    const gh = (args) => run('gh', args);
    const r = supersedeOlderSyncPrs({
      gh, run, ancestry: olderAncestry, repoRoot: 'C:/consumer', repo: REPO, baseBranch: 'main', baseSha: ORIGIN_SHA,
      newBranch: 'chore/sync-cb0903cf', newBundleSha: SHA, newUrl: 'https://github.com/o/r/pull/7',
    });
    assert.equal(r.status, 'incomplete-discovery');
    assert.deepEqual(r.superseded.map((p) => p.number), [5]);
    assert.ok(r.warnings.some((w) => /incomplete/i.test(w)));
  });
});

describe('retrySupersession — a same-bundle re-run (BRANCH_EXISTS) retries, creating and arming nothing', () => {
  const NEW_URL = 'https://github.com/o/r/pull/7';
  const NEW_HEAD = 'f'.repeat(40);
  const viewNew = (over = {}) => ({ stdout: JSON.stringify({ url: NEW_URL, state: 'OPEN', headRefOid: NEW_HEAD, baseRefName: 'main', ...over }) });
  /** The existing PR #7 as git proves it: its fetched head, and that head's receipt attesting THIS bundle. */
  const successorScript = (over = {}) => supersedeScript({
    'gh pr view chore/sync-cb0903cf': viewNew(),
    'git -C C:/consumer rev-parse --verify --quiet refs/remotes/origin/chore/sync-cb0903cf': { stdout: `${NEW_HEAD}\n` },
    [`git -C C:/consumer show ${NEW_HEAD}:${RECEIPT_PATH}`]: { stdout: receiptOf(SHA) },
    ...over,
  });
  const retry = (run) => {
    const target = supersessionRetryTarget({ plan: plan({ branchExists: true }), manifest: MANIFEST, branchExists: true });
    return retrySupersession({ ...target, repoRoot: 'C:/consumer', baseBranch: 'main', baseSha: ORIGIN_SHA, run, ancestry: olderAncestry });
  };
  const mutations = (calls) => calls.filter((c) => (c.cmd === 'gh' && ['create', 'merge'].includes(c.args[1]))
    || (c.cmd === 'git' && ['switch', 'add', 'commit', 'push'].some((v) => gitArgs(c).includes(v))));

  it('targets the current bundle\'s branch on ANY skip once that branch exists — branch-exists AND a clean re-run (code audit R1 M2)', async () => {
    const want = { branch: 'chore/sync-cb0903cf', bundleSha: SHA, repo: MANIFEST.repo };
    assert.deepEqual(supersessionRetryTarget({ plan: plan({ branchExists: true }), manifest: MANIFEST, branchExists: true }), want);
    const clean = plan({ classified: classified([], [], { clean: true }), branchExists: true });
    assert.equal(clean.reason, SKIP_REASON.CLEAN, 'fixture: a bare re-run after the first run committed the synced files');
    assert.deepEqual(supersessionRetryTarget({ plan: clean, manifest: MANIFEST, branchExists: true }), want);
  });

  it('no target when a PR is being opened, the branch does not exist, or the manifest names no full bundle sha', async () => {
    const skip = plan({ branchExists: true });
    assert.equal(supersessionRetryTarget({ plan: plan(), manifest: MANIFEST, branchExists: true }), null, 'the creating run supersedes itself');
    assert.equal(supersessionRetryTarget({ plan: skip, manifest: MANIFEST, branchExists: false }), null);
    for (const manifest of [null, {}, { commitSha: 'cb0903cf' }, { commitSha: 'not-a-sha'.padEnd(40, 'x') }]) {
      assert.equal(supersessionRetryTarget({ plan: skip, manifest, branchExists: true }), null, JSON.stringify(manifest));
    }
  });

  it('resolves the existing open PR by branch and supersedes for it against the fresh base', async () => {
    const { run, calls } = fakeRunner(successorScript());
    const r = retry(run);
    assert.equal(r.retried, true);
    assert.equal(r.url, NEW_URL);
    assert.equal(r.supersede.status, 'complete');
    assert.deepEqual(r.supersede.superseded.map((p) => p.number), [5]);
    assert.deepEqual(calls.find((c) => c.cmd === 'gh').args, ['pr', 'view', 'chore/sync-cb0903cf', '--json', 'url,state,headRefOid,baseRefName']);
    assert.ok(calls.some((c) => c.cmd === 'git' && gitArgs(c).join(' ') === `rev-list --count ${ORIGIN_SHA}..${OLD_HEAD}`), 'evidence is taken against the fresh base');
    assert.match(calls.find((c) => c.args[1] === 'close').args.at(-1), /Superseded by https:\/\/github\.com\/o\/r\/pull\/7/);
    assert.deepEqual(mutations(calls), [], 'no commit, push, PR or merge');
  });

  it('a close that fails again is partial, still arming nothing', async () => {
    const { run, calls } = fakeRunner(successorScript({ 'gh pr close 5': { status: 1, stderr: 'boom' } }));
    const r = retry(run);
    assert.equal(r.supersede.status, 'partial');
    assert.ok(r.warnings.some((w) => w.includes('gh pr close 5 --comment')));
    assert.deepEqual(mutations(calls), []);
  });

  it('runs nothing — with a NAMED reason — when there is no open PR on this base to supersede for', async () => {
    for (const [label, view, reason] of [
      ['no PR', { status: 1, stderr: 'no pull requests found for branch "chore/sync-cb0903cf"' }, SUPERSEDE_RETRY_SKIP.NO_PR],
      ['gh broke', { status: 1, stderr: 'HTTP 502' }, SUPERSEDE_RETRY_SKIP.PR_UNREADABLE],
      ['malformed', { stdout: '{"state":"OPEN"}' }, SUPERSEDE_RETRY_SKIP.PR_UNREADABLE],
      ['merged', viewNew({ state: 'MERGED' }), SUPERSEDE_RETRY_SKIP.NOT_OPEN],
      ['closed', viewNew({ state: 'CLOSED' }), SUPERSEDE_RETRY_SKIP.NOT_OPEN],
      ['retargeted', viewNew({ baseRefName: 'release' }), SUPERSEDE_RETRY_SKIP.OTHER_BASE],
    ]) {
      const { run, calls } = fakeRunner(supersedeScript({ 'gh pr view chore/sync-cb0903cf': view }));
      const r = retry(run);
      assert.equal(r.retried, false, label);
      assert.equal(r.reason, reason, label);
      assert.deepEqual(calls.filter((c) => c.cmd === 'gh').map((c) => c.args[1]), ['view'], `${label}: no list, no close`);
    }
  });

  it('an existing PR git cannot prove carries THIS bundle supersedes nothing (code audit R3 H1)', async () => {
    for (const [label, over] of [
      ['receipt attests another bundle', { [`git -C C:/consumer show ${NEW_HEAD}:${RECEIPT_PATH}`]: { stdout: receiptOf(OLD_SHA) } }],
      ['receipt from another repo', { [`git -C C:/consumer show ${NEW_HEAD}:${RECEIPT_PATH}`]: { stdout: receiptOf(SHA, 'someone/else') } }],
      ['no receipt at its head', { [`git -C C:/consumer show ${NEW_HEAD}:${RECEIPT_PATH}`]: { status: 128, stderr: 'fatal: path does not exist' } }],
      ['head moved since gh listed it', { 'git -C C:/consumer rev-parse --verify --quiet refs/remotes/origin/chore/sync-cb0903cf': { stdout: `${'e'.repeat(40)}\n` } }],
    ]) {
      const { run, calls } = fakeRunner(successorScript(over));
      const r = retry(run);
      assert.equal(r.retried, false, label);
      assert.equal(r.reason, SUPERSEDE_RETRY_SKIP.SUCCESSOR_UNVERIFIED, label);
      assert.ok(!calls.some((c) => c.cmd === 'gh' && ['list', 'close'].includes(c.args[1])), `${label}: nothing discovered, nothing closed`);
    }
  });

  it('uses the same gh account fallback as runConsumerPr, and restores the original account', async () => {
    const notVisible = { status: 1, stderr: "GraphQL: Could not resolve to a Repository with the name 'o/r'." };
    const auth = { stdout: [
      'Logged in to github.com account work-user (keyring)', '  - Active account: true',
      'Logged in to github.com account home-user (keyring)', '  - Active account: false',
    ].join('\n') };
    let switched = false;
    const { run: base, calls } = fakeRunner(successorScript({ 'gh auth status': auth }));
    const run = (cmd, args, opts) => {
      if (cmd === 'gh' && args[0] === 'auth' && args[1] === 'switch') switched = args[3] === 'home-user';
      if (cmd === 'gh' && args[0] === 'pr' && !switched) { calls.push({ cmd, args }); return { stdout: '', ...notVisible }; }
      return base(cmd, args, opts);
    };
    const r = retry(run);
    assert.equal(r.retried, true, JSON.stringify(r));
    const switches = calls.filter((c) => c.args[0] === 'auth' && c.args[1] === 'switch').map((c) => c.args[3]);
    assert.deepEqual(switches, ['home-user', 'work-user'], 'falls back, then restores the original active account');
  });
});

describe('classifyBundleFreshness - the decision table', () => {
  const A = 'a'.repeat(40), B = 'b'.repeat(40);
  it('covers every row', () => {
    assert.equal(classifyBundleFreshness({ stamp: A, sourceSha: A, sourceDirty: false }), 'current');
    assert.equal(classifyBundleFreshness({ stamp: A, sourceSha: A, sourceDirty: true }), 'unverified');
    assert.equal(classifyBundleFreshness({ stamp: A, sourceSha: B, sourceDirty: false }), 'different');
    assert.equal(classifyBundleFreshness({ stamp: A, sourceSha: B, sourceDirty: true }), 'different');
    for (const bad of [null, undefined, '', 'abc123', A.slice(0, 39), `${A.slice(0, 39)}Z`, 7]) {
      assert.equal(classifyBundleFreshness({ stamp: bad, sourceSha: A, sourceDirty: false }), 'unverified', String(bad));
      assert.equal(classifyBundleFreshness({ stamp: A, sourceSha: bad, sourceDirty: false }), 'unverified', String(bad));
    }
  });
});

describe('supersession CI cancel - truncation and audit statement honesty (audit M2/M4)', () => {
  it('a FULL run page is reported as possibly truncated, never read as complete', async () => {
    const runs = Array.from({ length: 200 }, (_, i) => ({ databaseId: i + 1, status: 'completed' }));
    const { run } = fakeRunner(supersedeScript({ 'gh run list': { stdout: JSON.stringify(runs) } }));
    const r = await exec(run, { ancestry: olderAncestry });
    assert.ok(r.supersede.warnings.some((w) => /full page/.test(w)));
  });
  it('the default body claims no audit evidence it does not have', () => {
    const t = buildPrText({ repo: 'o/r', commitSha: 'c'.repeat(40), surface: ['x'], leftBehind: [], consumerName: 'c' });
    assert.doesNotMatch(t.body, /was audited and merged upstream/);
    assert.match(t.body, /^no audit: .*carries no audit evidence of its own/m);
  });
});

describe('supersession CI cancel - hostile branch names and other commits (audit R3 H2/M2/M3)', () => {
  it('a printed manual command quotes the branch (a git ref may contain $(...))', async () => {
    const { run } = fakeRunner(supersedeScript({ 'gh run list': { status: 1, stderr: 'boom' } }));
    const r = await exec(run, { ancestry: olderAncestry });
    const w = r.supersede.warnings.find((x) => /could not list CI runs/.test(x));
    assert.match(w, /gh run list --branch 'chore\/sync-aaaa1111'/);
  });
  it('a live run on ANOTHER commit is named in a warning, never cancelled and never silent', async () => {
    const other = { databaseId: 99, status: 'in_progress', headSha: 'e'.repeat(40) };
    const { run, calls } = fakeRunner(supersedeScript({ 'gh run list': { stdout: JSON.stringify([other]) } }));
    const r = await exec(run, { ancestry: olderAncestry });
    assert.ok(r.supersede.warnings.some((x) => /another commit/.test(x) && /99/.test(x)));
    assert.ok(!calls.some((c) => c.cmd === 'gh' && c.args[1] === 'cancel'));
  });
});
