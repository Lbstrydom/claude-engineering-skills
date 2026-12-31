/**
 * @fileoverview Is the consumer behind origin? Asked BEFORE the sync writes (fleet p-...-2753). Tier 3: the consumer sync contract -
 * a break here ships silently to repos nobody here can observe (storyline was 17 commits behind, wine 46, on 2026-10-24).
 *
 *   A. classifyBaseLag / planBaseLag: the decision table, both directions.
 *   B. enforceBaseLag against REAL git (bare origin + clones): fast-forward, refuse, accept-stale, dry-run, unreachable origin.
 *   C. ONE oracle: sync:pr's own stale-base branch and the pre-write check ask the same `classifyBaseLag`.
 *   D. the real `sync-to-repos.mjs` CLI: a stale dirty consumer is refused with nothing written; a clean stale one is fast-forwarded.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

import { classifyBaseLag, planBaseLag, parseNameOnlyZ, realRunVerdictOf, enforceBaseLag, enforceBaseLagForTarget, describeUnmeasuredTargets } from '../scripts/lib/sync-base-lag.mjs';
import { describeRunSummary } from '../scripts/lib/sync-run-summary.mjs';
import { planConsumerPr, classifyBaseLag as classifyFromSyncPr, SKIP_REASON } from '../scripts/lib/sync-pr.mjs';
import { spawnRunner } from '../scripts/lib/sync-pr.mjs';
import { spawnRunner as spawnRunnerDirect } from '../scripts/lib/sync-base-lag.mjs';
import { seedInstalledDeps, runSyncCli, whySyncFailed } from './helpers/consumer-fixture.mjs';
import { git } from './lib/hook-test-helpers.mjs';
import { mkdtemp, rmrf, stripAnsi } from './helpers/fixtures.mjs';

const tmpDir = mkdtemp;

// ── A. the decision table ─────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('classifyBaseLag', () => {
  const f = (o) => ({ baseBranch: 'main', baseSha: 'a'.repeat(40), currentBranch: 'main', aheadCount: 0, behindCount: 0, ...o });
  it('behind, diverged, current, off-base, unknown - and ahead-only is NOT lag', () => {
    assert.equal(classifyBaseLag(f({ behindCount: 17 })), 'behind');
    assert.equal(classifyBaseLag(f({ behindCount: 17, aheadCount: 2 })), 'diverged');
    assert.equal(classifyBaseLag(f({})), 'current');
    assert.equal(classifyBaseLag(f({ aheadCount: 3 })), 'current');
    assert.equal(classifyBaseLag(f({ currentBranch: 'feature', behindCount: 9 })), 'off-base');
  });
  it('a missing count or base sha is UNKNOWN, never current (nothing was compared)', () => {
    assert.equal(classifyBaseLag(f({ behindCount: null })), 'unknown');
    assert.equal(classifyBaseLag(f({ aheadCount: null })), 'unknown');
    assert.equal(classifyBaseLag(f({ baseSha: null })), 'unknown');
    assert.equal(classifyBaseLag(f({ baseSha: '' })), 'unknown');
    // OMITTED / undefined is missing evidence too: there is no fabricated default that could turn it into 'current' or 'behind'.
    assert.equal(classifyBaseLag(f({ baseSha: undefined })), 'unknown');
    const { baseSha, ...omitted } = f({ behindCount: 17 });
    assert.equal(baseSha.length, 40);
    assert.equal(classifyBaseLag(omitted), 'unknown');
  });
});

describe('planBaseLag', () => {
  const clean = { ok: true, clean: true, syncOwned: [], needsReview: [], other: [], degraded: false };
  const own = (...paths) => paths.map((p) => ({ status: ' M', path: p, origPath: null }));
  const base = { repoRoot: 'C:/r', baseBranch: 'main', behindCount: 17, aheadCount: 0 };
  /** What `gatherFastForwardChanges` answers: the fast-forward changes exactly these paths. */
  const ff = (...paths) => ({ headSha: 'a'.repeat(40), paths: new Set(paths), error: null });
  it('current and off-base proceed silently; unknown proceeds but says it was not checked', () => {
    assert.deepEqual(planBaseLag({ ...base, lag: 'current', classified: null }), { action: 'proceed' });
    assert.deepEqual(planBaseLag({ ...base, lag: 'off-base', classified: null }), { action: 'proceed' });
    const u = planBaseLag({ ...base, lag: 'unknown', classified: null, why: 'fetch origin main: no route' });
    assert.equal(u.action, 'unchecked');
    assert.match(u.detail, /no route/);
  });
  it('behind + clean -> fast-forward; behind + only sync-written files -> fast-forward, restoring them first', () => {
    assert.deepEqual(planBaseLag({ ...base, lag: 'behind', classified: clean, ffChanges: ff() }), { action: 'fast-forward', discard: [], kept: [], behindCount: 17, headSha: 'a'.repeat(40) });
    const p = planBaseLag({ ...base, lag: 'behind', classified: { ...clean, clean: false, syncOwned: own('.sync-receipt.json', '.claude/skills/plan/SKILL.md') }, ffChanges: ff('.sync-receipt.json', '.claude/skills/plan/SKILL.md') });
    assert.deepEqual(p, { action: 'fast-forward', discard: ['.sync-receipt.json', '.claude/skills/plan/SKILL.md'], kept: [], behindCount: 17, headSha: 'a'.repeat(40) });
  });
  it('untracked sync output is left for the fast-forward to judge, never restored by path', () => {
    const entries = [{ status: '??', path: 'new.md', origPath: null }, { status: ' M', path: 'm.md', origPath: null }];
    const p = planBaseLag({ ...base, lag: 'behind', classified: { ...clean, clean: false, syncOwned: entries }, ffChanges: ff('m.md', 'new.md') });
    assert.deepEqual(p.discard, ['m.md']);
  });
  // docs/plans/sync-refused-manifest-base.md: restore only what the fast-forward changes; anything it cannot establish refuses.
  it('a sync-written file the fast-forward does not change is KEPT, not restored; an empty change list keeps them all', () => {
    const classified = { ...clean, clean: false, syncOwned: own('a.md', 'b.md') };
    const p = planBaseLag({ ...base, lag: 'behind', classified, ffChanges: ff('b.md', 'elsewhere.md') });
    assert.deepEqual([p.action, p.discard, p.kept], ['fast-forward', ['b.md'], ['a.md']]);
    const none = planBaseLag({ ...base, lag: 'behind', classified, ffChanges: ff() });
    assert.deepEqual([none.action, none.discard, none.kept], ['fast-forward', [], ['a.md', 'b.md']]);
  });
  it('FAILS CLOSED: with something to restore, an unasked or unreadable change list refuses (never restores everything)', () => {
    const classified = { ...clean, clean: false, syncOwned: own('a.md') };
    for (const ffChanges of [undefined, null, { headSha: 'a'.repeat(40), paths: null, error: 'git diff: bad object' }, { headSha: null, paths: new Set(['a.md']), error: null }]) {
      const p = planBaseLag({ ...base, lag: 'behind', classified, ffChanges });
      assert.equal(p.action, 'refuse', JSON.stringify(ffChanges));
      assert.equal(p.reason, 'unreadable-status');
      assert.match(p.remedy, /pull --ff-only/);
    }
    assert.match(planBaseLag({ ...base, lag: 'behind', classified, ffChanges: { headSha: 'a'.repeat(40), paths: null, error: 'git diff: bad object' } }).detail, /bad object/);
  });
  it('FAILS CLOSED: a sync-written path that decoded lossily (U+FFFD) refuses even with a clean change list', () => {
    const p = planBaseLag({ ...base, lag: 'behind', classified: { ...clean, clean: false, syncOwned: own('caf�.md') }, ffChanges: ff('x.md') });
    assert.equal(p.action, 'refuse');
  });
  it('nothing to restore needs no change LIST, but every fast-forward needs a pinned HEAD (code audit R3 H2): without one the plan refuses, dry run and real run alike', () => {
    assert.equal(planBaseLag({ ...base, lag: 'behind', classified: clean, ffChanges: { headSha: 'a'.repeat(40), paths: null, error: 'x' } }).action, 'fast-forward');
    for (const ffChanges of [null, undefined, { headSha: null, paths: new Set(), error: 'HEAD could not be pinned to a commit' }]) {
      const p = planBaseLag({ ...base, lag: 'behind', classified: clean, ffChanges });
      assert.deepEqual([p.action, p.reason], ['refuse', 'unreadable-status'], JSON.stringify(ffChanges));
      assert.equal(realRunVerdictOf(p).safe, false, 'the dry-run verdict comes from the same plan, so it says NO as well');
    }
  });
  it('behind + ANY change that is not sync output -> refuse with the exact remedy and the files named', () => {
    const p = planBaseLag({ ...base, lag: 'behind', classified: { ...clean, clean: false, syncOwned: own('.sync-receipt.json'), other: own('src/mine.js') } });
    assert.equal(p.action, 'refuse');
    assert.equal(p.reason, 'dirty');
    assert.match(p.detail, /17 commit\(s\) behind origin\/main.*src\/mine\.js/);
    assert.match(p.remedy, /git -C "C:\/r" pull --ff-only/);
    const r = planBaseLag({ ...base, lag: 'behind', classified: { ...clean, clean: false, needsReview: own('.claude/skills/x/SKILL.md') } });
    assert.equal(r.reason, 'dirty', 'a hand-edited owned path is the human\'s, not the sync\'s');
  });
  it('an unreadable or degraded classification refuses (it cannot be shown clean), and a long list is truncated', () => {
    assert.equal(planBaseLag({ ...base, lag: 'behind', classified: { ok: false, error: 'git status failed' } }).reason, 'unreadable-status');
    assert.equal(planBaseLag({ ...base, lag: 'behind', classified: { ...clean, clean: false, degraded: true, syncOwned: own('a') } }).reason, 'dirty');
    const many = planBaseLag({ ...base, lag: 'behind', classified: { ...clean, clean: false, other: own(...Array.from({ length: 9 }, (_, i) => `f${i}.js`)) } });
    assert.match(many.detail, /f0\.js, f1\.js, f2\.js, f3\.js, f4\.js, and 4 more/);
  });
  it('a staged RENAME among the sync output is not restorable by path: refused as the human\'s, so the snapshot and the restore always cover the same set', () => {
    const p = planBaseLag({ ...base, lag: 'behind', classified: { ...clean, clean: false, syncOwned: [{ status: 'R ', path: 'b.md', origPath: 'a.md' }, { status: ' M', path: 'm.md', origPath: null }] } });
    assert.equal(p.action, 'refuse');
    assert.match(p.detail, /not sync output: b\.md/);
  });
  it('diverged refuses (it cannot be fast-forwarded) and names the local commits', () => {
    const p = planBaseLag({ ...base, aheadCount: 2, lag: 'diverged', classified: null });
    assert.equal(p.reason, 'diverged');
    assert.match(p.detail, /17 commit\(s\) behind.*2 commit\(s\) ahead/);
    assert.match(p.remedy, /pull --rebase/);
  });
  it('the diverged remedy rebases onto the base that was compared, and quotes a branch name that a shell would split', () => {
    const p = planBaseLag({ ...base, baseBranch: 'main;touch${IFS}x', aheadCount: 2, lag: 'diverged', classified: null });
    assert.ok(p.remedy.includes("log 'origin/main;touch${IFS}x..HEAD'"), p.remedy);
    assert.ok(p.remedy.includes("pull --rebase origin 'main;touch${IFS}x'"), p.remedy);
  });
  it('diverged also offers a new branch, which keeps the commits and which the check never refuses', () => {
    const facts = { baseBranch: 'main', baseSha: 'a'.repeat(40), aheadCount: 2, behindCount: 17 };
    const p = planBaseLag({ ...base, aheadCount: 2, lag: classifyBaseLag({ ...facts, currentBranch: 'main' }), classified: null });
    const branch = /switch -c ([\w/-]+)/.exec(p.remedy)?.[1];
    assert.ok(branch, p.remedy);
    assert.equal(planBaseLag({ ...base, aheadCount: 2, lag: classifyBaseLag({ ...facts, currentBranch: branch }), classified: null }).action, 'proceed');
  });
  it('--allow-stale-base accepts both stale shapes on purpose, touching nothing', () => {
    assert.equal(planBaseLag({ ...base, lag: 'behind', classified: null, allowStale: true }).action, 'proceed-stale');
    assert.equal(planBaseLag({ ...base, aheadCount: 1, lag: 'diverged', classified: null, allowStale: true }).action, 'proceed-stale');
    assert.equal(planBaseLag({ ...base, lag: 'current', classified: null, allowStale: true }).action, 'proceed');
  });

  // `.gitignore` / `.gitattributes` are tracked in a consumer and are NOT sync destinations, so neither half of the ownership
  // oracle can see them and `classifyRepo` buckets them as `other` — "not sync output" about files the sync itself writes.
  // Measured 2026-11-14 against a disposable consumer: two independent holds deadlocked the sync.
  describe('the two managed-block files the sync writes into a consumer-owned file', () => {
    const behind = (entries, transition) => planBaseLag({
      ...base, lag: 'behind', classified: { ...clean, clean: false, other: entries },
      managedBlockTransition: () => transition, ffChanges: ff('.gitattributes', '.gitignore'),
    });
    it('a block-only edit is sync output: restored and rewritten, not a refusal', () => {
      for (const p of ['.gitattributes', '.gitignore']) {
        const r = behind(own(p), 'block-only');
        assert.equal(r.action, 'fast-forward', `${p}: ${JSON.stringify(r)}`);
        assert.deepEqual(r.discard, [p]);
      }
    });
    it('an UNCHANGED managed-block file is likewise nothing of the human\'s', () => {
      assert.equal(behind(own('.gitattributes'), 'unchanged').action, 'fast-forward');
    });
    it('NEGATIVE CONTROL: mixed / invalid / unverified all stay the human\'s and REFUSE — an unasked question is not a clean answer', () => {
      for (const t of ['mixed', 'invalid', 'unverified']) {
        const r = behind(own('.gitattributes'), t);
        assert.equal(r.action, 'refuse', `${t} must not be reclaimed`);
        assert.match(r.detail, /not sync output: \.gitattributes/);
      }
    });
    it('NEGATIVE CONTROL: the reclaim is scoped to those two paths — any other file is untouched by it', () => {
      const r = behind(own('src/mine.js'), 'block-only');
      assert.equal(r.action, 'refuse');
      assert.match(r.detail, /not sync output: src\/mine\.js/);
    });
    it('NEGATIVE CONTROL: a RENAME onto a managed-block path is the human\'s — a rename cannot be restored by path', () => {
      const r = planBaseLag({
        ...base, lag: 'behind',
        classified: { ...clean, clean: false, other: [{ status: 'R ', path: '.gitattributes', origPath: 'old-attrs' }] },
        managedBlockTransition: () => 'block-only',
      });
      assert.equal(r.action, 'refuse');
    });
    it('with NO transition reader injected the default is `unverified`, so nothing is reclaimed by accident', () => {
      const r = planBaseLag({ ...base, lag: 'behind', classified: { ...clean, clean: false, other: own('.gitattributes') } });
      assert.equal(r.action, 'refuse');
    });
  });
});

