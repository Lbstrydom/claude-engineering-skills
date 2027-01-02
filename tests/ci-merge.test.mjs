import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyAttempts, classifyCheck, exitCodeFor, parseNameList, processPr, remediationLines, renderReport, runQueue, repoFromUrl } from '../scripts/lib/ci-merge.mjs';
import { buildOptions, main as ciMain, parseArgv } from '../scripts/ci-merge.mjs';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { oidOf as H } from './helpers/fixtures.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'ci-merge.mjs');

// `main()` asks the checkout it runs in whether the commit-msg hook is installed, so every call here says "off": the
// result must not depend on the machine's hooks. The default wiring has its own test, in a repo it builds.
const main = (argv, deps) => ciMain(argv, { stripAiCoAuthors: () => false, ...deps });

const run = (name, conclusion = 'SUCCESS', status = 'COMPLETED') => ({ __typename: 'CheckRun', name, status, conclusion });
const url = (n) => `https://github.com/o/r/pull/${n}`;

/**
 * A fake `gh` driven by a script of PR views. `views` is consumed one entry per `pr view`; the last repeats.
 * Records every non-view call so a test can assert what was (not) done.
 */
function fakeGh({ views, merge = { status: 0 }, update = { status: 0 }, api = null, parents = null }) {
  const calls = []; let i = 0; const seen = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'pr' && args[1] === 'view') {
      const raw = views[Math.min(i, views.length - 1)]; i += 1;
      const v = typeof raw === 'function' ? raw() : raw;
      if (v.headRefOid && !seen.includes(v.headRefOid)) seen.push(v.headRefOid);
      return { status: 0, stdout: JSON.stringify(v), stderr: '' };
    }
    if (args[0] === 'pr' && args[1] === 'merge') return { stdout: '', stderr: '', ...merge };
    if (args[0] === 'pr' && args[1] === 'update-branch') return { stdout: '', stderr: '', ...update };
    if (args[0] === 'api' && /\/commits\/[0-9a-f]+$/.test(args[1])) return { status: 0, stdout: JSON.stringify(parents ?? seen), stderr: '' };
    if (args[0] === 'api') return api ? api(args) : { status: 0, stdout: '', stderr: '' };
    return { status: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` };
  };
  return { gh, calls, mergeCalls: () => calls.filter((c) => c[1] === 'merge'), updateCalls: () => calls.filter((c) => c[1] === 'update-branch') };
}
const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
const view = (o = {}) => ({ number: 7, url: url(7), state: 'OPEN', isDraft: false, headRefOid: 'a'.repeat(40), mergeStateStatus: 'CLEAN', statusCheckRollup: [run('ci'), run('gitleaks')], mergeCommit: null, ...o });
const merged = (o = {}) => view({ state: 'MERGED', mergeCommit: { oid: 'm'.repeat(40) }, ...o });
const go = (f, opts = {}, ref = 7) => processPr(ref, { merge: true, settleMs: 0, ...opts }, { gh: f.gh, ...clock(), log: () => {} });

describe('check classification', () => {
  test('pending, pass, fail for check runs and status contexts', () => {
    assert.equal(classifyCheck(run('a')).state, 'pass');
    assert.equal(classifyCheck(run('a', 'SKIPPED')).state, 'pass');
    assert.equal(classifyCheck(run('a', null, 'IN_PROGRESS')).state, 'pending');
    assert.equal(classifyCheck(run('a', 'CANCELLED')).state, 'fail');
    assert.equal(classifyCheck(run('a', 'TIMED_OUT')).state, 'fail');
    assert.equal(classifyCheck({ __typename: 'StatusContext', context: 'x', state: 'PENDING' }).state, 'pending');
    assert.equal(classifyCheck({ __typename: 'StatusContext', context: 'x', state: 'FAILURE' }).state, 'fail');
    assert.equal(classifyCheck({ __typename: 'StatusContext', context: 'x', state: 'SUCCESS' }).state, 'pass');
  });
  test('a malformed entry is pending, never a pass', () => {
    assert.equal(classifyCheck(null).state, 'pending');
    assert.equal(classifyCheck({ name: 'x', status: 'COMPLETED' }).state, 'fail');
  });
  test('helpers', () => {
    assert.deepEqual([...parseNameList(['a, b', 'c'])], ['a', 'b', 'c']);
    assert.equal(repoFromUrl(url(3)), 'o/r');
  });
});

describe('waiting on every check', () => {
  test('keeps waiting while ANY check is pending, even when the named one is green (WCA #1261)', async () => {
    const f = fakeGh({ views: [
      view({ statusCheckRollup: [run('ci'), run('gitleaks', null, 'IN_PROGRESS')] }),
      view({ statusCheckRollup: [run('ci'), run('gitleaks', null, 'QUEUED')] }),
      view(),
      merged(),
    ] });
    const r = await go(f);
    assert.equal(r.verdict, 'merged');
    assert.equal(f.mergeCalls().length, 1);
  });
  test('wait-only never merges or updates, and gives a verdict per check', async () => {
    const f = fakeGh({ views: [view({ mergeStateStatus: 'BEHIND' })] });
    const r = await go(f, { merge: false });
    assert.equal(r.verdict, 'green');
    assert.equal(r.mergeState, 'BEHIND');
    assert.deepEqual(r.checks.map((c) => [c.name, c.state]), [['ci', 'pass'], ['gitleaks', 'pass']]);
    assert.equal(f.mergeCalls().length + f.updateCalls().length, 0);
  });
  test('zero checks is not green: refused after the grace, never merged', async () => {
    const f = fakeGh({ views: [view({ statusCheckRollup: [] })] });
    const r = await go(f);
    assert.equal(r.reason, 'no-checks-reported');
    assert.equal(r.ok, false);
    assert.equal(f.mergeCalls().length, 0);
  });
  test('an expected check that never registers blocks the verdict', async () => {
    const f = fakeGh({ views: [view()] });
    const r = await go(f, { expect: new Set(['deploy-preview']) });
    assert.equal(r.reason, 'expected-check-missing');
    assert.deepEqual(r.pending, ['deploy-preview']);
    assert.equal(f.mergeCalls().length, 0);
  });
});

describe('failures and the allowed list', () => {
  test('a red check refuses the merge (gitleaks red, WCA #1278), even when mergeState says UNSTABLE', async () => {
    const f = fakeGh({ views: [view({ mergeStateStatus: 'UNSTABLE', statusCheckRollup: [run('ci'), run('gitleaks', 'FAILURE')] })] });
    const r = await go(f);
    assert.equal(r.verdict, 'failed');
    assert.deepEqual(r.failures, ['gitleaks']);
    assert.equal(f.mergeCalls().length, 0);
  });
  test('UNSTABLE merges only when EVERY failing check is on the allowed list', async () => {
    const roll = [run('ci'), run('lint', 'FAILURE'), run('gitleaks', 'FAILURE')];
    const partial = fakeGh({ views: [view({ mergeStateStatus: 'UNSTABLE', statusCheckRollup: roll })] });
    assert.equal((await go(partial, { allowFail: new Set(['lint']) })).verdict, 'failed');
    assert.equal(partial.mergeCalls().length, 0);
    const all = fakeGh({ views: [view({ mergeStateStatus: 'UNSTABLE', statusCheckRollup: roll }), merged()] });
    const r = await go(all, { allowFail: new Set(['lint', 'gitleaks']) });
    assert.equal(r.verdict, 'merged');
    assert.deepEqual(r.allowedFailures.sort(), ['gitleaks', 'lint']);
    assert.equal(all.mergeCalls().length, 1);
  });
  test('allow-list matches the exact name only', async () => {
    const f = fakeGh({ views: [view({ statusCheckRollup: [run('lint-extra', 'FAILURE'), run('ci')] })] });
    assert.equal((await go(f, { allowFail: new Set(['lint']) })).verdict, 'failed');
  });
  test('UNSTABLE with no failing check to explain it is refused', async () => {
    const f = fakeGh({ views: [view({ mergeStateStatus: 'UNSTABLE' })] });
    assert.equal((await go(f)).reason, 'unstable-unexplained');
    assert.equal(f.mergeCalls().length, 0);
  });
  test('report mode marks allowed failures green-with-allowed-failures', async () => {
    const f = fakeGh({ views: [view({ statusCheckRollup: [run('ci'), run('lint', 'FAILURE')] })] });
    const r = await go(f, { merge: false, allowFail: new Set(['lint']) });
    assert.equal(r.ok, true);
    assert.equal(r.reason, 'green-with-allowed-failures');
  });
  test('fail-fast stops while others are still pending; default waits for all', async () => {
    const roll = [run('a', 'FAILURE'), run('b', null, 'IN_PROGRESS')];
    const fast = await go(fakeGh({ views: [view({ statusCheckRollup: roll })] }), { merge: false, failFast: true });
    assert.equal(fast.verdict, 'failed');
    const slow = await go(fakeGh({ views: [view({ statusCheckRollup: roll }), view({ statusCheckRollup: [run('a', 'FAILURE'), run('b')] })] }), { merge: false });
    assert.equal(slow.verdict, 'failed');
    assert.deepEqual(slow.checks.map((c) => c.state), ['fail', 'pass']);
  });
});

describe('merge state handling', () => {
  test('merges with --squash --match-head-commit <the head the checks passed on>', async () => {
    const f = fakeGh({ views: [view(), merged()] });
    const r = await go(f, { repo: 'o/r' });
    assert.deepEqual(f.mergeCalls()[0], ['pr', 'merge', '7', '--repo', 'o/r', '--squash', '--match-head-commit', 'a'.repeat(40)]);
    assert.equal(r.mergeCommit, 'm'.repeat(40));
  });
  test('an AI co-author the default squash body would carry is replaced by a clean body, only where stripping is on', async () => {
    const commits = { commits: [{ messageHeadline: 'h', messageBody: 'why\n\nCo-authored-by: Claude <noreply@anthropic.com>', authors: [] }], body: '', author: { login: 'o' } };
    const api = () => ({ status: 0, stdout: 'COMMIT_MESSAGES\n', stderr: '' });
    let body = null;
    const f = fakeGh({ views: [view(), commits, merged()], api });
    const gh = (args) => {
      const i = args.indexOf('--body-file');
      if (i !== -1) body = readFileSync(args[i + 1], 'utf8');
      return f.gh(args);
    };
    const r = await processPr(7, { merge: true, settleMs: 0, repo: 'o/r' }, { gh, ...clock(), log: () => {}, stripAiCoAuthors: () => true });
    assert.equal(r.verdict, 'merged');
    assert.equal(body, 'why\n');
    const broken = fakeGh({ views: [view(), commits], api: () => ({ status: 1, stdout: '', stderr: 'HTTP 502' }) });
    const refused = await processPr(7, { merge: true, settleMs: 0, repo: 'o/r' }, { gh: broken.gh, ...clock(), log: () => {}, stripAiCoAuthors: () => true });
    assert.equal(refused.reason, 'coauthor-check-failed');
    assert.equal(broken.mergeCalls().length, 0);
    const off = fakeGh({ views: [view(), merged()] });
    await go(off, { repo: 'o/r' });
    assert.ok(!off.mergeCalls()[0].includes('--body-file'));
  });
  test('BEHIND -> update-branch -> re-wait on the NEW head -> merge with the new sha', async () => {
    const h1 = 'a'.repeat(40); const h2 = 'b'.repeat(40);
    const f = fakeGh({ views: [
      view({ headRefOid: h1, mergeStateStatus: 'BEHIND' }),
      view({ headRefOid: h1, mergeStateStatus: 'BEHIND' }), // update accepted, head not moved yet: must NOT update twice
      view({ headRefOid: h2, mergeStateStatus: 'BLOCKED', statusCheckRollup: [run('ci', null, 'IN_PROGRESS')] }),
      view({ headRefOid: h2 }),
      merged({ headRefOid: h2 }),
    ] });
    const r = await go(f);
    assert.equal(r.verdict, 'merged');
    assert.equal(f.updateCalls().length, 1);
    assert.equal(f.mergeCalls()[0].at(-1), h2);
    assert.deepEqual(r.headChanges, [{ from: h1, to: h2 }]);
  });
  test('BEHIND in a loop stops at maxUpdates', async () => {
    let n = 0;
    const f = fakeGh({ views: [() => view({ headRefOid: String(n++).padStart(40, '0'), mergeStateStatus: 'BEHIND' })] });
    const r = await go(f, { maxUpdates: 2 });
    assert.equal(r.reason, 'behind-after-max-updates');
    assert.equal(f.mergeCalls().length, 0);
  });
  test('DIRTY, draft and not-open are refused', async () => {
    assert.equal((await go(fakeGh({ views: [view({ mergeStateStatus: 'DIRTY' })] }))).reason, 'conflicts');
    assert.equal((await go(fakeGh({ views: [view({ isDraft: true })] }))).reason, 'draft');
    assert.equal((await go(fakeGh({ views: [view({ state: 'MERGED' })] }))).reason, 'not-open:MERGED');
  });
  test('BLOCKED once every check is green is polled, then refused', async () => {
    const f = fakeGh({ views: [view({ mergeStateStatus: 'BLOCKED' })] });
    const r = await go(f);
    assert.equal(r.reason, 'blocked');
    assert.equal(f.mergeCalls().length, 0);
  });
  test('BLOCKED that clears (a required check registered late) merges', async () => {
    const f = fakeGh({ views: [view({ mergeStateStatus: 'BLOCKED' }), view(), merged()] });
    assert.equal((await go(f)).verdict, 'merged');
  });
  test('a merge rejected by --match-head-commit is reported as head-moved, not merged', async () => {
    const f = fakeGh({ views: [view()], merge: { status: 1, stderr: 'Head branch was modified. Review and try the merge again.' } });
    const r = await go(f);
    assert.equal(r.reason, 'head-moved');
    assert.equal(r.merged, false);
  });
  test('a merge that did not land is not reported as merged', async () => {
    const f = fakeGh({ views: [view(), view()] });
    assert.equal((await go(f)).reason, 'merge-not-confirmed');
  });
});

describe('a head that changes mid-wait', () => {
  const h1 = 'a'.repeat(40); const h2 = 'c'.repeat(40);
  const pending = (h) => view({ headRefOid: h, statusCheckRollup: [run('ci', null, 'IN_PROGRESS')] });
  test('merge mode refuses when somebody else moved the head after the decision', async () => {
    const f = fakeGh({ views: [pending(h1), view({ headRefOid: h2 })] });
    const r = await go(f);
    assert.equal(r.reason, 'head-moved');
    assert.equal(f.mergeCalls().length, 0);
  });
  test('--follow-head re-waits on the new head and merges that sha', async () => {
    const f = fakeGh({ views: [pending(h1), pending(h2), view({ headRefOid: h2 }), merged()] });
    const r = await go(f, { followHead: true });
    assert.equal(r.verdict, 'merged');
    assert.equal(f.mergeCalls()[0].at(-1), h2);
  });
  test('report mode follows the new head and records the move', async () => {
    const f = fakeGh({ views: [pending(h1), view({ headRefOid: h2 })] });
    const r = await go(f, { merge: false });
    assert.equal(r.head, h2);
    assert.equal(r.headChanges.length, 1);
    assert.equal(r.ok, true);
  });
  test('verdicts are never taken from the old head: green on h1 then h2 pending keeps waiting', async () => {
    const f = fakeGh({ views: [view({ headRefOid: h1 }), pending(h2), view({ headRefOid: h2 })] });
    const r = await go(f, { merge: false });
    assert.equal(r.head, h1); // report mode returned on the first terminal read: nothing moved yet
    const g = fakeGh({ views: [pending(h1), pending(h2), view({ headRefOid: h2 })] });
    assert.equal((await go(g, { merge: false })).head, h2);
  });
});

describe('audit fixes', () => {
  const h1 = 'a'.repeat(40); const h2 = 'b'.repeat(40);
  test('a slow workflow that registers late is not missed: green waits for the set of check names to hold still', async () => {
    const f = fakeGh({ views: [view({ statusCheckRollup: [run('ci')] }), view({ statusCheckRollup: [run('ci')] }), view({ statusCheckRollup: [run('ci'), run('gitleaks', 'FAILURE')] }), view({ statusCheckRollup: [run('ci'), run('gitleaks', 'FAILURE')] })] });
    const r = await go(f, { merge: false, settleMs: 60_000 });
    assert.equal(r.verdict, 'failed');
    assert.deepEqual(r.failures, ['gitleaks']);
  });
  test('--head refuses a PR whose head is a different commit than the one pushed', async () => {
    const f = fakeGh({ views: [view({ headRefOid: h2 })] });
    const r = await go(f, { merge: false, expectHead: h1.slice(0, 12) });
    assert.equal(r.reason, 'head-mismatch');
    const ok = await go(fakeGh({ views: [view({ headRefOid: h1 })] }), { merge: false, expectHead: h1.slice(0, 12) });
    assert.equal(ok.verdict, 'green');
  });
  test('after update-branch, a new head that is NOT a child of the old head is a foreign push and is refused', async () => {
    const f = fakeGh({ views: [view({ headRefOid: h1, mergeStateStatus: 'BEHIND' }), view({ headRefOid: h2 })], parents: ['f'.repeat(40), 'e'.repeat(40)] });
    const r = await go(f);
    assert.equal(r.reason, 'head-moved');
    assert.equal(f.mergeCalls().length, 0);
  });
  test('a one-parent child of the old head (an ordinary push) is not an update-branch', async () => {
    const f = fakeGh({ views: [view({ headRefOid: h1, mergeStateStatus: 'BEHIND' }), view({ headRefOid: h2 })], parents: [h1] });
    assert.equal((await go(f)).reason, 'head-moved');
  });
  test('--head pins every read: a later head in report mode is refused, not followed', async () => {
    const f = fakeGh({ views: [view({ headRefOid: h1, statusCheckRollup: [run('ci', null, 'IN_PROGRESS')] }), view({ headRefOid: h2 })] });
    const r = await go(f, { merge: false, expectHead: h1.slice(0, 12) });
    assert.equal(r.reason, 'head-mismatch');
  });
  test('a check that goes pending again restarts the settle window', async () => {
    const done = [run('ci'), run('e2e')]; const rerun = [run('ci'), run('e2e', null, 'IN_PROGRESS')];
    const f = fakeGh({ views: [view({ statusCheckRollup: done }), view({ statusCheckRollup: done }), view({ statusCheckRollup: rerun }), view({ statusCheckRollup: [run('ci'), run('e2e', 'FAILURE')] })] });
    const r = await go(f, { merge: false, settleMs: 40_000 });
    assert.equal(r.verdict, 'failed');
  });
  test('an unreadable parent lookup counts as NOT ours', async () => {
    const f = fakeGh({ views: [view({ headRefOid: h1, mergeStateStatus: 'BEHIND' }), view({ headRefOid: h2 })] });
    const base = f.gh;
    f.gh = (a) => (a[0] === 'api' ? { status: 1, stdout: '', stderr: 'boom' } : base(a));
    assert.equal((await go(f)).reason, 'head-moved');
  });
  test('merge succeeded but the read-back failed: NOT reported merged, exits 1', async () => {
    let n = 0;
    const gh = (a) => {
      if (a[1] === 'view') { n += 1; return n === 1 ? { status: 0, stdout: JSON.stringify(view()), stderr: '' } : { status: 1, stdout: '', stderr: 'HTTP 502' }; }
      return { status: 0, stdout: '', stderr: '' };
    };
    const r = await processPr(7, { merge: true, settleMs: 0 }, { gh, ...clock(), log: () => {} });
    assert.equal(r.verdict, 'merge-unconfirmed');
    assert.equal(r.merged, false);
    assert.equal(exitCodeFor([r]), 1);
  });
  test('an accepted update whose head never moves times out at the per-PR budget', async () => {
    const f = fakeGh({ views: [view({ mergeStateStatus: 'BEHIND' })] });
    const r = await go(f, { timeoutMs: 100_000, updateSettleMs: 10_000_000 });
    assert.equal(r.verdict, 'timeout');
  });
  test('a timeout on the first queued PR exits 3, not 1', async () => {
    const gh = () => ({ status: 0, stdout: JSON.stringify(view({ statusCheckRollup: [run('ci', null, 'IN_PROGRESS')] })), stderr: '' });
    const res = await runQueue([1, 2], { merge: true, timeoutMs: 60_000 }, { gh, ...clock(), log: () => {} });
    assert.deepEqual(res.map((x) => x.verdict), ['timeout', 'not-attempted']);
    assert.equal(exitCodeFor(res), 3);
  });
  test('deploy lookup: persistent gh failure is unmeasured with the error, not "never appeared"', async () => {
    const f = fakeGh({ views: [view(), merged()], api: () => ({ status: 1, stdout: '', stderr: 'HTTP 403: forbidden' }) });
    const r = await go(f, { deployWait: 'deploy' });
    assert.equal(r.deploy.state, 'unmeasured');
    assert.match(r.deploy.reason, /403/);
  });
  test('boolean flags reject an equals value instead of discarding it', () => {
    assert.throws(() => parseArgv(['--pr', '1', '--merge=false']), /takes no value/);
    assert.throws(() => parseArgv(['--pr', '1', '--wait-only', '--follow-head=false']), /takes no value/);
  });
  test('--head needs one PR and a hex sha', () => {
    assert.throws(() => buildOptions(parseArgv(['--pr', '1,2', '--wait-only', '--head', 'abcdef1'])), /exactly one/);
    assert.throws(() => buildOptions(parseArgv(['--pr', '1', '--wait-only', '--head', 'zzz'])), /hex/);
  });
});

describe('timeouts', () => {
  test('a timeout exits 3 and names what is still pending', async () => {
    const f = fakeGh({ views: [view({ statusCheckRollup: [run('ci'), run('e2e', null, 'IN_PROGRESS'), run('build', null, 'QUEUED')] })] });
    const r = await go(f, { timeoutMs: 100_000, pollMs: 20_000 });
    assert.equal(r.verdict, 'timeout');
    assert.deepEqual(r.pending, ['e2e', 'build']);
    assert.equal(exitCodeFor([r]), 3);
    assert.match(renderReport([r]), /still pending: e2e, build/);
    assert.equal(f.mergeCalls().length, 0);
  });
  test('gh failing on every read is refused loudly, not read as pending forever', async () => {
    const gh = () => ({ status: 1, stdout: '', stderr: 'HTTP 401: Bad credentials' });
    const r = await processPr(7, { merge: false }, { gh, ...clock(), log: () => {} });
    assert.equal(r.reason, 'gh-error');
    assert.match(r.detail, /401/);
  });
});

describe('deploy wait', () => {
  const api = (seq) => { let i = 0; return () => ({ status: 0, stdout: seq[Math.min(i++, seq.length - 1)].map((c) => JSON.stringify(c)).join('\n'), stderr: '' }); };
  test('waits for the named check run on the merge commit', async () => {
    const f = fakeGh({ views: [view(), merged()], api: api([[], [{ name: 'deploy', status: 'in_progress' }], [{ name: 'deploy', status: 'completed', conclusion: 'success' }]]) });
    const r = await go(f, { deployWait: 'deploy' });
    assert.equal(r.deploy.state, 'pass');
    assert.ok(f.calls.at(-1).includes(`repos/o/r/commits/${'m'.repeat(40)}/check-runs?per_page=100`));
    assert.ok(f.calls.at(-1).includes('--paginate'));
  });
  test('a failed deploy keeps merged:true and exits 1', async () => {
    const f = fakeGh({ views: [view(), merged()], api: api([[{ name: 'deploy', status: 'completed', conclusion: 'failure' }]]) });
    const r = await go(f, { deployWait: 'deploy' });
    assert.equal(r.merged, true);
    assert.equal(r.deploy.state, 'fail');
    assert.equal(exitCodeFor([r]), 1);
  });
  test('a deploy that never appears times out (exit 3)', async () => {
    const f = fakeGh({ views: [view(), merged()] });
    const r = await go(f, { deployWait: 'deploy', deployTimeoutMs: 60_000 });
    assert.equal(r.deploy.state, 'timeout');
    assert.equal(exitCodeFor([r]), 3);
  });
});

describe('serial queue', () => {
  test('merges PRs one at a time, in order, each on its own head', async () => {
    const order = [];
    const gh = (args) => {
      if (args[1] === 'view') {
        const n = args[2];
        const done = order.includes(`merge ${n}`);
        return { status: 0, stdout: JSON.stringify(done ? merged({ number: Number(n), url: url(n), headRefOid: n.repeat(40).slice(0, 40) }) : view({ number: Number(n), url: url(n), headRefOid: n.repeat(40).slice(0, 40) })), stderr: '' };
      }
      if (args[1] === 'merge') { order.push(`merge ${args[2]}`); return { status: 0, stdout: '', stderr: '' }; }
      return { status: 1, stdout: '', stderr: 'x' };
    };
    const res = await runQueue([1, 2, 3], { merge: true }, { gh, ...clock(), log: () => {} });
    assert.deepEqual(order, ['merge 1', 'merge 2', 'merge 3']);
    assert.ok(res.every((r) => r.merged));
  });
  test('merge mode stops at the first failure; the rest are not-attempted, not skipped silently', async () => {
    const done = new Set();
    const gh = (args) => {
      if (args[1] === 'merge') { done.add(args[2]); return { status: 0, stdout: '', stderr: '' }; }
      const n = args[2];
      const base = view({ number: Number(n), url: url(n), statusCheckRollup: n === '2' ? [run('ci', 'FAILURE')] : [run('ci')] });
      return { status: 0, stdout: JSON.stringify(done.has(n) ? { ...base, state: 'MERGED', mergeCommit: { oid: 'm'.repeat(40) } } : base), stderr: '' };
    };
    const res = await runQueue([1, 2, 3], { merge: true }, { gh, ...clock(), log: () => {} });
    assert.deepEqual(res.map((r) => r.verdict), ['merged', 'failed', 'not-attempted']);
    assert.equal(exitCodeFor(res), 1);
    assert.deepEqual([...done], ['1']);
  });
  test('report mode visits every PR even when one is red', async () => {
    const gh = (args) => ({ status: 0, stdout: JSON.stringify(view({ number: Number(args[2]), statusCheckRollup: args[2] === '1' ? [run('ci', 'FAILURE')] : [run('ci')] })), stderr: '' });
    const res = await runQueue([1, 2], { merge: false }, { gh, ...clock(), log: () => {} });
    assert.deepEqual(res.map((r) => r.verdict), ['failed', 'green']);
  });
});

describe('CLI surface', () => {
  test('flags are validated before anything runs', () => {
    const bad = (argv, re) => assert.throws(() => buildOptions(parseArgv(argv)), re);
    bad([], /--pr/);
    bad(['--pr', '1'], /say what you want/);
    bad(['--pr', '1', '--merge', '--wait-only'], /mutually exclusive/);
    bad(['--pr', 'abc', '--wait-only'], /not a PR number/);
    bad(['--pr', '1', '--wait-only', '--deploy-wait', 'x'], /only with --merge/);
    bad(['--pr', '1', '--wait-only', '--timeout-min', '0'], /positive/);
  });
  test('an unknown flag exits 2 and nothing is merged', () => {
    const r = spawnSync(process.execPath, [CLI, '--pr', '1', '--merge', '--yolo'], { encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /unknown flag/);
  });
  test('--selfcheck-relocation prints OK', () => {
    const r = spawnSync(process.execPath, [CLI, '--selfcheck-relocation'], { encoding: 'utf8' });
    assert.equal(r.stdout.trim(), 'OK');
  });
  test('main emits one envelope with a report, and the exit code survives emit', async () => {
    const f = fakeGh({ views: [view({ statusCheckRollup: [run('ci'), run('e2e', null, 'IN_PROGRESS')] })] });
    let env; const prev = process.exitCode;
    const code = await main(['--pr', '7', '--wait-only', '--timeout-min', '1', '--poll-sec', '20'], { gh: f.gh, ...clock(), log: () => {}, emit: (e) => { env = e; } });
    assert.equal(code, 3);
    assert.equal(env.ok, false);
    assert.equal(env.results[0].verdict, 'timeout');
    assert.match(env.report, /still pending: e2e/);
    process.exitCode = prev;
  });
  test('--gh-account that cannot be read fails closed with a usage error', async () => {
    const spawn = () => ({ status: 1, stdout: '', stderr: 'no' });
    await assert.rejects(() => main(['--pr', '1', '--wait-only', '--gh-account', 'nobody'], { env: { PATH: process.env.PATH }, gh: () => ({}) , spawn }), (e) => e.code === 'ARGV_ERROR' || /gh-account/.test(e.message));
  });
});

// ── merge train (docs/plans/consumer-merge-train.md) ────────────────────────────────────────────────────────────────
const BASE = H('b');
/**
 * A GitHub world for trains: per-PR head, rollup and merge state, plus the three histories a train reads (compare,
 * check-run attempts, commit statuses) and commit parents. Every call is recorded in order.
 */
function trainWorld(prs, { behind = {}, attempts = {}, statuses = {}, parents = {}, inBase = () => true, landedOn = BASE, api = {}, onUpdate = null } = {}) {
  const calls = []; const merged = new Set();
  const gh = (args) => {
    calls.push(args.join(' '));
    const [a0, a1, a2] = args;
    if (a0 === 'pr' && a1 === 'view') {
      const p = prs[a2];
      p.reads = (p.reads ?? 0) + 1;
      const base = typeof p.base === 'function' ? p.base(p.reads) : (p.base ?? 'main');
      const v = view({ number: Number(a2), url: url(a2), headRefOid: p.head, baseRefName: base, statusCheckRollup: p.rollup ?? [run('ci')], mergeStateStatus: typeof p.ms === 'function' ? p.ms(p) : (p.ms ?? 'CLEAN') });
      return { status: 0, stdout: JSON.stringify(merged.has(a2) ? { ...v, baseRefName: p.mergedBase ?? base, state: 'MERGED', mergeCommit: { oid: H(String(a2).slice(-1) === '7' ? 'e' : 'f') } } : v), stderr: '' };
    }
    if (a0 === 'pr' && a1 === 'merge') { merged.add(a2); return { status: 0, stdout: '', stderr: '' }; }
    if (a0 === 'pr' && a1 === 'update-branch') { onUpdate?.(a2, prs); return { status: 0, stdout: '', stderr: '' }; }
    if (a0 !== 'api') return { status: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` };
    const path = args.find((x) => x.startsWith('repos/'));
    // The history reads must ask for EVERY attempt and EVERY page: a fake that answered anything would hide a dropped flag.
    // Checked before any per-test override, so no test can answer a read the production code built wrongly.
    if (/check-runs/.test(path) && (!path.includes('filter=all') || !args.includes('--paginate') || !args.some((x) => x.includes('(.check_runs | type) == "array"')))) return { status: 1, stdout: '', stderr: 'test fake: check-runs read without filter=all, --paginate or the array-page guard' };
    if (/\/statuses/.test(path) && (!args.includes('--paginate') || !args.some((x) => x.includes('if type == "array"')))) return { status: 1, stdout: '', stderr: 'test fake: statuses read without --paginate or the array-page guard' };
    for (const [re, fn] of Object.entries(api)) if (new RegExp(re).test(path)) return fn(path);
    let m;
    if ((m = /compare\/main\.\.\.([0-9a-f]{40})$/.exec(path))) return { status: 0, stdout: JSON.stringify({ behind: behind[m[1]] ?? 0, base: BASE }), stderr: '' };
    if ((m = /compare\/([0-9a-f]{40})\.\.\.main$/.exec(path))) return { status: 0, stdout: inBase(m[1]) ? 'ahead' : 'diverged', stderr: '' };
    if ((m = /commits\/([0-9a-f]{40})\/check-runs/.exec(path))) {
      const rows = attempts[m[1]] ?? [{ name: 'ci', status: 'completed', conclusion: 'success' }];
      return { status: 0, stdout: [JSON.stringify({ page: true, total: rows.length, n: rows.length }), ...rows.map((r) => JSON.stringify(r))].join('\n'), stderr: '' };
    }
    if ((m = /commits\/([0-9a-f]{40})\/statuses/.exec(path))) return { status: 0, stdout: (statuses[m[1]] ?? []).map((s) => JSON.stringify(s)).join('\n'), stderr: '' };
    if ((m = /commits\/([0-9a-f]{40})$/.exec(path))) return { status: 0, stdout: JSON.stringify(parents[m[1]] ?? [landedOn]), stderr: '' };
    return { status: 1, stdout: '', stderr: `unexpected api ${path}` };
  };
  return { gh, calls, merged, mergeCalls: () => calls.filter((c) => c.startsWith('pr merge')) };
}
const train = (w, queue, opts = {}) => runQueue(queue, { merge: true, train: true, continueOnFail: true, settleMs: 0, ...opts }, { gh: w.gh, ...clock(), log: () => {} });

