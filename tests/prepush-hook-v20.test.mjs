/**
 * @fileoverview Hook v20 (Tier 3: the consumer sync / hook contract; upstream report 26d0993a, consumer half). The managed hook refuses a push
 * from an unhydrated worktree BEFORE the audit and `.githooks/pre-push.local`, judged on the worktree being pushed from.
 *
 * Runs the REAL hook body under bash against a fixture consumer. The probe is the REAL `worktree-hydration-check.mjs` (via a stub that
 * delegates to it, as the step-runner stub does), placed where the hook looks: the synced tree, the main checkout's, or the source checkout.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { _internals } from '../scripts/install-prepush-hook.mjs';
import { PREPUSH_HOOK_VERSION } from '../scripts/lib/prepush-hook-version.mjs';
import { HYDRATION_CHECK_CLI, HYDRATION_NOT_HYDRATED_EXIT } from '../scripts/lib/prepush-hydration-block.mjs';
import { LAYOUT_CONSTANTS } from '../scripts/lib/sync-path-map.mjs';
import { REQUIRED_INPUTS_FILE } from '../scripts/lib/worktree-hydration.mjs';
import { hasBash, git } from './lib/hook-test-helpers.mjs';
import { writeStepRunnerStub } from './lib/prepush-step-stub.mjs';

const { HOOK_BODY } = _internals;
const HAS_BASH = hasBash();
const LOCAL_RAN = 'local-hook-ran.txt';
const TOOLING = LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR;
const REAL_CLI = new URL(`../scripts/${HYDRATION_CHECK_CLI}`, import.meta.url).href;

/** A probe that delegates to the real CLI (which imports ./lib/**, so it cannot be copied alone). */
function writeProbe(dir, body) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, HYDRATION_CHECK_CLI), body ?? [
    "import { spawnSync } from 'node:child_process';",
    "import { fileURLToPath } from 'node:url';",
    `const r = spawnSync(process.execPath, [fileURLToPath(${JSON.stringify(REAL_CLI)}), ...process.argv.slice(2)], { stdio: 'inherit' });`,
    'process.exit(r.status ?? 1);', '',
  ].join('\n'));
}

function hydrate(root, { inputs } = {}) {
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'c', devDependencies: { zod: '1.0.0' } }));
  fs.mkdirSync(path.join(root, 'node_modules', 'zod'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'zod', 'package.json'), '{}');
  fs.mkdirSync(path.join(root, TOOLING), { recursive: true });
  fs.writeFileSync(path.join(root, TOOLING, 'a.mjs'), '1');
  if (inputs !== undefined) fs.writeFileSync(path.join(root, REQUIRED_INPUTS_FILE), typeof inputs === 'string' ? inputs : JSON.stringify({ inputs }));
}

