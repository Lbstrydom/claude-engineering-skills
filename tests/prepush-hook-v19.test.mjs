/**
 * @fileoverview Hook v19 (Tier 3: the consumer hook contract). The hook exports AUDIT_PUSH_REMOTE_REF and
 * AUDIT_PUSH_PUBLISHED_REFS to .githooks/pre-push.local, taken from the SAME ref line as the push range, so
 * scripts/prepush-affected-tests.mjs can tell a push to main (always full) from a feature-branch push.
 *
 * Runs the REAL hook body under bash against a fixture consumer whose pre-push.local writes the env it was handed.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { _internals } from '../scripts/install-prepush-hook.mjs';
import { PREPUSH_HOOK_VERSION } from '../scripts/lib/prepush-hook-version.mjs';
import { hasBash, git } from './lib/hook-test-helpers.mjs';
import { writeStepRunnerStub } from './lib/prepush-step-stub.mjs';

const { HOOK_BODY } = _internals;
const HAS_BASH = hasBash();
const ZERO = '0'.repeat(40);
const ENV_DUMP = 'local-env.json';
const MAINT_MARKER = 'maintenance-ran.txt';

async function waitFor(file, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-v19-'));
  const consumer = path.join(base, 'consumer');
  const source = path.join(base, 'source-repo');
  fs.mkdirSync(path.join(source, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(source, 'scripts', 'sync-to-repos.mjs'), '// discovery sentinel\n');
  writeStepRunnerStub(path.join(source, 'scripts'));
  fs.writeFileSync(path.join(source, 'scripts', 'openai-audit.mjs'), 'process.exit(0);\n');
  fs.writeFileSync(path.join(source, 'scripts', 'check-plan-status.mjs'),
    "if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); }\nprocess.exit(0);\n");
  fs.mkdirSync(path.join(consumer, 'docs', 'plans'), { recursive: true });
  fs.mkdirSync(path.join(consumer, 'scripts', '.claude-skills'), { recursive: true });
  fs.mkdirSync(path.join(consumer, '.githooks'), { recursive: true });
  git(['init', '-q', '-b', 'main', consumer]);
  git(['config', 'user.email', 'fixture@example.invalid'], consumer);
  git(['config', 'user.name', 'Fixture'], consumer);
  fs.writeFileSync(path.join(consumer, 'README.md'), 'seed\n');
  git(['add', 'README.md'], consumer);
  git(['commit', '-q', '-m', 'seed'], consumer);
  const seed = git(['rev-parse', 'HEAD'], consumer);
  fs.writeFileSync(path.join(consumer, 'NOTES.md'), 'change\n');
  git(['add', 'NOTES.md'], consumer);
  git(['commit', '-q', '-m', 'change'], consumer);
  const tip = git(['rev-parse', 'HEAD'], consumer);
  git(['update-ref', 'refs/remotes/origin/main', seed], consumer);
  fs.writeFileSync(path.join(consumer, 'scripts', '.claude-skills', 'maintenance-checks.mjs'),
    `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(MAINT_MARKER)}, 'ran');\n`);
  fs.writeFileSync(path.join(consumer, '.githooks', 'pre-push.local'), [
    '#!/bin/sh',
    `node -e "require('fs').writeFileSync('${ENV_DUMP}', JSON.stringify({ref: process.env.AUDIT_PUSH_REMOTE_REF, n: process.env.AUDIT_PUSH_PUBLISHED_REFS, base: process.env.AUDIT_PUSH_RANGE_BASE, head: process.env.AUDIT_PUSH_RANGE_HEAD}))"`,
    'exit 0', '',
  ].join('\n'));
  const dispose = async () => {
    await waitFor(path.join(consumer, MAINT_MARKER), 3000);
    for (let i = 0; ; i++) {
      try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); return; } catch (e) {
        if (i >= 20) throw e;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  };
  return { consumer, source, seed, tip, dispose };
}

function runHook({ consumer, source }, stdin) {
  const script = path.join(consumer, '.hook.sh');
  fs.writeFileSync(script, HOOK_BODY);
  const r = spawnSync('bash', [script, 'origin', 'https://example.invalid'], {
    cwd: consumer, encoding: 'utf-8', input: stdin,
    env: { ...process.env, CLAUDE_AUDIT_LOOP_DIR: source, PREPUSH_LOCAL_DISABLE: '', PLAN_STATUS_DISABLE: '', AUDIT_PREPUSH_DISABLE: '',
      AUDIT_PUSH_RANGE_REQUIRED: '', AUDIT_PREPUSH_ALLOW_UNMEASURED: '' },
  });
  const p = path.join(consumer, ENV_DUMP);
  return { ...r, env: fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null };
}

describe('hook v19 - version', () => {
  it('is 19 and the body exports the target ref and the published-ref count', () => {
    assert.ok(PREPUSH_HOOK_VERSION >= 19);
    assert.match(HOOK_BODY, new RegExp('# hook-version: ' + PREPUSH_HOOK_VERSION));
    assert.match(HOOK_BODY, /export AUDIT_PUSH_REMOTE_REF="\$PUSH_REMOTE_REF" AUDIT_PUSH_PUBLISHED_REFS="\$PUBLISHED_REFS"/);
  });
});

describe('hook v19 - the local hook receives the target ref of the SAME line as the range', () => {
  it('fast-forward of a feature branch: ref, count 1, and the range', async (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture();
    try {
      const got = runHook(fx, `refs/heads/feat ${fx.tip} refs/heads/feat ${fx.seed}\n`);
      assert.equal(got.status, 0, got.stderr);
      assert.deepEqual(got.env, { ref: 'refs/heads/feat', n: '1', base: fx.seed, head: fx.tip });
    } finally { await fx.dispose(); }
  });

  it('a new branch (zero remote sha) still names its target ref', async (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture();
    try {
      const got = runHook(fx, `refs/heads/feat ${fx.tip} refs/heads/new-one ${ZERO}\n`);
      assert.equal(got.status, 0, got.stderr);
      assert.equal(got.env.ref, 'refs/heads/new-one');
      assert.equal(got.env.n, '1');
      assert.equal(got.env.base, fx.seed);
    } finally { await fx.dispose(); }
  });

  it('a push to main names refs/heads/main (the CLI runs full for it)', async (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture();
    try {
      const got = runHook(fx, `refs/heads/main ${fx.tip} refs/heads/main ${fx.seed}\n`);
      assert.equal(got.env.ref, 'refs/heads/main');
    } finally { await fx.dispose(); }
  });

  it('two published refs: the count is 2 and the ref is the first line\'s (the range\'s own)', async (t) => {
    if (!HAS_BASH) return t.skip('bash is required');
    const fx = makeFixture();
    try {
      const got = runHook(fx, `refs/heads/a ${fx.tip} refs/heads/a ${fx.seed}\nrefs/heads/b ${fx.tip} refs/heads/b ${ZERO}\n`);
      assert.equal(got.env.n, '2');
      assert.equal(got.env.ref, 'refs/heads/a');
    } finally { await fx.dispose(); }
  });
});
