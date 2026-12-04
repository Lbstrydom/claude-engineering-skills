/**
 * Per-repo gh account (docs/plans/own-model-pr-derived-work-items.md 2.6) and the sweep-first report. gh is always a stub.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveGhAccount, parseAccountMap, GH_ACCOUNT_UNAVAILABLE } from '../scripts/lib/ledger/gh-account.mjs';
import { defaultGraphql, listRecentPrs, GhUnavailableError } from '../scripts/lib/ledger/pr-sweep.mjs';
import { sweepBeforeReport, SWEEP_NON_GATING } from '../scripts/lib/capture/sweep-first.mjs';
import { buildReport, renderReport } from '../scripts/lib/capture/report.mjs';
import { exitCodeFor } from '../scripts/lib/capture/completeness.mjs';

/**
 * A stub `gh`: `accounts` maps login -> token; `sees` is the set of tokens that can read the repo; `active` is the login `gh`
 * would use when no GH_TOKEN is set. Records every call's GH_TOKEN so a test can assert which account made it.
 */
function stubGh({ accounts, sees, active }) {
  const calls = [];
  const exec = (cmd, args, opts = {}) => {
    assert.equal(cmd, 'gh');
    const token = opts.env?.GH_TOKEN ?? accounts[active];   // no GH_TOKEN -> the ACTIVE account answers
    calls.push({ args, ghToken: opts.env?.GH_TOKEN ?? null });
    if (args[0] === 'auth' && args[1] === 'status') return JSON.stringify({ hosts: { 'github.com': Object.keys(accounts).map((login) => ({ login, active: login === active })) } });
    if (args[0] === 'auth' && args[1] === 'token') {
      const login = args[args.indexOf('-u') + 1];
      if (!accounts[login]) throw Object.assign(new Error('not logged in'), { stderr: 'no token' });
      return `${accounts[login]}\n`;
    }
    if (!sees.has(token)) throw Object.assign(new Error('x'), { stderr: 'gh: Not Found (HTTP 404)' });
    if (args[0] === 'api' && args[1] === 'graphql') return JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [] } } } });
    return 'acme/widgets\n';
  };
  return { exec, calls };
}