describe('merge train: pins, skips and order', () => {
  test('a red PR is skipped and the next PR still merges; one merge call', async () => {
    const w = trainWorld({ 7: { head: H('1'), rollup: [run('ci', 'FAILURE')] }, 8: { head: H('2') } });
    const res = await train(w, [{ pr: '7', head: H('1') }, { pr: '8', head: H('2') }]);
    assert.deepEqual(res.map((r) => r.verdict), ['failed', 'merged']);
    assert.deepEqual(w.mergeCalls(), [`pr merge 8 --squash --match-head-commit ${H('2')}`]);
    assert.equal(exitCodeFor(res), 1);
  });
  test('negative control: WITHOUT continueOnFail the same queue stops (the old behaviour)', async () => {
    const w = trainWorld({ 7: { head: H('1'), rollup: [run('ci', 'FAILURE')] }, 8: { head: H('2') } });
    const res = await runQueue([{ pr: '7', head: H('1') }, { pr: '8', head: H('2') }], { merge: true, train: true, settleMs: 0 }, { gh: w.gh, ...clock(), log: () => {} });
    assert.deepEqual(res.map((r) => r.verdict), ['failed', 'not-attempted']);
  });
  test('a head that is not the audited pin is skipped (head-mismatch); the next PR merges', async () => {
    const w = trainWorld({ 7: { head: H('9') }, 8: { head: H('2') } });
    const res = await train(w, [{ pr: '7', head: H('1') }, { pr: '8', head: H('2') }]);
    assert.deepEqual(res.map((r) => r.reason), ['head-mismatch', 'merged']);
  });
  test('one PR at a time: PR 8 is first read only after PR 7 merged', async () => {
    const w = trainWorld({ 7: { head: H('1') }, 8: { head: H('2') } });
    await train(w, [{ pr: '7', head: H('1') }, { pr: '8', head: H('2') }]);
    const merge7 = w.calls.indexOf(`pr merge 7 --squash --match-head-commit ${H('1')}`);
    const first8 = w.calls.findIndex((c) => c.startsWith('pr view 8'));
    assert.ok(merge7 >= 0 && first8 > merge7, 'PR 8 must not be touched before PR 7 is done');
  });
  test('nothing local is read: the train talks only to gh (no git runner exists in its deps)', async () => {
    const w = trainWorld({ 7: { head: H('1') } });
    const res = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(res[0].verdict, 'merged');
    assert.ok(w.calls.every((c) => c.startsWith('pr ') || c.startsWith('api ')));
  });
});

