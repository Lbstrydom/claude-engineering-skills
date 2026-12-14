/**
 * @fileoverview The rule-file contract and the loader's failure contract: nothing unreadable reads as "no rules".
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRuleFile, loadPathRules, LIMITS } from '../scripts/lib/path-rules.mjs';
import { useTempDirs } from './helpers/fixtures.mjs';

const mkTmp = useTempDirs(after);
const rule = (paths, body = 'Body.') => `---\npaths:\n${paths.map((p) => `  - "${p}"`).join('\n')}\n---\n${body}\n`;

function repo(files) {
  const root = mkTmp(path.join(os.tmpdir(), 'path-rules-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

describe('parseRuleFile', () => {
  test('no header, and a header without paths, are unconditional', () => {
    assert.equal(parseRuleFile('---\n---\nbody').kind, 'unconditional');
    assert.equal(parseRuleFile('---\npaths:\n---\nbody').kind, 'invalid');
    assert.equal(parseRuleFile('---\n~\n---\nbody').kind, 'invalid');
    assert.equal(parseRuleFile('---\n# note\n---\nbody').kind, 'unconditional');
    assert.equal(parseRuleFile('# Rule\ntext').kind, 'unconditional');
    assert.equal(parseRuleFile('---\ndescription: x\n---\ntext').kind, 'unconditional');
  });
  test('a scoped rule carries its globs and a body without the header', () => {
    const r = parseRuleFile(rule(['scripts/**'], 'Hello.'));
    assert.equal(r.kind, 'scoped');
    assert.deepEqual(r.paths, ['scripts/**']);
    assert.equal(r.body.trim(), 'Hello.');
  });
  for (const [name, text] of [
    ['unclosed header', '---\npaths:\n  - a\ntext'],
    ['bad YAML', '---\npaths: [a\n---\ntext'],
    ['paths is a string', '---\npaths: "x"\n---\nt'],
    ['empty list', '---\npaths: []\n---\nt'],
    ['empty glob', '---\npaths:\n  - ""\n---\nt'],
    ['dot-dot segment', '---\npaths:\n  - "a/../b"\n---\nt'],
    ['leading slash', '---\npaths:\n  - "/a"\n---\nt'],
    ['too many globstars', rule(['**/a/**/a/**/a/**/a/**/z'])],
    ['too many globs', rule(Array.from({ length: 51 }, (_, i) => `a${i}`))],
  ]) {
    test(`invalid: ${name}`, () => assert.equal(parseRuleFile(text).kind, 'invalid'));
  }
});

