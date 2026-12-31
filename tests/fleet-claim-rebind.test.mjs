/**
 * @fileoverview A claim made from the main folder must not stay bound to the base branch (seen live 2026-12-31): the
 * worker claimed in the main checkout, moved to its own worktree, claimed again, and `ready` recorded main's commit.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './helpers/git.mjs';
import { cleanupFleetRoots, commitFile, makeFleetRepo, runFleet, scrubbedEnv } from './helpers/fleet-repo.mjs';
import { deriveObligations } from '../scripts/lib/fleet/obligations.mjs';
import { aheadOfBase, claimElsewhere, uncommittedFiles } from '../scripts/lib/fleet/claim-binding.mjs';

after(cleanupFleetRoots);

const ID = 'live/docs';
const setup = () => {
  const fx = makeFleetRepo();
  const env = scrubbedEnv({ FLEET_WORKTREE_ROOT: fx.wtRoot });
  const f = (args, cwd = fx.repo) => runFleet([...args, '--json'], { cwd, env });
  const tree = (branch, dir = 'wt-own') => {
    const wt = path.join(fx.root, dir);
    git(['worktree', 'add', '-q', '-b', branch, wt, 'main'], fx.repo);
    return wt;
  };
  const claim = (cwd, id = ID) => f(['claim', '--id', id, '--intent', 'docs', '--paths', 'a.txt'], cwd);
  return { fx, f, tree, claim };
};
const same = (a, b) => assert.equal(fs.realpathSync.native(a).toLowerCase(), fs.realpathSync.native(b).toLowerCase());

describe('claim made in the main folder, then from the worker worktree', () => {
  it('rebinds to the worktree branch, and ready records its head', () => {
    const s = setup();
    const first = s.claim(s.fx.repo);
    assert.equal(first.json.record.source.branch, 'main', first.stdout);
    const wt = s.tree(ID);
    const again = s.claim(wt);
    assert.equal(again.json.record.source.branch, ID, again.stdout);
    same(again.json.record.worktree, wt);
    assert.doesNotMatch(again.json.text, /is not its bound branch/);
    const head = commitFile(wt, 'a.txt', 'changed\n', 'work');
    const ready = s.f(['ready', '--id', ID], wt);
    assert.equal(ready.json.record.ready.oid, head, ready.stdout);
  });
  it('rebinds a base-branch record when the worktree branch has another name', () => {
    const s = setup();
    s.claim(s.fx.repo, 'job-1');
    const wt = s.tree('fleet/job-branch');
    assert.equal(s.claim(wt, 'job-1').json.record.source.branch, 'fleet/job-branch');
  });
  it('never takes a record from a worktree that has its branch checked out', () => {
    const s = setup();
    const owner = s.tree('owner-branch', 'wt-owner');
    assert.equal(s.claim(owner).status, 0);
    const other = s.tree(ID);
    const r = s.claim(other);
    assert.equal(r.json.record.source.branch, 'owner-branch', r.stdout);
    same(r.json.record.worktree, owner);
  });
});

describe('a new claim on the base branch for a branch checked out elsewhere', () => {
  it('is refused, naming the folder, and writes nothing', () => {
    const s = setup();
    const wt = s.tree(ID);
    const r = s.claim(s.fx.repo);
    assert.equal(r.status, 3, r.stdout);
    assert.ok(r.json.reason.replaceAll('\\', '/').includes(path.basename(wt)), r.json.reason);
    assert.match(r.json.reason, /--worktree/);
    assert.equal(s.f(['status']).json.status.items.filter((i) => i.id === ID && i.state === 'working').length, 0);
    assert.equal(s.claim(wt).status, 0);
  });
});

describe('ready from a folder whose head is another commit', () => {
  it('is refused with the fix, and the record is not marked ready', () => {
    const s = setup();
    const wt = s.tree(ID);
    s.claim(wt);
    commitFile(wt, 'a.txt', 'changed\n', 'work');
    const r = s.f(['ready', '--id', ID], s.fx.repo);
    assert.equal(r.status, 3, r.stdout);
    assert.match(r.json.reason, /this folder[\s\S]*ready --id/);
    assert.equal(s.f(['ready'], wt).status, 0);
  });
});

describe('ready with work not committed', () => {
  const claimed = () => { const s = setup(); const wt = s.tree(ID); s.claim(wt); return { s, wt }; };
  it('nothing ahead of base is refused, naming the modified files', () => {
    const { s, wt } = claimed();
    fs.writeFileSync(path.join(wt, 'a.txt'), 'edited\n');
    const r = s.f(['ready'], wt);
    assert.equal(r.status, 3, r.stdout);
    assert.match(r.json.reason, /no commit[\s\S]*a\.txt[\s\S]*commit/);
  });
  it('nothing ahead and clean (a branch already merged) says release', () => {
    const { s, wt } = claimed();
    commitFile(wt, 'a.txt', 'done\n', 'work');
    git(['merge', '-q', '--no-ff', '-m', 'land', ID], s.fx.repo);
    const r = s.f(['ready'], wt);
    assert.equal(r.status, 3, r.stdout);
    assert.match(r.json.reason, /no commit[\s\S]*release/);
  });
  it('commits ahead with a dirty tree warns that the files are not in the mark', () => {
    const { s, wt } = claimed();
    commitFile(wt, 'a.txt', 'one\n', 'work');
    fs.writeFileSync(path.join(wt, 'b.txt'), 'two\n');
    const r = s.f(['ready'], wt);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.json.text, /warning: [\s\S]*not in this mark[\s\S]*b\.txt/);
  });
  it('the next: line gives the real stale reason', () => {
    const moved = deriveObligations({ item: { readyStale: true, readyAheadZero: false }, now: new Date() });
    const zero = deriveObligations({ item: { readyStale: true, readyAheadZero: true }, now: new Date() });
    assert.match(moved.obligations.find((o) => o.kind === 'ready-stale').text, /head moved/);
    assert.match(zero.obligations.find((o) => o.kind === 'ready-stale').text, /no commit ahead of the base/);
    assert.doesNotMatch(zero.obligations.find((o) => o.kind === 'ready-stale').text, /head moved/);
  });
});

describe('a git question that could not be answered is not "clean" or "nobody"', () => {
  it('uncommitted files and the ahead count read as unknown', () => {
    const fail = () => ({ ok: false, reason: 'boom', stdout: '' });
    assert.equal(uncommittedFiles('.', { git: fail }), null);
    assert.equal(aheadOfBase('.', 'base', 'head', { git: fail }), null);
    assert.equal(aheadOfBase('.', 'base', 'head', { git: () => ({ ok: true, stdout: 'x\n' }) }), null);
    assert.equal(aheadOfBase('.', 'base', 'head', { git: () => ({ ok: true, stdout: '0\n' }) }), 0);
  });
  it('an unread worktree list is unknown for a base-branch claim of another branch', () => {
    const bind = { explicit: false, branch: 'main', worktree: '.' };
    assert.equal(claimElsewhere('live/docs', bind, { queried: false }, 'main', { branchExists: true }).unknown, true);
    assert.equal(claimElsewhere('job-1', bind, { queried: false }, 'main', { branchExists: false }), null);
  });
  it('--worktree naming the main folder is refused like a claim made there', () => {
    const s = setup();
    s.tree(ID);
    const r = s.f(['claim', '--id', ID, '--worktree', s.fx.repo, '--intent', 'docs', '--paths', 'a.txt']);
    assert.equal(r.status, 3, r.stdout);
  });
});
