/** Leaves things in the temp folder on purpose, for tests/test-temp-root.test.mjs. LEAK_THEN=fail|hang picks the ending. */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

it('leaks a folder, a read-only file and a link to an outside folder', { timeout: 0 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leaked-'));
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a', 'b', 'read-only.txt'), 'x');
  fs.chmodSync(path.join(dir, 'a', 'b', 'read-only.txt'), 0o444);
  fs.symlinkSync(process.env.LEAK_LINK_TARGET, path.join(dir, 'link'), 'junction');
  fs.writeFileSync(process.env.LEAK_RECORD, dir);
  if (process.env.LEAK_THEN === 'hang') await new Promise(() => { setInterval(() => {}, 1_000); });
  assert.notEqual(process.env.LEAK_THEN, 'fail');
});