const PG = (total, n) => JSON.stringify({ page: true, total, n });
const OK = JSON.stringify({ name: 'ci', status: 'completed', conclusion: 'success' });
describe('merge train: a rerun never clears a red head', () => {
  test('a complete multi-page history is read and merges; an empty status array is an empty history', async () => {
    const w = trainWorld({ 7: { head: H('1') } }, { api: { 'check-runs': () => ({ status: 0, stdout: [PG(3, 2), OK, OK, PG(3, 1), OK].join('\n'), stderr: '' }), statuses: () => ({ status: 0, stdout: '', stderr: '' }) } });
    const [r] = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(r.verdict, 'merged');
  });
  test('a failure posted after the pre-merge read is caught on the post-merge re-read: merged-unverified, exit 1', async () => {
    let reads = 0;
    const w = trainWorld({ 7: { head: H('1') } }, { api: { 'check-runs': () => { reads += 1; return { status: 0, stdout: [PG(1, 1), JSON.stringify({ name: 'ci', status: 'completed', conclusion: w.mergeCalls().length ? 'failure' : 'success' })].join('\n'), stderr: '' }; } } });
    const res = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(res[0].verdict, 'merged');
    assert.equal(res[0].postMergeHistory.state, 'red');
    assert.equal(exitCodeFor(res), 1);
    assert.match(renderReport(res), /RED AFTER LANDING[\s\S]*when it ran is not established[\s\S]*does not clear it\. Investigate that check, then revert e{40} or land a fix forward/);
  });
  test('a failed attempt under a green rerun -> failed-then-rerun, no merge', async () => {
    const w = trainWorld({ 7: { head: H('1') } }, { attempts: { [H('1')]: [{ name: 'ci', status: 'completed', conclusion: 'failure' }, { name: 'ci', status: 'completed', conclusion: 'success' }] } });
    const [r] = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(r.reason, 'failed-then-rerun');
    assert.deepEqual(r.failures, ['ci']);
    assert.equal(w.mergeCalls().length, 0);
  });
  test('negative control: the same history WITHOUT train merges (report of the latest attempt only)', async () => {
    const w = trainWorld({ 7: { head: H('1') } }, { attempts: { [H('1')]: [{ name: 'ci', status: 'completed', conclusion: 'failure' }] } });
    const r = await processPr('7', { merge: true, settleMs: 0 }, { gh: w.gh, ...clock(), log: () => {} });
    assert.equal(r.verdict, 'merged');
  });
  test('a failing-then-success commit STATUS is red too', async () => {
    const w = trainWorld({ 7: { head: H('1') } }, { statuses: { [H('1')]: [{ context: 'legacy', state: 'success' }, { context: 'legacy', state: 'failure' }] } });
    const [r] = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(r.reason, 'failed-then-rerun');
  });
  test('cancelled is not red; an allowed name is ignored', async () => {
    const w = trainWorld({ 7: { head: H('1') } }, { attempts: { [H('1')]: [{ name: 'ci', status: 'completed', conclusion: 'cancelled' }, { name: 'lint', status: 'completed', conclusion: 'failure' }, { name: 'ci', status: 'completed', conclusion: 'success' }] } });
    const [r] = await train(w, [{ pr: '7', head: H('1') }], { allowFail: new Set(['lint']) });
    assert.equal(r.verdict, 'merged');
  });
  test('history unreadable, malformed, or short of total_count -> attempts-unmeasured, no merge', async () => {
    for (const api of [
      { 'check-runs': () => ({ status: 1, stdout: `${PG(1, 1)}\n${OK}`, stderr: 'HTTP 502 after page 1' }) },
      { 'check-runs': () => ({ status: 0, stdout: 'not json', stderr: '' }) },
      { 'check-runs': () => ({ status: 0, stdout: `${PG(2, 1)}\n${OK}`, stderr: '' }) }, // total 2, one received
      { 'check-runs': () => ({ status: 0, stdout: PG(3, 0), stderr: '' }) }, // a nonzero total on an empty page
      { 'check-runs': () => ({ status: 0, stdout: `${PG(1, 1)}\n${OK}\n${PG(2, 0)}`, stderr: '' }) }, // pages disagree
      { 'check-runs': () => ({ status: 0, stdout: OK, stderr: '' }) }, // rows with no page metadata
      { 'check-runs': () => ({ status: 0, stdout: '[1,2]', stderr: '' }) },
      { statuses: () => ({ status: 0, stdout: '{"state":"success"}', stderr: '' }) },
    ]) {
      const w = trainWorld({ 7: { head: H('1') } }, { api });
      const [r] = await train(w, [{ pr: '7', head: H('1') }]);
      assert.equal(r.reason, 'attempts-unmeasured', JSON.stringify(Object.keys(api)));
      assert.equal(w.mergeCalls().length, 0);
    }
  });
  test('classifyAttempts over both sources; empty history is clean', () => {
    assert.deepEqual(classifyAttempts([], []), []);
    assert.deepEqual(classifyAttempts([{ name: 'a', status: 'completed', conclusion: 'timed_out' }, { name: 'b', status: 'in_progress', conclusion: null }], [{ context: 'c', state: 'error' }]), ['a', 'c']);
  });
});

