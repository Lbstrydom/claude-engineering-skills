import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  LIVING_SECTIONS, findLivingSections, scaffoldLivingSections, summariseProgress, parseStoppingPoint,
} from '../scripts/lib/plan-living-sections.mjs';

const CLI = fileURLToPath(new URL('../scripts/plan-record.mjs', import.meta.url));
const cleanup = [];
after(() => { for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

const PLAIN = '# Plan: X\n- **Date**: 2026-12-13\n\n## 1. Context\ntext\n';

describe('plan living sections', () => {
  it('reports every section missing from a plain plan and none after scaffold', () => {
    assert.deepEqual(findLivingSections(PLAIN).missing, [...LIVING_SECTIONS]);
    const out = scaffoldLivingSections(PLAIN);
    assert.deepEqual(findLivingSections(out).missing, []);
    assert.ok(out.indexOf('## Progress') < out.indexOf('## 1. Context'));
    assert.ok(out.indexOf('## Progress') < out.indexOf('## Idempotence and Recovery'));
  });

  it('is idempotent: a second scaffold is byte-identical', () => {
    const once = scaffoldLivingSections(PLAIN);
    assert.equal(scaffoldLivingSections(once), once);
  });

  it('inserts only the missing ones and leaves existing text alone', () => {
    const partial = '# P\n\n## Progress\n\n- [x] done thing\n\n## 1. Context\n';
    const out = scaffoldLivingSections(partial);
    assert.equal(out.match(/## Progress/g).length, 1);
    assert.ok(out.includes('- [x] done thing'));
    assert.ok(out.indexOf('## Progress') < out.indexOf('## Surprises & Discoveries'));
    assert.ok(out.indexOf('## Idempotence and Recovery') < out.indexOf('## 1. Context'));
  });

  it('ignores headings inside fenced code', () => {
    const fenced = '# P\n\n```\n## Progress\n```\n';
    assert.ok(findLivingSections(fenced).missing.includes('Progress'));
  });

  it('ignores checkboxes and stopping points inside fenced code', () => {
    const md = '## Progress\n\n- [ ] real\n\n**Stopping point**: real one\n\n```\n- [x] example\n**Stopping point**: Cluster Z gate-clear at 1234567\n```\n';
    const s = summariseProgress(md);
    assert.deepEqual(s.done, []);
    assert.deepEqual(s.open, ['real']);
    assert.equal(s.stoppingPoint, 'real one');
  });

  it('refuses to scaffold a plan that ends inside an unterminated fence', () => {
    assert.throws(() => scaffoldLivingSections('# P\n\n```\nno close\n'), /unterminated code fence/);
  });

  it('summarises checkboxes and the last stopping point, including a wrapped line', () => {
    const md = '## Progress\n\n- [x] a\n- [ ] b\n\n**Stopping point**: old\n\n**Stopping point**: Cluster A gate-clear at abcdef1234;\nnext: Cluster B\n\n## Next\n- [ ] not progress\n';
    const s = summariseProgress(md);
    assert.deepEqual(s.done, ['a']);
    assert.deepEqual(s.open, ['b']);
    assert.deepEqual(parseStoppingPoint(s.stoppingPoint), { clusterId: 'A', clusterSha: 'abcdef1234', nextCluster: 'B' });
  });
});

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-record-'));
  cleanup.push(dir);
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf-8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.hooksPath', '.nohooks');
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const commit = (subject, ...files) => { git('--literal-pathspecs', 'add', ...files); git('commit', '-q', '-m', subject); return git('rev-parse', 'HEAD'); };
  const run = (verb) => {
    const r = spawnSync(process.execPath, [CLI, verb, '--plan', 'plan.md'], { cwd: dir, encoding: 'utf-8' });
    return { status: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : null };
  };
  return { dir, git, write, commit, run };
}

const withStop = (stop) => scaffoldLivingSections(PLAIN).replace('**Stopping point**: not started.', `**Stopping point**: ${stop}`);

describe('plan-record CLI', () => {
  it('check exits 1 on missing sections, scaffold adds them, check then passes', () => {
    const r = repo();
    r.write('plan.md', PLAIN);
    assert.equal(r.run('check').status, 1);
    assert.equal(r.run('scaffold').status, 0);
    assert.equal(r.run('check').status, 0);
  });

  it('resume: scaffold-only returns the scaffold commit, even with later work commits', () => {
    const r = repo();
    r.write('plan.md', withStop('started; next: Cluster A'));
    const scaffold = r.commit('plan: scaffold living record', 'plan.md');
    r.write('a.txt', 'work');
    r.commit('cluster A work', 'a.txt');
    const res = r.run('resume');
    assert.equal(res.status, 0);
    assert.equal(res.out.nextBaselineRef, scaffold);
    assert.equal(res.out.resumeCluster, 'A');
  });

  it('resume: the newest verified checkpoint wins, and its baseline covers later commits only', () => {
    const r = repo();
    r.write('plan.md', withStop('started; next: Cluster A'));
    r.commit('plan: scaffold living record', 'plan.md');
    r.write('a.txt', 'work');
    const work = r.commit('cluster A work', 'a.txt');
    r.write('plan.md', withStop(`Cluster A gate-clear at ${work.slice(0, 12)}; next: Cluster B`));
    const checkpoint = r.commit('plan: checkpoint cluster A', 'plan.md');
    const res = r.run('resume');
    assert.equal(res.out.nextBaselineRef, checkpoint);
    assert.equal(res.out.scaffoldRef, r.git('rev-parse', 'HEAD~2'));
    assert.equal(res.out.resumeCluster, 'B');
  });

  it('resume takes the cluster from the boundary, not from a later uncommitted plan edit', () => {
    const r = repo();
    r.write('plan.md', withStop('started; next: Cluster A'));
    const scaffold = r.commit('plan: scaffold living record', 'plan.md');
    r.write('plan.md', withStop('Cluster B gate-clear at abcdef1234; next: Cluster C'));
    const res = r.run('resume');
    assert.equal(res.out.nextBaselineRef, scaffold);
    assert.equal(res.out.resumeCluster, 'A');
    assert.match(res.out.unverified, /Cluster C/);
  });

  it('halts on a scaffold that names no first cluster', () => {
    const r = repo();
    r.write('plan.md', withStop('not started.'));
    r.commit('plan: scaffold living record', 'plan.md');
    const res = r.run('resume');
    assert.equal(res.status, 1);
    assert.match(res.out.boundary.reason, /next: Cluster/);
  });

  it('ends the stopping point at the next block and reads "next: close-out"', () => {
    const s = summariseProgress('## Progress\n\n**Stopping point**: paused\n### Notes\nnext: Cluster B\n');
    assert.equal(s.stoppingPoint, 'paused');
    assert.equal(parseStoppingPoint('Cluster C gate-clear at 1234567; next: close-out').nextCluster, 'close-out');
  });

  it('rejects a sha token that runs on', () => {
    assert.equal(parseStoppingPoint(`Cluster A gate-clear at ${'a'.repeat(41)}`).clusterSha, null);
  });

  it('halts on a checkpoint with no scaffold before it', () => {
    const r = repo();
    r.write('a.txt', 'work');
    const work = r.commit('cluster A work', 'a.txt');
    r.write('plan.md', withStop(`Cluster A gate-clear at ${work.slice(0, 12)}; next: Cluster B`));
    r.commit('plan: checkpoint cluster A', 'plan.md');
    const res = r.run('resume');
    assert.equal(res.status, 1);
    assert.match(res.out.boundary.reason, /no plan-only scaffold/);
  });

  it('finds the boundary of a plan whose name has glob characters', () => {
    const r = repo();
    r.write('[draft].md', withStop('started; next: Cluster A'));
    const sha = r.commit('plan: scaffold living record', '[draft].md');
    const res = spawnSync(process.execPath, [CLI, 'resume', '--plan', '[draft].md'], { cwd: r.dir, encoding: 'utf-8' });
    assert.equal(JSON.parse(res.stdout).nextBaselineRef, sha, res.stdout);
  });

  it('accepts a checkpoint for a non-ASCII plan path', () => {
    const r = repo();
    r.write('café.md', withStop('started; next: Cluster A'));
    const sha = r.commit('plan: scaffold living record', 'café.md');
    const res = spawnSync(process.execPath, [CLI, 'resume', '--plan', 'café.md'], { cwd: r.dir, encoding: 'utf-8' });
    assert.equal(res.status, 0, res.stdout);
    assert.equal(JSON.parse(res.stdout).nextBaselineRef, sha);
  });

  it('resume halts when the checkpoint parent is not the recorded cluster sha', () => {
    const r = repo();
    r.write('plan.md', withStop('started; next: Cluster A'));
    r.commit('plan: scaffold living record', 'plan.md');
    r.write('plan.md', withStop('Cluster A gate-clear at deadbeefdead; next: Cluster B'));
    r.commit('plan: checkpoint cluster A', 'plan.md');
    const res = r.run('resume');
    assert.equal(res.status, 1);
    assert.equal(res.out.nextBaselineRef, null);
    assert.match(res.out.boundary.reason, /first parent/);
  });

  it('resume halts when a boundary commit touches another file', () => {
    const r = repo();
    r.write('plan.md', withStop('started; next: Cluster A'));
    r.write('a.txt', 'a');
    r.commit('plan: scaffold living record', 'plan.md', 'a.txt');
    const res = r.run('resume');
    assert.equal(res.status, 1);
    assert.match(res.out.boundary.reason, /more than the plan/);
  });

  it('rejects an unknown flag and a missing --plan with exit 2', () => {
    const r = repo();
    assert.equal(spawnSync(process.execPath, [CLI, 'check', '--nope'], { cwd: r.dir }).status, 2);
    assert.equal(spawnSync(process.execPath, [CLI, 'check'], { cwd: r.dir }).status, 2);
  });
});
