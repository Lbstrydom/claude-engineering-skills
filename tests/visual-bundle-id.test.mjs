/**
 * @fileoverview wine report 32e707f2: a run must say which bundle produced its verdict, and
 * a CI pin must be assertable. Unknown is never rendered as current.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBundleId, satisfiesPin } from '../scripts/lib/visual/bundle-id.mjs';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const base = { scriptDir: '/x/scripts/.claude-skills', env: {}, readStamp: () => null, gitHead: () => null, packageName: () => null };

test('env stamp wins, then the sync manifest, then git ONLY in the source repo, else unknown', () => {
  assert.deepEqual(resolveBundleId({ ...base, env: { VISUAL_AUDIT_BUNDLE_SHA: SHA }, readStamp: () => ({ commitSha: OTHER }) }).source, 'env');
  assert.equal(resolveBundleId({ ...base, readStamp: () => ({ commitSha: OTHER }) }).sha, OTHER);
  assert.equal(resolveBundleId({ ...base, packageName: () => 'claude-engineering-skills', gitHead: () => SHA }).source, 'git');
  // a CONSUMER's own git HEAD must never be named as the bundle
  const consumer = resolveBundleId({ ...base, packageName: () => 'wine-cellar-app', gitHead: () => SHA });
  assert.equal(consumer.source, 'unknown');
  assert.equal(consumer.short, 'unknown');
  assert.equal(resolveBundleId({ ...base, env: { VISUAL_AUDIT_BUNDLE_SHA: 'not-a-sha' } }).source, 'unknown');
});

test('satisfiesPin: prefix match, unknown never satisfies, no pin always does', () => {
  const b = { sha: SHA, source: 'env', short: SHA.slice(0, 12) };
  assert.equal(satisfiesPin(b, 'aaaaaaa'), true);
  assert.equal(satisfiesPin(b, 'bbbbbbb'), false);
  assert.equal(satisfiesPin({ sha: null, source: 'unknown', short: 'unknown' }, 'aaaaaaa'), false);
  assert.equal(satisfiesPin(b, 'zz'), false, 'a non-hex pin is refused, not treated as a wildcard');
  assert.equal(satisfiesPin(b, null), true);
});

test('CLI: first line names the bundle; a mismatched pin exits 2 before doing any work', () => {
  const cli = path.resolve(fileURLToPath(import.meta.url), '..', '..', 'scripts', 'visual-audit.mjs');
  const env = { ...process.env, VISUAL_AUDIT_BUNDLE_SHA: SHA };
  const ok = spawnSync(process.execPath, [cli, '--root', path.dirname(cli)], { env, encoding: 'utf-8' });
  assert.match(ok.stderr.split('\n')[0], /bundle aaaaaaaaaaaa \(source: env\)/);
  const bad = spawnSync(process.execPath, [cli, '--require-bundle-sha', 'bbbbbbb', '--root', path.dirname(cli)], { env, encoding: 'utf-8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--require-bundle-sha bbbbbbb/);
  const good = spawnSync(process.execPath, [cli, '--require-bundle-sha', 'aaaaaaa', '--root', path.dirname(cli)], { env, encoding: 'utf-8' });
  assert.notEqual(good.status, 2, 'a satisfied pin proceeds (to the no-contract exit 3)');
});
