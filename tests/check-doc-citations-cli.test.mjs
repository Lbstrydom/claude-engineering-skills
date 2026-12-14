/**
 * CLI exit contract of the reference-liveness modes. `--agent-context --gating` is the executable gate
 * `context-refs-rejects-a-dead-alias`, whose poison pill runs through the meta-gate.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const CLI = path.resolve('scripts/check-doc-citations.mjs');
let REPO;
let MEM;
const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' });
const run = (args, extraEnv = {}) => spawnSync(process.execPath, [CLI, ...args, '--repo-root', REPO], {
  cwd: REPO, encoding: 'utf8', env: { ...process.env, ...extraEnv },
});
const context = (text) => fs.writeFileSync(path.join(REPO, 'AGENTS.md'), text);

before(() => {
  REPO = fs.mkdtempSync(path.join(os.tmpdir(), 'cite-cli-'));
  MEM = fs.mkdtempSync(path.join(os.tmpdir(), 'cite-mem-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'F');
  git('config', 'user.email', 'f@example.invalid');
  fs.mkdirSync(path.join(REPO, 'src'));
  fs.writeFileSync(path.join(REPO, 'src', 'a.js'), 'a\n');
  fs.writeFileSync(path.join(REPO, 'package.json'), '{"scripts":{"ok":"x"}}');
  fs.writeFileSync(path.join(REPO, 'CLAUDE.md'), 'src/a.js\n');
  context('src/a.js npm run ok\n');
  git('add', '.');
  git('commit', '-q', '-m', 'A');
  fs.writeFileSync(path.join(MEM, 'MEMORY.md'), '[n](note.md)\n');
  fs.writeFileSync(path.join(MEM, 'note.md'), 'run npm run gone\n');
});
after(() => {
  fs.rmSync(REPO, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  fs.rmSync(MEM, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

describe('--agent-context --gating', () => {
  it('answers for --repo-root even with an inherited GIT_DIR', () => {
    context('src/a.js npm run ok\n');
    assert.equal(run(['--agent-context', '--gating'], { GIT_DIR: path.join(MEM, 'not-a-repo') }).status, 0);
  });
  it('passes on live references', () => {
    context('src/a.js npm run ok\n');
    assert.equal(run(['--agent-context', '--gating']).status, 0);
  });
  it('fails on one broken alias, and passes again once fixed', () => {
    context('src/a.js npm run nope\n');
    const bad = run(['--agent-context', '--gating']);
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /nope/);
    context('src/a.js npm run ok\n');
    assert.equal(run(['--agent-context', '--gating']).status, 0);
  });
  it('a corpus with no references is unmeasured, not green', () => {
    context('nothing here\n');
    fs.writeFileSync(path.join(REPO, 'CLAUDE.md'), 'nothing\n');
    const r = run(['--agent-context', '--gating']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unmeasured/);
  });
});

describe('--memory', () => {
  it('an absent memory dir exits 1 as unmeasured, without printing the path', () => {
    const missing = path.join(MEM, 'nope');
    const r = run(['--memory'], { FRICTION_MEMORY_DIR: missing });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unmeasured/);
    assert.ok(!r.stderr.includes(missing));
  });
  it('is report-only on a stale note and names it by basename', () => {
    const r = run(['--memory'], { FRICTION_MEMORY_DIR: MEM });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /note\.md/);
    assert.ok(!r.stdout.includes(MEM));
  });
});

describe('option combinations', () => {
  it('--gating gates paths and aliases without --kinds', () => {
    context('npm run nope\n');
    assert.equal(run(['AGENTS.md', '--gating']).status, 1);
    context('src/a.js npm run ok\n');
    assert.equal(run(['AGENTS.md', '--gating']).status, 0);
  });
  it('rejects pin-only gating and index-link outside --memory', () => {
    assert.equal(run(['AGENTS.md', '--gating', '--kinds', 'pin']).status, 2);
    assert.equal(run(['AGENTS.md', '--kinds', 'index-link']).status, 2);
  });
  it('an incomplete report-only scan exits 1', () => {
    const big = path.join(MEM, 'big.md');
    fs.writeFileSync(big, 'x'.repeat(2 * 1024 * 1024 + 1));
    try { assert.equal(run(['--memory'], { FRICTION_MEMORY_DIR: MEM }).status, 1); } finally { fs.unlinkSync(big); }
  });
  it('--require-citations still applies to a liveness scan', () => {
    assert.equal(run(['--agent-context', '--require-citations']).status, 1);
  });
});

describe('default invocation', () => {
  it('still scans pins only and exits 0', () => {
    const r = run(['AGENTS.md']);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /pinned/);
  });
  it('rejects an unknown --kinds value with exit 2', () => {
    assert.equal(run(['AGENTS.md', '--kinds', 'bogus']).status, 2);
  });
});