/** consumer (hydrated by default, probe in its synced tree) + a source stub with NO probe, so each case chooses where the probe lives. */
function makeFixture({ probeIn = 'synced', declared, separateGitDir = false } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-v20-'));
  const consumer = path.join(base, 'consumer');
  const source = path.join(base, 'source-repo');
  fs.mkdirSync(path.join(source, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(source, 'scripts', 'sync-to-repos.mjs'), '// discovery sentinel\n');
  writeStepRunnerStub(path.join(source, 'scripts'));
  fs.writeFileSync(path.join(source, 'scripts', 'openai-audit.mjs'), 'process.exit(0);\n');
  fs.writeFileSync(path.join(source, 'scripts', 'check-plan-status.mjs'), "if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); }\nprocess.exit(0);\n");
  fs.mkdirSync(path.join(consumer, '.githooks'), { recursive: true });
  fs.mkdirSync(path.join(consumer, '.audit-loop'), { recursive: true });
  fs.writeFileSync(path.join(consumer, '.audit-loop', 'hydrate-bootstrap.mjs'), '// consumer signal');
  git(['init', '-q', '-b', 'main', ...(separateGitDir ? ['--separate-git-dir', path.join(base, 'gitdir')] : []), consumer]);
  git(['config', 'user.email', 'fixture@example.invalid'], consumer);
  git(['config', 'user.name', 'Fixture'], consumer);
  fs.writeFileSync(path.join(consumer, 'README.md'), 'seed\n');
  fs.writeFileSync(path.join(consumer, '.gitignore'), `node_modules/\n${TOOLING}/\n`);
  fs.writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'c', devDependencies: { zod: '1.0.0' } }));
  fs.writeFileSync(path.join(consumer, '.audit-loop', 'x'), '');
  fs.writeFileSync(path.join(consumer, '.githooks', 'pre-push.local'), `#!/bin/sh\necho ran > ${LOCAL_RAN}\nexit 0\n`);
  git(['add', 'README.md', '.gitignore', 'package.json', '.audit-loop', '.githooks'], consumer);
  git(['commit', '-q', '-m', 'seed'], consumer);
  fs.writeFileSync(path.join(consumer, 'NOTES.md'), 'change\n');
  git(['add', 'NOTES.md'], consumer);
  git(['commit', '-q', '-m', 'change'], consumer);
  git(['update-ref', 'refs/remotes/origin/main', git(['rev-parse', 'HEAD~1'], consumer)], consumer);
  hydrate(consumer, { inputs: declared });
  if (probeIn === 'synced') writeProbe(path.join(consumer, TOOLING));
  if (probeIn === 'source') writeProbe(path.join(source, 'scripts'));
  const dispose = () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  return { base, consumer, source, dispose };
}

function runHook(cwd, source, env = {}) {
  const script = path.join(cwd, '.hook.sh');
  fs.writeFileSync(script, HOOK_BODY);
  const head = git(['rev-parse', 'HEAD'], cwd);
  const r = spawnSync('bash', [script, 'origin', 'https://example.invalid'], {
    cwd, encoding: 'utf-8', input: `refs/heads/feat ${head} refs/heads/feat ${'0'.repeat(40)}\n`,
    env: { ...process.env, CLAUDE_AUDIT_LOOP_DIR: source, PREPUSH_LOCAL_DISABLE: '', PLAN_STATUS_DISABLE: '', AUDIT_PREPUSH_DISABLE: '', AUDIT_PREPUSH_ALLOW_UNMEASURED: '', ...env },
  });
  return { ...r, localRan: fs.existsSync(path.join(cwd, LOCAL_RAN)) };
}

describe('hook v20 - version and wiring', () => {
  it('is at least 20 and the body carries the hydration block before plan selection', () => {
    assert.ok(PREPUSH_HOOK_VERSION >= 20);
    const at = HOOK_BODY.indexOf('Hydration (v20');
    assert.ok(at > 0, 'the hydration block is in the body');
    assert.ok(at < HOOK_BODY.indexOf('PLANS_DIR="docs/plans"'), 'it runs before plan selection and the audit');
    assert.ok(at > HOOK_BODY.indexOf('delete-only push'), 'a branch deletion is not refused for an unhydrated tree');
    assert.ok(at > HOOK_BODY.indexOf('# <<< fail-closed-on-signal <<<'));
  });
});

