/**
 * @fileoverview The audit snapshot (docs/plans/prepush-gate-consumer-feedback-theme1.md D2) against REAL git: a detached worktree of the
 * pushed commit, so every audit reader sees exactly the pushed bytes. Tier 3 (consumer hook seam): both directions throughout.
 *
 *  - lib/prepush-snapshot.mjs: create / remove (stat-verified), shared by CES's own gate and the consumer hook.
 *  - lib/prepush-sandbox-cleanup.mjs: the sweep knows both prefixes, each with its own age rule.
 *  - lib/prepush-planless-steps.mjs: the hook steps (create + sweep + .auditignore, remove guard, how a plan crosses the boundary,
 *    the per-invocation intent file).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { createSnapshot, removeSnapshot, snapshotPath, detachNodeModulesLink, installedMatchesPushed, findLocalLinks, CONSUMER_SNAPSHOT_PREFIX } from '../scripts/lib/prepush-snapshot.mjs';
import { findNodeModules } from '../scripts/lib/node-modules-resolver.mjs';
import { resolveSpawnTarget } from '../scripts/lib/spawn-target.mjs';
import { createRequire } from 'node:module';
import { surveySandboxes, SANDBOX_PREFIX, CONSUMER_SNAPSHOT_AGE_MS, STALE_SANDBOX_AGE_MS } from '../scripts/lib/prepush-sandbox-cleanup.mjs';
import { snapshotCreateStep, snapshotRemoveStep, snapshotPlanLine, writePlanlessIntent, isConsumerSnapshotPath, pruneKept } from '../scripts/lib/prepush-planless-steps.mjs';
import { git } from './lib/hook-test-helpers.mjs';

const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
const gitFn = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/** A repo with one pushed commit, then a DIRTY tracked file and an untracked 3 MB file in the working tree. */
function repo() {
  const dir = tmpDir('snap-repo-');
  git(['init', '-q', '-b', 'main'], dir);
  git(['config', 'user.email', 'a@example.invalid'], dir);
  git(['config', 'user.name', 'A'], dir);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.mjs'), 'export const pushed = 1;\n');
  fs.mkdirSync(path.join(dir, 'docs', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'plans', 'p.md'), '# Plan\r\n\r\nline\r\n');
  git(['add', '.'], dir);
  git(['commit', '-q', '-m', 'seed'], dir);
  fs.writeFileSync(path.join(dir, 'src', 'b.mjs'), 'export const b = 2;\n');
  git(['add', '.'], dir);
  git(['commit', '-q', '-m', 'feat: add b\n\nbody of the second commit'], dir);
  const head = git(['rev-parse', 'HEAD'], dir);
  fs.writeFileSync(path.join(dir, 'src', 'a.mjs'), 'export const pushed = 1; // DIRTY, never pushed\n');
  fs.writeFileSync(path.join(dir, 'src', 'huge-untracked.txt'), 'x'.repeat(3 * 1024 * 1024));
  return { dir, head, base: git(['rev-parse', 'HEAD~1'], dir) };
}

describe('createSnapshot / removeSnapshot (real git)', () => {
  it('the snapshot holds the PUSHED bytes: the dirty edit and the untracked 3 MB file are absent', () => {
    const r = repo();
    const dir = snapshotPath({ prefix: CONSUMER_SNAPSHOT_PREFIX, tag: 'test', tmpDir: os.tmpdir() });
    try {
      const c = createSnapshot({ repoRoot: r.dir, sha: r.head, dir });
      assert.equal(c.ok, true, c.error);
      assert.equal(fs.readFileSync(path.join(dir, 'src', 'a.mjs'), 'utf8'), 'export const pushed = 1;\n', 'the pushed bytes, not the dirty edit');
      assert.equal(fs.existsSync(path.join(dir, 'src', 'huge-untracked.txt')), false, 'untracked files never reach the snapshot');
      assert.equal(fs.existsSync(path.join(dir, 'src', 'b.mjs')), true);
      assert.equal(git(['rev-parse', 'HEAD'], dir), r.head);
      assert.equal(git(['status', '--porcelain'], dir), '', 'a clean tree: the audit\'s diff is exactly the pushed range');
      // Negative control: the checkout itself still has both, so their absence above is the snapshot's doing.
      assert.ok(fs.existsSync(path.join(r.dir, 'src', 'huge-untracked.txt')));
    } finally { removeSnapshot({ repoRoot: r.dir, dir }); rmrf(r.dir); }
  });
  it('removeSnapshot verifies by stat: gone from disk AND from `git worktree list`', () => {
    const r = repo();
    const dir = snapshotPath({ prefix: CONSUMER_SNAPSHOT_PREFIX, tag: 'rm', tmpDir: os.tmpdir() });
    try {
      assert.equal(createSnapshot({ repoRoot: r.dir, sha: r.head, dir }).ok, true);
      fs.writeFileSync(path.join(dir, '.audit-scratch'), 'written by the audit inside the snapshot');
      const res = removeSnapshot({ repoRoot: r.dir, dir });
      assert.equal(res.removed, true);
      assert.equal(fs.existsSync(dir), false);
      assert.doesNotMatch(git(['worktree', 'list'], r.dir).replace(/\\/g, '/'), new RegExp(path.basename(dir)));
    } finally { rmrf(r.dir); }
  });
  it('an unknown commit is a refusal with git\'s reason, never a snapshot of something else', () => {
    const r = repo();
    const dir = snapshotPath({ prefix: CONSUMER_SNAPSHOT_PREFIX, tag: 'bad', tmpDir: os.tmpdir() });
    try {
      const c = createSnapshot({ repoRoot: r.dir, sha: 'f'.repeat(40), dir });
      assert.equal(c.ok, false);
      assert.match(c.error, /could not create the snapshot worktree/);
      assert.equal(fs.existsSync(dir), false);
    } finally { rmrf(r.dir); }
  });
});