describe('merge train: behind, without assuming the base requires it', () => {
  const updatedWorld = (extra = {}) => trainWorld({ 7: { head: H('1') } }, {
    behind: { [H('1')]: 2 }, parents: { [H('3')]: [H('1'), H('c')] },
    onUpdate: (n, prs) => { prs[n].head = H('3'); }, ...extra,
  });
  test('CLEAN but 2 behind -> update-branch, re-wait, merge pinned to the NEW head', async () => {
    const w = updatedWorld();
    const [r] = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(r.verdict, 'merged');
    assert.equal(r.updates, 1);
    assert.deepEqual(w.mergeCalls(), [`pr merge 7 --squash --match-head-commit ${H('3')}`]);
  });
  test('negative control: without train a CLEAN-but-behind PR merges at once, never updated', async () => {
    const w = updatedWorld();
    const r = await processPr('7', { merge: true, settleMs: 0 }, { gh: w.gh, ...clock(), log: () => {} });
    assert.equal(r.updates, 0);
    assert.ok(!w.calls.some((c) => c.includes('/compare/') || c.includes('check-runs')), 'no extra API calls outside train mode');
  });
  test('the audited head is checked for a red attempt even after the update', async () => {
    const w = updatedWorld({ attempts: { [H('1')]: [{ name: 'ci', status: 'completed', conclusion: 'failure' }, { name: 'ci', status: 'completed', conclusion: 'success' }] } });
    const [r] = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(r.reason, 'failed-then-rerun');
    assert.equal(w.mergeCalls().length, 0);
  });
  test('a foreign two-parent head (second parent not in the base) is refused head-moved', async () => {
    const w = updatedWorld({ inBase: () => false });
    const [r] = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(r.reason, 'head-moved');
    assert.equal(w.mergeCalls().length, 0);
  });
  test('parents in the wrong order (old head second) is not our update', async () => {
    const w = updatedWorld({ parents: { [H('3')]: [H('c'), H('1')] } });
    const [r] = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(r.reason, 'head-moved');
  });
  test('behind unreadable -> behind-unmeasured, no merge', async () => {
    const w = trainWorld({ 7: { head: H('1') } }, { api: { 'compare/main': () => ({ status: 1, stdout: '', stderr: 'HTTP 404' }) } });
    const [r] = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(r.reason, 'behind-unmeasured');
    assert.equal(w.mergeCalls().length, 0);
  });
});