describe('loadPathRules', () => {
  test('no rules directory is absent, not an empty measured load', () => {
    assert.equal(loadPathRules({ repoRoot: repo({ 'a.txt': 'x' }) }).status, 'absent');
  });
  test('reads rules recursively', () => {
    const r = loadPathRules({ repoRoot: repo({ '.claude/rules/a.md': rule(['x/**']), '.claude/rules/sub/b.md': rule(['y/**']) }) });
    assert.equal(r.status, 'measured');
    assert.deepEqual(r.rules.map((x) => x.file), ['.claude/rules/a.md', '.claude/rules/sub/b.md']);
  });
  test('an invalid file is named and the others still load', () => {
    const r = loadPathRules({ repoRoot: repo({ '.claude/rules/a.md': rule(['x/**']), '.claude/rules/bad.md': '---\npaths: 3\n---\n' }) });
    assert.equal(r.status, 'unmeasured');
    assert.equal(r.rules.length, 1);
    assert.equal(r.problems[0].file, '.claude/rules/bad.md');
  });
  test('a directory that cannot be listed, or a file that cannot be read, is unmeasured', () => {
    const root = repo({ '.claude/rules/a.md': rule(['x/**']) });
    const boom = (code) => () => { throw Object.assign(new Error(code), { code }); };
    assert.equal(loadPathRules({ repoRoot: root, fs: { ...fs, opendirSync: boom('EACCES') } }).status, 'unmeasured');
    const r = loadPathRules({ repoRoot: root, fs: { ...fs, openSync: boom('EPERM') } });
    assert.equal(r.status, 'unmeasured');
    assert.match(r.problems[0].reason, /cannot read \(EPERM\)/);
  });
  test('a symlinked rule is refused and not read', (t) => {
    const root = repo({ '.claude/rules/a.md': rule(['x/**'], 'REAL'), 'outside.md': rule(['x/**'], 'ALIASED') });
    try { fs.symlinkSync(path.join(root, 'outside.md'), path.join(root, '.claude/rules/alias.md')); } catch (e) { t.skip(`symlink creation needs admin here: ${e.code}`); return; }
    const r = loadPathRules({ repoRoot: root });
    assert.equal(r.status, 'unmeasured');
    assert.deepEqual(r.rules.map((x) => x.file), ['.claude/rules/a.md']);
    assert.match(r.problems[0].reason, /symlink/);
  });
  test('a dangling rules link is unmeasured, not absent', (t) => {
    const root = repo({ '.claude/x.txt': '' });
    try { fs.symlinkSync(path.join(root, 'gone'), path.join(root, '.claude/rules'), process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) { t.skip(`symlink: ${e.code}`); return; }
    assert.equal(loadPathRules({ repoRoot: root }).status, 'unmeasured');
  });
  test('a file that grows mid-read is refused', () => {
    const grow = repo({ '.claude/rules/a.md': rule(['x/**']) });
    const r = loadPathRules({ repoRoot: grow, fs: { ...fs, readSync: (fd, buf, off, len) => len } });
    assert.match(r.problems[0].reason, /ECHANGED|grew/);
  });
  test('an entry that is not a regular file is unmeasured', () => {
    const fifo = repo({ '.claude/rules/a.md': rule(['x/**']) });
    const r = loadPathRules({ repoRoot: fifo, fs: { ...fs, lstatSync: () => ({ isSymbolicLink: () => false, isFile: () => false, size: 0 }) } });
    assert.match(r.problems[0].reason, /not a regular file/);
  });
  test('a dangling .claude link is unmeasured', (t) => {
    const root = repo({ 'x.txt': '' });
    try { fs.symlinkSync(path.join(root, 'gone'), path.join(root, '.claude'), process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) { t.skip(`symlink: ${e.code}`); return; }
    assert.equal(loadPathRules({ repoRoot: root }).status, 'unmeasured');
  });
  test('a linked rules directory, a linked subdirectory and a non-file are unmeasured', (t) => {
    const root = repo({ 'elsewhere/a.md': rule(['x/**'], 'ALIASED'), '.claude/x.txt': '' });
    try { fs.symlinkSync(path.join(root, 'elsewhere'), path.join(root, '.claude/rules'), process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) { t.skip(`symlink: ${e.code}`); return; }
    const r = loadPathRules({ repoRoot: root });
    assert.equal(r.status, 'unmeasured');
    assert.equal(r.rules.length, 0);
    assert.match(r.problems[0].reason, /through a symlink/);
    const sub = repo({ 'elsewhere/a.md': rule(['x/**']), '.claude/rules/b.md': rule(['y/**']) });
    fs.symlinkSync(path.join(sub, 'elsewhere'), path.join(sub, '.claude/rules/shared'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(loadPathRules({ repoRoot: sub }).status, 'unmeasured');
  });
  test('file count, entry count and file size are bounded', () => {
    const many = Object.fromEntries(Array.from({ length: LIMITS.files + 1 }, (_, i) => [`.claude/rules/r${String(i).padStart(3, '0')}.md`, rule(['x/**'])]));
    assert.equal(loadPathRules({ repoRoot: repo(many) }).status, 'unmeasured');
    const wide = Object.fromEntries(Array.from({ length: LIMITS.entries + 1 }, (_, i) => [`.claude/rules/n${i}.txt`, '']));
    assert.equal(loadPathRules({ repoRoot: repo(wide) }).status, 'unmeasured');
    const big = loadPathRules({ repoRoot: repo({ '.claude/rules/big.md': rule(['x/**'], 'a'.repeat(LIMITS.bytes + 1)) }) });
    assert.equal(big.status, 'unmeasured');
    assert.match(big.problems[0].reason, /larger than/);
  });
});