describe('hook v20 - a consumer worktree is judged before the audit and the local hook', () => {
  it('REFUSES a worktree missing a declared input: NOT RUN, the remedy once, the local hook never ran', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ declared: [{ path: 'public/index.html', remedy: 'npm run prebuild' }] });
    try {
      const got = runHook(fx.consumer, fx.source);
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /pre-push NOT RUN/);
      assert.match(got.stderr, /public\/index\.html/);
      assert.equal(got.stderr.split('npm run prebuild').length - 1, 1, 'the remedy is printed once');
      assert.equal(got.localRan, false, 'nothing after the hydration check ran');
      assert.doesNotMatch(got.stderr, /auditing|plan selection/);
    } finally { fx.dispose(); }
  });

  it('PASSES a hydrated worktree whose declared input exists, and the local hook runs', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ declared: [{ path: 'public/index.html', remedy: 'npm run prebuild' }] });
    try {
      fs.mkdirSync(path.join(fx.consumer, 'public'));
      fs.writeFileSync(path.join(fx.consumer, 'public', 'index.html'), '<html/>');
      const got = runHook(fx.consumer, fx.source);
      assert.equal(got.status, 0, got.stderr);
      assert.doesNotMatch(got.stderr, /NOT RUN/);
      assert.equal(got.localRan, true);
    } finally { fx.dispose(); }
  });

  it('REFUSES a malformed declaration (a checker that cannot read its contract has checked nothing)', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ declared: '{ not json' });
    try {
      const got = runHook(fx.consumer, fx.source);
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /pre-push NOT RUN/);
      assert.match(got.stderr, new RegExp(`${REQUIRED_INPUTS_FILE} unreadable`));
      assert.equal(got.localRan, false);
    } finally { fx.dispose(); }
  });

  it('judges the WORKTREE being pushed from, not the main checkout that holds the probe: a hydrated main + a bare linked worktree is refused', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture();
    try {
      const wt = path.join(fx.base, 'wt');
      git(['worktree', 'add', '-q', '-b', 'feat', wt], fx.consumer);   // tracked files only: no node_modules, no synced tree
      const got = runHook(wt, fx.source);
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /pre-push NOT RUN/);
      assert.match(got.stderr, /npm ci/);
      assert.match(got.stderr, /npm run skills:hydrate/);
      assert.equal(fs.existsSync(path.join(wt, LOCAL_RAN)), false);
      // the same hook from the hydrated main checkout is not refused, so the refusal above is the WORKTREE's state
      const main = runHook(fx.consumer, fx.source);
      assert.equal(main.status, 0, main.stderr);
    } finally { fx.dispose(); }
  });

  it('negative control: the same missing input is NOT refused when no probe is reachable (the refusal comes from the check), and says so', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ probeIn: 'none', declared: [{ path: 'public/index.html', remedy: 'npm run prebuild' }] });
    try {
      const got = runHook(fx.consumer, fx.source);
      assert.equal(got.status, 0, got.stderr);
      assert.match(got.stderr, /hydration check skipped: no worktree-hydration-check\.mjs found/);
      assert.equal(got.localRan, true);
    } finally { fx.dispose(); }
  });

  it('falls back to the source checkout\'s probe when no synced tree has one', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ probeIn: 'source', declared: [{ path: 'public/index.html', remedy: 'npm run prebuild' }] });
    try {
      const got = runHook(fx.consumer, fx.source);
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /pre-push NOT RUN/);
    } finally { fx.dispose(); }
  });

  it('a probe that crashes (neither 0 nor the not-hydrated code) REFUSES: a probe that did not answer is not a pass', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ probeIn: 'none' });
    try {
      writeProbe(path.join(fx.consumer, TOOLING), "process.stderr.write('boom\\n'); process.exit(3);\n");
      const got = runHook(fx.consumer, fx.source);
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /the hydration probe could not run \(exit 3\)/);
      assert.equal(got.localRan, false);
    } finally { fx.dispose(); }
  });

  it('a probe that dies with the runtime own exit 1 (an uncaught exception) is a probe failure, never a diagnosed refusal', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ probeIn: 'none' });
    try {
      writeProbe(path.join(fx.consumer, TOOLING), "throw new Error('module load failed');\n");
      const got = runHook(fx.consumer, fx.source);
      assert.equal(got.status, 1, got.stderr);
      assert.ok(got.stderr.includes('pre-push NOT RUN - the hydration probe could not run (exit 1)'), got.stderr);
      assert.equal(got.localRan, false);
    } finally { fx.dispose(); }
  });

  it('a repo created with --separate-git-dir still reaches the source checkout probe (nothing skipped)', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ separateGitDir: true, probeIn: 'source' });
    try {
      const wt = path.join(fx.base, 'wt');
      git(['worktree', 'add', '-q', '-b', 'feat', wt], fx.consumer);
      const got = runHook(wt, fx.source);
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /pre-push NOT RUN/);
      assert.doesNotMatch(got.stderr, /hydration check skipped/);
    } finally { fx.dispose(); }
  });

  it('a bare linked worktree finds a probe in ANOTHER listed worktree when the main checkout has none', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ probeIn: 'none' });
    try {
      const a = path.join(fx.base, 'a');
      const b = path.join(fx.base, 'b');
      git(['worktree', 'add', '-q', '-b', 'fa', a], fx.consumer);
      git(['worktree', 'add', '-q', '-b', 'fb', b], fx.consumer);
      writeProbe(path.join(a, TOOLING));
      const got = runHook(b, fx.source);
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /pre-push NOT RUN/);
    } finally { fx.dispose(); }
  });

  it('no probe reachable AND the worktree own synced tree is empty: refused on that evidence (a discovery gap never reads as a pass)', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ probeIn: 'none' });
    try {
      const wt = path.join(fx.base, 'wt');
      git(['worktree', 'add', '-q', '-b', 'feat', wt], fx.consumer);   // main has no probe either, and the source has none
      const got = runHook(wt, fx.source);
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /pre-push NOT RUN/);
      assert.match(got.stderr, /npm run skills:hydrate/);
      assert.doesNotMatch(got.stderr, /hydration check skipped/);
      assert.equal(fs.existsSync(path.join(wt, LOCAL_RAN)), false);
    } finally { fx.dispose(); }
  });

  it('a non-JS consumer (NO package.json) is not refused for a missing package.json; its declared input still is', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture();
    try {
      fs.rmSync(path.join(fx.consumer, 'package.json'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      const ok = runHook(fx.consumer, fx.source);
      assert.equal(ok.status, 0, ok.stderr);
      assert.doesNotMatch(ok.stderr, /NOT RUN|package.json unreadable/);
      fs.writeFileSync(path.join(fx.consumer, REQUIRED_INPUTS_FILE), JSON.stringify({ inputs: [{ path: 'gen/out.txt', remedy: 'make gen' }] }));
      const bad = runHook(fx.consumer, fx.source);
      assert.equal(bad.status, 1, bad.stderr);
      assert.ok(bad.stderr.includes('gen/out.txt'), bad.stderr);
    } finally { fx.dispose(); }
  });

  it('STALE hydration: a hydrated worktree whose bundle stamp differs from the main checkout is refused; an equal stamp passes', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture();
    try {
      const stamp = (dir, sha) => fs.writeFileSync(path.join(dir, 'scripts', '.sync-manifest.json'), JSON.stringify({ commitSha: sha }));
      fs.mkdirSync(path.join(fx.consumer, 'scripts'), { recursive: true });
      stamp(fx.consumer, 'b'.repeat(40));
      const wt = path.join(fx.base, 'wt');
      git(['worktree', 'add', '-q', '-b', 'feat', wt], fx.consumer);
      hydrate(wt);
      fs.mkdirSync(path.join(wt, 'scripts'), { recursive: true });
      stamp(wt, 'a'.repeat(40));
      writeProbe(path.join(fx.consumer, TOOLING));   // the trusted copy: the main checkout's
      writeProbe(path.join(wt, TOOLING), 'process.exit(0);\n');   // an OLD probe in the stale tree, which knows nothing of staleness and says hydrated
      const stale = runHook(wt, fx.source);
      assert.equal(stale.status, 1, stale.stderr);
      assert.match(stale.stderr, /pre-push NOT RUN/);
      assert.match(stale.stderr, /STALE.*aaaaaaaa.*bbbbbbbb/);
      assert.match(stale.stderr, /npm run skills:hydrate/);
      assert.equal(fs.existsSync(path.join(wt, LOCAL_RAN)), false);
      stamp(wt, 'b'.repeat(40));   // re-hydrated: the same hook now lets it through
      const fresh = runHook(wt, fx.source);
      assert.equal(fresh.status, 0, fresh.stderr);
    } finally { fx.dispose(); }
  });

  it('the worktree being judged is NOT searched among the listed worktrees: its old probe loses to the source checkout probe even when main has none', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ probeIn: 'source' });
    try {
      const stamp = (dir, sha) => { fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true }); fs.writeFileSync(path.join(dir, 'scripts', '.sync-manifest.json'), JSON.stringify({ commitSha: sha })); };
      stamp(fx.consumer, 'b'.repeat(40));
      const wt = path.join(fx.base, 'wt');
      git(['worktree', 'add', '-q', '-b', 'feat', wt], fx.consumer);
      hydrate(wt);
      stamp(wt, 'a'.repeat(40));
      writeProbe(path.join(wt, TOOLING), 'process.exit(0);\n');   // an old probe in the stale tree, which says hydrated
      const got = runHook(wt, fx.source);   // main has no probe; the SOURCE has the real one
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /STALE/);
    } finally { fx.dispose(); }
  });

  it('a delete-only push is not refused for an unhydrated tree (nothing is published)', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ declared: [{ path: 'public/index.html', remedy: 'npm run prebuild' }] });
    try {
      const script = path.join(fx.consumer, '.hook.sh');
      fs.writeFileSync(script, HOOK_BODY);
      const sha = git(['rev-parse', 'HEAD'], fx.consumer);
      const r = spawnSync('bash', [script, 'origin', 'https://example.invalid'], {
        cwd: fx.consumer, encoding: 'utf-8', input: `(delete) ${'0'.repeat(40)} refs/heads/feat ${sha}\n`,
        env: { ...process.env, CLAUDE_AUDIT_LOOP_DIR: fx.source, PREPUSH_LOCAL_DISABLE: '' },
      });
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stderr, /NOT RUN/);
    } finally { fx.dispose(); }
  });
});