describe('the sweep knows both prefixes, each with its own age rule', () => {
  const hour = 3_600_000;
  function husk(tmp, name, ageMs, now) {
    const d = path.join(tmp, name);
    fs.mkdirSync(d);
    const t = (now - ageMs) / 1000;
    fs.utimesSync(d, t, t);
    return d;
  }
  it('applies each age rule to ownerless snapshots but retains an old live owner', () => {
    const tmp = tmpDir('sweep-');
    try {
      const now = Date.now();
      const alive = () => 'alive';
      const oldSnap = husk(tmp, `${CONSUMER_SNAPSHOT_PREFIX}aaaaaaaaaaaa-legacy`, 25 * hour, now);
      const freshSnap = husk(tmp, `${CONSUMER_SNAPSHOT_PREFIX}bbbbbbbbbbbb-legacy`, 1 * hour, now);
      const midSnap = husk(tmp, `${CONSUMER_SNAPSHOT_PREFIX}cccccccccccc-legacy`, 7 * hour, now);
      const midCes = husk(tmp, `${SANDBOX_PREFIX}dddddddd-legacy`, 7 * hour, now);
      const liveSnap = husk(tmp, `${CONSUMER_SNAPSHOT_PREFIX}eeeeeeeeeeee-111`, 25 * hour, now);
      const other = husk(tmp, 'someone-elses-dir-555', 100 * hour, now);
      const s = surveySandboxes(tmp, { now, probeOwner: alive });
      assert.deepEqual(new Set(s.stale), new Set([oldSnap, midCes]));
      assert.ok(s.young.some((h) => h.dir === freshSnap));
      assert.ok(s.young.some((h) => h.dir === midSnap && h.maxAgeMs === CONSUMER_SNAPSHOT_AGE_MS));
      assert.ok(s.young.some((h) => h.dir === liveSnap && h.retained === 'owner-alive'));
      assert.ok(![...s.stale, ...s.young.map((h) => h.dir)].includes(other), 'never another tool\'s directory');
      assert.ok(CONSUMER_SNAPSHOT_AGE_MS > STALE_SANDBOX_AGE_MS);
    } finally { rmrf(tmp); }
  });
  it('a consumer snapshot whose owner process is dead is swept at once (a SIGKILLed push)', () => {
    const tmp = tmpDir('sweep-dead-');
    try {
      const now = Date.now();
      const d = husk(tmp, `${CONSUMER_SNAPSHOT_PREFIX}eeeeeeeeeeee-999999`, 60_000, now);
      const s = surveySandboxes(tmp, { now, probeOwner: () => 'dead' });
      assert.deepEqual(s.ownerDead, [d]);
    } finally { rmrf(tmp); }
  });
  it('an explicit prefix keeps the single-prefix behaviour (CES\'s own callers that pass one)', () => {
    const tmp = tmpDir('sweep-one-');
    try {
      const now = Date.now();
      husk(tmp, `${CONSUMER_SNAPSHOT_PREFIX}ffffffffffff-1`, 30 * hour, now);
      assert.deepEqual(surveySandboxes(tmp, { now, prefix: SANDBOX_PREFIX, probeOwner: () => 'alive' }).stale, []);
    } finally { rmrf(tmp); }
  });
});