describe('merge train: the base it landed on', () => {
  test('the squash landed on the tested base -> clean, exit 0', async () => {
    const w = trainWorld({ 7: { head: H('1') } });
    const res = await train(w, [{ pr: '7', head: H('1') }]);
    assert.deepEqual(res[0].landedBase, { state: 'tested', sha: BASE });
    assert.equal(exitCodeFor(res), 0);
  });
  test('the base moved between compare and merge -> merged, landedOnUntestedBase, exit 1, remediation in the report', async () => {
    const w = trainWorld({ 7: { head: H('1') } }, { landedOn: H('d') });
    const res = await train(w, [{ pr: '7', head: H('1') }]);
    assert.equal(res[0].verdict, 'merged');
    assert.deepEqual(res[0].landedOnUntestedBase, { tested: BASE, actual: H('d') });
    assert.equal(exitCodeFor(res), 1);
    assert.match(renderReport(res), /LANDED ON AN UNTESTED BASE[\s\S]*remediation: get CI for the squash commit e{40} itself[\s\S]*not attributable/);
  });
  test('exit precedence: refused beats timeout beats clean', () => {
    const merged = { ok: true, verdict: 'merged', merged: true, landedBase: { state: 'tested' } };
    assert.equal(exitCodeFor([merged]), 0);
    assert.equal(exitCodeFor([merged, { ok: false, verdict: 'timeout' }]), 3);
    assert.equal(exitCodeFor([{ ok: false, verdict: 'timeout' }, { ok: false, verdict: 'refused' }]), 1);
    assert.equal(exitCodeFor([{ ok: false, verdict: 'timeout' }, { ...merged, landedBase: { state: 'unmeasured' } }]), 1);
  });
});