describe('hook v20 - the probe CLI and discovery edge cases', () => {
  const CLI = fileURLToPath(REAL_CLI);
  const probe = (cwd, ...a) => spawnSync(process.execPath, [CLI, ...a], { cwd, encoding: 'utf-8' });

  it('--root and --root= judge the TARGET directory, not the cwd (hydrated cwd, bare target)', () => {
    const good = fs.mkdtempSync(path.join(os.tmpdir(), 'v20-good-'));
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'v20-bare-'));
    try {
      hydrate(good);
      fs.writeFileSync(path.join(bare, 'package.json'), JSON.stringify({ name: 'b', devDependencies: { zod: '1.0.0' } }));
      assert.equal(probe(good).status, 0, 'positive control: the hydrated cwd passes');
      for (const form of [['--root', bare], [`--root=${bare}`]]) {
        const r = probe(good, ...form);
        assert.equal(r.status, HYDRATION_NOT_HYDRATED_EXIT, `${form[0]}: ${r.stderr}`);
        assert.match(r.stderr, /pre-push NOT RUN/);
      }
    } finally { fs.rmSync(good, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); fs.rmSync(bare, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });

  it('a missing, flag-like or repeated --root is a usage error (2), never a silent cwd check', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'v20-usage-'));
    try {
      for (const a of [['--root'], ['--root='], ['--root', '--selfcheck-relocation'], ['--root', '-h'], ['--root', d, '--root', d]]) assert.equal(probe(d, ...a).status, 2, a.join(' '));
    } finally { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });

  it('a probe in a worktree whose path holds a space and a non-ASCII character is found (git would C-quote it without -z)', (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture({ probeIn: 'none' });
    try {
      const odd = path.join(fx.base, 'wt é one');
      const b = path.join(fx.base, 'b');
      git(['worktree', 'add', '-q', '-b', 'fa', odd], fx.consumer);
      git(['worktree', 'add', '-q', '-b', 'fb', b], fx.consumer);
      writeProbe(path.join(odd, TOOLING));
      const got = runHook(b, fx.source);
      assert.equal(got.status, 1, got.stderr);
      assert.match(got.stderr, /pre-push NOT RUN/);
      assert.doesNotMatch(got.stderr, /hydration check skipped/);
    } finally { fx.dispose(); }
  });
});
