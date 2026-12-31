/**
 * @fileoverview A test run leaves nothing in the system temp folder (docs/plans/vscode-live-test-repairs.md section 2.7).
 * Drives the REAL runner on a fixture that leaks on purpose, with a temp folder this test owns standing in for the
 * machine's.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { spawn } from '../scripts/lib/child-process.mjs';
import { TEMP_ENV_VARS, createRunDir, removeRunDir } from '../scripts/lib/test-temp-root.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const LEAKY = 'tests/fixtures/run-tests-hang/leak.test.mjs';

/** Run the runner on the leaking fixture; report its exit code, output and what it left in the outer temp folder. */
async function runLeaky(ending, env = {}) {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'temp-root-'));
  const [outer, target, record] = ['outer', 'target', 'record'].map((n) => path.join(box, n));
  fs.mkdirSync(outer);
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
  try {
    const child = spawn(process.execPath, ['scripts/run-tests.mjs', LEAKY], {
      cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, ...Object.fromEntries(TEMP_ENV_VARS.map((k) => [k, outer])), LEAK_THEN: ending, LEAK_LINK_TARGET: target, LEAK_RECORD: record, ...env },
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    return {
      code, stderr, left: fs.readdirSync(outer), kept: fs.existsSync(path.join(target, 'keep.txt')),
      leakedInside: fs.readFileSync(record, 'utf-8').startsWith(fs.realpathSync(outer)) || fs.readFileSync(record, 'utf-8').startsWith(outer),
    };
  } finally { fs.rmSync(box, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
}

describe('a test run cleans up after its tests, real runner', { concurrency: true, timeout: 120_000 }, () => {
  for (const [ending, code, env] of [['pass', 0, {}], ['fail', 1, {}], ['hang', 1, { TEST_IDLE_WATCHDOG_MS: '6000', TEST_STALL_TIMEOUT_MS: '60000' }]]) {
    it(`${ending}: the temp folder is empty, the exit code is the tests' own, a linked folder survives`, async () => {
      const r = await runLeaky(ending, env);
      assert.equal(r.code, code, r.stderr);
      if (ending === 'hang') assert.match(r.stderr, /idle watchdog fired/, 'control: this run really was stopped');
      assert.equal(r.leakedInside, true, 'control: the fixture did leak under this temp folder');
      assert.deepEqual(r.left, [], r.stderr);
      assert.equal(r.kept, true, 'the link was removed, not what it points to');
    });
  }
});

describe('the run folder', () => {
  it('stands in for the system temp folder under every variable os.tmpdir() reads', () => {
    const { dir, env } = createRunDir();
    try {
      assert.deepEqual(Object.keys(env).sort(), [...TEMP_ENV_VARS].sort());
      for (const v of Object.values(env)) assert.ok(v.startsWith(dir) && fs.statSync(v).isDirectory());
    } finally { assert.equal(removeRunDir(dir), null); }
    assert.equal(fs.existsSync(dir), false);
  });
  it('a removal that fails is a note naming the folder without its full path, never a throw', () => {
    const note = removeRunDir('/home/somebody/tg-1', { fsImpl: { rmSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } } });
    assert.match(note, /tg-1 .*\(EBUSY\)/);
    assert.doesNotMatch(note, /somebody/);
  });
});