describe('merge train: CLI and lease', () => {
  test('pins: full 40-hex required in a train; malformed, abbreviated, duplicate and unpinned refused', () => {
    const bad = (argv, re) => assert.throws(() => buildOptions(parseArgv(argv)), re);
    bad(['--train', '--pr', '7'], /pin every PR/);
    bad(['--train', '--pr', '7@abc1234'], /FULL 40-character/);
    bad(['--train', '--pr', '7@xyz'], /not a PR number/);
    bad(['--train', '--pr', `7@${H('1')},7@${H('2')}`], /named twice/);
    bad(['--train', '--pr', 'current'], /not "current"/);
    bad(['--train', '--wait-only', '--pr', `7@${H('1')}`], /--wait-only/);
    bad(['--train', '--follow-head', '--pr', `7@${H('1')}`], /never follows/);
    bad(['--merge', '--head', H('1'), '--pr', `7@${H('1')}`], /not both/);
    bad(['--merge', '--lease-wait', '5', '--pr', '7'], /only with --train/);
    bad(['--train', '--lease-wait', '721', '--pr', `7@${H('1')}`], /0 to 720/);
    const o = buildOptions(parseArgv(['--train', '--pr', `7@${H('A'.toLowerCase())},8@${H('2').toUpperCase()}`]));
    assert.deepEqual(o.queue, [{ pr: '7', head: H('a') }, { pr: '8', head: H('2') }]);
    assert.equal(o.opts.merge, true); assert.equal(o.opts.continueOnFail, true); assert.equal(o.leaseWaitMin, 30);
  });
  test('the queue runs INSIDE the lease, requested as gate / high / ci-merge-train', async () => {
    const w = trainWorld({ 7: { head: H('1') } });
    let req = null; let env;
    const runUnderLease = async (opts, job) => { req = opts; return { ran: true, outcome: 'ran', result: await job({}) }; };
    const code = await main(['--train', '--lease-wait', '0', '--pr', `7@${H('1')}`], { gh: w.gh, ...clock(), log: () => {}, env: {}, emit: (e) => { env = e; }, lease: { dir: 'C:/lease', identity: { repoKey: 'k', repo: 'o/r' }, runUnderLease } });
    assert.equal(code, 0);
    assert.deepEqual({ kind: req.kind, priority: req.priority, holder: req.identity.holder, waitMin: req.waitMin, endTurn: req.endTurn }, { kind: 'gate', priority: 'high', holder: 'ci-merge-train', waitMin: 0, endTurn: true });
    assert.equal(env.mode, 'train'); assert.equal(env.lease.outcome, 'ran'); assert.equal(env.results[0].verdict, 'merged');
  });
  test('lease not granted -> exit 3, zero gh calls; lease unusable -> exit 1, zero gh calls', async () => {
    const prev = process.exitCode;
    for (const [lease, want] of [
      [{ dir: 'C:/lease', identity: { repoKey: 'k', repo: 'o/r' }, runUnderLease: async () => ({ ran: false, outcome: 'not-granted', reason: 'the slot is held' }) }, 3],
      [{ identity: { repoKey: 'k', repo: 'o/r' } }, 1], // FLEET_MACHINE_DIR relative below -> LeaseConfigError
    ]) {
      const w = trainWorld({ 7: { head: H('1') } }); let env;
      const code = await main(['--train', '--pr', `7@${H('1')}`], { gh: w.gh, ...clock(), log: () => {}, env: { FLEET_MACHINE_DIR: 'relative/dir' }, emit: (e) => { env = e; }, lease });
      assert.equal(code, want);
      assert.equal(w.calls.length, 0, 'nothing read or merged without the lease');
      assert.equal(env.ok, false); assert.deepEqual(env.results, []);
    }
    process.exitCode = prev;
  });
  test('the consumer sync closure carries every lease module the CLI imports', async () => {
    const { getSyncClosure } = await import('../scripts/lib/sync-inventory.mjs');
    const files = new Set(getSyncClosure().files.map((f) => f.split(path.sep).join('/')));
    for (const f of ['scripts/ci-merge.mjs', 'scripts/lib/ci-merge.mjs', 'scripts/lib/fleet/lease-run.mjs', 'scripts/lib/fleet/lease.mjs', 'scripts/lib/fleet/lease-cmd.mjs']) {
      assert.ok([...files].some((x) => x.endsWith(f)), `${f} missing from the sync closure`);
    }
  });
});