describe('resolveGhAccount', () => {
  it('parseAccountMap reads declared pairs, ignores malformed ones', () => {
    assert.deepEqual([...parseAccountMap('Acme=ci-bot, other = me,broken,=x')], [['acme', 'ci-bot'], ['other', 'me']]);
  });

  it('the WRONG account is active and the sweep still reads with the right one', () => {
    const { exec, calls } = stubGh({ accounts: { personal: 'tok-personal', 'acme-dev': 'tok-acme' }, sees: new Set(['tok-acme']), active: 'personal' });
    const got = resolveGhAccount({ repoName: 'acme/widgets', env: { CES_GH_ACCOUNTS: 'acme=acme-dev' }, exec });
    assert.equal(got.account, 'acme-dev');
    // the real graphql adapter, handed that token, sends it on EVERY call
    const graphql = defaultGraphql({ exec, token: got.token, env: {} });
    return listRecentPrs({ graphql, repoName: 'acme/widgets', sinceMs: 0 }).then((r) => {
      assert.deepEqual(r.prs, []);
      const gql = calls.filter((c) => c.args[0] === 'api' && c.args[1] === 'graphql');
      assert.ok(gql.length >= 1);
      assert.ok(gql.every((c) => c.ghToken === 'tok-acme'), 'every graphql call carries the resolved account token');
    });
  });

  it('negative control: without the resolved token the active (wrong) account is refused', async () => {
    const { exec } = stubGh({ accounts: { personal: 'tok-personal', 'acme-dev': 'tok-acme' }, sees: new Set(['tok-acme']), active: 'personal' });
    await assert.rejects(async () => listRecentPrs({ graphql: defaultGraphql({ exec, env: {} }), repoName: 'acme/widgets', sinceMs: 0 }), GhUnavailableError);
  });

  it('detects the account from the repo owner when nothing is declared', () => {
    const { exec } = stubGh({ accounts: { personal: 'tok-personal', acme: 'tok-acme' }, sees: new Set(['tok-acme']), active: 'personal' });
    assert.equal(resolveGhAccount({ repoName: 'acme/widgets', env: {}, exec }).account, 'acme');
  });

  it('falls back to any other logged-in account that can see the repo', () => {
    const { exec } = stubGh({ accounts: { personal: 'tok-personal', helper: 'tok-helper' }, sees: new Set(['tok-helper']), active: 'personal' });
    assert.equal(resolveGhAccount({ repoName: 'acme/widgets', env: {}, exec }).account, 'helper');
  });

  it('an ambient GH_TOKEN never decides: probes run without it', () => {
    const { exec, calls } = stubGh({ accounts: { acme: 'tok-acme' }, sees: new Set(['tok-acme']), active: 'acme' });
    resolveGhAccount({ repoName: 'acme/widgets', env: { GH_TOKEN: 'ambient-wrong' }, exec });
    assert.ok(calls.filter((c) => c.args[0] === 'auth').every((c) => c.ghToken === null));
  });

  it('a token-only runner: the env token is verified against the repo, then used', () => {
    const { exec } = stubGh({ accounts: {}, sees: new Set(['ci-token']), active: 'none' });
    assert.deepEqual(resolveGhAccount({ repoName: 'acme/widgets', env: { GH_TOKEN: 'ci-token' }, exec }), { account: 'env-token', token: 'ci-token' });
    assert.equal(resolveGhAccount({ repoName: 'acme/widgets', env: { GH_TOKEN: 'cannot-see' }, exec }).unavailable, GH_ACCOUNT_UNAVAILABLE);
  });

  it('no account can see the repo: unavailable:gh-account, and no token in the result', () => {
    const { exec } = stubGh({ accounts: { personal: 'tok-personal' }, sees: new Set(), active: 'personal' });
    const got = resolveGhAccount({ repoName: 'acme/widgets', env: {}, exec });
    assert.equal(got.unavailable, GH_ACCOUNT_UNAVAILABLE);
    assert.equal(GH_ACCOUNT_UNAVAILABLE, 'unavailable:gh-account');
    assert.ok(!JSON.stringify(got).includes('tok-'));
  });

  it('an empty GH_TOKEN does not mask a valid GITHUB_TOKEN', () => {
    const { exec } = stubGh({ accounts: {}, sees: new Set(['ci-token']), active: 'none' });
    assert.equal(resolveGhAccount({ repoName: 'acme/widgets', env: { GH_TOKEN: '  ', GITHUB_TOKEN: 'ci-token' }, exec }).account, 'env-token');
  });

  it('the probe exercises PR access, every call is pinned to github.com, and a call timeout never exceeds the remaining budget', () => {
    const seen = [];
    const { exec } = stubGh({ accounts: { acme: 'tok' }, sees: new Set(['tok']), active: 'acme' });
    let t = 0;
    const spy = (cmd, args, opts) => { seen.push({ args, host: opts.env.GH_HOST, timeout: opts.timeout }); t += 50_000; return exec(cmd, args, opts); };
    assert.equal(resolveGhAccount({ repoName: 'acme/widgets', env: { GH_HOST: 'ghe.example.com' }, exec: spy, now: () => t }).account, 'acme');
    assert.ok(seen.some((c) => c.args[0] === 'api' && c.args[1].includes('/pulls?')), 'the probe reads pull requests, the access the sweep needs');
    assert.ok(seen.every((c) => c.host === 'github.com'));
    assert.ok(seen.every((c) => c.timeout <= 30_000));
    assert.ok(seen.some((c) => c.timeout < 30_000), 'a later call is capped by what is left of the budget');
  });

  it('resolution is bounded by an overall deadline', () => {
    let t = 0;
    const { exec } = stubGh({ accounts: { a: 't1', b: 't2', c: 't3' }, sees: new Set(['t3']), active: 'a' });
    const slow = (...a) => { t += 100_000; return exec(...a); };
    assert.equal(resolveGhAccount({ repoName: 'acme/widgets', env: {}, exec: slow, now: () => t }).unavailable, GH_ACCOUNT_UNAVAILABLE);
  });

  it('gh missing entirely is unavailable too, never a throw', () => {
    const exec = () => { throw Object.assign(new Error('nope'), { code: 'ENOENT' }); };
    assert.equal(resolveGhAccount({ repoName: 'acme/widgets', env: {}, exec }).unavailable, GH_ACCOUNT_UNAVAILABLE);
  });

  it('a repo that is not owner/name is unavailable', () => {
    assert.equal(resolveGhAccount({ repoName: 'widgets', env: {}, exec: () => '' }).unavailable, GH_ACCOUNT_UNAVAILABLE);
  });
});

