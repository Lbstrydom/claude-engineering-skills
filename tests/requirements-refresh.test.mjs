/**
 * Tests for scripts/requirements-refresh.mjs (plan: docs/plans/rules-in-audits.md §2.4, §9).
 *
 * Real git: a bare "origin" and a clone the refresh runs from that is DIRTY. `gh` and every model call are fakes, so nothing
 * is spent and nothing leaves the machine. The oracles come first: each failure-table row of §2.4 is driven by a fake that
 * fails at that step.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { runRefresh, parseRefreshArgs, groupBatches } from '../scripts/requirements-refresh.mjs';
import { reconcile, writeLedger, loadLedger } from '../scripts/lib/requirements/ledger.mjs';
import { contentHash } from '../scripts/lib/requirements/freshness.mjs';
import { renderRequirementsMap } from '../scripts/lib/requirements/render.mjs';
import { RequirementsLedgerSchema } from '../scripts/lib/requirements/schema.mjs';
import { answerNothing } from '../scripts/lib/requirements/pairing.mjs';
import { callUpperBoundUsd } from '../scripts/lib/requirements/spend-guard.mjs';
import { EXTRACTION_PROMPT } from '../scripts/lib/requirements/extract.mjs';
import { resolveModel } from '../scripts/lib/model-resolver.mjs';
import { withFileLock } from '../scripts/lib/file-lock.mjs';
import { spawnRunner } from '../scripts/lib/sync-base-lag.mjs';

const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** A commit at a stated time, so "most recently changed" has an answer that does not depend on how fast the test runs. */
const gAt = (cwd, when, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } }).trim();
const LEDGER = '.requirements/ledger.json';
const MAP = 'docs/requirements-map.md';
const SRC = (name, v = 1) => `export const ${name} = ${v};\n`;
const idOf = (n) => `REQ-correctness-${String(n).padStart(8, '0')}`;
const rule = (n, files, text) => ({
  id: idOf(n), assertion: text ?? `The ${files.join(' and ')} module keeps invariant number ${n}.`, kind: 'correctness', checkable: true,
  provenance: files.map((file) => ({ file, anchor: 'fn' })), appliesTo: [], evidence: { code: [], tests: [] }, seenInRuns: 2, confidence: 'high',
});