describe('parseNameOnlyZ', () => {
  it('reads a NUL-terminated list exactly: spaces, newlines and non-ASCII names survive; empty output is an empty SET, not null', () => {
    assert.deepEqual([...parseNameOnlyZ('a b.md\0line\nbreak.md\0café.md\0')], ['a b.md', 'line\nbreak.md', 'café.md']);
    assert.deepEqual([...parseNameOnlyZ('')], []);
    assert.ok(parseNameOnlyZ('') instanceof Set);
  });
  it('NEGATIVE CONTROL: a cut-short list, an empty name or a lossy name is null ("do not know"), never a shorter list', () => {
    assert.equal(parseNameOnlyZ('a.md\0b.m'), null);
    assert.equal(parseNameOnlyZ('a.md\0\0'), null);
    assert.equal(parseNameOnlyZ('a�.md\0'), null);
  });
});

// The verdict, as lines. Pure, so the branches that must NOT read as success are assertable without running a sync.
describe('describeRunSummary / describeUnmeasuredTargets', () => {
  const base = { targetCount: 1, totalSkipped: 0, totalErrors: 0, totalNew: 0, totalUpdated: 2, totalUnchanged: 9 };
  const un = (list, dryRun) => describeUnmeasuredTargets(list, { dryRun, targetCount: 1 });
  it('everything measured: no label, and the plain verdict', () => {
    assert.deepEqual(un([], true), { verdict: null, lines: [] });
    const dry = describeRunSummary({ ...base, dryRun: true, unmeasured: un([], true) });
    assert.match(dry[0], /^DRY RUN complete — no files written$/);
    assert.equal(dry.filter((l) => /unmeasured/i.test(l)).length, 0);
  });
  it('an unmeasured target renames the dry-run verdict and names itself', () => {
    const u = un([{ name: 'wine', outcome: 'stale-base-unmeasured' }], true);
    assert.match(u.verdict, /UNMEASURED for 1 of 1 target\(s\)/);
    const dry = describeRunSummary({ ...base, dryRun: true, unmeasured: u });
    assert.match(dry[0], /UNMEASURED for 1 of 1/);
    assert.match(dry.join('\n'), /unmeasured wine \(stale-base-unmeasured\) — its counts above are read against a base this run could not establish/);
  });
  it('a real sync says WRITTEN without establishing the base, and keeps its own verdict line', () => {
    const u = un([{ name: 'wine', outcome: 'stale-accepted' }], false);
    assert.equal(u.verdict, null, 'the dry-run rename must not leak into a real sync');
    const wet = describeRunSummary({ ...base, dryRun: false, unmeasured: u });
    assert.match(wet[0], /Sync complete/);
    assert.match(wet.join('\n'), /unmeasured wine \(stale-accepted\) — written without establishing its base lag/);
  });
  it('NEGATIVE CONTROL: the two verdicts that must not read as success', () => {
    assert.match(describeRunSummary({ ...base, dryRun: false, totalErrors: 1, unmeasured: un([], false) })[0], /Sync completed with errors/);
    assert.match(describeRunSummary({ ...base, dryRun: false, totalSkipped: 1, unmeasured: un([], false) })[0], /Sync reached no consumer/);
  });
  it('refusals are reported by REAL count and kind, never as one error (upstream report 137f312d)', () => {
    const refused = { total: 9, byReason: { 'diverged-stale-checkout': 7, 'diverged-committed': 2 } };
    const wet = describeRunSummary({ ...base, dryRun: false, unmeasured: un([], false), refused });
    assert.match(wet[0], /Sync completed with 9 refused file\(s\)/);
    assert.doesNotMatch(wet[0], /Sync complete\b(?! with)/);
    assert.match(wet.join('\n'), /Refused: 9 \(diverged-stale-checkout 7, diverged-committed 2\)  Errors: 0/);
    assert.match(describeRunSummary({ ...base, dryRun: false, unmeasured: un([], false) }).join('\n'), /Refused: 0  Errors: 0/);
    // errors still outrank refusals in the headline
    assert.match(describeRunSummary({ ...base, dryRun: false, totalErrors: 1, refused, unmeasured: un([], false) })[0], /Sync completed with errors/);
    assert.match(describeRunSummary({ ...base, dryRun: true, refused, unmeasured: un([], true) }).join('\n'), /would refuse: 9/);
  });
  it('the hook reminder rides only a real sync, and each hook line is prefixed', () => {
    const wet = describeRunSummary({ ...base, dryRun: false, unmeasured: un([], false), hookLines: ['c: stale'] });
    assert.match(wet.join('\n'), /hook {2}c: stale/);
    assert.match(wet.join('\n'), /npm run hooks:install -- --target/);
    assert.doesNotMatch(describeRunSummary({ ...base, dryRun: true, unmeasured: un([], true) }).join('\n'), /hooks:install/);
  });
});