describe('merge train: audit round 1 fixes', () => {
  test('a red attempt on a BEHIND audited head is skipped before any update-branch (strict and non-strict bases)', async () => {
    const red = { [H('1')]: [{ name: 'ci', status: 'completed', conclusion: 'failure' }, { name: 'ci', status: 'completed', conclusion: 'success' }] };
    for (const extra of [{ behind: { [H('1')]: 2 } }, {}]) {
      const ms = extra.behind ? 'CLEAN' : 'BEHIND';
      const w = trainWorld({ 7: { head: H('1'), ms } }, { attempts: red, ...extra });
      const [r] = await train(w, [{ pr: '7', head: H('1') }]);
      assert.equal(r.reason, 'failed-then-rerun', ms);
      assert.ok(!w.calls.some((c) => c.startsWith('pr update-branch')), `${ms}: no update-branch for a head already red`);
    }
  });
  test('a PR retargeted between reads is refused base-changed before any merge', async () => {
    // Checks still running on the first read, so the train reads again; by then the PR targets another branch.
    const w = trainWorld({ 7: { head: H('1'), base: (n) => (n === 1 ? 'main' : 'release'), rollup: [run('ci', null, 'IN_PROGRESS')] } });
    const [r] = await runQueue([{ pr: '7', head: H('1') }], { merge: true, train: true, continueOnFail: true, settleMs: 0, timeoutMs: 1e9 }, { gh: w.gh, ...clock(), log: () => {} });
    assert.equal(r.reason, 'base-changed');
    assert.equal(w.mergeCalls().length, 0);
  });
  test('merged onto another branch -> merged-unverified, the train STOPS, the rest not-attempted', async () => {
    const w = trainWorld({ 7: { head: H('1'), mergedBase: 'release' }, 8: { head: H('2') } });
    const res = await train(w, [{ pr: '7', head: H('1') }, { pr: '8', head: H('2') }]);
    assert.deepEqual(res[0].landedOnOtherBranch, { expected: 'main', actual: 'release' });
    assert.equal(res[1].verdict, 'not-attempted');
    assert.match(res[1].reason, /merged unverified/);
    assert.deepEqual(w.mergeCalls(), [`pr merge 7 --squash --match-head-commit ${H('1')}`]);
    assert.equal(exitCodeFor(res), 1);
    assert.match(renderReport(res), /LANDED ON ANOTHER BRANCH[\s\S]*remediation: e{40} landed on release, not main/);
  });
  test('the base moving under a merge also stops the train (no more merges on a suspect base)', async () => {
    const w = trainWorld({ 7: { head: H('1') }, 8: { head: H('2') } }, { landedOn: H('d') });
    const res = await train(w, [{ pr: '7', head: H('1') }, { pr: '8', head: H('2') }]);
    assert.deepEqual(res.map((r) => r.verdict), ['merged', 'not-attempted']);
  });
  test('invalid history records are unmeasured, never ignored as clean', async () => {
    for (const row of [
      { name: 'ci', status: 'completed', conclusion: null },
      { name: 'ci', status: null, conclusion: 'failure' },
      { name: 'ci', status: 'exploded', conclusion: null },
      { name: '', status: 'completed', conclusion: 'success' },
      { name: 'ci', status: 'completed', conclusion: 'weird' },
    ]) {
      const w = trainWorld({ 7: { head: H('1') } }, { attempts: { [H('1')]: [row] } });
      const [r] = await train(w, [{ pr: '7', head: H('1') }]);
      assert.equal(r.reason, 'attempts-unmeasured', JSON.stringify(row));
    }
    for (const st of [{ context: 'ci', state: null }, { context: null, state: 'failure' }, { context: 'ci', state: 'meh' }]) {
      const w = trainWorld({ 7: { head: H('1') } }, { statuses: { [H('1')]: [st] } });
      const [r] = await train(w, [{ pr: '7', head: H('1') }]);
      assert.equal(r.reason, 'attempts-unmeasured', JSON.stringify(st));
    }
  });
  test('an unmeasured post-merge history has its own remediation (recover the history), not the squash-CI one', () => {
    const r = { merged: true, mergeCommit: H('e'), postMergeHistory: { state: 'unmeasured', sha: H('1'), error: 'HTTP 502' }, landedBase: { state: 'tested' } };
    const lines = remediationLines(r);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /recover the full check history/);
  });
  test('a leading-zero PR number is refused, so 007 and 7 cannot both enter a train', () => {
    assert.throws(() => buildOptions(parseArgv(['--train', '--pr', `7@${H('1')},007@${H('1')}`])), /no leading zero/);
  });
});

