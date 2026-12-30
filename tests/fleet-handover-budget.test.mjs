/**
 * @fileoverview A handover gives every repo its own time, names what it skipped, and tells a blocking step from
 * something it did not measure (docs/plans/handover-names-what-it-skipped.md §3).
 *
 * Temp config roots and fixture repos only. Each "does not" has a control that fires the other way.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './helpers/git.mjs';
import { cleanupFleetRoots, makeFleetRepo, runFleet, scrubbedEnv, tmpRoot } from './helpers/fleet-repo.mjs';
import { loadManifest, prepareHandover, repoState } from '../scripts/lib/fleet/handover.mjs';
import { cmdWinddown } from '../scripts/lib/fleet/handover-winddown-cmd.mjs';
import { CONTEXT_SECTIONS, contextPath } from '../scripts/lib/fleet/handover-context.mjs';
import { repoBudgetMs, repoTurn } from '../scripts/lib/fleet/handover-budget.mjs';
import { blockingItems, isUnmeasuredItem, renderHandoverMarkdown, renderReceiveText, unmeasuredReasons } from '../scripts/lib/fleet/handover-render.mjs';
import { archiveReport } from '../scripts/lib/fleet/lifecycle.mjs';
import { deadlineGit } from '../scripts/lib/fleet/git-facts.mjs';
import { probeWorktrees } from '../scripts/lib/fleet/worktree-status.mjs';
import { UNREGISTERED_BUDGET } from '../scripts/lib/fleet/unregistered.mjs';
import { fleetDir } from '../scripts/lib/fleet/registry.mjs';

process.env.CLAUDE_AUDIT_LOOP_DIR = ''; // in-process calls must not reach a real source repo and its consumers
after(cleanupFleetRoots);

const WAIVE = ['--winddown-waived', 'fixture: no coordinator context to write'];
const envFor = (cfg, over = {}) => scrubbedEnv({ FLEET_TELEMETRY: 'off', CLAUDE_CONFIG_DIR: cfg, CLAUDE_AUDIT_LOOP_DIR: '', ...over });
const config = () => { const d = tmpRoot('budget-acct-'); fs.mkdirSync(path.join(d, 'projects'), { recursive: true }); return d; };
const addWorktree = (fx, name) => {
  const wt = path.join(tmpRoot('budget-wt-'), name);
  git(['worktree', 'add', '-q', '-b', name, wt], fx.repo);
  return wt;
};
const dirtyWorktree = (fx, name = 'loose') => { const wt = addWorktree(fx, name); fs.writeFileSync(path.join(wt, 'n.md'), 'n\n'); return wt; };
const corruptRegistry = (fx) => {
  const d = path.join(fleetDir(fx.repo), 'sessions');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'corrupt.json'), '{ not json');
};
const writeContext = (fx) => {
  const f = contextPath(fx.repo);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, CONTEXT_SECTIONS.map((n) => `## ${n}\n\nnone\n`).join('\n'));
};
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const ctxFor = (fx, env) => ({ cwd: fx.repo, env, now: new Date(), dir: fleetDir(fx.repo), cmd: 'node scripts/fleet.mjs' });

describe('one budget per repo (acceptance 1)', () => {
  it('the variable raises it; anything but a positive integer up to 2^31-1 means the default', () => {
    assert.equal(repoBudgetMs({ FLEET_HANDOVER_REPO_TIMEOUT_MS: '600000' }), 600_000);
    for (const bad of ['', '0', '-5', '1.5', 'x', '2147483648']) assert.equal(repoBudgetMs({ FLEET_HANDOVER_REPO_TIMEOUT_MS: bad }), UNREGISTERED_BUDGET.handoverMs, bad);
  });

  it('a turn starts its own clock and says what it did not measure', () => {
    let t = 1000; const lines = [];
    const opts = { env: {}, clock: () => t, write: (l) => lines.push(l) };
    const first = repoTurn('winddown', 0, 2, '/r/big', opts);
    t += 500_000; first.done(['3 thing(s)']);
    const second = repoTurn('winddown', 1, 2, '/r/next', opts);
    assert.equal(second.deadlineAt, t + UNREGISTERED_BUDGET.handoverMs);
    assert.deepEqual(lines.slice(0, 2), ['fleet handover winddown: [1/2] big started', 'fleet handover winddown: [1/2] big done in 500s; not measured: 3 thing(s)']);
  });

  for (const [verb, run] of [
    ['prepare', (ctx, flags, seam) => prepareHandover(ctx, { ...flags, '--winddown-waived': 'fixture' }, seam)],
    ['winddown', (ctx, flags, seam) => cmdWinddown(ctx, flags, seam)],
  ]) {
    it(`${verb}: a slow first repo does not eat the second one's time`, async () => {
      const fx = makeFleetRepo(); const other = makeFleetRepo();
      const seen = []; const lines = [];
      const repoStateOf = (repo, o, keep) => { seen.push(o.deadlineAt); if (seen.length === 1) sleep(400); return repoState(repo, o, keep); };
      await run(ctxFor(fx, envFor(config())), { '--repo': [other.repo] }, { repoStateOf, write: (l) => lines.push(l) });
      assert.equal(seen.length, 2);
      assert.ok(seen[1] - seen[0] >= 400, `the second deadline starts when its turn does (${seen[1] - seen[0]}ms later)`);
      assert.ok(lines.some((l) => /\[2\/2\] repo done in \d+s; not measured: /.test(l)), lines.join('\n'));
    });
  }
});

describe('claim checks keep to the deadline (acceptance 2)', () => {
  it('past the deadline no git call is made and the check reads as not measured (control: before it, git is asked)', () => {
    const fx = makeFleetRepo();
    const calls = [];
    const gitSpy = (args) => { calls.push(args[0]); return { ok: true, stdout: '' }; };
    const late = archiveReport({ cwd: fx.repo, config: {} }, { branch: 'main', worktree: fx.repo, extras: false, deadlineAt: 1, clock: () => 2, git: gitSpy });
    assert.deepEqual([calls, late.probeFailed, late.verdict], [[], true, 'UNVERIFIED']);
    const early = archiveReport({ cwd: fx.repo, config: {} }, { branch: 'main', worktree: fx.repo, extras: false, git: gitSpy });
    assert.equal(early.probeFailed, false);
    assert.ok(calls.includes('status'));
    assert.ok(!calls.includes('stash'), 'the claim check does not ask for what handover drops');
    assert.deepEqual([early.pr, early.stashes, early.sizes], [null, null, {}]);
  });

  it('a claim whose branch and worktree are gone was measured: git answered that there is no such ref', () => {
    const fx = makeFleetRepo();
    const r = archiveReport({ cwd: fx.repo, config: {} }, { branch: 'long-gone', worktree: path.join(fx.root, 'long-gone'), extras: false });
    assert.equal(r.probeFailed, false, r.unverified.join(' | '));
    assert.match(r.unverified.join(' | '), /does not exist/);
  });

  it('repoState marks the claim, and the repo names it (control: with time, nothing is unmeasured)', () => {
    const fx = makeFleetRepo();
    const env = envFor(config());
    assert.equal(runFleet(['claim', '--id', 'live-one', '--intent', 'x', '--paths', 'a.txt'], { cwd: fx.repo, env }).status, 0);
    const wt = addWorktree(fx, 'side');
    assert.equal(runFleet(['claim', '--id', 'side', '--intent', 'y', '--paths', 'b.txt'], { cwd: wt, env }).status, 0);
    const late = repoState(fx.repo, { env, now: new Date(), deadlineAt: 1 });
    const side = late.sessions.find((s) => s.id === 'side');
    assert.match(side.notMeasured, /scan deadline passed/);
    assert.match(unmeasuredReasons(late).join(' | '), /claim check\(s\) not measured: .*side/);
    const inTime = repoState(fx.repo, { env, now: new Date(), deadlineAt: Date.now() + 120_000 });
    assert.deepEqual(unmeasuredReasons(inTime), []);
  });
});

describe('exit 3 blocks, exit 5 was not measured (acceptance 3)', () => {
  const cases = [
    ['blocking only', { dirty: true }, 3],
    ['not measured only', { corrupt: true }, 5],
    ['both', { dirty: true, corrupt: true }, 3],
  ];
  const arrange = (fx, { dirty, corrupt }) => { if (dirty) dirtyWorktree(fx); if (corrupt) corruptRegistry(fx); };
  const named = (text, { dirty, corrupt }) => {
    if (dirty) assert.match(text, /BLOCKING \(exit 3\): /);
    if (corrupt) assert.match(text, /NOT MEASURED(?: too)?.*(registry|state|unknown)/);
    if (dirty && corrupt) assert.match(text, /BLOCKING \(exit 3\): .*NOT MEASURED too: /);
  };
  const parked = (fx, env) => {
    assert.equal(runFleet(['claim', '--id', 'parked', '--intent', 'x', '--paths', 'a.txt'], { cwd: fx.repo, env }).status, 0);
    assert.equal(runFleet(['touch', '--id', 'parked', '--waiting-on', 'human:account-switch'], { cwd: fx.repo, env }).status, 0);
  };

  for (const [name, what, code] of cases) {
    it(`winddown: ${name} exits ${code}`, () => {
      const fx = makeFleetRepo(); const env = envFor(config());
      parked(fx, env); writeContext(fx); arrange(fx, what);
      const r = runFleet(['handover', 'winddown', '--json'], { cwd: fx.repo, env });
      assert.equal(r.status, code, r.stdout + r.stderr);
      assert.equal(r.json.code, code === 3 ? 'refused' : 'unmeasured');
      named(r.json.text, what);
      assert.match(r.stderr, /fleet handover winddown: \[1\/1\] repo started/);
    });

    it(`prepare: ${name} exits ${code}`, () => {
      const fx = makeFleetRepo(); const env = envFor(config());
      parked(fx, env); arrange(fx, what);
      const r = runFleet(['handover', 'prepare', ...WAIVE, '--json'], { cwd: fx.repo, env });
      assert.equal(r.status, code, r.stdout + r.stderr);
      named(r.json.text, what);
    });

    it(`receive: ${name} exits ${code}`, () => {
      const fx = makeFleetRepo(); const env = envFor(config());
      parked(fx, env);
      const prep = runFleet(['handover', 'prepare', ...WAIVE, '--json'], { cwd: fx.repo, env });
      assert.equal(prep.status, 0, prep.stdout);
      arrange(fx, what);
      const r = runFleet(['handover', 'receive', '--from', prep.json.handover.json, '--json'], { cwd: fx.repo, env });
      assert.equal(r.status, code, r.stdout + r.stderr);
      named(r.json.text, what);
    });
  }
});

describe('an item whose probe failed (acceptance 3)', () => {
  const item = (over) => ({ worktree: '/w', branch: 'b', detached: false, locked: false, verdict: 'unverified', row: '1a', reason: 'not measured: x', blocks: true, risks: { staged: 0, unstaged: 0, untracked: 0, unpushed: 0 }, ...over });
  const withRisk = item({ risks: { staged: 0, unstaged: 2, untracked: 0, unpushed: 0 } });

  it('is not measured only when it shows nothing at risk, and BOTH when it does (control: a measured item only blocks)', () => {
    const classes = (u) => [blockingItems([u]).length, Number(isUnmeasuredItem(u)), unmeasuredReasons({ unregistered: [u] }).length];
    assert.deepEqual(classes(item()), [0, 1, 1]);
    assert.deepEqual(classes(withRisk), [1, 1, 1]);
    assert.deepEqual(classes(item({ row: '2' })), [1, 0, 0]);
  });

  it('the markdown says NOT MEASURED or BLOCKING by the same rule', () => {
    const fx = makeFleetRepo();
    const prep = runFleet(['handover', 'prepare', ...WAIVE, '--json'], { cwd: fx.repo, env: envFor(config()) });
    const m = JSON.parse(fs.readFileSync(prep.json.handover.json, 'utf8'));
    const md = (u) => { m.scope.repos[0].unregistered = [u]; return renderHandoverMarkdown(m, { md: 'h.md', json: 'h.json' }); };
    assert.match(md(item()), /^- NOT MEASURED /m);
    assert.doesNotMatch(md(item()), /^- BLOCKING /m);
    assert.match(md(withRisk), /^- BLOCKING /m);
  });

  it('the receive text follows it too', () => {
    const fx = makeFleetRepo(); const env = envFor(config());
    const prep = runFleet(['handover', 'prepare', ...WAIVE, '--json'], { cwd: fx.repo, env });
    const { handover } = runFleet(['handover', 'receive', '--from', prep.json.handover.json, '--json'], { cwd: fx.repo, env }).json;
    const text = (u) => renderReceiveText({ ...handover, unregistered: [{ repo: fx.repo, ...u }] });
    assert.match(text(item()), /UNREGISTERED, NOT MEASURED: /);
    assert.doesNotMatch(text(item()), /UNREGISTERED WORK: /);
    assert.match(text(withRisk), /UNREGISTERED WORK: .*claim it/);
  });

  it('prepare names a stale context and an unreadable registry each in its own class', () => {
    const fx = makeFleetRepo(); const env = envFor(config());
    assert.equal(runFleet(['claim', '--id', 'live', '--intent', 'x', '--paths', 'a.txt'], { cwd: fx.repo, env }).status, 0);
    corruptRegistry(fx);
    const r = runFleet(['handover', 'prepare', '--json'], { cwd: fx.repo, env });
    assert.equal(r.status, 3, r.stdout);
    const line = r.json.text.split('\n').find((l) => l.includes('BLOCKING (exit 3)'));
    const [blocks, missing] = line.split('NOT MEASURED too: ');
    assert.match(blocks, /winddown incomplete/);
    assert.match(missing, /winddown incomplete/);
  });
});

describe('unprobed items are named (acceptance 4)', () => {
  it('text, JSON and manifest carry the names; a manifest without the field still parses', () => {
    const fx = makeFleetRepo();
    const names = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'];
    for (const n of names) addWorktree(fx, n);
    const env = envFor(config(), { FLEET_HANDOVER_REPO_TIMEOUT_MS: '1' });
    const prep = runFleet(['handover', 'prepare', ...WAIVE, '--json'], { cwd: fx.repo, env });
    assert.equal(prep.status, 5, prep.stdout);
    const m = JSON.parse(fs.readFileSync(prep.json.handover.json, 'utf8'));
    const { unprobed } = m.scope.repos[0];
    for (const n of names) assert.ok(unprobed.some((u) => u.startsWith('worktree ') && u.endsWith(n)), `${n} in ${unprobed}`);
    assert.deepEqual(prep.json.handover.unprobed[0].items, unprobed);
    assert.match(prep.json.text, new RegExp(`not probed in .* \\(${unprobed.length}, .*\\): .*and ${unprobed.length - 5} more`));
    const wd = runFleet(['handover', 'winddown', '--json'], { cwd: fx.repo, env });
    assert.ok(wd.json.winddown.repos[0].unprobed.length >= names.length);
    assert.match(wd.json.text, /not probed \(\d+, set FLEET_HANDOVER_REPO_TIMEOUT_MS.*and \d+ more/);
    const recv = runFleet(['handover', 'receive', '--from', prep.json.handover.json, '--json'], { cwd: fx.repo, env });
    assert.match(recv.json.text, /not probed \(\d+\): worktree /);
    delete m.scope.repos[0].unprobed;
    const legacy = path.join(tmpRoot('budget-legacy-'), 'handover.json');
    fs.writeFileSync(legacy, JSON.stringify(m));
    assert.equal(loadManifest(legacy).ok, true);
  });

  it('the markdown names 20 and counts the rest', () => {
    const unprobed = Array.from({ length: 23 }, (_, i) => `branch b${String(i).padStart(2, '0')}`);
    const fx = makeFleetRepo();
    const env = envFor(config());
    const prep = runFleet(['handover', 'prepare', ...WAIVE, '--json'], { cwd: fx.repo, env });
    const m = JSON.parse(fs.readFileSync(prep.json.handover.json, 'utf8'));
    Object.assign(m.scope.repos[0], { unprobed, unregisteredUnknown: 'scan deadline reached' });
    const md = renderHandoverMarkdown(m, { md: 'h.md', json: 'h.json' });
    assert.match(md, /not probed \(23\): branch b00, .*branch b19, and 3 more/);
    assert.doesNotMatch(md, /branch b20/);
  });
});

describe('a cut-short git call names the real limit (acceptance 5)', () => {
  const timingOut = (args, cwd, o) => ({ ok: false, timedOut: true, stdout: '', reason: `git status timed out after ${o.timeoutMs}ms` });
  const reasonAt = (left) => probeWorktrees(['/a'], { clock: () => 0, deadlineAt: left, git: timingOut })['/a'].reason;

  it('a sweep probe clipped by the shared deadline does not name FLEET_GIT_STATUS_TIMEOUT_MS; its own limit does', () => {
    assert.match(reasonAt(10), /after 10ms, cut short because the shared probe deadline/);
    assert.doesNotMatch(reasonAt(10), /FLEET_GIT_STATUS_TIMEOUT_MS/);
    assert.match(reasonAt(1_000_000), /set FLEET_GIT_STATUS_TIMEOUT_MS/);
  });

  it("a sweep cut by the caller's deadline names the caller's variable, before and during a probe", () => {
    const sweep = (deadlineAt) => probeWorktrees(['/a'], { clock: () => 5, deadlineAt, git: timingOut, bounds: { timeoutMs: 100, maxCandidates: 9, deadlineMs: 100, remedy: 'set FLEET_HANDOVER_REPO_TIMEOUT_MS' } })['/a'].reason;
    for (const at of [1, 15]) { assert.match(sweep(at), /FLEET_HANDOVER_REPO_TIMEOUT_MS/); assert.doesNotMatch(sweep(at), /FLEET_GIT_STATUS/); }
  });

  it('a call clipped by the repo budget names the repo variable (control: at its own cap it names none)', () => {
    const run = (left) => deadlineGit(timingOut, { deadlineAt: left, clock: () => 0, cap: 30_000, remedy: 'set FLEET_HANDOVER_REPO_TIMEOUT_MS' })(['status'], '.').reason;
    assert.match(run(10), /cut short after 10ms: .*set FLEET_HANDOVER_REPO_TIMEOUT_MS/);
    assert.doesNotMatch(run(10), /FLEET_GIT_STATUS/);
    assert.equal(run(1_000_000), 'git status timed out after 30000ms');
  });
});

describe('an ambiguous source repo names its candidates (acceptance 6)', () => {
  it('winddown and prepare list every candidate and the variable that picks one', () => {
    const fx = makeFleetRepo(); const env = envFor(config());
    const candidates = ['src-a', 'src-b'].map((n) => path.join(fx.root, n));
    for (const c of candidates) { fs.mkdirSync(path.join(c, 'scripts'), { recursive: true }); fs.writeFileSync(path.join(c, 'scripts', 'sync-to-repos.mjs'), ''); }
    for (const args of [['handover', 'winddown'], ['handover', 'prepare', ...WAIVE]]) {
      const r = runFleet([...args, '--json'], { cwd: fx.repo, env });
      assert.match(r.json.text, /source repo not resolved \(ambiguous\).*CLAUDE_AUDIT_LOOP_DIR/, r.stdout);
      for (const c of candidates) assert.ok(r.json.text.includes(c), `${args[1]} names ${c}`);
    }
  });
});