const worlds = [];
after(() => { for (const w of worlds) fs.rmSync(w.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

/**
 * origin/main carries: a.mjs (current), b.mjs and d.mjs (changed after their rules were read, d the newer), c.mjs (current, but
 * named by a rule that also names gone.mjs), and no gone.mjs (deleted after its rules were read).
 */
function makeWorld({ overrides = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'req-refresh-'));
  const origin = path.join(root, 'origin.git');
  const clone = path.join(root, 'clone');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, clone], { stdio: 'ignore' });
  for (const [k, v] of [['user.email', 't@example.invalid'], ['user.name', 'T'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) g(clone, 'config', k, v);
  g(clone, 'checkout', '-q', '-b', 'main');
  const put = (rel, body) => { fs.mkdirSync(path.dirname(path.join(clone, rel)), { recursive: true }); fs.writeFileSync(path.join(clone, rel), body); };
  put('package.json', JSON.stringify({ name: 'refresh-fixture' }));
  for (const f of ['a', 'b', 'c', 'd', 'gone']) put(`scripts/${f}.mjs`, SRC(f));
  const files = ['a', 'b', 'c', 'd', 'gone'].map((f) => `scripts/${f}.mjs`);
  const ledger = reconcile({
    candidates: [
      rule(1, ['scripts/a.mjs']), rule(2, ['scripts/b.mjs']), rule(3, ['scripts/c.mjs']), rule(4, ['scripts/d.mjs']),
      rule(5, ['scripts/gone.mjs', 'scripts/c.mjs']), rule(6, ['scripts/gone.mjs']),
    ],
    coveredFiles: files, fileHashes: Object.fromEntries(files.map((f) => [f, contentHash(SRC(path.basename(f, '.mjs')))])),
  });
  writeLedger(ledger, { baseDir: clone });
  put(MAP, `${renderRequirementsMap(loadLedger({ baseDir: clone }), { repoName: 'refresh-fixture' })}\n`);
  if (overrides) put('.requirements/overrides.json', JSON.stringify(overrides));
  g(clone, 'add', '-A'); gAt(clone, '2026-11-01T10:00:00Z', 'commit', '-q', '-m', 'seed'); g(clone, 'push', '-q', '-u', 'origin', 'main');
  put('scripts/b.mjs', SRC('b', 2)); gAt(clone, '2026-12-01T10:00:00Z', 'commit', '-q', '-am', 'edit b');
  put('scripts/d.mjs', SRC('d', 2)); gAt(clone, '2026-12-02T10:00:00Z', 'commit', '-q', '-am', 'edit d');
  g(clone, 'rm', '-q', 'scripts/gone.mjs'); gAt(clone, '2026-12-03T10:00:00Z', 'commit', '-q', '-m', 'remove gone');
  g(clone, 'push', '-q', 'origin', 'main');
  const w = { root, origin, clone, g: (...a) => g(clone, ...a) };
  worlds.push(w);
  return w;
}

/** The invoking checkout's state: dirty on purpose, so a refresh that touched it would show. */
function dirty(w) {
  fs.writeFileSync(path.join(w.clone, 'wip.txt'), 'my uncommitted work\n');
  fs.appendFileSync(path.join(w.clone, LEDGER), '\n');
  return snapshot(w);
}
const snapshot = (w) => ({
  status: g(w.clone, 'status', '--porcelain'), ledger: fs.readFileSync(path.join(w.clone, LEDGER), 'utf8'), wip: fs.readFileSync(path.join(w.clone, 'wip.txt'), 'utf8'),
  head: g(w.clone, 'rev-parse', 'HEAD'), branches: g(w.clone, 'branch', '--list'),
});

/** A fake `gh`; git is real. `fail(cmd, args)` may return a failing result for any command, git included. */
function makeRun({ openPrs = [], prsByBranch = {}, create = { status: 0, stdout: 'https://github.com/o/r/pull/7\n', stderr: '' }, fail = () => null } = {}) {
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    const forced = fail(cmd, args);
    if (forced) return forced;
    if (cmd === 'gh' && args[1] === 'list') {
      const head = args.includes('--head') ? args[args.indexOf('--head') + 1] : null;
      return { status: 0, stderr: '', stdout: JSON.stringify(head ? (prsByBranch[head] ?? []) : openPrs) };
    }
    if (cmd === 'gh' && args[1] === 'create') return create;
    if (cmd === 'gh') return { status: 1, stdout: '', stderr: `unexpected gh ${args.join(' ')}` };
    return spawnRunner(cmd, args, opts);
  };
  return { run, calls, gh: () => calls.filter((c) => c[0] === 'gh') };
}

/** Fake model calls. Every call reports a known cost. */
function makeProviders({ costs = { extract: 0.01, gap: 0.005, pair: 0.001 }, failFor = () => false, onCall = () => {} } = {}) {
  const seen = { extract: [], gap: 0, pair: 0 };
  const extract = async ({ topic }) => {
    onCall('extract', topic);
    const files = [...topic.matchAll(/^### (\S+)/gm)].map((m) => m[1]);
    seen.extract.push(files);
    if (files.some(failFor)) return { state: 'error', errorMessage: 'stub failure', usage: { inputTokens: 1, outputTokens: 0 }, estimatedCostUsd: costs.extract };
    return {
      state: 'success', usage: { inputTokens: 1, outputTokens: 1 }, estimatedCostUsd: costs.extract,
      text: JSON.stringify({ requirements: files.map((file) => ({ assertion: `The ${path.basename(file)} module keeps its refreshed invariant.`, kind: 'correctness', checkable: true, provenance: [{ file, anchor: 'fn' }] })) }),
    };
  };
  const gap = async ({ topic }) => {
    onCall('gap', topic);
    seen.gap += 1;
    const ids = [...topic.matchAll(/"id": "(REQ-[a-z]+-[0-9a-f]{8})"/g)].map((m) => m[1]);
    return { state: 'success', usage: { inputTokens: 1, outputTokens: 1 }, estimatedCostUsd: costs.gap, text: JSON.stringify({ assessments: ids.map((id) => ({ requirementId: id, gap: 'none', conflictsWith: [], rationale: 'stub verdict' })) }) };
  };
  const pair = async ({ prompt }) => {
    onCall('pair', prompt);
    seen.pair += 1;
    return { state: 'success', usage: { inputTokens: 1, outputTokens: 1 }, estimatedCostUsd: costs.pair, text: answerNothing(prompt) };
  };
  return { providers: { extract, gap, pair }, seen };
}

const base = (w, over = {}) => ({ repoRoot: w.clone, tmpBase: w.root, stamp: 'T1', maxUsd: 5, quiet: true, ...over });
const branchFiles = (w, branch) => g(w.origin, 'diff', '--name-only', 'main', branch).split('\n').filter(Boolean).sort();
const remoteBranches = (w) => g(w.origin, 'branch', '--list').split('\n').map((s) => s.replace(/^\*\s*/, '').trim()).filter(Boolean);
const showOn = (w, branch, file) => g(w.origin, 'show', `${branch}:${file}`);
const ledgerOn = (w, branch) => RequirementsLedgerSchema.parse(JSON.parse(showOn(w, branch, LEDGER)));

describe('parseRefreshArgs', () => {
  it('needs --max-usd for a real run, takes --max-minutes, and refuses what it does not know', () => {
    assert.match(parseRefreshArgs([]).error, /--max-usd/);
    assert.equal(parseRefreshArgs(['--max-usd', '5']).maxUsd, 5);
    assert.equal(parseRefreshArgs(['--max-usd', '5']).maxMinutes, 40);
    assert.equal(parseRefreshArgs(['--max-usd', '5', '--max-minutes', '600']).maxMinutes, 600);
    assert.equal(parseRefreshArgs(['--dry-run']).dryRun, true);
    assert.match(parseRefreshArgs(['--max-usd', 'lots']).error, /--max-usd/);
    assert.match(parseRefreshArgs(['--max-usd', '5', '--max-minutes', '0']).error, /--max-minutes/);
  });
});

describe('runRefresh — the happy path, against real git with fake gh and fake models', () => {
  let w; let res; let gh; let untouched; let prov; let rules;
  before(async () => {
    w = makeWorld();
    untouched = dirty(w);
    ({ providers: prov } = makeProviders());
    gh = makeRun();
    res = await runRefresh({ ...base(w), run: gh.run, providers: prov });
    rules = res.branch ? ledgerOn(w, res.branch) : null;
  });

  it('opens one PR, exits 0, and the invoking checkout is byte-identical afterwards', () => {
    assert.equal(res.exitCode, 0, JSON.stringify(res));
    assert.equal(res.outcome, 'pr-opened');
    assert.equal(res.prUrl, 'https://github.com/o/r/pull/7');
    assert.deepEqual(snapshot(w), untouched, 'HEAD, status, ledger, wip.txt and the branch list are untouched');
  });

  it('pushes ONE branch carrying exactly the ledger and the map, and never asks gh to merge', () => {
    assert.deepEqual(remoteBranches(w).filter((b) => b !== 'main').length, 1);
    assert.deepEqual(branchFiles(w, res.branch), [MAP, LEDGER].sort());
    const creates = gh.gh().filter((c) => c[2] === 'create');
    assert.equal(creates.length, 1);
    assert.ok(!gh.gh().some((c) => c.includes('merge')), 'no merge call');
    assert.ok(!creates[0].includes('--draft'), 'an ordinary PR');
    assert.ok(creates[0].includes('--base') && creates[0].includes('main'));
  });

  it('the refreshed files carry their new rules and the hash of the content at origin/main; the gone file and its sole rule are gone', () => {
    const hashes = rules.fileHashes;
    for (const f of ['b', 'c', 'd']) assert.equal(hashes[`scripts/${f}.mjs`], contentHash(fs.readFileSync(path.join(w.clone, `scripts/${f}.mjs`))), f);
    assert.equal(hashes['scripts/a.mjs'], contentHash(SRC('a')), 'a current file is not read again');
    assert.ok(!('scripts/gone.mjs' in hashes) && !rules.coveredFiles.includes('scripts/gone.mjs'));
    const text = rules.requirements.map((r) => r.assertion).join('\n');
    assert.ok(!text.includes('invariant number 6'), 'a rule whose only file is gone is removed');
    assert.ok(!text.includes('invariant number 5'), 'the mixed rule was replaced when its live file was read again');
    for (const f of ['b', 'c', 'd']) assert.match(text, new RegExp(`${f}\\.mjs module keeps its refreshed invariant`));
    assert.ok(text.includes('invariant number 1'), 'a current file keeps its rules');
  });

  it('the map on the branch is the map of the ledger on the branch, and nothing was left for next time', () => {
    const md = renderRequirementsMap(rules, { repoName: 'refresh-fixture' });
    assert.equal(showOn(w, res.branch, MAP), md.endsWith('\n') ? md.slice(0, -1) : md, 'git show trims the final newline');
    assert.deepEqual(res.left, []);
  });

  it('refreshes the most recently changed file first, and reads each file once', () => {
    assert.deepEqual(res.selected, ['scripts/d.mjs', 'scripts/b.mjs', 'scripts/c.mjs']);
    assert.deepEqual(res.refreshed, res.selected);
  });

  it('removes its worktree and local branch, and the lock', () => {
    assert.ok(!g(w.clone, 'worktree', 'list').includes('requirements-refresh-'));
    assert.equal(g(w.clone, 'branch', '--list', 'chore/requirements-refresh-*'), '');
    assert.ok(!fs.existsSync(path.join(w.clone, '.audit-loop', '.requirements-refresh.lock')));
  });
});

describe('runRefresh — what it refuses to do', () => {
  it('NOTHING TO REFRESH — every hash matches and nothing is gone: exit 0, no model call, no branch, no PR', async () => {
    const w = makeWorld();
    // bring the ledger's hashes up to date by hand: the fixture's edits are recorded as current
    const l = loadLedger({ baseDir: w.clone });
    const files = l.coveredFiles.filter((f) => fs.existsSync(path.join(w.clone, f)));
    const kept = { ...l, coveredFiles: files, fileHashes: Object.fromEntries(files.map((f) => [f, contentHash(fs.readFileSync(path.join(w.clone, f)))])), requirements: l.requirements.filter((r) => r.provenance.every((p) => files.includes(p.file))) };
    writeLedger(kept, { baseDir: w.clone });
    g(w.clone, 'commit', '-q', '-am', 'current'); g(w.clone, 'push', '-q', 'origin', 'main');
    const m = makeProviders(); const gh = makeRun();
    const res = await runRefresh({ ...base(w), run: gh.run, providers: m.providers });
    assert.equal(res.exitCode, 0);
    assert.equal(res.outcome, 'nothing-to-refresh');
    assert.deepEqual([m.seen.extract.length, m.seen.gap, m.seen.pair], [0, 0, 0]);
    assert.deepEqual(remoteBranches(w), ['main']);
    assert.equal(gh.gh().filter((c) => c[2] === 'create').length, 0);
    assert.equal(g(w.clone, 'branch', '--list', 'chore/*'), '');
  });

  it('AN OPEN REFRESH PR — exit 1 with its link, and no model call', async () => {
    const w = makeWorld();
    const m = makeProviders();
    const gh = makeRun({ openPrs: [{ url: 'https://github.com/o/r/pull/3', title: 'chore(requirements): refresh', headRefName: 'chore/requirements-refresh-OLD' }] });
    const logs = [];
    const res = await runRefresh({ ...base(w), run: gh.run, providers: m.providers, log: (s) => logs.push(s) });
    assert.equal(res.exitCode, 1);
    assert.equal(res.outcome, 'open-pr');
    assert.equal(res.prUrl, 'https://github.com/o/r/pull/3');
    assert.match(logs.join(''), /pull\/3/);
    assert.equal(m.seen.extract.length, 0);
  });

  it('TWO REFRESHES AT ONCE — the second exits 1 before any paid call; the first still publishes', async () => {
    const w = makeWorld();
    const lock = path.join(w.clone, '.audit-loop', '.requirements-refresh.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    const m = makeProviders();
    let second;
    await withFileLock(lock, {}, async () => { second = await runRefresh({ ...base(w), run: makeRun().run, providers: m.providers }); });
    assert.equal(second.exitCode, 1);
    assert.equal(second.outcome, 'locked');
    assert.equal(m.seen.extract.length, 0);
    const again = await runRefresh({ ...base(w), run: makeRun().run, providers: makeProviders().providers });
    assert.equal(again.exitCode, 0, 'the lock was released');
  });

  it('A LOCK LEFT BY A DEAD PROCESS is taken over', async () => {
    const w = makeWorld();
    const lock = path.join(w.clone, '.audit-loop', '.requirements-refresh.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, JSON.stringify({ pid: 2147483646, token: 'dead', acquiredAt: new Date(0).toISOString() }));
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(lock, old, old);
    const res = await runRefresh({ ...base(w), run: makeRun().run, providers: makeProviders().providers });
    assert.equal(res.exitCode, 0, JSON.stringify(res));
    assert.equal(res.outcome, 'pr-opened');
  });

  it('--dry-run lists the files and the expected cost, calls no model, opens no PR and leaves no branch or worktree', async () => {
    const w = makeWorld();
    const m = makeProviders(); const gh = makeRun(); const logs = [];
    const res = await runRefresh({ ...base(w), dryRun: true, run: gh.run, providers: m.providers, log: (s) => logs.push(s) });
    assert.equal(res.exitCode, 0);
    assert.equal(res.outcome, 'dry-run');
    assert.deepEqual(res.refreshed, undefined);
    assert.deepEqual(res.selected.sort(), ['scripts/b.mjs', 'scripts/c.mjs', 'scripts/d.mjs']);
    assert.deepEqual(res.gone, ['scripts/gone.mjs']);
    assert.match(logs.join(''), /expected/);
    assert.deepEqual(m.seen.extract, []);
    assert.deepEqual(remoteBranches(w), ['main']);
    assert.equal(gh.gh().filter((c) => c[2] === 'create').length, 0);
    assert.ok(!g(w.clone, 'worktree', 'list').includes('requirements-refresh-'));
  });
});

describe('runRefresh — the limits', () => {
  it('SPEND LIMIT — the batch the limit refuses is thrown away, earlier batches are published, exit 0, the rest is named', async () => {
    const w = makeWorld();
    const model = resolveModel('latest-gpt');
    const bound = callUpperBoundUsd(`${EXTRACTION_PROMPT}\n\nFILES:\n### scripts/d.mjs\n${SRC('d', 2)}`, model);
    const m = makeProviders();
    const res = await runRefresh({ ...base(w), maxUsd: bound * 2.05, batchSize: 1, run: makeRun().run, providers: m.providers });
    assert.equal(res.exitCode, 0, JSON.stringify(res));
    assert.equal(res.outcome, 'pr-opened');
    assert.equal(res.stoppedBy, 'spend');
    assert.deepEqual(res.refreshed, ['scripts/d.mjs'], 'only the first batch finished');
    assert.deepEqual(res.left.sort(), ['scripts/b.mjs', 'scripts/c.mjs']);
    const l = ledgerOn(w, res.branch);
    assert.ok(l.requirements.some((r) => r.assertion.includes('d.mjs module keeps its refreshed')));
    assert.ok(!l.requirements.some((r) => r.assertion.includes('b.mjs module keeps its refreshed')), 'nothing of the refused batch was reconciled');
    assert.ok(res.spent <= bound * 2.05 + 1e-9, 'the reserved total never passed the limit');
  });

  it('TIME LIMIT — no batch starts after the limit; the finished ones are published', async () => {
    const w = makeWorld();
    const clock = { t: 1_000_000 };
    const m = makeProviders({ onCall: () => { clock.t += 6 * 60_000; } });
    const res = await runRefresh({ ...base(w), maxMinutes: 10, batchSize: 1, now: () => clock.t, run: makeRun().run, providers: m.providers });
    assert.equal(res.exitCode, 0, JSON.stringify(res));
    assert.equal(res.stoppedBy, 'time');
    assert.equal(res.refreshed.length, 1, 'one batch ran, the clock then passed 10 minutes');
    assert.equal(res.left.length, 2);
  });

  it('a covered file that is now a link to a sensitive path is refused with no model call, and the rest still refreshes', async () => {
    const w = makeWorld();
    const symlinksOff = (() => { try { return g(w.clone, 'config', '--get', 'core.symlinks') === 'false'; } catch { return false; } })();
    if (symlinksOff) return; // git here checks a link out as a plain file, so there is nothing to refuse
    fs.writeFileSync(path.join(w.clone, '.env'), 'SECRET=1\n');
    fs.rmSync(path.join(w.clone, 'scripts/b.mjs'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    try { fs.symlinkSync(path.join(w.clone, '.env'), path.join(w.clone, 'scripts/b.mjs')); } catch { return; } // this machine cannot make a link
    const m = makeProviders({ onCall: (_k, topic) => assert.ok(!/SECRET=1/.test(topic), 'the secret never reaches a model') });
    g(w.clone, 'add', 'scripts/b.mjs'); g(w.clone, 'commit', '-q', '-m', 'b becomes a link'); g(w.clone, 'push', '-q', 'origin', 'main');
    const res = await runRefresh({ ...base(w), run: makeRun().run, providers: m.providers });
    assert.ok(m.seen.extract.every((files) => !files.includes('scripts/b.mjs')), 'no model call named the link');
    assert.deepEqual(res.refused, ['scripts/b.mjs']);
    assert.ok(res.refreshed.includes('scripts/d.mjs'));
  });
});

describe('runRefresh — each row of the failure table', () => {
  it('a batch FAILS after an earlier one finished: the earlier batch is published, exit 1', async () => {
    const w = makeWorld();
    const m = makeProviders({ failFor: (f) => f === 'scripts/b.mjs' });
    const res = await runRefresh({ ...base(w), batchSize: 1, run: makeRun().run, providers: m.providers });
    assert.equal(res.exitCode, 1);
    assert.equal(res.outcome, 'pr-opened');
    assert.equal(res.stoppedBy, 'failure');
    assert.deepEqual(res.refreshed, ['scripts/d.mjs']);
    assert.ok(res.left.includes('scripts/b.mjs') && res.left.includes('scripts/c.mjs'), 'no batch starts after a failure');
  });

  it('files needed work but no batch finished and none is gone: nothing is published, exit 1', async () => {
    const w = makeWorld();
    // the deleted file is not gone for this scenario: restore it on main so only stale files remain
    fs.writeFileSync(path.join(w.clone, 'scripts/gone.mjs'), SRC('gone'));
    g(w.clone, 'add', 'scripts/gone.mjs'); g(w.clone, 'commit', '-q', '-m', 'restore gone'); g(w.clone, 'push', '-q', 'origin', 'main');
    const m = makeProviders({ failFor: () => true });
    const res = await runRefresh({ ...base(w), run: makeRun().run, providers: m.providers });
    assert.equal(res.exitCode, 1);
    assert.equal(res.outcome, 'nothing-finished');
    assert.deepEqual(remoteBranches(w), ['main']);
  });

  it('the map or the schema check fails: nothing is published, the worktree is kept and named, exit 1', async () => {
    const w = makeWorld();
    const logs = [];
    const gh = makeRun();
    const res = await runRefresh({
      ...base(w), run: gh.run, providers: makeProviders().providers, log: (s) => logs.push(s),
      render: () => { throw new Error('map renderer exploded'); },
    });
    assert.equal(res.exitCode, 1);
    assert.equal(res.outcome, 'check-failed');
    assert.deepEqual(remoteBranches(w), ['main']);
    assert.ok(res.worktree && fs.existsSync(res.worktree), 'the worktree is kept');
    assert.ok(logs.join('').includes(res.worktree), 'and its path is printed');
    assert.equal(gh.gh().filter((c) => c[2] === 'create').length, 0);
  });

  it('the PUSH fails: worktree and local branch are kept, the push command is printed, exit 1', async () => {
    const w = makeWorld();
    const logs = [];
    const res = await runRefresh({
      ...base(w), providers: makeProviders().providers, log: (s) => logs.push(s),
      run: makeRun({ fail: (cmd, args) => (cmd === 'git' && args[0] === 'push' ? { status: 1, stdout: '', stderr: 'remote said no' } : null) }).run,
    });
    assert.equal(res.exitCode, 1);
    assert.equal(res.outcome, 'push-failed');
    assert.ok(fs.existsSync(res.worktree));
    assert.match(g(w.clone, 'branch', '--list', 'chore/requirements-refresh-*'), /requirements-refresh-/);
    assert.match(logs.join(''), /git push origin chore\/requirements-refresh-/);
    assert.deepEqual(remoteBranches(w), ['main']);
  });

  it('the PR call FAILS after the push: the command to open it is printed, exit 1; the next run opens that PR and pays nothing', async () => {
    const w = makeWorld();
    const logs = [];
    const m1 = makeProviders();
    const first = await runRefresh({
      ...base(w), providers: m1.providers, log: (s) => logs.push(s),
      run: makeRun({ create: { status: 1, stdout: '', stderr: 'gh is down' } }).run,
    });
    assert.equal(first.exitCode, 1);
    assert.equal(first.outcome, 'pr-failed');
    assert.match(logs.join(''), /gh pr create .*--head chore\/requirements-refresh-/);
    const pushed = remoteBranches(w).filter((b) => b !== 'main');
    assert.equal(pushed.length, 1);
    const m2 = makeProviders(); const gh2 = makeRun();
    const second = await runRefresh({ ...base(w, { stamp: 'T2' }), run: gh2.run, providers: m2.providers });
    assert.equal(second.exitCode, 0, JSON.stringify(second));
    assert.equal(second.outcome, 'orphan-branch-pr-opened');
    assert.deepEqual([m2.seen.extract.length, m2.seen.gap, m2.seen.pair], [0, 0, 0], 'no second paid run for a pushed branch');
    const creates = gh2.gh().filter((c) => c[2] === 'create');
    assert.equal(creates.length, 1);
    assert.ok(creates[0].includes(pushed[0]));
    assert.deepEqual(remoteBranches(w).filter((b) => b !== 'main'), pushed, 'no second branch');
  });

  it('a branch that already has a PR is not an orphan', async () => {
    const w = makeWorld();
    const first = await runRefresh({ ...base(w), run: makeRun().run, providers: makeProviders().providers });
    const branch = first.branch;
    const m = makeProviders();
    const res = await runRefresh({ ...base(w, { stamp: 'T3' }), run: makeRun({ prsByBranch: { [branch]: [{ url: 'https://github.com/o/r/pull/7' }] } }).run, providers: m.providers });
    assert.notEqual(res.outcome, 'orphan-branch-pr-opened');
    assert.ok(m.seen.extract.length > 0, 'a normal run follows');
  });

  it('THE PROCESS WAS KILLED: a worktree it left behind is removed by the next run', async () => {
    const w = makeWorld();
    g(w.clone, 'fetch', '-q', 'origin');
    const left = fs.mkdtempSync(path.join(w.root, 'requirements-refresh-'));
    g(w.clone, 'worktree', 'add', '-q', '--detach', path.join(left, 'wt'), 'origin/main');
    assert.ok(g(w.clone, 'worktree', 'list').includes('requirements-refresh-'));
    const res = await runRefresh({ ...base(w), run: makeRun().run, providers: makeProviders().providers });
    assert.equal(res.exitCode, 0);
    assert.ok(!fs.existsSync(left), 'the leftover directory is gone');
    assert.ok(!g(w.clone, 'worktree', 'list').includes(path.basename(left)));
  });
});

describe('runRefresh — overrides', () => {
  it('an override that points at a removed rule is reported in the PR text, never deleted', async () => {
    const w = makeWorld({ overrides: { [idOf(6)]: { decision: 'accept' } } });
    const gh = makeRun();
    const res = await runRefresh({ ...base(w), run: gh.run, providers: makeProviders().providers });
    assert.equal(res.exitCode, 0, JSON.stringify(res));
    assert.deepEqual(res.orphanOverrides, [idOf(6)]);
    const create = gh.gh().find((c) => c[2] === 'create');
    assert.match(create[create.indexOf('--body') + 1], new RegExp(idOf(6)));
    assert.ok(!branchFiles(w, res.branch).includes('.requirements/overrides.json'), 'the file is not part of the PR');
  });
});

describe('runRefresh — rules held by hand', () => {
  it('a rule accepted by hand stays when the new read of its file does not produce it, and the PR text names it', async () => {
    const w = makeWorld({ overrides: { [idOf(2)]: { decision: 'accept' } } });
    const gh = makeRun();
    const res = await runRefresh({ ...base(w), run: gh.run, providers: makeProviders().providers });
    assert.equal(res.exitCode, 0, JSON.stringify(res));
    const ids = JSON.parse(g(w.origin, 'show', `${res.branch}:${LEDGER}`)).requirements.map((r) => r.id);
    assert.ok(ids.includes(idOf(2)));
    assert.ok(!ids.includes(idOf(4)), 'CONTROL: the rule nobody touched, in the other file read again, is replaced');
    assert.deepEqual(res.keptByHand, [idOf(2)]);
    const create = gh.gh().find((c) => c[2] === 'create');
    assert.match(create[create.indexOf('--body') + 1], new RegExp(`by hand.*${idOf(2)}`));
  });
});

describe('runRefresh — audit round 1 fixes', () => {
  it('a refused file takes its whole unit out of the batch, so a shared rule is never reconciled without it', async () => {
    const w = makeWorld();
    fs.writeFileSync(path.join(w.clone, '.env'), 'SECRET=1\n');
    const l = loadLedger({ baseDir: w.clone });
    const rules = l.requirements.map((r) => (r.id === idOf(4) ? { ...r, provenance: [{ file: 'scripts/d.mjs', anchor: 'fn' }, { file: '.env', anchor: 'fn' }] } : r));
    writeLedger({ ...l, coveredFiles: [...l.coveredFiles, '.env'], requirements: rules }, { baseDir: w.clone });
    g(w.clone, 'add', '-f', '.env'); g(w.clone, 'commit', '-q', '-am', 'rule 4 names d and a sensitive file'); g(w.clone, 'push', '-q', 'origin', 'main');
    const m = makeProviders({ onCall: (_k, topic) => assert.ok(!/SECRET=1/.test(topic), 'the secret never reaches a model') });
    const res = await runRefresh({ ...base(w), run: makeRun().run, providers: m.providers });
    assert.deepEqual(res.refused, ['.env']);
    assert.ok(!m.seen.extract.some((files) => files.includes('scripts/d.mjs')), 'd.mjs was not read without its partner');
    assert.ok(res.left.includes('scripts/d.mjs'));
    if (res.branch) assert.ok(ledgerOn(w, res.branch).requirements.some((r) => r.id === idOf(4)), 'the shared rule is still in the ledger');
  });

  it('a file with a comma in its name is left out (extract takes a comma-separated list) and the rest still refreshes', async () => {
    const w = makeWorld();
    fs.writeFileSync(path.join(w.clone, 'scripts/x,y.mjs'), SRC('xy'));
    const l = loadLedger({ baseDir: w.clone });
    writeLedger({ ...l, coveredFiles: [...l.coveredFiles, 'scripts/x,y.mjs'] }, { baseDir: w.clone });
    g(w.clone, 'add', 'scripts/x,y.mjs'); g(w.clone, 'commit', '-q', '-am', 'a file with a comma'); g(w.clone, 'push', '-q', 'origin', 'main');
    const m = makeProviders();
    const res = await runRefresh({ ...base(w), run: makeRun().run, providers: m.providers });
    assert.deepEqual(res.refused, ['scripts/x,y.mjs']);
    assert.ok(m.seen.extract.flat().every((f) => !f.includes('x,y')) && !m.seen.extract.flat().includes('scripts/x'));
    assert.ok(res.refreshed.includes('scripts/d.mjs'));
    assert.ok(!res.refreshed.includes('scripts/x,y.mjs'));
  });

  it('a worktree KEPT after a failure is never swept by the next run, even without its marker (it holds the only copy of paid work)', async () => {
    const w = makeWorld();
    const failed = await runRefresh({
      ...base(w), providers: makeProviders().providers,
      run: makeRun({ fail: (cmd, args) => (cmd === 'git' && args[0] === 'push' ? { status: 1, stdout: '', stderr: 'no' } : null) }).run,
    });
    assert.equal(failed.outcome, 'push-failed');
    const kept = failed.worktree;
    fs.rmSync(path.join(path.dirname(kept), '.kept-for-recovery'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });   // the marker may be missing: the commit alone must protect it
    const next = await runRefresh({ ...base(w, { stamp: 'T9' }), run: makeRun().run, providers: makeProviders().providers });
    assert.ok(fs.existsSync(kept), 'the kept worktree is still there');
    assert.match(g(w.clone, 'branch', '--list', 'chore/requirements-refresh-T1'), /T1/, 'and so is its branch');
    assert.ok(next.exitCode === 0 || next.exitCode === 1);
  });

  it('asks gh for up to 1000 open PRs, and a dry run fetches first', async () => {
    const w = makeWorld();
    const gh = makeRun();
    await runRefresh({ ...base(w), dryRun: true, run: gh.run, providers: makeProviders().providers });
    assert.ok(gh.calls.some((c) => c[0] === 'git' && c[1] === 'fetch'), 'a dry run fetches');
    const gh2 = makeRun();
    await runRefresh({ ...base(w, { stamp: 'T5' }), run: gh2.run, providers: makeProviders().providers });
    const list = gh2.gh().find((c) => c[2] === 'list' && c.includes('--base'));
    assert.equal(list[list.indexOf('--limit') + 1], '1000');
  });
});

describe('groupBatches — a rule that names several files is never split across batches (audit: H1)', () => {
  const ledger = (rules, covered) => ({ coveredFiles: covered, requirements: rules.map((files, i) => ({ id: `r${i}`, provenance: files.map((file) => ({ file })) })) });
  it('joins a stale file with the current files its rule names, keeps recency order, and never splits a unit', () => {
    const l = ledger([['d', 'a'], ['b'], ['x', 'y']], ['a', 'b', 'd', 'x', 'y']);
    const out = groupBatches({ stale: ['d', 'b'], ledger: l, size: 2 });
    assert.deepEqual(out.companions, ['a']);
    assert.deepEqual(out.batches, [['d', 'a'], ['b']]);
  });
  it('is TRANSITIVE: A-B and B-C make one unit with A, though only A is stale', () => {
    const l = ledger([['a', 'b'], ['b', 'c'], ['x', 'y']], ['a', 'b', 'c', 'x', 'y']);
    const out = groupBatches({ stale: ['a'], ledger: l, size: 8 });
    assert.deepEqual(out.batches, [['a', 'b', 'c']]);
    assert.deepEqual(out.companions.sort(), ['b', 'c']);
    assert.deepEqual(out.unitOf.get('c').sort(), ['a', 'b', 'c']);
  });
  it('a unit larger than the batch size goes alone, and a rule naming only current files joins nothing', () => {
    const l = ledger([['d', 'a', 'c'], ['x', 'y']], ['a', 'c', 'd', 'x', 'y']);
    const out = groupBatches({ stale: ['d'], ledger: l, size: 2 });
    assert.deepEqual(out.batches, [['d', 'a', 'c']]);
    assert.deepEqual(out.companions.sort(), ['a', 'c']);
  });
  it('a file the ledger does not cover is not pulled in', () => {
    const out = groupBatches({ stale: ['d'], ledger: ledger([['d', 'z']], ['d']), size: 8 });
    assert.deepEqual(out.batches, [['d']]);
    assert.deepEqual(out.companions, []);
  });
});

describe('runRefresh — a rule naming a changed file and a current file', () => {
  it('reads the current file in the SAME run, so its share of the rule is not lost while its hash says current', async () => {
    const w = makeWorld();
    const l = loadLedger({ baseDir: w.clone });
    const rules = l.requirements.map((r) => (r.id === idOf(4) ? { ...r, provenance: [{ file: 'scripts/d.mjs', anchor: 'fn' }, { file: 'scripts/a.mjs', anchor: 'fn' }] } : r));
    writeLedger({ ...l, requirements: rules }, { baseDir: w.clone });
    g(w.clone, 'commit', '-q', '-am', 'rule 4 names d and a'); g(w.clone, 'push', '-q', 'origin', 'main');
    const m = makeProviders();
    const res = await runRefresh({ ...base(w), run: makeRun().run, providers: m.providers });
    assert.equal(res.exitCode, 0, JSON.stringify(res));
    assert.deepEqual(res.companions, ['scripts/a.mjs']);
    assert.ok(m.seen.extract.some((files) => files.includes('scripts/d.mjs') && files.includes('scripts/a.mjs')), 'one call read both');
    const after = ledgerOn(w, res.branch);
    assert.ok(after.requirements.some((r) => r.provenance.some((p) => p.file === 'scripts/a.mjs') && r.assertion.includes('refreshed')), 'a.mjs has a rule again');
    assert.equal(after.fileHashes['scripts/a.mjs'], contentHash(SRC('a')));
  });
});