describe('merge train: the REAL machine lease', () => {
  test('while another holder has the gate slot the train exits 3 with zero gh calls; once released it runs', async () => {
    const { runUnderLease } = await import('../scripts/lib/fleet/lease-run.mjs');
    const fs = await import('node:fs'); const os = await import('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-merge-train-lease-'));
    const identity = { repoKey: 'abcdef012345', repo: 'o/r' }; // the lease schema's repoKey: 12 lowercase hex
    // hostGate null: this test is about the slot, and a real host reading on a busy machine would make it flaky.
    const lease = { dir, identity, hostGate: null };
    const prev = process.exitCode;
    // Held outside the try, so `finally` can always release the competing job and wait for it, whatever failed first.
    let release = () => {}; const held = new Promise((r) => { release = r; });
    let other = Promise.resolve();
    try {
      let granted; const grantedP = new Promise((r) => { granted = r; });
      other = runUnderLease({ dir, identity: { repoKey: identity.repoKey, holder: 'someone-else' }, repo: 'o/r', kind: 'gate', forMin: 30, waitMin: 0, log: () => {} }, async () => { granted(); await held; });
      // If the competing holder is not granted, fail with its outcome instead of hanging on a promise nothing resolves.
      await Promise.race([grantedP, other.then((r) => { throw new Error(`the competing holder was not granted: ${JSON.stringify(r)}`); })]);
      const w1 = trainWorld({ 7: { head: H('1') } }); let env1;
      const code1 = await main(['--train', '--lease-wait', '0', '--pr', `7@${H('1')}`], { gh: w1.gh, ...clock(), log: () => {}, env: {}, emit: (e) => { env1 = e; }, lease });
      assert.equal(code1, 3, JSON.stringify(env1?.lease));
      assert.equal(env1.lease.outcome, 'not-granted');
      assert.equal(w1.calls.length, 0);
      release(); await other;
      const w2 = trainWorld({ 7: { head: H('1') } }); let env2;
      const code2 = await main(['--train', '--lease-wait', '0', '--pr', `7@${H('1')}`], { gh: w2.gh, ...clock(), log: () => {}, env: {}, emit: (e) => { env2 = e; }, lease });
      assert.equal(code2, 0, JSON.stringify(env2?.lease));
      assert.equal(env2.results[0].verdict, 'merged');
    } finally {
      release();
      await other.catch(() => {}); // settled before the directory goes; a failure above is still the one reported
      process.exitCode = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('merge train: audit round 3 fix', () => {
  test('a merge accepted but not read back (merge-unconfirmed) STOPS the train: its state is unknown', async () => {
    const w = trainWorld({ 7: { head: H('1') }, 8: { head: H('2') } });
    let merged7 = false;
    const gh = (args) => {
      if (args[0] === 'pr' && args[1] === 'merge' && args[2] === '7') merged7 = true;
      if (merged7 && args[0] === 'pr' && args[1] === 'view' && args[2] === '7') return { status: 1, stdout: '', stderr: 'HTTP 502' };
      return w.gh(args);
    };
    const res = await runQueue([{ pr: '7', head: H('1') }, { pr: '8', head: H('2') }], { merge: true, train: true, continueOnFail: true, settleMs: 0 }, { gh, ...clock(), log: () => {} });
    assert.deepEqual(res.map((r) => r.verdict), ['merge-unconfirmed', 'not-attempted']);
    assert.ok(!w.calls.some((c) => c.startsWith('pr merge 8')), 'PR 8 must not merge after an unconfirmed merge');
    assert.equal(exitCodeFor(res), 1);
  });
});

describe('merge train: the host-load gate (fleet-lease-host-load-aware)', () => {
  const lease0 = { dir: 'C:/lease', identity: { repoKey: 'abcdef012345', repo: 'o/r' } };
  test('host-busy reaches the envelope as lease.code and the report says the machine is busy: exit 3, nothing read', async () => {
    const w = trainWorld({ 7: { head: H('1') } }); let env; const prev = process.exitCode;
    const runUnderLease = async () => ({ ran: false, outcome: 'not-granted', code: 'host-busy', reason: 'the host is saturated: cpu 97%' });
    const code = await main(['--train', '--lease-wait', '0', '--pr', `7@${H('1')}`], { gh: w.gh, ...clock(), log: () => {}, env: {}, emit: (e) => { env = e; }, lease: { ...lease0, runUnderLease } });
    process.exitCode = prev;
    assert.equal(code, 3);
    assert.deepEqual({ outcome: env.lease.outcome, code: env.lease.code }, { outcome: 'not-granted', code: 'host-busy' });
    assert.match(env.report, /machine is busy \(host-busy\)/);
    assert.equal(w.calls.length, 0);
  });
  test('a ran lease carries no code; another refusal keeps its own code', async () => {
    const w = trainWorld({ 7: { head: H('1') } }); let env; const prev = process.exitCode;
    await main(['--train', '--lease-wait', '0', '--pr', `7@${H('1')}`], { gh: w.gh, ...clock(), log: () => {}, env: {}, emit: (e) => { env = e; }, lease: { ...lease0, runUnderLease: async (o, job) => ({ ran: true, result: await job(), code: 'ignored' }) } });
    assert.equal(env.lease.code, undefined);
    await main(['--train', '--lease-wait', '0', '--pr', `7@${H('1')}`], { gh: w.gh, ...clock(), log: () => {}, env: {}, emit: (e) => { env = e; }, lease: { ...lease0, runUnderLease: async () => ({ ran: false, outcome: 'not-granted', code: 'held', reason: 'the slot is held' }) } });
    process.exitCode = prev;
    assert.equal(env.lease.code, 'held');
    assert.doesNotMatch(env.report, /machine is busy/);
  });
  test('the host gate comes from THIS run\'s environment: off -> null passed, on -> a gate function passed', async () => {
    const seen = [];
    const runUnderLease = async (o) => { seen.push(o.hostGate); return { ran: false, outcome: 'not-granted', code: 'held' }; };
    for (const env of [{ FLEET_HOST_LOAD: 'off' }, {}]) {
      const prev = process.exitCode;
      await main(['--train', '--lease-wait', '0', '--pr', `7@${H('1')}`], { gh: () => ({ status: 1 }), ...clock(), log: () => {}, env, emit: () => {}, lease: { ...lease0, runUnderLease } });
      process.exitCode = prev;
    }
    assert.equal(seen[0], null);
    assert.equal(typeof seen[1], 'function');
  });
  test('the REAL lease refuses a fresh grant on a busy host: host-busy, exit 3, zero gh calls', async () => {
    const fs = await import('node:fs'); const os = await import('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-merge-train-host-'));
    const prev = process.exitCode;
    try {
      const hostGate = async () => ({ verdict: 'busy', reasons: ['cpu 99% >= 90%'], text: 'cpu 99%' });
      const w = trainWorld({ 7: { head: H('1') } }); let env;
      const code = await main(['--train', '--lease-wait', '0', '--pr', `7@${H('1')}`], { gh: w.gh, ...clock(), log: () => {}, env: {}, emit: (e) => { env = e; }, lease: { dir, identity: lease0.identity, hostGate } });
      assert.equal(code, 3, JSON.stringify(env?.lease));
      assert.equal(env.lease.code, 'host-busy');
      assert.equal(w.calls.length, 0);
    } finally {
      process.exitCode = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  test('a bad FLEET_HOST_* variable is an argument error: exit 2 from the CLI, before anything is read', async () => {
    await assert.rejects(
      () => main(['--train', '--pr', `7@${H('1')}`], { gh: () => { throw new Error('gh must not be called'); }, ...clock(), log: () => {}, env: { FLEET_HOST_CPU_MAX_PCT: 'lots' }, emit: () => {}, lease: lease0 }),
      (e) => e.code === 'ARGV_ERROR' && /FLEET_HOST_CPU_MAX_PCT/.test(e.message),
    );
    const r = spawnSync(process.execPath, [CLI, '--train', '--pr', `7@${H('1')}`, '--gh-bin', 'gh-that-does-not-exist'], { encoding: 'utf8', env: { ...process.env, FLEET_HOST_LOAD: 'sometimes' } });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /FLEET_HOST_LOAD/);
  });
});

describe('AI co-author stripping: main()\'s own wiring', () => {
  test('with no injected switch, the hook in the repo it runs in decides whether a squash body is supplied', async (t) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ci-merge-hook-'));
    const cwd = process.cwd();
    const prevExit = process.exitCode;
    t.after(() => { process.chdir(cwd); process.exitCode = prevExit; rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['config', 'core.hooksPath', '.git/hooks'], { cwd: dir });
    process.chdir(dir);
    const commits = { commits: [{ messageHeadline: 'h', messageBody: 'why\n\nCo-authored-by: Claude <noreply@anthropic.com>', authors: [] }], body: '', author: { login: 'o' } };
    const api = () => ({ status: 0, stdout: 'COMMIT_MESSAGES\n', stderr: '' });
    const merge = async (views) => {
      const f = fakeGh({ views, api });
      await ciMain(['--merge', '--pr', '7', '--repo', 'o/r', '--settle-sec', '1', '--poll-sec', '1'], { gh: f.gh, ...clock(), log: () => {}, env: {}, emit: () => {} });
      return f.mergeCalls()[0];
    };
    assert.ok(!(await merge([view(), view(), merged()])).includes('--body-file'), 'no hook: GitHub composes the body');
    writeFileSync(path.join(dir, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\nnode scripts/commit-msg-strip.mjs "$1"\n', { mode: 0o755 });
    assert.ok((await merge([view(), view(), commits, merged()])).includes('--body-file'), 'hook installed: a clean body is supplied');
  });
});
