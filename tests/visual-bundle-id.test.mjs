/**
 * @fileoverview wine report 32e707f2: a run must say which bundle produced its verdict, and
 * a CI pin must be assertable. Unknown is never rendered as current.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBundleId, satisfiesPin, bundleContentDigest } from '../scripts/lib/visual/bundle-id.mjs';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const base = { scriptDir: '/x/scripts/.claude-skills', env: {}, readStamp: () => null, gitHead: () => null, gitDirty: () => false, packageName: () => null };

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

test('audit fixes: malformed env never falls through; dirty source never satisfies a pin; source layout ignores an unrelated manifest', () => {
  const bad = resolveBundleId({ ...base, env: { VISUAL_AUDIT_BUNDLE_SHA: 'zzz' }, readStamp: () => ({ commitSha: OTHER }) });
  assert.equal(bad.source, 'unknown', 'a present-but-invalid stamp must not resolve to the older manifest');
  const dirty = resolveBundleId({ ...base, packageName: () => 'claude-engineering-skills', gitHead: () => SHA, gitDirty: () => true });
  assert.equal(dirty.dirty, true);
  assert.equal(satisfiesPin(dirty, 'aaaaaaa'), false);
  const src = resolveBundleId({ ...base, packageName: () => 'claude-engineering-skills', gitHead: () => SHA, readStamp: () => ({ commitSha: OTHER }) });
  assert.equal(src.sha, SHA, 'source repo: git HEAD, not a manifest found above it');
});

test('bundleContentDigest is stable and changes with the bytes', () => {
  const dir = path.resolve(fileURLToPath(import.meta.url), '..', '..', 'scripts');
  const d = bundleContentDigest(dir);
  assert.match(d, /^[0-9a-f]{12}$/);
  assert.equal(bundleContentDigest(dir), d);
  assert.equal(bundleContentDigest('/definitely/not/here'), 'unreadable');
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
  assert.match(ok.stderr.split('\n')[0], /bundle aaaaaaaaaaaa \(source: env; content [0-9a-f]{12}\)/);
  const bad = spawnSync(process.execPath, [cli, '--require-bundle-sha', 'bbbbbbb', '--root', path.dirname(cli)], { env, encoding: 'utf-8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--require-bundle-sha bbbbbbb/);
  const good = spawnSync(process.execPath, [cli, '--require-bundle-sha', 'aaaaaaa', '--root', path.dirname(cli)], { env, encoding: 'utf-8' });
  assert.notEqual(good.status, 2, 'a satisfied pin proceeds (to the no-contract exit 3)');
});

test('bundleContentDigest follows a multi-line import and changes with the imported bytes', async () => {
  const fs = await import('node:fs'); const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'va-digest-'));
  fs.writeFileSync(path.join(dir, 'visual-audit.mjs'), "import {\n  a,\n  b,\n} from './dep.mjs';\nexport default a + b;\n");
  fs.writeFileSync(path.join(dir, 'dep.mjs'), 'export const a = 1; export const b = 2;\n');
  const d1 = bundleContentDigest(dir);
  fs.writeFileSync(path.join(dir, 'dep.mjs'), 'export const a = 1; export const b = 3;\n');
  assert.notEqual(bundleContentDigest(dir), d1, 'edit to a multi-line-imported module moves the digest');
});

test('CLI: --settle-ms must be a positive integer', () => {
  const cli = path.resolve(fileURLToPath(import.meta.url), '..', '..', 'scripts', 'visual-audit.mjs');
  for (const bad of ['abc', '0', '-5']) {
    const r = spawnSync(process.execPath, [cli, '--settle-ms', bad, '--root', path.dirname(cli)], { encoding: 'utf-8' });
    assert.equal(r.status, 2, `--settle-ms ${bad}`);
  }
});