// ── B. against real git ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** bare origin + the consumer clone + a second clone that advances origin. */
function world() {
  const ws = tmpDir('base-lag-');
  const origin = path.join(ws, 'origin.git');
  const consumer = path.join(ws, 'consumer');
  const other = path.join(ws, 'other');
  git(['init', '--bare', '-q', '-b', 'main', origin]);
  git(['clone', '-q', origin, consumer]);
  for (const d of [consumer]) { git(['config', 'user.email', 'a@example.invalid'], d); git(['config', 'user.name', 'A'], d); }
  fs.writeFileSync(path.join(consumer, '.sync-receipt.json'), '{"v":1}\n');
  fs.writeFileSync(path.join(consumer, 'app.js'), 'one\n');
  git(['add', '.'], consumer); git(['commit', '-q', '-m', 'seed'], consumer); git(['push', '-q', 'origin', 'main'], consumer);
  git(['clone', '-q', origin, other]);
  git(['config', 'user.email', 'b@example.invalid'], other); git(['config', 'user.name', 'B'], other);
  const advance = (file, text) => { git(['pull', '-q', '--ff-only', 'origin', 'main'], other); fs.writeFileSync(path.join(other, file), text); git(['add', file], other); git(['commit', '-q', '-m', `advance ${file}`], other); git(['push', '-q', 'origin', 'main'], other); };
  return { ws, origin, consumer, advance, head: () => git(['rev-parse', 'HEAD'], consumer), originHead: () => git(['rev-parse', 'refs/heads/main'], origin), rm: () => rmrf(ws) };
}
const cleanClassify = () => ({ ok: true, clean: true, syncOwned: [], needsReview: [], other: [], degraded: false });
const run = spawnRunner;

