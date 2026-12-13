/**
 * Failures that must not read as success or as absence: the `--diff` read, the run status, and an architecture finding
 * whose file carries a trailing note. Plan: docs/plans/debt-section-d-audit-engine.md.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readDiffFile } from '../scripts/lib/audit/diff-input.mjs';
import { deriveRunStatus } from '../scripts/lib/audit/run-persistence.mjs';
import { groundArchFindingsToReport } from '../scripts/lib/audit/architecture-pass.mjs';

describe('readDiffFile', () => {
  it('returns the text, including an empty file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-input-'));
    try {
      const p = path.join(dir, 'empty.patch');
      fs.writeFileSync(p, '');
      assert.equal(readDiffFile(p), '');
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
  it('decodes the UTF-16 patch PowerShell writes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-input-'));
    try {
      const p = path.join(dir, 'u16.patch');
      fs.writeFileSync(p, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('diff --git a/x b/x\n', 'utf16le')]));
      assert.match(readDiffFile(p), /^diff --git/);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
  it('throws for a missing file, and says so when the argument looks like a git range', () => {
    assert.throws(() => readDiffFile(path.join(os.tmpdir(), 'no-such.patch')), /not a readable file/);
    assert.throws(() => readDiffFile('main..HEAD'), /git RANGE/);
  });
});

describe('deriveRunStatus', () => {
  const clean = { written: 3, spilled: 0, lost: 0 };
  it('is complete only with no lost or spilled write and no ledger failure', () => {
    assert.equal(deriveRunStatus(clean, undefined), 'complete');
    assert.equal(deriveRunStatus({ ...clean, lost: 1 }, undefined), 'incomplete');
    assert.equal(deriveRunStatus({ ...clean, spilled: 1 }, undefined), 'incomplete');
    assert.equal(deriveRunStatus(clean, 'EACCES'), 'incomplete');
  });
});

describe('groundArchFindingsToReport — the cited file', () => {
  const report = { violations: [{ fromFile: 'src/a.mjs', toFile: 'src/my file (v2).mjs' }], unmappedFiles: [] };
  const kept = (section) => groundArchFindingsToReport([{ section }], report).kept.length === 1;
  it('drops an unflagged file cited with a trailing note', () => {
    assert.equal(kept('unrelated.mjs (handler)'), false);
  });
  it('keeps a flagged file cited with a note, or whose own name has spaces and parentheses', () => {
    assert.equal(kept('src/a.mjs (handler)'), true);
    assert.equal(kept('src/my file (v2).mjs'), true);
  });
  it('still keeps a section that names no file', () => {
    assert.equal(kept('Overall layering (service tier)'), true);
  });
});
