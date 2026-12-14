/**
 * docs/plans/drift-backlog-burndown.md Phase 3: small behavioural fixes, each with a red-then-green test and a control.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clampToSchema } from '../scripts/lib/solo-control/cold-pass-support.mjs';
import { createHash } from 'node:crypto';
import { verifyFrozen, FROZEN } from '../scripts/lib/checklist/frozen.mjs';
import { setActiveEmbeddingModelCmd } from '../scripts/lib/cross-skill/commands/arch-refresh.mjs';

import { extractHeapMb, describeExtractHeapExit } from '../scripts/symbol-index/refresh-subprocess.mjs';
import { _internals as hook } from '../scripts/install-prepush-hook.mjs';

const REPO = path.resolve(import.meta.dirname, '..');

describe('3fcd684b9891: clampToSchema survives a non-object classification', () => {
  test('a string classification no longer throws; an object one is still clamped', () => {
    assert.doesNotThrow(() => clampToSchema({ findings: [{ classification: 'MODEL' }] }));
    const long = 'x'.repeat(200);
    const out = clampToSchema({ findings: [{ classification: { sourceName: long } }] });
    assert.ok(out.findings[0].classification.sourceName.length <= 64, 'control: the object path still clamps');
  });
});

describe('abbe309b: a frozen mismatch names the file that was hashed', () => {
  test('a custom --checklist file is the reported path, the committed default stays visible', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'frozen-path-'));
    try {
      for (const { path: rel } of Object.values(FROZEN.files)) {
        fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
        fs.copyFileSync(path.join(REPO, rel), path.join(tmp, rel));
      }
      fs.writeFileSync(path.join(tmp, 'custom-checklist.json'), '{"not":"frozen"}');
      // The pilot is retired, so nothing is pinned any more: pin this copy to keep the mismatch record tested.
      const files = Object.fromEntries(Object.entries(FROZEN.files).map(([name, { path: rel }]) => [name,
        { path: rel, sha256: createHash('sha256').update(fs.readFileSync(path.join(tmp, rel), 'utf8').replace(/\r\n/g, '\n')).digest('hex') }]));
      const v = verifyFrozen(tmp, { checklistFile: 'custom-checklist.json', retired: null, files });
      const m = v.mismatches.find((x) => x.name === 'checklist');
      assert.equal(m.path, 'custom-checklist.json');
      assert.equal(m.default, FROZEN.files.checklist.path);
      assert.equal(verifyFrozen(tmp, { retired: null, files }).ok, true, 'control: the committed default verifies');
    } finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('55d0ae0bbefc / a6a8bfb3f01e: setActiveEmbeddingModel reports what it wrote', () => {
  // No live-store test here by design: setActiveEmbeddingModel writes audit_repos, and a unit test must never reach a real store.
  const ctx = (ret) => ({ payload: () => ({ repoId: 'r', model: 'm', dim: 3 }), deps: { setActiveEmbeddingModel: async () => ret } });
  test('the command reports {written}: false for a no-op or an unmatched repo, true for a write', async () => {
    const miss = await setActiveEmbeddingModelCmd(ctx({ written: false, cloud: true, reason: 'repo-not-found' }));
    assert.deepEqual([miss.ok, miss.written, miss.reason], [false, false, 'repo-not-found']);
    const hit = await setActiveEmbeddingModelCmd(ctx({ written: true, cloud: true }));
    assert.deepEqual([hit.ok, hit.written], [true, true]);
    // cloud off is local-only mode: a successful no-op, not an error
    const off = await setActiveEmbeddingModelCmd(ctx({ written: false, cloud: false }));
    assert.deepEqual([off.ok, off.written], [true, false]);
    // a missing or malformed receipt is never a confirmed write
    for (const bad of [undefined, null, {}, { written: 'yes' }]) {
      const r = await setActiveEmbeddingModelCmd(ctx(bad));
      assert.deepEqual([r.ok, r.written], [false, false], JSON.stringify(bad));
    }
  });
});

describe('AIO-4: the stale-hook nag names the configured consumer, stamped at install time', () => {
  test('the installed body carries the alias, never the placeholder, a path inference or a shell expansion of the checkout name', () => {
    const body = hook.renderHook({ name: 'wine-cellar-app', alias: 'wine' });
    assert.match(body, /hooks:install -- --target wine"/);
    assert.ok(!body.includes('__CONSUMER_TARGET__'));
    assert.ok(!/--target \$\(/.test(body), 'no run-time inference from the directory name');
  });
  test('an unsafe alias and name fall back to a fixed placeholder rather than reaching the shell', () => {
    const body = hook.renderHook({ name: 'x; touch /tmp/p', alias: '$(id)' });
    assert.ok(!body.includes('touch /tmp/p') && !body.includes('$(id)'));
  });
});

describe('AIO-1: the extract child heap bound', () => {
  test('default 4096; an extract-specific setting wins; an operator NODE_OPTIONS heap is honoured, not overridden', () => {
    assert.equal(extractHeapMb({}), 4096);
    assert.equal(extractHeapMb({ ARCH_EXTRACT_HEAP_MB: '8192' }), 8192);
    assert.equal(extractHeapMb({ NODE_OPTIONS: '--max-old-space-size=8192' }), null, 'no flag is added, so the inherited 8192 stands');
    assert.equal(extractHeapMb({ NODE_OPTIONS: '--max-old-space-size 8192' }), null, 'the space-separated spelling is honoured too');
    assert.equal(extractHeapMb({ NODE_OPTIONS: '--max_old_space_size=8192' }), null, 'and the underscore spelling');
    assert.equal(extractHeapMb({ NODE_OPTIONS: '--max-old-space-size=8192', ARCH_EXTRACT_HEAP_MB: '6000' }), 6000);
  });
  test('a malformed or too-small value fails loudly instead of silently reverting to the default', () => {
    for (const bad of ['8192MB', 'abc', '100', '-1']) assert.throws(() => extractHeapMb({ ARCH_EXTRACT_HEAP_MB: bad }), /ARCH_EXTRACT_HEAP_MB/, bad);
  });
  test('exit 134 / SIGABRT names the setting; any other failure is left alone', () => {
    assert.match(describeExtractHeapExit({ cause: { exitCode: 134 } }, 4096), /ARCH_EXTRACT_HEAP_MB/);
    assert.match(describeExtractHeapExit({ cause: { signal: 'SIGABRT' } }), /most often by heap exhaustion/);
    assert.equal(describeExtractHeapExit({ cause: { exitCode: 1 } }, 4096), null);
  });
});