describe('enforceBaseLag - real git', () => {
  it('behind and clean: fast-forwarded to origin, said plainly', () => {
    const w = world();
    try {
      w.advance('app.js', 'two\n'); w.advance('more.js', 'x\n');
      const r = enforceBaseLag({ repoRoot: w.consumer, run, classify: cleanClassify });
      assert.deepEqual([r.ok, r.outcome], [true, 'fast-forwarded']);
      assert.match(r.lines.join('\n'), /fast-forwarded 2 commit\(s\) to origin\/main/);
      assert.equal(w.head(), w.originHead());
      assert.equal(fs.readFileSync(path.join(w.consumer, 'app.js'), 'utf8'), 'two\n');
    } finally { w.rm(); }
  });
  it('the RECEIPT case: a sync-written file dirty locally AND changed upstream is restored, then the fast-forward lands (the by-hand dance, automated)', () => {
    const w = world();
    try {
      w.advance('.sync-receipt.json', '{"v":2,"landed":true}\n');
      fs.writeFileSync(path.join(w.consumer, '.sync-receipt.json'), '{"v":1,"stale local sync output":true}\n');
      assert.notEqual(git(['status', '--porcelain'], w.consumer), '', 'fixture: the receipt really is dirty');
      const classify = () => ({ ok: true, clean: false, syncOwned: [{ status: ' M', path: '.sync-receipt.json', origPath: null }], needsReview: [], other: [], degraded: false });
      const r = enforceBaseLag({ repoRoot: w.consumer, run, classify });
      assert.equal(r.outcome, 'fast-forwarded', r.lines.join('\n'));
      assert.match(r.lines.join('\n'), /restored 1 sync-written file\(s\) first/);
      assert.equal(w.head(), w.originHead());
      assert.equal(fs.readFileSync(path.join(w.consumer, '.sync-receipt.json'), 'utf8'), '{"v":2,"landed":true}\n');
      assert.equal(git(['status', '--porcelain'], w.consumer), '');
    } finally { w.rm(); }
  });
  // docs/plans/sync-refused-manifest-base.md: the restore exists only to let `merge --ff-only` through, and git refuses a
  // fast-forward only for a dirty path the fast-forward CHANGES. Restoring any other sync-written file to HEAD put its bytes
  // out of step with the manifest base and the divergence gate then refused it `diverged-committed` on every later sync.
  describe('only the sync-written files the fast-forward CHANGES are restored (storyline, 2026-11-18)', () => {
    const syncOwned = (...entries) => () => ({ ok: true, clean: false, syncOwned: entries.map(([status, p]) => ({ status, path: p, origPath: null })), needsReview: [], other: [], degraded: false });
    const mine = '{"v":1,"our last sync write":true}\n';
    it('a dirty sync-written file the fast-forward does NOT touch keeps its bytes, and the kept file is said', () => {
      const w = world();
      try {
        w.advance('more.js', 'x\n');
        fs.writeFileSync(path.join(w.consumer, '.sync-receipt.json'), mine);
        const r = enforceBaseLag({ repoRoot: w.consumer, run, classify: syncOwned([' M', '.sync-receipt.json']) });
        assert.equal(r.outcome, 'fast-forwarded', r.lines.join('\n'));
        assert.equal(w.head(), w.originHead());
        assert.equal(fs.readFileSync(path.join(w.consumer, '.sync-receipt.json'), 'utf8'), mine, 'the file the fast-forward does not touch must keep its sync-written bytes');
        assert.doesNotMatch(r.lines.join('\n'), /restored \d+ sync-written/);
        assert.match(r.lines.join('\n'), /kept 1 sync-written file\(s\) the fast-forward does not touch/);
      } finally { w.rm(); }
    });
    it('NEGATIVE CONTROL: the same file IS restored when the fast-forward changes it (the filter does not over-narrow)', () => {
      const w = world();
      try {
        w.advance('.sync-receipt.json', '{"v":2,"landed":true}\n');
        fs.writeFileSync(path.join(w.consumer, '.sync-receipt.json'), mine);
        const r = enforceBaseLag({ repoRoot: w.consumer, run, classify: syncOwned([' M', '.sync-receipt.json']) });
        assert.equal(r.outcome, 'fast-forwarded', r.lines.join('\n'));
        assert.match(r.lines.join('\n'), /restored 1 sync-written file\(s\) first/);
        assert.equal(fs.readFileSync(path.join(w.consumer, '.sync-receipt.json'), 'utf8'), '{"v":2,"landed":true}\n');
      } finally { w.rm(); }
    });
    it('mixed: the touched file is restored, the untouched STAGED one keeps both its index and worktree bytes', () => {
      const w = world();
      try {
        w.advance('.sync-receipt.json', '{"v":2,"landed":true}\n');
        fs.writeFileSync(path.join(w.consumer, '.sync-receipt.json'), mine);
        fs.writeFileSync(path.join(w.consumer, 'app.js'), 'staged sync output\n');
        git(['add', 'app.js'], w.consumer);
        const r = enforceBaseLag({ repoRoot: w.consumer, run, classify: syncOwned([' M', '.sync-receipt.json'], ['M ', 'app.js']) });
        assert.equal(r.outcome, 'fast-forwarded', r.lines.join('\n'));
        assert.match(r.lines.join('\n'), /restored 1 sync-written file\(s\) first/);
        assert.match(r.lines.join('\n'), /kept 1 sync-written file\(s\) the fast-forward does not touch/);
        assert.equal(fs.readFileSync(path.join(w.consumer, '.sync-receipt.json'), 'utf8'), '{"v":2,"landed":true}\n');
        assert.equal(fs.readFileSync(path.join(w.consumer, 'app.js'), 'utf8'), 'staged sync output\n');
        assert.equal(git(['show', ':app.js'], w.consumer), 'staged sync output', 'the INDEX blob of the kept file is untouched');
      } finally { w.rm(); }
    });
    // Each refusal asserts on the tree, not the message: nothing may have been restored, moved or lost.
    const refusesAndTouchesNothing = (name, wrapRun, expectLine, advanced = 'more.js') => it(name, () => {
      const w = world();
      try {
        w.advance(advanced, advanced === 'more.js' ? 'x\n' : '{"v":2}\n');
        fs.writeFileSync(path.join(w.consumer, '.sync-receipt.json'), mine);
        const before = w.head();
        const r = enforceBaseLag({ repoRoot: w.consumer, run: wrapRun(w), classify: syncOwned([' M', '.sync-receipt.json']) });
        assert.deepEqual([r.ok, r.outcome], [false, 'refused'], r.lines.join('\n'));
        assert.match(r.lines.join('\n'), expectLine);
        // The "HEAD moved" case moves HEAD itself (that is the race under test), so assert on the OUTCOME: no fast-forward landed.
        assert.notEqual(w.head(), w.originHead(), 'the fast-forward must not have landed');
        if (!/HEAD moved/.test(r.lines.join('\n'))) assert.equal(w.head(), before, 'HEAD must not move');
        assert.equal(fs.readFileSync(path.join(w.consumer, '.sync-receipt.json'), 'utf8'), mine, 'nothing may be restored');
      } finally { w.rm(); }
    });
    const isDiff = (args) => args.includes('diff') && args.includes('--name-only');
    refusesAndTouchesNothing('FAILS CLOSED: a diff that cannot be read refuses the fast-forward instead of restoring everything',
      () => (cmd, args, o) => (isDiff(args) ? { status: 128, stdout: '', stderr: 'fatal: bad object', error: undefined } : run(cmd, args, o)),
      /could not be read|unreadable/i);
    refusesAndTouchesNothing('FAILS CLOSED: truncated -z output (no trailing NUL) is not a complete answer',
      () => (cmd, args, o) => (isDiff(args) ? { status: 0, stdout: 'more.js', stderr: '' } : run(cmd, args, o)),
      /could not be read|unreadable/i);
    refusesAndTouchesNothing('FAILS CLOSED: a name that decoded lossily (U+FFFD) could collide with a byte-distinct one',
      () => (cmd, args, o) => (isDiff(args) ? { status: 0, stdout: 'm�re.js\0', stderr: '' } : run(cmd, args, o)),
      /could not be read|unreadable/i);
    refusesAndTouchesNothing('HEAD moved between the plan and the restore: refused, nothing restored',
      (w) => (cmd, args, o) => {
        const res = run(cmd, args, o);
        if (isDiff(args)) { fs.writeFileSync(path.join(w.consumer, 'drift.js'), 'd\n'); git(['add', 'drift.js'], w.consumer); git(['commit', '-q', '-m', 'HEAD moves'], w.consumer); }
        return res;
      },
      /HEAD moved/, '.sync-receipt.json');
    // Code audit R1 H2: the same COMMIT under another branch name is not the checkout lag was measured on.
    refusesAndTouchesNothing('the attached BRANCH changed at the same commit between the plan and the restore: refused, nothing restored',
      (w) => (cmd, args, o) => {
        const res = run(cmd, args, o);
        if (isDiff(args)) git(['checkout', '-q', '-b', 'feature-same-commit'], w.consumer);
        return res;
      },
      /checked-out branch changed/, '.sync-receipt.json');
    // Code audit R3 H3: HEAD is pinned BEFORE the lag is measured, so a HEAD that moves between the lag count and the diff is refused.
    refusesAndTouchesNothing('HEAD moved between the LAG measurement and the diff: refused, nothing restored',
      (w) => {
        let moved = false;
        return (cmd, args, o) => {
          const res = run(cmd, args, o);
          if (!moved && args.includes('rev-list')) { moved = true; fs.writeFileSync(path.join(w.consumer, 'drift.js'), 'd\n'); git(['add', 'drift.js'], w.consumer); git(['commit', '-q', '-m', 'HEAD moves early'], w.consumer); }
          return res;
        };
      },
      /HEAD moved/, '.sync-receipt.json');
    // Code audit R3 H1: a classified filename is a LITERAL pathspec, so `a[1].md` cannot also restore the kept `a1.md`.
    it('a filename with glob metacharacters restores only itself: the kept look-alike keeps its index AND worktree bytes', () => {
      const w = world();
      try {
        fs.writeFileSync(path.join(w.consumer, 'a[1].md'), 'one\n'); fs.writeFileSync(path.join(w.consumer, 'a1.md'), 'one\n');
        git(['add', '.'], w.consumer); git(['commit', '-q', '-m', 'look-alikes'], w.consumer); git(['push', '-q', 'origin', 'main'], w.consumer);
        w.advance('a[1].md', 'upstream\n');
        fs.writeFileSync(path.join(w.consumer, 'a[1].md'), 'ours\n');
        fs.writeFileSync(path.join(w.consumer, 'a1.md'), 'kept\n'); git(['add', 'a1.md'], w.consumer);
        const r = enforceBaseLag({ repoRoot: w.consumer, run, classify: syncOwned([' M', 'a[1].md'], ['M ', 'a1.md']) });
        assert.equal(r.outcome, 'fast-forwarded', r.lines.join('\n'));
        assert.match(r.lines.join('\n'), /restored 1 sync-written file\(s\) first.*kept 1 sync-written file\(s\)/);
        assert.equal(fs.readFileSync(path.join(w.consumer, 'a[1].md'), 'utf8'), 'upstream\n');
        assert.equal(fs.readFileSync(path.join(w.consumer, 'a1.md'), 'utf8'), 'kept\n', 'the look-alike was NOT swept up by a glob');
        assert.equal(git(['show', ':a1.md'], w.consumer), 'kept', 'nor was its staged state');
      } finally { w.rm(); }
    });
    // Code audit R4: when automatic recovery itself fails, the printed command is complete and shell-safe.
    it('a failed automatic recovery prints EVERY restored path, each as one single-quoted literal pathspec', () => {
      const w = world();
      try {
        const names = ['a b.md', 'c$d.md', "e'f.md", 'g;h.md', 'i.md', 'j.md', 'k.md']; // 7: more than the old five-path truncation
        for (const n of names) fs.writeFileSync(path.join(w.consumer, n), 'one\n');
        git(['add', '.'], w.consumer); git(['commit', '-q', '-m', 'files'], w.consumer); git(['push', '-q', 'origin', 'main'], w.consumer);
        for (const n of names) w.advance(n, 'upstream\n');
        for (const n of names) fs.writeFileSync(path.join(w.consumer, n), 'ours\n');
        const brokenRollback = (cmd, args, o) => (args.includes('merge') || args.some((a) => /\^2$/.test(a)) ? { status: 1, stdout: '', stderr: 'simulated failure' } : run(cmd, args, o));
        const r = enforceBaseLag({ repoRoot: w.consumer, run: brokenRollback, classify: syncOwned(...names.map((n) => [' M', n])) });
        const text = r.lines.join('\n');
        assert.deepEqual([r.ok, r.outcome], [false, 'refused'], text);
        assert.match(text, /could NOT be re-applied automatically/);
        assert.doesNotMatch(text, /and \d+ more/, 'no truncated path list');
        assert.ok(text.includes(`restore command: git -C '${w.consumer}' restore --source=`) || text.includes(`git -C '${w.consumer}' restore --source=`), 'the checkout path is single-quoted too, so $(...) in it is inert');
        for (const n of names) assert.ok(text.includes(`':(literal)${n.replace(/'/g, "'\\''")}'`), `${n} must appear single-quoted and literal in: ${text}`);
      } finally { w.rm(); }
    });
    // Code audit R2 H2: the identity check guards EVERY mutation, including the merge of an all-kept plan (nothing restored)...
    refusesAndTouchesNothing('ALL-KEPT plan (nothing to restore): a branch switch at the same commit still refuses before the merge',
      (w) => (cmd, args, o) => {
        const res = run(cmd, args, o);
        if (isDiff(args)) git(['checkout', '-q', '-b', 'feature-same-commit'], w.consumer);
        return res;
      },
      /checked-out branch changed/);
    // ...and a CLEAN checkout's.
    it('CLEAN checkout: a branch switch at the same commit between the plan and the merge refuses, neither branch is advanced', () => {
      const w = world();
      try {
        w.advance('more.js', 'x\n');
        const before = w.head();
        const swap = (cmd, args, o) => {
          const res = run(cmd, args, o);
          if (isDiff(args)) git(['checkout', '-q', '-b', 'feature-same-commit'], w.consumer);
          return res;
        };
        const r = enforceBaseLag({ repoRoot: w.consumer, run: swap, classify: syncOwned() });
        assert.deepEqual([r.ok, r.outcome], [false, 'refused'], r.lines.join('\n'));
        assert.match(r.lines.join('\n'), /checked-out branch changed/);
        assert.equal(w.head(), before);
        assert.equal(git(['rev-parse', 'main'], w.consumer), before, 'main was not advanced either');
      } finally { w.rm(); }
    });
    // Code audit R2 H1: a failed merge rolls back ONLY the restored paths; a kept (still dirty) file must not collide with it.
    it('a failed merge puts the RESTORED file back (worktree and index) without colliding with a KEPT dirty file', () => {
      const w = world();
      try {
        w.advance('.sync-receipt.json', '{"v":2,"landed":true}\n');
        fs.writeFileSync(path.join(w.consumer, '.sync-receipt.json'), mine);
        git(['add', '.sync-receipt.json'], w.consumer);
        fs.writeFileSync(path.join(w.consumer, 'app.js'), 'kept sync output\n');
        const failMerge = (cmd, args, o) => (args.includes('merge') ? { status: 1, stdout: '', stderr: 'simulated merge failure' } : run(cmd, args, o));
        const r = enforceBaseLag({ repoRoot: w.consumer, run: failMerge, classify: syncOwned(['M ', '.sync-receipt.json'], [' M', 'app.js']) });
        assert.deepEqual([r.ok, r.outcome], [false, 'refused'], r.lines.join('\n'));
        assert.match(r.lines.join('\n'), /put back as they were/, r.lines.join('\n'));
        assert.equal(fs.readFileSync(path.join(w.consumer, '.sync-receipt.json'), 'utf8'), mine, 'the restored file is back');
        assert.equal(git(['show', ':.sync-receipt.json'], w.consumer), mine.trim(), 'and so is its STAGED state');
        assert.equal(fs.readFileSync(path.join(w.consumer, 'app.js'), 'utf8'), 'kept sync output\n', 'the kept file is untouched');
      } finally { w.rm(); }
    });
  });
  it('NEGATIVE CONTROL: the same lag with the human\'s own dirty file is REFUSED - nothing moved, nothing lost, remedy named', () => {
    const w = world();
    try {
      w.advance('app.js', 'two\n');
      fs.writeFileSync(path.join(w.consumer, 'app.js'), 'my unfinished edit\n');
      const before = w.head();
      const classify = () => ({ ok: true, clean: false, syncOwned: [], needsReview: [], other: [{ status: ' M', path: 'app.js', origPath: null }], degraded: false });
      const r = enforceBaseLag({ repoRoot: w.consumer, run, classify });
      assert.deepEqual([r.ok, r.outcome], [false, 'refused']);
      assert.match(r.lines.join('\n'), /REFUSED: .* 1 commit\(s\) behind origin\/main, and it holds changes that are not sync output: app\.js/);
      assert.match(r.lines.join('\n'), /remedy: commit or stash those changes, then git -C ".*" pull --ff-only/);
      assert.equal(w.head(), before);
      assert.equal(fs.readFileSync(path.join(w.consumer, 'app.js'), 'utf8'), 'my unfinished edit\n');
    } finally { w.rm(); }
  });
  it('diverged (local commits origin lacks) is refused; a checkout that is only AHEAD is not lag and proceeds', () => {
    const w = world();
    try {
      fs.writeFileSync(path.join(w.consumer, 'local.js'), 'mine\n'); git(['add', '.'], w.consumer); git(['commit', '-q', '-m', 'local'], w.consumer);
      const ahead = enforceBaseLag({ repoRoot: w.consumer, run, classify: cleanClassify });
      assert.deepEqual([ahead.ok, ahead.outcome], [true, 'current']);
      w.advance('app.js', 'two\n');
      const div = enforceBaseLag({ repoRoot: w.consumer, run, classify: cleanClassify });
      assert.deepEqual([div.ok, div.outcome], [false, 'refused']);
      assert.match(div.lines.join('\n'), /1 commit\(s\) behind.*1 commit\(s\) ahead/);
    } finally { w.rm(); }
  });
  it('--allow-stale-base proceeds without touching the checkout, and says so; --dry-run reports without moving', () => {
    const w = world();
    try {
      w.advance('app.js', 'two\n');
      const before = w.head();
      const stale = enforceBaseLag({ repoRoot: w.consumer, run, classify: cleanClassify, allowStale: true });
      assert.deepEqual([stale.ok, stale.outcome], [true, 'stale-accepted']);
      assert.match(stale.lines.join('\n'), /stale base ACCEPTED \(--allow-stale-base\)/);
      const dry = enforceBaseLag({ repoRoot: w.consumer, run, classify: cleanClassify, dryRun: true });
      assert.deepEqual([dry.ok, dry.outcome], [true, 'would-fast-forward']);
      assert.match(dry.lines.join('\n'), /would fast-forward 1 commit\(s\) to origin\/main \(dry run: nothing changed\)/);
      assert.equal(w.head(), before);
    } finally { w.rm(); }
  });
  // A refusal protects the base from being WRITTEN onto. A dry run writes nothing, so the same verdict becomes a decline to look
  // that reads as a result: `sync:dry --target wine` printed the refusal and then `Would create: 0 update: 0 unchanged: 0` having
  // examined nothing (measured 2026-11-14), and it was the only read-only way to ask whether a consumer carried the held-path
  // staleness #357 had just made visible.
  describe('a dry run says whether a REAL sync would apply, from the same plan the real run executes (wine, 2026-11-15)', () => {
    const dirtyClassify = () => ({ ok: true, clean: false, syncOwned: [], needsReview: [], other: [{ status: ' M', path: 'app.js', origPath: null }], degraded: false });
    const cases = [
      { name: 'stale and clean (would-fast-forward)', setup: (w) => w.advance('app.js', 'two\n'), classify: cleanClassify, safe: true, line: /^safe to apply \(base lag\): yes — a real sync fast-forwards 1 commit\(s\) first/ },
      { name: 'stale with the human\'s edit (stale-base-unmeasured)', setup: (w) => { w.advance('app.js', 'two\n'); fs.writeFileSync(path.join(w.consumer, 'app.js'), 'mine\n'); }, classify: dirtyClassify, safe: false, line: /^safe to apply \(base lag\): NO — a real sync REFUSES this consumer \(dirty\)/ },
      { name: 'current', setup: () => {}, classify: cleanClassify, safe: true, line: /^safe to apply \(base lag\): yes — the base is current$/ },
    ];
    for (const c of cases) {
      it(`${c.name}: the dry run's verdict matches what the real run then does`, () => {
        const w = world();
        try {
          c.setup(w);
          const dry = enforceBaseLag({ repoRoot: w.consumer, run, classify: c.classify, dryRun: true });
          assert.equal(dry.applyVerdict.safe, c.safe, dry.applyVerdict.line);
          assert.match(dry.applyVerdict.line, c.line);
          // The property the line exists for: the REAL run, on the same state, does what the dry run said it would.
          const wet = enforceBaseLag({ repoRoot: w.consumer, run, classify: c.classify, dryRun: false });
          assert.equal(wet.ok, c.safe, wet.lines.join('\n'));
          assert.equal(wet.applyVerdict, null, 'a real run reports what happened, never a prediction beside it');
        } finally { w.rm(); }
      });
    }
    it('an origin that cannot be reached is UNKNOWN, never "yes"', () => {
      const ws = tmpDir('base-lag-unreach-');
      try {
        git(['init', '-q', '-b', 'main'], ws);
        const dry = enforceBaseLag({ repoRoot: ws, run, classify: cleanClassify, dryRun: true });
        assert.equal(dry.applyVerdict.safe, null);
        assert.match(dry.applyVerdict.line, /^safe to apply \(base lag\): UNKNOWN/);
      } finally { rmrf(ws); }
    });
    it('the summary prints the verdict under each unmeasured target in a dry run, and not in a real one', () => {
      const t = [{ name: 'wine', outcome: 'would-fast-forward', applyVerdict: { safe: true, line: 'safe to apply: yes — x' } }];
      assert.deepEqual(describeUnmeasuredTargets(t, { dryRun: true, targetCount: 1 }).lines,
        ['  unmeasured wine (would-fast-forward) — its counts above are read against a base this run could not establish', '    safe to apply: yes — x']);
      assert.equal(describeUnmeasuredTargets(t, { dryRun: false, targetCount: 1 }).lines.length, 1);
    });
  });

  describe('a DRY RUN reports and labels; it never refuses', () => {
    it('the dirty-and-stale case: ok, outcome `stale-base-unmeasured`, nothing moved, and the label says UNMEASURED not clean', () => {
      const w = world();
      try {
        w.advance('app.js', 'two\n');
        fs.writeFileSync(path.join(w.consumer, 'app.js'), 'my unfinished edit\n');
        const before = w.head();
        const classify = () => ({ ok: true, clean: false, syncOwned: [], needsReview: [], other: [{ status: ' M', path: 'app.js', origPath: null }], degraded: false });
        const dry = enforceBaseLag({ repoRoot: w.consumer, run, classify, dryRun: true });
        assert.deepEqual([dry.ok, dry.measured, dry.outcome], [true, false, 'stale-base-unmeasured']);
        const text = dry.lines.join('\n');
        assert.match(text, /base is STALE and this report could not be fully measured/);
        assert.match(text, /UNMEASURED, not clean/);
        assert.match(text, /to measure it: commit or stash those changes/);
        assert.doesNotMatch(text, /REFUSED/);
        // The remedy is the dry run's own, not a copy telling the reader to re-run a sync they did not ask for.
        assert.match(text, /re-run the dry run/);
        assert.equal(w.head(), before, 'a dry run moves nothing');
        assert.equal(fs.readFileSync(path.join(w.consumer, 'app.js'), 'utf8'), 'my unfinished edit\n');
      } finally { w.rm(); }
    });
    it('NEGATIVE CONTROL: the SAME state without --dry-run still refuses — the softening is scoped to the report', () => {
      const w = world();
      try {
        w.advance('app.js', 'two\n');
        fs.writeFileSync(path.join(w.consumer, 'app.js'), 'my unfinished edit\n');
        const classify = () => ({ ok: true, clean: false, syncOwned: [], needsReview: [], other: [{ status: ' M', path: 'app.js', origPath: null }], degraded: false });
        const wet = enforceBaseLag({ repoRoot: w.consumer, run, classify, dryRun: false });
        assert.deepEqual([wet.ok, wet.measured, wet.outcome], [false, false, 'refused']);
      } finally { w.rm(); }
    });
    it('NEGATIVE CONTROL: a dry run of a CURRENT base is `measured` — the flag does not blanket-mark reports unmeasured', () => {
      const w = world();
      try {
        const dry = enforceBaseLag({ repoRoot: w.consumer, run, classify: cleanClassify, dryRun: true });
        assert.deepEqual([dry.ok, dry.measured, dry.outcome], [true, true, 'current']);
      } finally { w.rm(); }
    });
    it('a would-fast-forward is reported AND labelled unmeasured: its counts are read against the stale base', () => {
      const w = world();
      try {
        w.advance('app.js', 'two\n');
        const dry = enforceBaseLag({ repoRoot: w.consumer, run, classify: cleanClassify, dryRun: true });
        assert.deepEqual([dry.ok, dry.measured, dry.outcome], [true, false, 'would-fast-forward']);
        assert.match(dry.lines.join('\n'), /UNMEASURED, not clean/);
      } finally { w.rm(); }
    });
  });

  it('the managed-block reader asks REAL git: a sync-written .gitattributes block on a stale base fast-forwards instead of refusing', async () => {
    const w = world();
    try {
      const gaPath = path.join(w.consumer, '.gitattributes');
      fs.writeFileSync(gaPath, '* text=auto\n');
      git(['add', '.gitattributes'], w.consumer); git(['commit', '-q', '-m', 'own attrs'], w.consumer); git(['push', '-q', 'origin', 'main'], w.consumer);
      w.advance('app.js', 'two\n');
      // Exactly what the sync writes: the managed block appended to a file whose other lines are the consumer's.
      const { updateManagedBlock } = await import('../scripts/lib/sync-gitignore.mjs');
      fs.writeFileSync(gaPath, updateManagedBlock(fs.readFileSync(gaPath, 'utf8'), ['.claude/skills/** text eol=lf']).content);
      const classify = () => ({ ok: true, clean: false, syncOwned: [], needsReview: [], other: [{ status: ' M', path: '.gitattributes', origPath: null }], degraded: false });
      const r = enforceBaseLag({ repoRoot: w.consumer, run, classify, managedBlockReader: (await import('../scripts/lib/sync-pr-facts.mjs')).createManagedBlockTransitionReader });
      assert.deepEqual([r.ok, r.outcome], [true, 'fast-forwarded'], r.lines.join('\n'));
      assert.equal(w.head(), w.originHead());

      // NEGATIVE CONTROL, same repo: an edit OUTSIDE the block is the human's and must refuse.
      w.advance('more.js', 'x\n');
      fs.writeFileSync(gaPath, `${fs.readFileSync(gaPath, 'utf8')}*.psd binary\n`);
      const mixed = enforceBaseLag({ repoRoot: w.consumer, run, classify, managedBlockReader: (await import('../scripts/lib/sync-pr-facts.mjs')).createManagedBlockTransitionReader });
      assert.deepEqual([mixed.ok, mixed.outcome], [false, 'refused'], mixed.lines.join('\n'));
      assert.match(mixed.lines.join('\n'), /not sync output: \.gitattributes/);
    } finally { w.rm(); }
  });

  it('an origin that cannot be reached is "NOT CHECKED", loudly - an unasked question is not a clean answer - and does not block the sync', () => {
    const ws = tmpDir('base-lag-noremote-');
    try {
      git(['init', '-q', '-b', 'main'], ws);
      const r = enforceBaseLag({ repoRoot: ws, run, classify: cleanClassify });
      assert.deepEqual([r.ok, r.outcome], [true, 'unchecked']);
      assert.match(r.lines.join('\n'), /base lag NOT CHECKED/);
    } finally { rmrf(ws); }
  });
  it('not on the base branch: lag against it says nothing, so nothing is done or said', () => {
    const w = world();
    try {
      w.advance('app.js', 'two\n');
      git(['checkout', '-q', '-b', 'feature'], w.consumer);
      const r = enforceBaseLag({ repoRoot: w.consumer, run, classify: () => { throw new Error('must not be classified'); } });
      assert.deepEqual([r.ok, r.outcome, r.lines], [true, 'current', []]);
    } finally { w.rm(); }
  });
  it('RECOVERABLE: a fast-forward that fails AFTER the restore puts the sync-written changes back, byte for byte, and says so', () => {
    const w = world();
    try {
      w.advance('.sync-receipt.json', '{"v":2}\n');
      fs.writeFileSync(path.join(w.consumer, '.sync-receipt.json'), '{"v":1,"local sync output":true}\n');
      const classify = () => ({ ok: true, clean: false, syncOwned: [{ status: ' M', path: '.sync-receipt.json', origPath: null }], needsReview: [], other: [], degraded: false });
      const flaky = (cmd, args, o) => (args.includes('merge') ? { status: 1, stdout: '', stderr: 'fatal: Unable to create index.lock', error: undefined } : spawnRunner(cmd, args, o));
      const before = w.head();
      const r = enforceBaseLag({ repoRoot: w.consumer, run: flaky, classify });
      assert.deepEqual([r.ok, r.outcome], [false, 'refused']);
      assert.match(r.lines.join('\n'), /The sync-written changes were put back as they were/);
      assert.equal(w.head(), before);
      assert.equal(fs.readFileSync(path.join(w.consumer, '.sync-receipt.json'), 'utf8'), '{"v":1,"local sync output":true}\n');
    } finally { w.rm(); }
  });
  it('if the snapshot cannot be taken NOTHING is restored (the destructive step never runs unrecoverable)', () => {
    const w = world();
    try {
      w.advance('.sync-receipt.json', '{"v":2}\n');
      fs.writeFileSync(path.join(w.consumer, '.sync-receipt.json'), 'local\n');
      const classify = () => ({ ok: true, clean: false, syncOwned: [{ status: ' M', path: '.sync-receipt.json', origPath: null }], needsReview: [], other: [], degraded: false });
      const calls = [];
      // args are ['-C', <repo>, <subcommand>, ...]: record the subcommand itself, so the assertion below is about restore and not a filename.
      const noSnap = (cmd, args, o) => { calls.push(args[0] === '-C' ? args[2] : args[0]); return args.includes('stash') ? { status: 1, stdout: '', stderr: 'fatal: no snapshot' } : spawnRunner(cmd, args, o); };
      const r = enforceBaseLag({ repoRoot: w.consumer, run: noSnap, classify });
      assert.equal(r.outcome, 'refused');
      assert.match(r.lines.join('\n'), /could not snapshot.*nothing was changed/);
      assert.ok(calls.includes('stash'), 'vacuous-pass guard: the recorder really sees subcommands (the snapshot attempt)');
      assert.equal(calls.includes('restore'), false, 'restore must not run without a snapshot');
      assert.equal(fs.readFileSync(path.join(w.consumer, '.sync-receipt.json'), 'utf8'), 'local\n');
    } finally { w.rm(); }
  });
  it('an IGNORED local file in the way of an incoming tracked file is never overwritten: the fast-forward is refused, the file survives', () => {
    const w = world();
    try {
      fs.mkdirSync(path.join(w.consumer, '.git', 'info'), { recursive: true });
      fs.appendFileSync(path.join(w.consumer, '.git', 'info', 'exclude'), 'local-notes.txt\n'); // ignored locally, tracked upstream
      w.advance('local-notes.txt', 'tracked upstream now\n');
      fs.writeFileSync(path.join(w.consumer, 'local-notes.txt'), 'my ignored private notes\n');
      const before = w.head();
      const r = enforceBaseLag({ repoRoot: w.consumer, run, classify: cleanClassify });
      assert.deepEqual([r.ok, r.outcome], [false, 'refused'], r.lines.join('\n'));
      assert.equal(w.head(), before);
      assert.equal(fs.readFileSync(path.join(w.consumer, 'local-notes.txt'), 'utf8'), 'my ignored private notes\n');
    } finally { w.rm(); }
  });
  it('a failed fast-forward is a refusal with the remedy, never a quiet proceed', () => {
    const w = world();
    try {
      w.advance('app.js', 'two\n');
      // The fake runner passes everything through except the merge, which fails the way a lock or a dirty-collision would.
      const flaky = (cmd, args, o) => (args.includes('merge') ? { status: 1, stdout: '', stderr: 'error: Your local changes would be overwritten', error: undefined } : spawnRunner(cmd, args, o));
      const r = enforceBaseLag({ repoRoot: w.consumer, run: flaky, classify: cleanClassify });
      assert.deepEqual([r.ok, r.outcome], [false, 'refused']);
      assert.match(r.lines.join('\n'), /fast-forward to origin\/main failed.*would be overwritten/);
      assert.match(r.lines.join('\n'), /remedy: git -C ".*" status/);
    } finally { w.rm(); }
  });
  it('enforceBaseLagForTarget loads the REAL classifier: a stale checkout with an unowned dirty file is refused through the whole pipeline', async () => {
    const w = world();
    try {
      w.advance('app.js', 'two\n');
      fs.writeFileSync(path.join(w.consumer, 'scratch.txt'), 'untracked human file\n');
      const lines = [];
      const verdict = await enforceBaseLagForTarget({ name: 'c', path: w.consumer }, { write: (l) => lines.push(stripAnsi(l)) });
      assert.deepEqual([verdict.proceed, verdict.measured], [false, false]);
      assert.match(lines.join('\n'), /base-lag REFUSED: .*scratch\.txt/);
      assert.equal(fs.existsSync(path.join(w.consumer, 'scratch.txt')), true);
    } finally { w.rm(); }
  });
});