describe('sweep-first report', () => {
  const NOW = Date.parse('2026-12-01T00:00:00Z');
  const OLD = '2026-11-28T00:00:00Z';
  const ok = { run_id: '1', repo: 'r', capture_schema_version: 1, started_at: OLD, summaries: 1, recorded: 1, rows: 1, logical_calls: 1 };
  const queries = { readAuditRuns: async () => [ok], readChipTasks: async () => [], readFleetMerges: async () => [], readCostFigures: async () => null, readAuditLinkage: async () => ({ sweeps: [], runs: [] }) };
  const build = (sweep) => buildReport({ nowMs: NOW, deps: { queries }, sweep });

  it('a completed sweep is printed and does not change the exit code', async () => {
    const r = await build({ status: 'ok', repo: 'r', gh_account: 'acme-dev' });
    assert.equal(r.exitCode, 0);
    assert.match(renderReport(r), /pr-sweep: ok \(gh account acme-dev\)/);
  });

  it('a sweep that is unavailable or partial is STATED and the reading is not green', async () => {
    for (const status of ['unavailable:gh-account', 'partial:unverified-writes', 'failed', 'unavailable:sweep-timeout']) {
      const r = await build({ status });
      assert.equal(r.exitCode, 3, status);
      assert.match(renderReport(r), new RegExp(`pr-sweep: ${status}.*NOT fresh`), status);
    }
  });

  it('--no-sweep is a stated choice, not a failure', async () => {
    const r = await build({ status: 'skipped:no-sweep' });
    assert.equal(r.exitCode, 0);
    assert.match(renderReport(r), /pr-sweep: skipped:no-sweep/);
    assert.doesNotMatch(renderReport(r), /NOT fresh/);
  });

  it('a library caller that passes no sweep gets no sweep line and an unchanged exit code', async () => {
    const r = await build(null);
    assert.equal(r.sweep, undefined);
    assert.equal(r.exitCode, 0);
    assert.equal(exitCodeFor({ auditDispatch: [] }), 3);
  });

  it('a linkage shortfall (partial:unlinked) alone is not green, and a gap-free linkage group does not gate', async () => {
    const short = { ...queries, readAuditLinkage: async () => ({ sweeps: [], runs: [] }) };
    assert.equal((await buildReport({ nowMs: NOW, deps: { queries: short } })).exitCode, 0);
    assert.equal(exitCodeFor({ auditDispatch: [{ status: 'ok' }], auditLinkage: [{ status: 'partial:unlinked' }] }), 3);
    assert.equal(exitCodeFor({ auditDispatch: [{ status: 'ok' }], auditLinkage: [{ status: 'unmeasured:no-sweep' }] }), 0);
  });

  it('a measured gap still wins over a failed sweep', async () => {
    const r = await buildReport({ nowMs: NOW, deps: { queries: { ...queries, readAuditRuns: async () => [{ ...ok, rows: 0 }] } }, sweep: { status: 'unavailable:gh-account' } });
    assert.equal(r.exitCode, 1);
  });

  describe('sweepBeforeReport', () => {
    const spawn = (stdout, extra = {}) => () => ({ status: 0, stdout, ...extra });
    it('reads the verb envelope', () => {
      const s = sweepBeforeReport({ repo: 'a/b', spawn: spawn(`${JSON.stringify({ ok: true, repo: 'a/b', status: 'ok', gh_account: 'me' })}\n`) });
      assert.deepEqual(s, { status: 'ok', repo: 'a/b', gh_account: 'me' });
    });
    it('a capped sweep is reported as partial, never a clean ok', () => {
      for (const body of [
        { ok: true, repo: 'a/b', status: 'ok', partial: 'partial:pr-list-truncated' },
        { ok: true, repo: 'a/b', status: 'ok', linkage: { status: 'ok', partial: 'partial:runs-capped' } },
        { ok: true, repo: 'a/b', status: 'ok', linkage: { status: 'ok', partial: 'partial:sha-pages-capped' } },
      ]) {
        const s = sweepBeforeReport({ repo: 'a/b', spawn: spawn(JSON.stringify(body)) });
        assert.match(s.status, /^partial:/);
        assert.ok(!SWEEP_NON_GATING.includes(s.status), 'a partial sweep must gate the report');
      }
      assert.equal(sweepBeforeReport({ repo: 'a/b', spawn: spawn(JSON.stringify({ ok: true, repo: 'a/b', status: 'ok' })) }).status, 'ok');
    });
    it('a verb failure keeps its status', () => {
      assert.equal(sweepBeforeReport({ spawn: spawn(JSON.stringify({ ok: false, status: 'unavailable:gh-account', unavailable: true })) }).status, 'unavailable:gh-account');
    });
    it('a sweep of another repo than --repo is NOT fresh for it (gates); names compare case-insensitively; a failure is never turned into a skip', async () => {
      const out = (o) => spawn(JSON.stringify(o));
      assert.equal(sweepBeforeReport({ repo: 'a/other', spawn: out({ ok: true, repo: 'a/b', status: 'ok' }) }).status, 'unavailable:other-repo');
      assert.equal(sweepBeforeReport({ repo: 'A/B', spawn: out({ ok: true, repo: 'a/b', status: 'ok' }) }).status, 'ok');
      assert.equal(sweepBeforeReport({ repo: 'a/other', spawn: out({ ok: false, repo: 'a/b', status: 'unavailable:gh-account' }) }).status, 'unavailable:gh-account');
      assert.equal((await build({ status: 'unavailable:other-repo' })).exitCode, 3);
    });
    it('a child that exits non-zero or by signal after printing ok is not ok', () => {
      const o = JSON.stringify({ ok: true, repo: 'a/b', status: 'ok' });
      assert.equal(sweepBeforeReport({ spawn: spawn(o, { status: 1 }) }).status, 'failed:sweep-exit');
      assert.equal(sweepBeforeReport({ spawn: spawn(o, { status: null, signal: 'SIGTERM' }) }).status, 'failed:sweep-exit');
      assert.equal(sweepBeforeReport({ spawn: spawn(JSON.stringify({ ok: true, disabled: true }), { status: 1 }) }).status, 'failed:sweep-exit');
      assert.equal(sweepBeforeReport({ spawn: spawn(JSON.stringify({ ok: true, disabled: true })) }).status, 'skipped:disabled');
      // the verb exits non-zero on a failed sweep: its own status is kept, not overwritten
      assert.equal(sweepBeforeReport({ spawn: spawn(JSON.stringify({ ok: false, status: 'unavailable:gh-account' }), { status: 1 }) }).status, 'unavailable:gh-account');
    });
    it('an unscoped report states that only the swept repo was swept', async () => {
      assert.match(renderReport(await build({ status: 'ok', repo: 'a/b' })), /swept a\/b only/);
    });
    it('a scoped report needs the swept repo named; an unscoped one says it covered one repo', () => {
      assert.equal(sweepBeforeReport({ repo: 'a/b', spawn: spawn(JSON.stringify({ ok: true, status: 'ok' })) }).status, 'unavailable:sweep-unidentified');
      assert.equal(sweepBeforeReport({ spawn: spawn(JSON.stringify({ ok: true, repo: 'a/b', status: 'ok' })) }).scope, 'current-repo-only');
    });
    it('garbage output, a timeout and a spawn failure are unavailable, never throw', () => {
      assert.equal(sweepBeforeReport({ spawn: spawn('not json') }).status, 'unavailable:sweep-output');
      assert.equal(sweepBeforeReport({ spawn: () => ({ error: Object.assign(new Error('t'), { code: 'ETIMEDOUT' }) }) }).status, 'unavailable:sweep-timeout');
      assert.equal(sweepBeforeReport({ spawn: () => { throw new Error('boom'); } }).status, 'unavailable:sweep-spawn');
    });
    it('ok:false never reads as ok', () => {
      assert.equal(sweepBeforeReport({ spawn: spawn(JSON.stringify({ ok: false })) }).status, 'failed');
    });
  });
});

describe('ledger sweep-prs verb: account gate', () => {
  it('no account can see the repo: ok:false, unavailable:gh-account, and nothing is swept', async () => {
    const { ledgerCmd } = await import('../scripts/lib/cross-skill/commands/ledger.mjs');
    const ctx = {
      verb: 'sweep-prs', hasFlag: (f) => f === 'dry-run', flag: () => undefined,
      deps: { isCloudEnabled: async () => false, resolveGhAccount: () => ({ unavailable: 'unavailable:gh-account', tried: ['personal'] }) },
    };
    const prev = process.env.LEARNING_DISABLE; delete process.env.LEARNING_DISABLE;
    try {
      const out = await ledgerCmd(ctx);
      assert.equal(out.ok, false);
      assert.equal(out.status, 'unavailable:gh-account');
      assert.deepEqual(out.accounts_tried, ['personal']);
    } finally { if (prev !== undefined) process.env.LEARNING_DISABLE = prev; }
  });
});