describe('snapshotCreateStep / snapshotRemoveStep - the hook steps', () => {
  it('creates the snapshot of --head, prints its path, and copies an UNTRACKED .auditignore in', () => {
    const r = repo();
    fs.writeFileSync(path.join(r.dir, '.auditignore'), 'vendor/**\n');
    const lines = [];
    const tmp = tmpDir('snapstep-');
    let made = '';
    try {
      const res = snapshotCreateStep({ cwd: r.dir, headArg: r.head, ownerPid: process.pid, gitFn, write: (l) => lines.push(l), tmpDir: tmp, sweep: () => ({ swept: [], failed: [], young: [], unsurveyed: [] }) });
      assert.equal(res.code, 0, lines.join('\n'));
      made = res.line;
      assert.ok(path.basename(path.dirname(made)).startsWith(CONSUMER_SNAPSHOT_PREFIX));
      assert.equal(fs.readFileSync(path.join(made, '.auditignore'), 'utf8'), 'vendor/**\n');
      assert.match(lines.join('\n'), /\.auditignore is untracked here - copied in/);
      assert.match(lines.join('\n'), /reads the pushed commit, not the working tree/);
    } finally { if (made) snapshotRemoveStep({ cwd: r.dir, dir: made, write: () => {} }); rmrf(tmp); rmrf(r.dir); }
  });
  it('NEGATIVE: no .auditignore in the checkout -> none is invented in the snapshot', () => {
    const r = repo();
    const tmp = tmpDir('snapstep-none-');
    let made = '';
    try {
      const res = snapshotCreateStep({ cwd: r.dir, headArg: r.head, ownerPid: process.pid, gitFn, write: () => {}, tmpDir: tmp, sweep: () => ({ swept: [], failed: [], young: [], unsurveyed: [] }) });
      made = res.line;
      assert.equal(fs.existsSync(path.join(made, '.auditignore')), false);
    } finally { if (made) snapshotRemoveStep({ cwd: r.dir, dir: made, write: () => {} }); rmrf(tmp); rmrf(r.dir); }
  });
  it('an unresolvable head refuses (exit 1) - it never falls back to the working tree', () => {
    const r = repo();
    const lines = [];
    try {
      const res = snapshotCreateStep({ cwd: r.dir, headArg: 'no-such-ref', ownerPid: process.pid, gitFn, write: (l) => lines.push(l), sweep: () => ({ swept: [], failed: [], young: [], unsurveyed: [] }) });
      assert.equal(res.code, 1);
      assert.match(lines.join('\n'), /could not be resolved.*push BLOCKED/);
    } finally { rmrf(r.dir); }
  });
  it('the snapshot is named for its OWNER pid (the hook), never the step; no owner pid is a refusal (audit B R1 H1)', () => {
    const r = repo();
    const tmp = tmpDir('snapstep-owner-');
    let made = '';
    try {
      const none = snapshotCreateStep({ cwd: r.dir, headArg: r.head, ownerPid: NaN, gitFn, write: () => {}, tmpDir: tmp, sweep: () => ({ swept: [], failed: [], young: [], unsurveyed: [] }) });
      assert.equal(none.code, 1);
      const res = snapshotCreateStep({ cwd: r.dir, headArg: r.head, ownerPid: 424242, gitFn, write: () => {}, tmpDir: tmp, sweep: () => ({ swept: [], failed: [], young: [], unsurveyed: [] }) });
      made = res.line;
      assert.match(path.basename(path.dirname(made)), /-424242$/, "the WRAPPER carries the owner pid");
    } finally { if (made) snapshotRemoveStep({ cwd: r.dir, dir: made, write: () => {}, tmpDir: tmp }); rmrf(tmp); rmrf(r.dir); }
  });
  it('a .auditignore TRACKED in the checkout but deleted by the pushed commit is NOT copied in (audit B R1 H7)', () => {
    const r = repo();
    fs.writeFileSync(path.join(r.dir, '.auditignore'), 'tracked/**\n');
    git(['add', '.auditignore'], r.dir);
    git(['commit', '-q', '-m', 'track auditignore'], r.dir);
    const tracked = git(['rev-parse', 'HEAD'], r.dir);
    git(['rm', '-q', '.auditignore'], r.dir);
    git(['commit', '-q', '-m', 'pushed commit deletes it'], r.dir);
    const pushed = git(['rev-parse', 'HEAD'], r.dir);
    git(['checkout', '-q', tracked], r.dir); // the checkout still tracks it
    const tmp = tmpDir('snapstep-tracked-');
    let made = '';
    try {
      const res = snapshotCreateStep({ cwd: r.dir, headArg: pushed, ownerPid: process.pid, gitFn, write: () => {}, tmpDir: tmp, sweep: () => ({ swept: [], failed: [], young: [], unsurveyed: [] }) });
      made = res.line;
      assert.equal(res.code, 0);
      assert.equal(fs.existsSync(path.join(made, '.auditignore')), false, 'the pushed commit deleted it; the checkout copy is not an untracked override');
    } finally { if (made) snapshotRemoveStep({ cwd: r.dir, dir: made, write: () => {}, tmpDir: tmp }); rmrf(tmp); rmrf(r.dir); }
  });
  it('remove accepts only a snapshot NAME directly under the temp root (audit B R1 H3)', () => {
    const tmp = tmpDir('snaproot-');
    const elsewhere = tmpDir('elsewhere-');
    try {
      assert.equal(isConsumerSnapshotPath(path.join(tmp, `${CONSUMER_SNAPSHOT_PREFIX}0123456789ab-77`, 'tree'), tmp), true);
      assert.equal(isConsumerSnapshotPath(path.join(tmp, `${CONSUMER_SNAPSHOT_PREFIX}0123456789ab-77`), tmp), false, 'the wrapper is not the worktree');
      assert.equal(isConsumerSnapshotPath(path.join(tmp, `${CONSUMER_SNAPSHOT_PREFIX}0123456789ab-77`, 'other'), tmp), false, 'only the tree child');
      assert.equal(isConsumerSnapshotPath(path.join(elsewhere, `${CONSUMER_SNAPSHOT_PREFIX}0123456789ab-77`, 'tree'), tmp), false, 'right name, wrong root');
      assert.equal(isConsumerSnapshotPath(path.join(tmp, `${CONSUMER_SNAPSHOT_PREFIX}evil`, 'tree'), tmp), false, 'prefix alone is not a name');
      const victim = path.join(elsewhere, `${CONSUMER_SNAPSHOT_PREFIX}0123456789ab-77`, 'tree');
      fs.mkdirSync(victim, { recursive: true });
      assert.equal(snapshotRemoveStep({ cwd: elsewhere, dir: victim, write: () => {}, tmpDir: tmp }).removed, false);
      assert.equal(fs.existsSync(victim), true);
    } finally { rmrf(tmp); rmrf(elsewhere); }
  });
  it('remove refuses a correctly NAMED wrapper that is a link: the removal would follow it out of the temp root (audit R2 H1/H4)', () => {
    const tmp = tmpDir('snaproot-link-');
    const elsewhere = tmpDir('elsewhere-link-');
    try {
      fs.mkdirSync(path.join(elsewhere, 'tree'));
      fs.writeFileSync(path.join(elsewhere, 'tree', 'precious.txt'), 'keep');
      const named = path.join(tmp, `${CONSUMER_SNAPSHOT_PREFIX}0123456789ab-77`);
      fs.symlinkSync(elsewhere, named, 'junction');
      const victim = path.join(named, 'tree');
      assert.equal(isConsumerSnapshotPath(victim, tmp), false);
      assert.equal(snapshotRemoveStep({ cwd: elsewhere, dir: victim, write: () => {}, tmpDir: tmp }).removed, false);
      assert.ok(fs.existsSync(path.join(elsewhere, 'tree', 'precious.txt')));
      fs.unlinkSync(named);
    } finally { rmrf(tmp); rmrf(elsewhere); }
  });
  it('remove refuses a path that is not an audit snapshot (a cleanup path must not be aimable at anything else)', () => {
    const victim = tmpDir('not-a-snapshot-');
    try {
      const lines = [];
      const res = snapshotRemoveStep({ cwd: victim, dir: victim, write: (l) => lines.push(l) });
      assert.equal(res.removed, false);
      assert.equal(fs.existsSync(victim), true);
      assert.match(lines.join('\n'), /refusing to remove/);
    } finally { rmrf(victim); }
  });
});