// ── C. one oracle ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('the remote calls are bounded', () => {
  it('the bound is a HARD one: a process that ignores SIGTERM is still ended (killSignal SIGKILL)', { skip: process.platform === 'win32' ? 'Windows has no catchable SIGTERM; its kill is already unconditional' : false }, () => {
    const t0 = Date.now();
    const r = spawnRunnerDirect(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { timeoutMs: 300 });
    assert.ok(Date.now() - t0 < 10_000, 'a SIGTERM-ignoring process must not outlive its bound');
    assert.ok(r.error || r.status !== 0);
  });
  it('spawnRunner with timeoutMs ends a stalled process as an ordinary failure (so a hung ls-remote reads as "not checked"), and with none it does not time out', () => {
    const t0 = Date.now();
    const hung = spawnRunnerDirect(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 300 });
    assert.ok(Date.now() - t0 < 10_000);
    assert.ok(hung.error || hung.status !== 0, 'a timed-out process is a failure, never a pass');
    assert.equal(spawnRunnerDirect(process.execPath, ['-e', 'process.stdout.write(process.env.PROBE)'], { env: { PROBE: 'seen' } }).stdout, 'seen');
  });
});

describe('sync:pr and the pre-write check share ONE stale-base predicate', () => {
  it('sync-pr re-exports the very function the sync calls', () => {
    assert.equal(classifyFromSyncPr, classifyBaseLag);
  });
  it('planConsumerPr still refuses a stale base whose paths collided (the after-the-write backstop is intact)', () => {
    const classified = { ok: true, clean: false, degraded: false, syncOwned: [{ status: ' M', path: '.claude/skills/plan/SKILL.md', origPath: null }, { status: ' M', path: '.sync-receipt.json', origPath: null }], needsReview: [], other: [] };
    const plan = planConsumerPr({
      consumerName: 'c', classified, manifest: { commitSha: 'abcdef0123456789', repo: 'o/r' }, baseBranch: 'main', baseSha: 'b'.repeat(40),
      currentBranch: 'main', aheadCount: 0, behindCount: 17, upstreamChanged: ['.sync-receipt.json'], branchExists: false,
    });
    assert.equal(plan.reason, SKIP_REASON.STALE_BASE_COLLISION);
    const fresh = planConsumerPr({
      consumerName: 'c', classified, manifest: { commitSha: 'abcdef0123456789', repo: 'o/r' }, baseBranch: 'main', baseSha: 'b'.repeat(40),
      currentBranch: 'main', aheadCount: 0, behindCount: 17, upstreamChanged: ['unrelated.md'], branchExists: false,
    });
    assert.equal(fresh.action, 'pr', 'behind WITHOUT a collision is still honest');
  });
});

