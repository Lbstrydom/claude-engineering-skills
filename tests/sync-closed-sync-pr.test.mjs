/**
 * @fileoverview Tier-3: a stale-checkout divergence whose base belongs to a CLOSED, unmerged sync PR is adopted, not refused
 * forever (upstream report 137f312d, storyline 2026-12-05: 9 refusals after sync PRs #658/#659 were closed).
 *
 * The incident shape is built in real git: `main` holds the earlier upstream bytes, a `chore/sync-*` branch holds the closed sync's
 * bytes (the manifest base), and HEAD never absorbed them. Only GitHub can tell CLOSED from OPEN or MERGED (sync-pr keeps the branch
 * after closing), so `gh` is injected and its answers are fixtures. Plan: docs/plans/sync-closed-sync-pr-adoption.md.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BASE_STATE, ACTION, decideAction, readDivergenceVcs, formatRefusalReport, describeReason } from '../scripts/lib/sync-divergence.mjs';
import * as prState from '../scripts/lib/sync-pr-state.mjs';

const sha = (s) => `sha256:${createHash('sha256').update(s).digest('hex')}`;
const EARLIER = 'earlier upstream version\n';
const CLOSED_SYNC = 'bytes the closed sync wrote\n';

/** A consumer repo in the incident shape. */
function incidentRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'sync-closed-pr-'));
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf-8' }).trim();
  const commit = (content, msg) => {
    writeFileSync(join(dir, 'f.md'), content);
    git('add', 'f.md');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', msg);
  };
  git('init', '-q', '--initial-branch=main');
  git('config', 'core.autocrlf', 'false');
  commit(EARLIER, 'earlier sync, merged');
  git('switch', '-q', '-c', 'chore/sync-5cc17a2a');
  commit(CLOSED_SYNC, 'sync (PR later CLOSED, superseded)');
  const tip = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main'); // supersession closed the PR; the checkout is back on main's bytes
  return { dir, git, tip };
}

/** A stand-in oracle answering one fixed state, counting calls. */
const fixedOracle = (state, number = 658) => {
  const o = { calls: 0, stateOf: () => { o.calls++; return { state, number }; } };
  return o;
};

const decide = (vcs, extra = {}) => decideAction({
  baseState: BASE_STATE.DIVERGED, vcs, overrideActive: false, allowOverwriteDiverged: false, ...extra,
});

