/**
 * @fileoverview Backlog C4, shared-lib rows: each test names the debt row it pins.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { buildConcernIndex } from '../scripts/lib/concern-identity.mjs';
import { resolveShadow } from '../scripts/lib/final-review/shadow.mjs';
import { packageManagerInvocation } from '../scripts/lib/package-manager.mjs';
import { PROBES } from '../scripts/lib/doctor/probes.mjs';
import { durableWrite, registerWriter, SPILL_DIR } from '../scripts/lib/durable-write.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'c4b-'));

describe('c52301a5: a concernId naming another entry\'s topicId links them even when that entry has its own concernId', () => {
  it('is one group', () => {
    const entry = (topicId, concernId, category, file) => ({
      topicId, concernId, category, affectedFiles: [file], adjudicationOutcome: 'dismissed', ruling: 'overrule',
    });
    const { groups } = buildConcernIndex([
      entry('t1', 'c0', 'alpha', 'a.mjs'),
      entry('t2', 't1', 'beta', 'b.mjs'),
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].count, 2);
  });
});

describe('183242b9: resolveShadow never throws', () => {
  it('reports a resolver fault as a skip', () => {
    const r = resolveShadow({
      shadowConfig: { provider: 'gemini' }, env: { GEMINI_API_KEY: 'x' }, azureActive: false,
      resolve: () => { throw new Error('boom'); },
    });
    assert.equal(r.state, 'skipped-error');
    assert.equal(r.model, null);
  });
  it('survives a null deps argument', () => {
    assert.equal(typeof resolveShadow(null).state, 'string');
  });
});

describe('2a60cc4b: packageManagerInvocation never hands an arbitrary string to a shell', () => {
  it('refuses an unknown manager', () => {
    assert.throws(() => packageManagerInvocation('npm & calc'), /unknown package manager/);
  });
  it('still serves the four it knows', () => {
    for (const pm of ['npm', 'pnpm', 'yarn', 'bun']) assert.ok(packageManagerInvocation(pm).bin);
  });
});

describe('2c6a79e3: a corrupt package.json fails the gate', () => {
  for (const id of ['hydration/tooling-absent', 'hydration/remedy-missing']) {
    it(id, () => {
      const dir = tmp();
      fs.writeFileSync(path.join(dir, 'package.json'), '{ nope');
      const probe = PROBES.find((p) => p.id === id);
      const r = probe.run({ subjectRoot: dir, bundleRoot: root, exec: () => ({ status: 1, stdout: '', stderr: '' }) });
      assert.equal(r.status, 'fail', r.detail);
      assert.match(r.detail, /not valid JSON/);
    });
  }
});

describe('bbddaf16: a spilled envelope carries no secret', () => {
  it('redacts once, so the live attempt and the envelope carry the same payload', async () => {
    const key = `sk-proj-${'A1b2C3d4'.repeat(6)}`;
    let replayed;
    registerWriter('c4.redact', {
      schemaVersion: 1,
      rowKey: () => 'k',
      replay: async (p) => { replayed = p; throw new Error('store down'); },
    });
    const dir = tmp();
    const r = await durableWrite('c4.redact', { detail: `saw ${key}`, n: 1 }, { repoRoot: dir });
    assert.equal(r.outcome, 'spilled');
    const spill = path.join(dir, SPILL_DIR);
    const [file] = fs.readdirSync(spill).filter((f) => f.endsWith('.json'));
    const text = fs.readFileSync(path.join(spill, file), 'utf8');
    assert.ok(!text.includes(key), 'key on disk');
    assert.equal(JSON.parse(text).payload.n, 1);
    assert.deepEqual(JSON.parse(text).payload, replayed);
  });
});

describe('c48987cc: a docstring that mentions __all__ does not hide a literal __all__', () => {
  const python = ['python3', 'python'].find((c) => spawnSync(c, ['--version']).status === 0);
  const helper = path.join(root, 'scripts/lib/symbol-index/python-ast-helper.py');
  const literalAll = (src) => {
    const r = spawnSync(python, ['-I', '-B', '-c', [
      'import ast, importlib.util, json, sys',
      'spec = importlib.util.spec_from_file_location("h", sys.argv[1])',
      'h = importlib.util.module_from_spec(spec); spec.loader.exec_module(h)',
      'v = h._literal_all(ast.parse(sys.argv[2]))',
      'print(json.dumps(None if v is None else sorted(v)))',
    ].join('\n'), helper, src], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const skip = python ? false : 'no python on PATH';
  it('trusts the literal past module, class and function docstrings', { skip }, () => {
    const src = '"""This module defines __all__."""\n__all__ = ["a"]\n\ndef f():\n    """Not in __all__."""\n\nclass C:\n    "see __all__"\n';
    assert.deepEqual(literalAll(src), ['a']);
  });
  it('counts docstrings again when the file reads __doc__', { skip }, () => {
    assert.equal(literalAll('"""__all__.append(\'b\')"""\n__all__ = ["a"]\nexec(__doc__)\n'), null);
  });
  it('still distrusts a string that could reach it', { skip }, () => {
    assert.equal(literalAll('__all__ = ["a"]\nexec("__all__.append(\'b\')")\n'), null);
    assert.equal(literalAll('__all__ = ["a"]\nglobals()["__all__"] = []\n'), null);
  });
});