describe('snapshotPlanLine - how a selected plan crosses into the snapshot', () => {
  it('relative when the snapshot holds the same bytes (CRLF folded); checkout-absolute when edited, untracked or absolute', () => {
    const r = repo();
    const dir = snapshotPath({ prefix: CONSUMER_SNAPSHOT_PREFIX, tag: 'plan', tmpDir: os.tmpdir() });
    try {
      assert.equal(createSnapshot({ repoRoot: r.dir, sha: r.head, dir }).ok, true);
      // Same content, LF in the snapshot vs CRLF in the checkout (autocrlf on Windows): still the same plan.
      fs.writeFileSync(path.join(dir, 'docs', 'plans', 'p.md'), '# Plan\n\nline\n');
      assert.equal(snapshotPlanLine({ cwd: r.dir, snapshotDir: dir, plan: 'docs/plans/p.md' }), 'relative docs/plans/p.md');
      fs.writeFileSync(path.join(r.dir, 'docs', 'plans', 'p.md'), '# Plan\n\nedited locally\n');
      assert.match(snapshotPlanLine({ cwd: r.dir, snapshotDir: dir, plan: 'docs/plans/p.md' }), /^checkout .*\/docs\/plans\/p\.md$/);
      fs.writeFileSync(path.join(r.dir, 'docs', 'plans', 'untracked.md'), '# U\n');
      assert.match(snapshotPlanLine({ cwd: r.dir, snapshotDir: dir, plan: 'docs/plans/untracked.md' }), /^checkout .*\/docs\/plans\/untracked\.md$/);
      const abs = path.join(r.dir, 'docs', 'plans', 'untracked.md');
      assert.match(snapshotPlanLine({ cwd: r.dir, snapshotDir: dir, plan: abs }), /^checkout .*untracked\.md$/);
    } finally { removeSnapshot({ repoRoot: r.dir, dir }); rmrf(r.dir); }
  });
});