// ── D. the real CLI ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('sync-to-repos.mjs CLI - the lag is asked before the first write', { timeout: 600_000 }, () => {
  function staleConsumer({ dirty }) {
    const w = world();
    fs.rmSync(path.join(w.consumer, '.sync-receipt.json'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    fs.writeFileSync(path.join(w.consumer, 'package.json'), JSON.stringify({ name: 'lag-fixture', type: 'module' }));
    seedInstalledDeps(w.consumer);
    fs.writeFileSync(path.join(w.consumer, '.gitignore'), '');
    git(['add', '-A'], w.consumer); git(['commit', '-q', '-m', 'fixture'], w.consumer); git(['push', '-q', 'origin', 'main'], w.consumer);
    w.advance('upstream-only.txt', 'landed on origin\n');
    if (dirty) fs.writeFileSync(path.join(w.consumer, 'app.js'), 'my unfinished edit\n');
    return w;
  }
  it('REFUSES a stale consumer holding the human\'s own edit: exit non-zero, nothing written, the remedy printed', async () => {
    const w = staleConsumer({ dirty: true });
    try {
      const r = await runSyncCli(['--target-path', w.consumer, '--no-prompt']);
      assert.notEqual(r.code, 0, 'a refused consumer must fail the run');
      const out = stripAnsi(r.out);
      assert.match(out, /base-lag REFUSED: .*behind origin\/main, and it holds changes that are not sync output/);
      assert.match(out, /remedy: commit or stash those changes, then git -C/);
      assert.equal(fs.existsSync(path.join(w.consumer, '.claude', 'skills')), false, 'nothing may be written into a refused consumer');
      assert.equal(fs.existsSync(path.join(w.consumer, '.sync-receipt.json')), false);
      assert.equal(fs.readFileSync(path.join(w.consumer, 'app.js'), 'utf8'), 'my unfinished edit\n');
    } finally { w.rm(); }
  });
  it('a stale CLEAN consumer is fast-forwarded and then synced in the same run', async () => {
    const w = staleConsumer({ dirty: false });
    try {
      const r = await runSyncCli(['--target-path', w.consumer, '--no-prompt']);
      assert.equal(r.code, 0, whySyncFailed(r));
      assert.match(stripAnsi(r.out), /base-lag fast-forwarded 1 commit\(s\) to origin\/main/);
      assert.equal(fs.readFileSync(path.join(w.consumer, 'upstream-only.txt'), 'utf8'), 'landed on origin\n');
      assert.ok(fs.existsSync(path.join(w.consumer, '.sync-receipt.json')), 'the sync ran after the fast-forward');
    } finally { w.rm(); }
  });
  it('--dry-run reports the fast-forward without performing it, and --allow-stale-base is a known flag', async () => {
    const w = staleConsumer({ dirty: false });
    try {
      const before = w.head();
      const dry = await runSyncCli(['--target-path', w.consumer, '--no-prompt', '--dry-run']);
      assert.equal(dry.code, 0, whySyncFailed(dry));
      assert.match(stripAnsi(dry.out), /would fast-forward 1 commit\(s\) to origin\/main \(dry run: nothing changed\)/);
      assert.match(stripAnsi(dry.out), /unmeasured \S+ \(would-fast-forward\)[^\n]*\n\s+safe to apply \(base lag\): yes — a real sync fast-forwards 1 commit\(s\) first/, 'the summary says the stale state is safe to apply');
      assert.equal(w.head(), before);
      const stale = await runSyncCli(['--target-path', w.consumer, '--no-prompt', '--dry-run', '--allow-stale-base']);
      assert.equal(stale.code, 0, whySyncFailed(stale));
      assert.match(stripAnsi(stale.out), /stale base ACCEPTED/);
    } finally { w.rm(); }
  });
  it('a DRY RUN of the REFUSED state reports what it would do and is labelled UNMEASURED — the whole defect, end to end', async () => {
    const w = staleConsumer({ dirty: true });
    try {
      const before = w.head();
      const r = await runSyncCli(['--target-path', w.consumer, '--no-prompt', '--dry-run']);
      const out = stripAnsi(r.out);
      assert.equal(r.code, 0, whySyncFailed(r));
      assert.doesNotMatch(out, /base-lag REFUSED/, 'a report has nothing to protect against a stale base');
      assert.match(out, /base is STALE and this report could not be fully measured/);
      // It EXAMINED the bundle rather than reporting zeros for a consumer it declined to look at.
      assert.match(out, /Would create: (?!0\b)\d+/);
      // And the verdict distinguishes unmeasured from clean, by name.
      assert.match(out, /DRY RUN complete — UNMEASURED for 1 of 1 target\(s\)/);
      assert.match(out, /unmeasured \S+ \(stale-base-unmeasured\)/);
      assert.match(out, /safe to apply \(base lag\): NO — a real sync REFUSES this consumer \(dirty\)/);
      assert.equal(w.head(), before, 'still a dry run');
      assert.equal(fs.existsSync(path.join(w.consumer, '.sync-receipt.json')), false, 'nothing written');
      assert.equal(fs.readFileSync(path.join(w.consumer, 'app.js'), 'utf8'), 'my unfinished edit\n');
    } finally { w.rm(); }
  });
  // The storyline loop, end to end (docs/plans/sync-refused-manifest-base.md). A tracked, rewritten, sync-written file sits dirty
  // (an earlier sync wrote it and nobody committed), HEAD holds an OLDER version, and origin then moves on with an unrelated
  // commit. The base-lag step used to restore the file to HEAD's older bytes; the divergence gate then read disk != manifest
  // base and refused it `diverged-committed`, for good.
  it('a dirty sync-written file the fast-forward does not touch is NOT turned into a permanent divergence', async () => {
    const SUBJECT = '.claude/skills/fleet/references/chip-preamble.md';
    const w = staleConsumer({ dirty: false });
    try {
      git(['pull', '-q', '--ff-only', 'origin', 'main'], w.consumer);
      const first = await runSyncCli(['--target-path', w.consumer, '--no-prompt']);
      assert.equal(first.code, 0, whySyncFailed(first));
      const written = fs.readFileSync(path.join(w.consumer, SUBJECT), 'utf8');
      const sha = (text) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
      const manifestEntry = () => JSON.parse(fs.readFileSync(path.join(w.consumer, 'scripts', '.sync-manifest.json'), 'utf8')).files[SUBJECT];
      assert.equal(manifestEntry(), sha(written), 'precondition: the manifest base for the subject is the bytes sync 1 wrote');
      const manifestIgnored = (() => { try { git(['check-ignore', '-q', 'scripts/.sync-manifest.json'], w.consumer); return true; } catch { return false; } })();
      assert.equal(manifestIgnored, true, 'positive control: the fixture manifest is gitignored, so a fast-forward cannot move the base');
      // The sync PR landed with an OLDER version of the file, then a newer sync wrote `written` and nobody committed it.
      fs.writeFileSync(path.join(w.consumer, SUBJECT), `${written}\n<!-- an earlier upstream version -->\n`);
      git(['add', '-A'], w.consumer); git(['commit', '-q', '-m', 'sync PR landed (older version)'], w.consumer); git(['push', '-q', 'origin', 'main'], w.consumer);
      fs.writeFileSync(path.join(w.consumer, SUBJECT), written);
      assert.match(git(['status', '--porcelain'], w.consumer), new RegExp(`M ${SUBJECT}`), 'fixture: the subject is dirty, tracked, and equals the manifest base');
      w.advance('unrelated-later.txt', 'origin moves on\n');
      const second = await runSyncCli(['--target-path', w.consumer, '--no-prompt']);
      const out = stripAnsi(second.out);
      const story = out.split('\n').filter((l) => /base-lag|REFUSED|diverged|chip-preamble/.test(l)).join('\n');
      assert.equal(second.code, 0, `sync 2 must succeed; relevant lines:\n${story}`);
      assert.doesNotMatch(out, /diverged-committed|REFUSED \d+ file/);
      assert.equal(fs.readFileSync(path.join(w.consumer, SUBJECT), 'utf8'), written);
      assert.equal(manifestEntry(), sha(written), 'the manifest base still equals the file bytes after sync 2 (it was never moved by the restore)');
      const receipt = JSON.parse(fs.readFileSync(path.join(w.consumer, '.sync-receipt.json'), 'utf8')).recentSyncs[0];
      assert.equal(receipt.divergenceRefused.length, 0);
      assert.equal(fs.readFileSync(path.join(w.consumer, 'unrelated-later.txt'), 'utf8'), 'origin moves on\n', 'the fast-forward still landed');
    } finally { w.rm(); }
  });
  it('NEGATIVE CONTROL: a dry run of a CURRENT consumer carries no unmeasured label — the verdict is not printed unconditionally', async () => {
    const w = staleConsumer({ dirty: false });
    try {
      git(['pull', '-q', '--ff-only', 'origin', 'main'], w.consumer);
      const out = stripAnsi((await runSyncCli(['--target-path', w.consumer, '--no-prompt', '--dry-run'])).out);
      assert.doesNotMatch(out, /UNMEASURED/);
      assert.doesNotMatch(out, /unmeasured /);
      assert.match(out, /DRY RUN complete\u001B?.* — no files written|DRY RUN complete — no files written/);
    } finally { w.rm(); }
  });
});