describe('supersede-then-resync — the incident', () => {
  let repo;
  before(() => { repo = incidentRepo(); });
  after(() => rmSync(repo.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

  test('a closed sync PR whose base never arrived, disk an earlier upstream version ⇒ adopted, LOUD', () => {
    const vcs = readDivergenceVcs(repo.dir, 'f.md', sha(CLOSED_SYNC), { syncPrOracle: fixedOracle('closed') });
    assert.equal(vcs.matchesHead, true);
    assert.equal(vcs.staleSyncRef, 'chore/sync-5cc17a2a', 'detection is unchanged');
    vcs.priorUpstream = true; // the CLI computes this from the source repo's history (createPriorUpstreamResolver)
    assert.deepEqual(decide(vcs), { action: ACTION.WRITE_LOUD, reason: 'diverged-closed-sync-pr' });
  });

  test('closed PR, but the bytes are NOT an upstream version ⇒ consumer work: diverged-committed, three-way remedy', () => {
    for (const priorUpstream of [false, null]) {
      const vcs = readDivergenceVcs(repo.dir, 'f.md', sha(CLOSED_SYNC), { syncPrOracle: fixedOracle('closed') });
      vcs.priorUpstream = priorUpstream;
      const d = decide(vcs);
      assert.deepEqual(d, { action: ACTION.REFUSE, reason: 'diverged-committed' }, `priorUpstream=${priorUpstream}`);
      const text = formatRefusalReport([{ path: 'f.md', reason: d.reason, staleSyncRef: vcs.staleSyncRef, staleSyncPr: vcs.staleSyncPr }],
        { repoPath: repo.dir, receiptPath: '.sync-receipt.json', overridesPath: '.sync-overrides.json' }).join('\n');
      assert.match(text, /re-run with --overwrite-diverged/);
      assert.doesNotMatch(text, /git pull --ff-only/);
    }
  });

  for (const state of ['open', 'open-unrelated', 'merged', 'unknown']) {
    test(`PR state ${state} ⇒ still REFUSE diverged-stale-checkout, even when prior-upstream`, () => {
      const vcs = readDivergenceVcs(repo.dir, 'f.md', sha(CLOSED_SYNC), { syncPrOracle: fixedOracle(state) });
      vcs.priorUpstream = true;
      assert.deepEqual(decide(vcs), { action: ACTION.REFUSE, reason: 'diverged-stale-checkout' });
    });
  }

  test('no oracle ⇒ behaves exactly as before (staleSyncPr null, refusal)', () => {
    const vcs = readDivergenceVcs(repo.dir, 'f.md', sha(CLOSED_SYNC));
    assert.equal(vcs.staleSyncPr, null);
    vcs.priorUpstream = true;
    assert.equal(decide(vcs).reason, 'diverged-stale-checkout');
  });

  test('uncommitted edit ⇒ diverged-uncommitted; the oracle is never asked', () => {
    writeFileSync(join(repo.dir, 'f.md'), 'typed by the consumer\n');
    const oracle = fixedOracle('closed');
    const vcs = readDivergenceVcs(repo.dir, 'f.md', sha(CLOSED_SYNC), { syncPrOracle: oracle });
    vcs.priorUpstream = false;
    assert.equal(decide(vcs).reason, 'diverged-uncommitted');
    assert.equal(oracle.calls, 0);
    repo.git('checkout', '--', 'f.md');
  });

  test('every reason the table emits has prose', () => {
    assert.match(describeReason('diverged-closed-sync-pr'), /closed/i);
    assert.doesNotMatch(describeReason('diverged-stale-checkout'), /overwrite-diverged/);
  });
});

describe('formatRefusalReport — one remedy per PR state', () => {
  const ctx = { repoPath: '/c/consumer', receiptPath: '.sync-receipt.json', overridesPath: '.sync-overrides.json' };
  const render = (staleSyncPr) => formatRefusalReport([
    { path: 'a.md', reason: 'diverged-stale-checkout', staleSyncRef: 'chore/sync-x', staleSyncPr },
  ], ctx).join('\n');

  test('open carrier: merge or close it, then pull — never --overwrite-diverged', () => {
    const t = render({ state: 'open', number: 659 });
    assert.match(t, /#659/);
    assert.match(t, /merge it/);
    assert.match(t, /git pull --ff-only/);
    assert.doesNotMatch(t, /re-run with --overwrite-diverged/);
  });

  test('open unrelated: inspect the blocker, never "merge"', () => {
    const t = render({ state: 'open-unrelated', number: 700 });
    assert.match(t, /#700/);
    assert.match(t, /inspect/);
    assert.doesNotMatch(t, /merge it/);
  });

  test('merged: pull', () => {
    const t = render({ state: 'merged', number: 1 });
    assert.match(t, /git pull --ff-only/);
    assert.doesNotMatch(t, /merge it/);
  });

  test('unknown: names the gh command and says the sync adopts a closed PR once gh answers', () => {
    const t = render({ state: 'unknown', number: null });
    assert.match(t, /gh pr list --head 'chore\/sync-x' --state all.*run it inside \/c\/consumer/);
    assert.match(t, /one of the checks before the sync can adopt/);
  });
});

describe('createSyncPrOracle — questions a-c against an injected gh', () => {
  let repo;
  before(() => { repo = incidentRepo(); repo.mainSha = repo.git('rev-parse', 'main'); });
  after(() => rmSync(repo.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

  /** A fake gh: `head` answers `pr list --head`, `open` answers `pr list --state open`. */
  const fakeGh = ({ head, open, api = { sha: repo.mainSha } }) => {
    const calls = [];
    const gh = (args) => {
      calls.push(args);
      const ans = args[0] === 'api' ? api : args.includes('--head') ? head : open;
      if (ans === 'fail') return { status: 1, stdout: '', stderr: 'error connecting to api.github.com' };
      return { status: 0, stdout: typeof ans === 'string' ? ans : JSON.stringify(ans), stderr: '' };
    };
    return { gh, calls };
  };
  const pr = (over) => ({ number: 658, state: 'CLOSED', headRefOid: repo.tip, isCrossRepository: false, ...over });
  const oracle = (g, over = {}) => prState.createSyncPrOracle({ repoRoot: repo.dir, gh: g.gh, baseFresh: true, repoSlug: 'acme/consumer', ...over });

  test('closed tip + no open sync PR + fresh base ⇒ closed, PR named', () => {
    const g = fakeGh({ head: [pr()], open: [] });
    assert.deepEqual(oracle(g).stateOf('chore/sync-5cc17a2a'), { state: 'closed', number: 658, repo: 'acme/consumer' });
  });

  test('a remote-tracking ref resolves by its branch name', () => {
    repo.git('update-ref', 'refs/remotes/origin/chore/sync-5cc17a2a', repo.tip);
    const g = fakeGh({ head: [pr()], open: [] });
    assert.equal(oracle(g).stateOf('origin/chore/sync-5cc17a2a').state, 'closed');
    assert.ok(g.calls[1].includes('chore/sync-5cc17a2a') && !g.calls[1].includes('origin/chore/sync-5cc17a2a'));
  });

  test('base not fresh ⇒ unknown, gh never asked', () => {
    const g = fakeGh({ head: [pr()], open: [] });
    assert.equal(oracle(g, { baseFresh: false }).stateOf('chore/sync-5cc17a2a').state, 'unknown');
    assert.equal(g.calls.length, 0);
  });

  test('open / merged on the tip ⇒ that state', () => {
    assert.equal(oracle(fakeGh({ head: [pr({ state: 'OPEN' })], open: [] })).stateOf('chore/sync-5cc17a2a').state, 'open');
    assert.equal(oracle(fakeGh({ head: [pr({ state: 'MERGED' })], open: [] })).stateOf('chore/sync-5cc17a2a').state, 'merged');
    // OPEN outranks a CLOSED sibling on the same tip
    assert.equal(oracle(fakeGh({ head: [pr(), pr({ number: 9, state: 'OPEN' })], open: [] })).stateOf('chore/sync-5cc17a2a').state, 'open');
  });

  test('another sync PR open anywhere ⇒ open-unrelated, naming it', () => {
    const g = fakeGh({ head: [pr()], open: [{ number: 700, headRefName: 'chore/sync-deadbeef', isCrossRepository: false },
      { number: 701, headRefName: 'feature/x', isCrossRepository: false }] });
    assert.deepEqual(oracle(g).stateOf('chore/sync-5cc17a2a'), { state: 'open-unrelated', number: 700, repo: 'acme/consumer' });
  });

  test('a fork PR is never THE carrier, but an open fork sync PR blocks', () => {
    assert.equal(oracle(fakeGh({ head: [pr({ isCrossRepository: true })], open: [] })).stateOf('chore/sync-5cc17a2a').state, 'unknown');
    // ...but an open FORK sync PR can still carry the commit and merge, so it blocks adoption (code audit R1 M7)
    const g = fakeGh({ head: [pr()], open: [{ number: 702, headRefName: 'chore/sync-zz', isCrossRepository: true }] });
    assert.deepEqual(oracle(g).stateOf('chore/sync-5cc17a2a'), { state: 'open-unrelated', number: 702, repo: 'acme/consumer' });
  });

  test('a PR for a different tip proves nothing ⇒ unknown', () => {
    assert.equal(oracle(fakeGh({ head: [pr({ headRefOid: 'f'.repeat(40) })], open: [] })).stateOf('chore/sync-5cc17a2a').state, 'unknown');
  });

  test('fail closed: gh error, unparseable, a full page ⇒ unknown', () => {
    for (const g of [
      fakeGh({ head: 'fail', open: [] }),
      fakeGh({ head: 'not json', open: [] }),
      fakeGh({ head: [pr()], open: 'fail' }),
      fakeGh({ head: Array.from({ length: prState.SYNC_PR_HEAD_LIST_LIMIT }, (_, i) => pr({ number: 1000 + i })), open: [] }),
      fakeGh({ head: [pr()], open: Array.from({ length: prState.SYNC_PR_OPEN_LIST_LIMIT }, (_, i) => ({ number: i, headRefName: 'x', isCrossRepository: false })) }),
    ]) assert.equal(oracle(g).stateOf('chore/sync-5cc17a2a').state, 'unknown');
  });

  test('an unresolvable ref ⇒ unknown, gh never asked', () => {
    const g = fakeGh({ head: [pr()], open: [] });
    assert.equal(oracle(g).stateOf('chore/sync-nope').state, 'unknown');
    assert.equal(g.calls.length, 0);
  });

  test('cached: two paths on one ref cost one head query and one open query', () => {
    const g = fakeGh({ head: [pr()], open: [] });
    const o = oracle(g);
    o.stateOf('chore/sync-5cc17a2a'); o.stateOf('chore/sync-5cc17a2a');
    assert.equal(g.calls.length, 3, 'one api, one head query, one open query');
  });

  test('bounded: beyond the per-target pair cap every further ref is unknown', () => {
    const g = fakeGh({ head: [pr()], open: [] });
    const o = oracle(g, { maxPairs: 0 });
    assert.equal(o.stateOf('chore/sync-5cc17a2a').state, 'unknown');
    assert.equal(g.calls.length, 0);
  });

  test("GitHub's default-branch head must be an ancestor of HEAD (a stale mirror says nothing about GitHub) ⇒ else unknown", () => {
    for (const api of [{ sha: 'a'.repeat(40) }, { sha: repo.tip }, { sha: 'zz' }, {}, 'fail']) {
      assert.equal(oracle(fakeGh({ head: [pr()], open: [], api })).stateOf('chore/sync-5cc17a2a').state, 'unknown', JSON.stringify(api));
    }
    assert.equal(oracle(fakeGh({ head: [pr()], open: [] })).stateOf('chore/sync-5cc17a2a').state, 'closed', 'positive control');
  });

  test('every gh call is bounded by a timeout', () => {
    const seen = [];
    const o = prState.createSyncPrOracle({ repoRoot: repo.dir, baseFresh: true, repoSlug: 'acme/consumer',
      gh: (args, opts) => { seen.push(opts?.timeoutMs); return { status: 0, stdout: args[0] === 'api' ? JSON.stringify({ sha: repo.mainSha }) : args.includes('--head') ? JSON.stringify([pr()]) : '[]', stderr: '' }; } });
    o.stateOf('chore/sync-5cc17a2a');
    assert.ok(seen.length === 3 && seen.every((t) => t > 0));
  });
});

describe('createTokenFallbackGh — read-only account fallback that never switches the active account', () => {
  const STATUS = 'github.com\n  ✓ Logged in to github.com account work (keyring)\n  - Active account: true\n'
    + '  ✓ Logged in to github.com account home (keyring)\n  - Active account: false\n';
  const recorder = (answers) => {
    const calls = [];
    const run = (cmd, args, opts = {}) => {
      calls.push({ cmd, args, env: opts.env ?? null, timeoutMs: opts.timeoutMs });
      return answers({ args, env: opts.env ?? null });
    };
    return { run, calls };
  };
  const notFound = { status: 1, stdout: '', stderr: 'GraphQL: Could not resolve to a Repository with the name x/y.' };

  test('active account sees the repo ⇒ one call, no fallback', () => {
    const r = recorder(() => ({ status: 0, stdout: '[]', stderr: '' }));
    const out = prState.createTokenFallbackGh({ run: r.run, repoRoot: '/c' })(['pr', 'list'], { timeoutMs: 5 });
    assert.equal(out.status, 0);
    assert.equal(r.calls.length, 1);
    assert.equal(r.calls[0].timeoutMs, 5);
  });

  test('repo not resolvable ⇒ retried with the other account token in the CHILD env only; never `gh auth switch`', () => {
    const r = recorder(({ args, env }) => {
      if (args[0] === 'auth' && args[1] === 'status') return { status: 0, stdout: STATUS, stderr: '' };
      if (args[0] === 'auth' && args[1] === 'token') return { status: 0, stdout: 'tok-home\n', stderr: '' };
      return env?.GH_TOKEN === 'tok-home' ? { status: 0, stdout: '[1]', stderr: '' } : notFound;
    });
    const out = prState.createTokenFallbackGh({ run: r.run, repoRoot: '/c' })(['pr', 'list']);
    assert.equal(out.stdout, '[1]');
    assert.ok(r.calls.some((c) => c.args.join(' ') === 'auth token --hostname github.com --user home'));
    assert.ok(!r.calls.some((c) => c.args[0] === 'auth' && c.args[1] === 'switch'), 'never switches the global account');
    assert.ok(!r.calls.some((c) => c.args.includes('tok-home')), 'the token never reaches argv');
  });

  test('an Enterprise account is never asked for a token, and no token is sent to github.com (code audit R5)', () => {
    // the Enterprise account is listed FIRST, so an unrestricted loop would reach it before the github.com one (vacuous-pass guard)
    const mixed = `ghe.corp.example\n  ✓ Logged in to ghe.corp.example account corp (keyring)\n  - Active account: false\n${STATUS}`;
    const r = recorder(({ args, env }) => {
      if (args[0] === 'auth' && args[1] === 'status') return { status: 0, stdout: mixed, stderr: '' };
      if (args[0] === 'auth' && args[1] === 'token') return { status: 0, stdout: `tok-${args[args.indexOf('--user') + 1]}\n`, stderr: '' };
      return env?.GH_TOKEN === 'tok-home' ? { status: 0, stdout: '[1]', stderr: '' } : notFound;
    });
    prState.createTokenFallbackGh({ run: r.run, repoRoot: '/c' })(['pr', 'list']);
    const tokenCalls = r.calls.filter((c) => c.args[1] === 'token').map((c) => c.args.join(' '));
    assert.deepEqual(tokenCalls, ['auth token --hostname github.com --user home'], 'positive control: the github.com account IS used; corp is not');
    assert.ok(!r.calls.some((c) => c.env?.GH_TOKEN === 'tok-corp'));
  });

  test('fails closed when the token cannot be read', () => {
    const r = recorder(({ args }) => {
      if (args[0] === 'auth' && args[1] === 'status') return { status: 0, stdout: STATUS, stderr: '' };
      if (args[0] === 'auth' && args[1] === 'token') return { status: 1, stdout: '', stderr: 'no token' };
      return notFound;
    });
    const out = prState.createTokenFallbackGh({ run: r.run, repoRoot: '/c' })(['pr', 'list']);
    assert.notEqual(out.status, 0);
    assert.ok(!r.calls.some((c) => c.args[1] === 'switch'));
  });

  test('any other failure is returned as-is (no account dance)', () => {
    const r = recorder(() => ({ status: 1, stdout: '', stderr: 'error connecting to api.github.com' }));
    prState.createTokenFallbackGh({ run: r.run, repoRoot: '/c' })(['pr', 'list']);
    assert.equal(r.calls.length, 1);
  });
});

describe('sync-pr-state CLI helpers', () => {
  test('syncPrOracleForTarget: fresh only when measured, on base, current or fast-forwarded', () => {
    const calls = [];
    const run = (cmd, args) => { calls.push(args); return { status: 1, stdout: '', stderr: 'x' }; };
    for (const baseLag of [
      { measured: false, onBase: true, outcome: 'current' },
      { measured: true, onBase: false, outcome: 'current' },
      { measured: true, onBase: true, outcome: 'stale-accepted' },
    ]) assert.equal(prState.syncPrOracleForTarget(process.cwd(), baseLag, { run }).stateOf('origin/main').state, 'unknown');
    assert.equal(calls.length, 0, 'an unfresh base never asks gh');
  });

  test('overwriteReceiptEntry names the closed PR only for rule 2c', () => {
    const vcs = { staleSyncPr: { state: 'closed', number: 658 } };
    assert.deepEqual(prState.overwriteReceiptEntry('a', { reason: 'diverged-closed-sync-pr' }, vcs), { path: 'a', reason: 'diverged-closed-sync-pr', syncPr: 658 });
    assert.deepEqual(prState.overwriteReceiptEntry('a', { reason: 'diverged-prior-upstream' }, vcs), { path: 'a', reason: 'diverged-prior-upstream' });
  });

  test('recheckClosedPrAdoption: unchanged bytes proceed; moved or vanished bytes refuse as unknown', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-recheck-'));
    try {
      const f = join(dir, 'f.md');
      writeFileSync(f, 'x');
      const h = createHash('sha256').update('x').digest('hex');
      const at = { dstRel: 'f.md', dstPath: f, dstHash: h, vcs: { staleSyncRef: 'chore/sync-a' } };
      assert.equal(prState.recheckClosedPrAdoption({ reason: 'diverged-closed-sync-pr' }, at), null);
      assert.equal(prState.recheckClosedPrAdoption({ reason: 'pristine' }, { ...at, dstHash: 'other' }), null, 'other rules never re-read');
      writeFileSync(f, 'edited meanwhile');
      const moved = prState.recheckClosedPrAdoption({ reason: 'diverged-closed-sync-pr' }, at);
      assert.equal(moved.reason, 'diverged-stale-checkout');
      assert.equal(moved.staleSyncPr.state, 'unknown');
      rmSync(f, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      assert.ok(prState.recheckClosedPrAdoption({ reason: 'diverged-closed-sync-pr' }, at));
    } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('code audit R1 — repo scoping, strict rows, deadline, quoting', () => {
  let repo;
  before(() => { repo = incidentRepo(); repo.mainSha = repo.git('rev-parse', 'main'); });
  after(() => rmSync(repo.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const closedRow = () => ({ number: 658, state: 'CLOSED', headRefOid: repo.tip, isCrossRepository: false });
  const gh = (head, open, calls = []) => (args) => {
    calls.push(args);
    const ans = args[0] === 'api' ? { sha: repo.mainSha } : args.includes('--head') ? head : open;
    return { status: 0, stdout: JSON.stringify(ans), stderr: '' };
  };

  test('githubSlugFromRemote maps GitHub remotes and nothing else', () => {
    for (const [url, slug] of [
      ['https://github.com/acme/consumer.git', 'acme/consumer'], ['https://github.com/acme/consumer', 'acme/consumer'],
      ['git@github.com:acme/consumer.git', 'acme/consumer'], ['ssh://git@github.com/acme/consumer.git', 'acme/consumer'],
      ['https://token@github.com/acme/consumer.git', 'acme/consumer'],
    ]) assert.equal(prState.githubSlugFromRemote(url), slug, url);
    for (const url of ['https://gitlab.com/a/b.git', 'C:/bare/origin.git', '', null, 'https://github.com/a/b/c', 'https://evilgithub.com/a/b']) {
      assert.equal(prState.githubSlugFromRemote(url), null, String(url));
    }
  });

  test('EVERY gh call names the repository explicitly (an inherited GH_REPO cannot answer for another repo)', () => {
    const calls = [];
    const o = prState.createSyncPrOracle({ repoRoot: repo.dir, baseFresh: true, repoSlug: 'acme/consumer', gh: gh([closedRow()], [], calls) });
    assert.equal(o.stateOf('chore/sync-5cc17a2a').state, 'closed');
    assert.equal(calls.length, 3);
    // host-qualified, so an inherited GH_HOST / GH_REPO cannot redirect the evidence to another instance or repo (code audit R4)
    for (const c of calls.filter((x) => x[0] === 'pr')) assert.deepEqual(c.slice(0, 4), ['pr', 'list', '--repo', 'github.com/acme/consumer']);
    assert.deepEqual(calls.find((x) => x[0] === 'api').slice(0, 3), ['api', '--hostname', 'github.com']);
    assert.equal(calls.find((x) => x[0] === 'api')[3], 'repos/acme/consumer/commits/HEAD');
  });

  test('origin that is not a GitHub repo (the e2e bare origin) ⇒ unknown, gh never asked', () => {
    const calls = [];
    const o = prState.createSyncPrOracle({ repoRoot: repo.dir, baseFresh: true, repoSlug: null, gh: gh([closedRow()], [], calls) });
    assert.equal(o.stateOf('chore/sync-5cc17a2a').state, 'unknown');
    assert.equal(calls.length, 0);
  });

  test('a malformed row anywhere ⇒ unknown, never a discarded row beside a valid CLOSED one', () => {
    const tip = repo.tip;
    const bad = [{ number: 9, state: 'OPEN', headRefOid: tip }, { number: 9, state: 'OPEN', headRefOid: tip, isCrossRepository: 'no' },
      { state: 'OPEN', headRefOid: tip, isCrossRepository: false }, { number: 9, state: 'WEIRD', headRefOid: tip, isCrossRepository: false }, null];
    for (const row of bad) assert.equal(prState.classifyHeadPrs(JSON.stringify([closedRow(), row]), { tip }).state, 'unknown', JSON.stringify(row));
    assert.equal(prState.classifyHeadPrs(JSON.stringify([closedRow()]), { tip }).state, 'closed', 'positive control');
    for (const row of [{ number: 700, headRefName: 'chore/sync-new' }, { headRefName: 'chore/sync-new', isCrossRepository: false }, null, { number: 1, headRefName: 5, isCrossRepository: false }]) {
      assert.equal(prState.listOpenSyncPrs(JSON.stringify([row])), null, JSON.stringify(row));
    }
    assert.deepEqual(prState.listOpenSyncPrs(JSON.stringify([{ number: 7, headRefName: 'chore/sync-a', isCrossRepository: true }, { number: 8, headRefName: 'feature/x', isCrossRepository: false }])), [7], 'positive control: forks counted, non-sync ignored');
  });

  test('an overall deadline stops further gh work: later refs are unknown', () => {
    let t = 0;
    const calls = [];
    const o = prState.createSyncPrOracle({ repoRoot: repo.dir, baseFresh: true, repoSlug: 'acme/consumer', deadlineMs: 100, now: () => t,
      gh: (args) => { calls.push(args); t += 40; return { status: 0, stdout: JSON.stringify(args[0] === 'api' ? { sha: repo.mainSha } : args.includes('--head') ? [closedRow()] : []), stderr: '' }; } });
    repo.git('update-ref', 'refs/heads/chore/sync-bbbbbbbb', repo.tip);
    assert.equal(o.stateOf('chore/sync-5cc17a2a').state, 'closed', 'within budget');
    const before = calls.length;
    assert.equal(o.stateOf('chore/sync-bbbbbbbb').state, 'unknown', 'budget spent');
    assert.equal(calls.length, before, 'no gh call after the deadline');
  });

  test('the same ref is resolved once per target, however many files cite it', () => {
    const calls = [];
    const o = prState.createSyncPrOracle({ repoRoot: repo.dir, baseFresh: true, repoSlug: 'acme/consumer', gh: gh([closedRow()], [], calls) });
    for (let i = 0; i < 5; i++) o.stateOf('chore/sync-5cc17a2a');
    assert.equal(calls.length, 3);
  });

  test('the remedy quotes a hostile branch name and names the repo (or says where to run it)', () => {
    const ctx = { repoPath: '/c/consumer', receiptPath: 'r', overridesPath: 'o' };
    const hostile = 'chore/sync-$(id)';
    const withRepo = formatRefusalReport([{ path: 'a', reason: 'diverged-stale-checkout', staleSyncRef: hostile, staleSyncPr: { state: 'unknown', number: null, repo: 'acme/consumer' } }], ctx).join('\n');
    assert.ok(withRepo.includes("--repo 'acme/consumer' --head 'chore/sync-$(id)'"), withRepo);
    const noRepo = formatRefusalReport([{ path: 'a', reason: 'diverged-stale-checkout', staleSyncRef: hostile, staleSyncPr: { state: 'unknown', number: null, repo: null } }], ctx).join('\n');
    assert.ok(noRepo.includes('(run it inside /c/consumer)') && !noRepo.includes('--repo'), noRepo);
  });
});

describe('code audit R2 — insteadOf rewrites and the deadline inside the fallback', () => {
  const mk = () => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-origin-'));
    const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf-8' });
    git('init', '-q');
    return { dir, git, done: () => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }) };
  };
  test('a rewrite between two GitHub repos ⇒ null (evidence would come from two repositories)', () => {
    const r = mk();
    try {
      r.git('remote', 'add', 'origin', 'https://github.com/acme/consumer.git');
      assert.equal(prState.resolveOriginSlug(r.dir), 'acme/consumer', 'positive control: no rewrite');
      r.git('config', 'url.https://github.com/other/fork.git.insteadOf', 'https://github.com/acme/consumer.git');
      assert.equal(prState.resolveOriginSlug(r.dir), null);
    } finally { r.done(); }
  });
  test('a rewrite to a non-GitHub mirror does not veto; no GitHub origin at all ⇒ null', () => {
    const r = mk();
    try {
      r.git('remote', 'add', 'origin', 'https://github.com/acme/consumer.git');
      r.git('config', 'url.C:/mirror/bare.git.insteadOf', 'https://github.com/acme/consumer.git');
      assert.equal(prState.resolveOriginSlug(r.dir), 'acme/consumer');
    } finally { r.done(); }
    const none = mk();
    try { assert.equal(prState.resolveOriginSlug(none.dir), null); } finally { none.done(); }
  });
  test('the deadline bounds the whole fallback chain: slow accounts stop being tried, children get the remaining time', () => {
    let clock = 0;
    const timeouts = [];
    const accounts = Array.from({ length: 10 }, (_, i) => `  ✓ Logged in to github.com account a${i} (keyring)\n  - Active account: false\n`).join('');
    const run = (cmd, args, opts = {}) => {
      timeouts.push(opts.timeoutMs);
      clock += 40; // every child burns 40 ms
      if (args[0] === 'auth' && args[1] === 'status') return { status: 0, stdout: accounts, stderr: '' };
      if (args[0] === 'auth' && args[1] === 'token') return { status: 0, stdout: 'tok', stderr: '' };
      return { status: 1, stdout: '', stderr: 'Could not resolve to a Repository' };
    };
    const gh = prState.createTokenFallbackGh({ run, repoRoot: '/c', now: () => clock });
    const out = gh(['pr', 'list'], { timeoutMs: 1000, deadlineAt: 150 });
    assert.notEqual(out.status, 0);
    assert.ok(timeouts.length < 8, `the chain must stop at the deadline, ran ${timeouts.length} children`);
    assert.ok(timeouts.every((t) => t <= 150), 'no child gets more than the time left');
  });
});