describe('writePlanlessIntent - the per-invocation intent file', () => {
  it('holds the branch\'s own commit messages for the range, redacted, at a name keyed by tree, base, head and pid', () => {
    const r = repo();
    try {
      const res = writePlanlessIntent({ range: { base: r.base, head: r.head }, cwd: r.dir, gitFn, env: {}, pid: 4242 });
      assert.equal(res.ok, true, res.why);
      assert.equal(res.count, 1);
      const text = fs.readFileSync(res.path, 'utf8');
      assert.match(text, /feat: add b/);
      assert.match(text, /body of the second commit/);
      assert.doesNotMatch(text, /seed/, 'only the pushed range');
      assert.match(path.basename(res.path), new RegExp(`^[0-9a-f]{12}-${r.base.slice(0, 12)}-${r.head.slice(0, 12)}-4242\\.intent\\.md$`));
    } finally { rmrf(r.dir); }
  });
  it('two invocations with the same tree but different ranges get two files, each with its own messages', () => {
    const r = repo();
    try {
      const a = writePlanlessIntent({ range: { base: r.base, head: r.head }, cwd: r.dir, gitFn, env: {}, pid: 1 });
      // An empty commit on top: the SAME tree, a different range and an extra message.
      git(['commit', '-q', '--allow-empty', '-m', 'fix: tree-preserving follow-up'], r.dir);
      const head2 = git(['rev-parse', 'HEAD'], r.dir);
      assert.equal(git(['rev-parse', `${head2}^{tree}`], r.dir), git(['rev-parse', `${r.head}^{tree}`], r.dir), 'fixture: same tree');
      const b = writePlanlessIntent({ range: { base: r.base, head: head2 }, cwd: r.dir, gitFn, env: {}, pid: 1 });
      assert.notEqual(a.path, b.path);
      assert.doesNotMatch(fs.readFileSync(a.path, 'utf8'), /tree-preserving follow-up/);
      assert.match(fs.readFileSync(b.path, 'utf8'), /tree-preserving follow-up/);
      assert.ok(fs.existsSync(a.path) && fs.existsSync(b.path), 'neither overwrote the other');
    } finally { rmrf(r.dir); }
  });
  it('a git failure is NOT an empty intent: ok:false with the reason, and no file', () => {
    const r = repo();
    try {
      const failing = (cwd, args) => { if (args[0] === 'log') { const e = new Error('boom'); e.status = 128; throw e; } return gitFn(cwd, args); };
      const res = writePlanlessIntent({ range: { base: r.base, head: r.head }, cwd: r.dir, gitFn: failing, env: {} });
      assert.equal(res.ok, false);
      assert.match(res.why, /could not list the pushed commits' messages/);
      assert.equal(fs.existsSync(path.join(r.dir, '.audit', 'prepush')), false);
    } finally { rmrf(r.dir); }
  });
  it('retention never prunes an intent file younger than an hour - a concurrent push may not have read it yet (audit B R1 H8)', () => {
    const dir = tmpDir('prune-');
    try {
      const now = Date.now();
      for (const [n, ageMin] of [['a', 5], ['b', 10], ['c', 120]]) {
        const f = path.join(dir, `${n}.intent.md`);
        fs.writeFileSync(f, n);
        const t = (now - ageMin * 60_000) / 1000;
        fs.utimesSync(f, t, t);
      }
      pruneKept(dir, { suffix: '.intent.md', protect: 'mine.intent.md', keepArg: '1', minAgeMs: 3_600_000, now });
      assert.deepEqual(fs.readdirSync(dir).sort(), ['a.intent.md', 'b.intent.md'], 'only the 2h-old file is pruned; the young ones survive KEEP=1');
    } finally { rmrf(dir); }
  });
  it('a range that is not a pair of commit ids is refused', () => {
    assert.equal(writePlanlessIntent({ range: { base: 'HEAD~1', head: 'HEAD' }, cwd: '.', gitFn }).ok, false);
  });
});

/**
 * Upstream report e5a067c3 (ai-organiser, 2026-11-15): the snapshot lives under the OS temp directory, where nothing above it has a
 * node_modules, so every cwd-relative tool lookup from it (npx --no-install eslint|tsc, an eslint config's plugins) resolved nothing
 * or a global copy. The checkout's own node_modules is linked in BESIDE the worktree (its wrapper), never inside the audited tree.
 */
describe("snapshotCreateStep makes the checkout's node_modules resolvable from the snapshot", () => {
  const noSweep = () => ({ swept: [], failed: [], young: [], unsurveyed: [] });
  const LOCK = { name: 'x', lockfileVersion: 3, packages: { '': { name: 'x' }, 'node_modules/fake-tool': { version: '1.0.0' } } };
  const HIDDEN = { name: 'x', lockfileVersion: 3, packages: { 'node_modules/fake-tool': { version: '1.0.0' } } };
  /** repo() plus a committed lockfile and an installed (untracked, NOT ignored: the layout must not depend on it) node_modules. */
  function repoWithModules({ pkg = null, modulesLinkTo = null } = {}) {
    const r = repo();
    fs.writeFileSync(path.join(r.dir, 'package-lock.json'), `${JSON.stringify(LOCK)}\n`);
    if (pkg) fs.writeFileSync(path.join(r.dir, 'package.json'), `${JSON.stringify(pkg)}\n`);
    git(['add', '--', 'package-lock.json', ...(pkg ? ['package.json'] : [])], r.dir);
    git(['commit', '-q', '-m', 'chore: lock'], r.dir);
    const head = git(['rev-parse', 'HEAD'], r.dir);
    if (modulesLinkTo) {
      fs.symlinkSync(modulesLinkTo, path.join(r.dir, 'node_modules'), 'junction');
    } else {
      fs.mkdirSync(path.join(r.dir, 'node_modules', 'fake-tool'), { recursive: true });
      fs.writeFileSync(path.join(r.dir, 'node_modules', 'fake-tool', 'package.json'), '{"name":"fake-tool","version":"1.0.0"}\n');
      fs.writeFileSync(path.join(r.dir, 'node_modules', '.package-lock.json'), `${JSON.stringify(HIDDEN)}\n`);
    }
    return { ...r, head };
  }
  const create = (r, tmp, lines) => snapshotCreateStep({ cwd: r.dir, headArg: r.head, ownerPid: process.pid, gitFn, write: (l) => lines.push(l), tmpDir: tmp, sweep: noSweep });
  const cleanup = (r, tmp, made) => { if (made) snapshotRemoveStep({ cwd: r.dir, dir: made, write: () => {}, tmpDir: tmp }); };

  it("resolves the checkout's packages FROM the snapshot, whose tree still holds only the pushed bytes; removal never descends into the checkout's tree", () => {
    const r = repoWithModules();
    const tmp = tmpDir('snapstep-mods-');
    const lines = [];
    let made = '';
    try {
      const res = create(r, tmp, lines);
      assert.equal(res.code, 0, lines.join('\n'));
      made = res.line;
      assert.equal(path.basename(made), 'tree');
      assert.ok(isConsumerSnapshotPath(made, tmp));
      // The subject: Node's own resolution, from inside the snapshot, reaches the checkout's package.
      const resolved = createRequire(path.join(made, 'src', 'a.mjs')).resolve('fake-tool/package.json');
      assert.equal(JSON.parse(fs.readFileSync(resolved, 'utf8')).name, 'fake-tool');
      // Beside the tree, not in it: git sees no change at all although nothing ignores node_modules, and the dirty edit is absent.
      assert.equal(fs.existsSync(path.join(made, 'node_modules')), false);
      assert.equal(gitFn(made, ['status', '--porcelain']), '');
      assert.equal(fs.readFileSync(path.join(made, 'src', 'a.mjs'), 'utf8'), 'export const pushed = 1;\n');
      assert.doesNotMatch(lines.join('\n'), /NOT linked|does not match|link OUTSIDE/);
      const rm = snapshotRemoveStep({ cwd: r.dir, dir: made, write: () => {}, tmpDir: tmp });
      assert.equal(rm.removed, true);
      assert.equal(fs.existsSync(path.dirname(made)), false, 'the wrapper is removed too');
      made = '';
      assert.ok(fs.existsSync(path.join(r.dir, 'node_modules', 'fake-tool', 'package.json')), "removing the snapshot emptied the checkout's node_modules");
    } finally { cleanup(r, tmp, made); rmrf(tmp); rmrf(r.dir); }
  });

  it('INTEGRATION: an installed bin runs from the snapshot through npx --no-install, at the checkout\'s own version', () => {
    // This repo's own node_modules stands in for the consumer's installed tree (the checkout's node_modules links to it).
    const ownModules = findNodeModules(process.cwd());
    const depcruiseVersion = JSON.parse(fs.readFileSync(path.join(ownModules, 'dependency-cruiser', 'package.json'), 'utf8')).version;
    const r = repoWithModules({ modulesLinkTo: ownModules });
    const tmp = tmpDir('snapstep-int-');
    const lines = [];
    let made = '';
    try {
      made = create(r, tmp, lines).line;
      const t = resolveSpawnTarget({ cmd: 'npx', args: ['--no-install', '--offline', 'depcruise', '--version'] });
      const out = execFileSync(t.cmd, t.args, { cwd: made, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }).trim();
      assert.equal(out, depcruiseVersion);
      snapshotRemoveStep({ cwd: r.dir, dir: made, write: () => {}, tmpDir: tmp });
      made = '';
      assert.ok(fs.existsSync(path.join(ownModules, 'dependency-cruiser', 'package.json')), 'removal reached through two links into the real tree');
    } finally { cleanup(r, tmp, made); rmrf(tmp); rmrf(r.dir); }
  });

  it("says so when npm's install record does not match the PUSHED package-lock.json (not merely the lockfile beside it now)", () => {
    const r = repoWithModules();
    // The lockfile beside node_modules is edited back to the pushed one's bytes AFTER an install of something else: only the record knows.
    fs.writeFileSync(path.join(r.dir, 'node_modules', '.package-lock.json'), `${JSON.stringify({ ...HIDDEN, packages: { 'node_modules/fake-tool': { version: '2.0.0' } } })}\n`);
    const tmp = tmpDir('snapstep-lock-');
    const lines = [];
    let made = '';
    try {
      made = create(r, tmp, lines).line;
      assert.match(lines.join('\n'), /installed tree does not match the pushed package-lock\.json \(node_modules\/fake-tool is installed at 2\.0\.0/);
    } finally { cleanup(r, tmp, made); rmrf(tmp); rmrf(r.dir); }
  });

  it('warns about package links that resolve OUTSIDE the installed tree (a workspace / file: / npm link dependency reads the working copy)', () => {
    const r = repoWithModules({ pkg: { name: 'mono', workspaces: ['packages/*'] } });
    fs.mkdirSync(path.join(r.dir, 'packages', 'local-pkg'), { recursive: true });
    fs.symlinkSync(path.join(r.dir, 'packages', 'local-pkg'), path.join(r.dir, 'node_modules', 'local-pkg'), 'junction');
    const tmp = tmpDir('snapstep-ws-');
    const lines = [];
    let made = '';
    try {
      made = create(r, tmp, lines).line;
      assert.match(lines.join('\n'), /1 package\(s\) in .* link OUTSIDE the installed tree \(local-pkg\)/);
    } finally { cleanup(r, tmp, made); rmrf(tmp); rmrf(r.dir); }
  });

  it('installedMatchesPushed fails toward "no", with a reason: no pushed lockfile, no install record, an unparseable side', () => {
    const mods = tmpDir('inst-mods-');
    const pushed = tmpDir('inst-pushed-');
    try {
      assert.match(installedMatchesPushed(mods, pushed).reason, /no readable package-lock\.json/);
      assert.equal(installedMatchesPushed(mods, pushed).matches, false);
      fs.writeFileSync(path.join(pushed, 'package-lock.json'), JSON.stringify(LOCK));
      assert.equal(installedMatchesPushed(mods, pushed).matches, false, 'no install record is not a match');
      fs.writeFileSync(path.join(mods, '.package-lock.json'), JSON.stringify(HIDDEN));
      assert.equal(installedMatchesPushed(mods, pushed).matches, true, installedMatchesPushed(mods, pushed).reason);
      fs.writeFileSync(path.join(pushed, 'package-lock.json'), '{"truncated":');
      assert.equal(installedMatchesPushed(mods, pushed).matches, false);
    } finally { rmrf(mods); rmrf(pushed); }
  });

  it('findLocalLinks counts links resolving outside the tree at every node_modules level, never links that stay inside (pnpm .pnpm); a partial walk is not complete', () => {
    const mods = tmpDir('links-mods-');
    const outside = tmpDir('links-outside-');
    try {
      fs.mkdirSync(path.join(mods, '.pnpm', 'real@1.0.0'), { recursive: true });
      fs.symlinkSync(path.join(mods, '.pnpm', 'real@1.0.0'), path.join(mods, 'inside-link'), 'junction');
      fs.mkdirSync(path.join(mods, 'plain'));
      fs.mkdirSync(path.join(mods, '@scope'));
      fs.symlinkSync(outside, path.join(mods, '@scope', 'out'), 'junction');
      fs.symlinkSync(outside, path.join(mods, 'out-top'), 'junction');
      fs.mkdirSync(path.join(mods, 'host', 'node_modules'), { recursive: true });
      fs.symlinkSync(outside, path.join(mods, 'host', 'node_modules', 'nested-out'), 'junction');
      fs.mkdirSync(path.join(mods, '@scope', 'pkg', 'node_modules', '@deep'), { recursive: true });
      fs.symlinkSync(outside, path.join(mods, '@scope', 'pkg', 'node_modules', '@deep', 'x'), 'junction');
      const r = findLocalLinks(mods);
      assert.deepEqual(r.links, ['@scope/out', '@scope/pkg/node_modules/@deep/x', 'host/node_modules/nested-out', 'out-top']);
      assert.equal(r.count, 4);
      assert.equal(r.complete, true);
      // pnpm's store is walked: a link inside .pnpm that leaves the tree is found; a nested node_modules that IS a link is classified.
      fs.mkdirSync(path.join(mods, '.pnpm', 'dep@1.0.0', 'node_modules'), { recursive: true });
      fs.symlinkSync(outside, path.join(mods, '.pnpm', 'dep@1.0.0', 'node_modules', 'ws-pkg'), 'junction');
      fs.mkdirSync(path.join(mods, 'linked-nm'));
      fs.symlinkSync(outside, path.join(mods, 'linked-nm', 'node_modules'), 'junction');
      fs.mkdirSync(path.join(mods, '.pnpm', 'node_modules'), { recursive: true });
      fs.symlinkSync(outside, path.join(mods, '.pnpm', 'node_modules', 'hoisted-ws'), 'junction');
      const r2 = findLocalLinks(mods);
      assert.ok(r2.links.includes('.pnpm/node_modules/hoisted-ws'), r2.links.join());
      assert.ok(r2.links.includes('.pnpm/dep@1.0.0/node_modules/ws-pkg'), r2.links.join());
      assert.ok(r2.links.includes('linked-nm/node_modules'), r2.links.join());
      assert.ok(!r2.links.includes('inside-link'), 'a pnpm link into .pnpm stays inside the tree');
      // A walk that hits its budget is never reported complete.
      assert.equal(findLocalLinks(mods, { maxEntries: 2 }).complete, false);
    } finally { rmrf(mods); rmrf(outside); }
  });

  it('detachNodeModulesLink removes only a LINK - a real node_modules directory is left alone - and names each outcome', () => {
    const d = tmpDir('unlink-');
    const target = tmpDir('unlink-target-');
    try {
      assert.equal(detachNodeModulesLink(d).state, 'absent');
      fs.mkdirSync(path.join(d, 'node_modules', 'x'), { recursive: true });
      assert.equal(detachNodeModulesLink(d).state, 'not-link');
      assert.ok(fs.existsSync(path.join(d, 'node_modules', 'x')));
      fs.rmSync(path.join(d, 'node_modules'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      fs.mkdirSync(path.join(target, 'kept'));
      fs.symlinkSync(target, path.join(d, 'node_modules'), 'junction');
      assert.equal(detachNodeModulesLink(d).state, 'unlinked');
      assert.equal(fs.existsSync(path.join(d, 'node_modules')), false);
      assert.ok(fs.existsSync(path.join(target, 'kept')), 'unlinking must not touch the target');
    } finally { rmrf(d); rmrf(target); }
  });
});
