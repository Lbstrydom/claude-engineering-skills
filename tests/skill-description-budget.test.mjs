import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { totalDescriptionChars, judgeDescriptionTotal, DESCRIPTION_TOLERANCE_CHARS } from '../scripts/lib/skill-description-lint.mjs';

const CLI = fileURLToPath(new URL('../scripts/check-skill-descriptions.mjs', import.meta.url));
const skill = (d) => `---\nname: x\ndescription: |\n  ${d}\n---\n`;
const mark = (total) => ({ kind: 'ok', files: { total } });

describe('description budget', () => {
  it('sums every description', () => {
    assert.equal(totalDescriptionChars({ a: skill('12345'), b: skill('123') }), 8);
  });

  it('passes within tolerance, fails on growth and on an unrecorded shrink', () => {
    assert.equal(judgeDescriptionTotal(1000 + DESCRIPTION_TOLERANCE_CHARS, mark(1000)).ok, true);
    assert.match(judgeDescriptionTotal(1500, mark(1000)).message, /may not grow/);
    assert.match(judgeDescriptionTotal(500, mark(1000)).message, /lock it in/);
  });

  it('the CLI exits non-zero when the total outgrows its mark', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desc-budget-'));
    try {
      fs.mkdirSync(path.join(dir, 'skills', 'x'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'skills', 'x', 'SKILL.md'), skill('y'.repeat(500)));
      const run = () => spawnSync(process.execPath, [CLI], { cwd: dir, encoding: 'utf-8' });
      fs.writeFileSync(path.join(dir, '.skill-description-budget.json'), '{"files":{"total":100}}');
      const over = run();
      assert.equal(over.status, 1, over.stdout);
      assert.match(over.stderr, /may not grow/);
      fs.writeFileSync(path.join(dir, '.skill-description-budget.json'), '{"files":{"total":500}}');
      assert.equal(run().status, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });

  it('a missing or corrupt mark is not a pass', () => {
    assert.equal(judgeDescriptionTotal(5, { kind: 'absent' }).ok, false);
    assert.equal(judgeDescriptionTotal(5, { kind: 'invalid', reason: 'bad' }).ok, false);
  });
});
