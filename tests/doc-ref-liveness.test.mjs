/**
 * Reference liveness over a throwaway git repo (never this repo's history): every verdict,
 * the fail-closed paths, and a negative control for each stale class.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createGitReader, LIMITS } from '../scripts/lib/doc-citations.mjs';
import { extractReferences, gatedCount, scanReferences } from '../scripts/lib/doc-ref-liveness.mjs';
import { readContextInputs, readMemoryInputs, readNamedInputs } from '../scripts/lib/doc-ref-inputs.mjs';

let REPO;
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'F', GIT_AUTHOR_EMAIL: 'f@example.invalid',
  GIT_COMMITTER_NAME: 'F', GIT_COMMITTER_EMAIL: 'f@example.invalid',
};
const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8', env }).trim();
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(REPO, rel)), { recursive: true });
  fs.writeFileSync(path.join(REPO, rel), text);
};
const KINDS = ['pin', 'path', 'npm', 'index-link'];
const scan = (text, extra = {}) => scanReferences([{ label: 'note.md', text }], { repoRoot: REPO, kinds: KINDS, ...extra });
const verdictOf = (result, ref) => result.findings.find((f) => f.ref === ref)?.verdict ?? 'ok';

before(() => {
  REPO = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-live-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'F');
  git('config', 'user.email', 'f@example.invalid');
  write('package.json', JSON.stringify({ scripts: { 'good:alias': 'node x' } }));
  write('src/live.js', 'a\n');
  write('src/old-name.js', 'b\n'.repeat(20));
  write('src/gone.js', 'c\n');
  write('src/later-ignored.js', 'd\n');
  write('wholedir/only.js', 'e\n');
  git('add', '.');
  git('commit', '-q', '-m', 'A');
  git('mv', 'src/old-name.js', 'src/new-name.js');
  git('rm', '-q', 'src/gone.js', 'src/later-ignored.js', 'wholedir/only.js');
  write('.gitignore', 'src/later-ignored.js\nsrc/build/\n');
  git('add', '.gitignore');
  git('commit', '-q', '-m', 'B');
  write('fresh/new.js', 'f\n');
});
after(() => fs.rmSync(REPO, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

describe('extractReferences', () => {
  const vocabulary = new Set(['src']);
  const refs = (t, kinds = ['path', 'npm']) => extractReferences(t, { vocabulary, kinds }).map((r) => r.ref);

  it('takes only paths under a known top-level name, without :line or trailing punctuation', () => {
    assert.deepEqual(refs('see src/a.js:12 and other/b.js, `src/c.test.mjs`.'), ['src/a.js', 'src/c.test.mjs']);
  });
  it('skips globs, placeholders, URLs and fenced blocks', () => {
    assert.deepEqual(refs('src/*.js src/<name>.js https://x.dev/src/a.js\n```\nsrc/fenced.js\n```'), []);
  });
  it('reads npm aliases, one-character ones too, and not wildcard families', () => {
    assert.deepEqual(refs('`npm run good:alias`. `npm run plans:*` `npm run x`', ['npm']), ['good:alias', 'x']);
  });
  it('reads extensionless, directory and root names only from a whole code span', () => {
    const opts = { vocabulary, rootNames: new Set(['package.json']), kinds: ['path'] };
    const got = extractReferences('`src/run` `src/lib/` `package.json` `and/or` `n/a` src/bare package.json', opts);
    assert.deepEqual(got.map((r) => r.ref), ['src/run', 'src/lib', 'package.json']);
  });
  it('reads a ./ prefix as the same path', () => {
    assert.deepEqual(refs('./src/a.js ../src/b.js'), ['src/a.js']);
  });
  it('reads non-ASCII file names, in prose and in a span', () => {
    assert.deepEqual(refs('src/café.js and `src/naïve`'), ['src/café.js', 'src/naïve']);
  });
  it('gives a pinned path to the pin alone', () => {
    assert.deepEqual(refs('src/a.js:3 (abc1234)', ['path']), []);
  });
});

describe('scanReferences verdicts', () => {
  it('a live reference is ok and counts as parsed', () => {
    const r = scan('src/live.js fresh/new.js npm run good:alias');
    assert.equal(r.summary.stale, 0);
    assert.equal(r.summary.complete, true);
    assert.equal(r.summary.parsed.path, 2);
    assert.equal(r.summary.parsed.npm, 1);
  });
  it('renamed, deleted, never-tracked, ignored and alias-missing each land in their bucket', () => {
    const r = scan('src/old-name.js src/gone.js src/never.js src/build/out.js npm run nope');
    assert.equal(verdictOf(r, 'src/old-name.js'), 'renamed');
    assert.equal(r.findings.find((f) => f.ref === 'src/old-name.js').newPath, 'src/new-name.js');
    assert.equal(verdictOf(r, 'src/gone.js'), 'deleted');
    assert.equal(verdictOf(r, 'src/never.js'), 'never-tracked');
    assert.equal(verdictOf(r, 'src/build/out.js'), 'ignored');
    assert.equal(verdictOf(r, 'nope'), 'alias-missing');
    assert.equal(r.summary.stale, 4);
  });
  it('history wins over a later ignore rule', () => {
    assert.equal(verdictOf(scan('src/later-ignored.js'), 'src/later-ignored.js'), 'deleted');
  });
  it('still sees references under a top-level directory removed whole', () => {
    assert.equal(verdictOf(scan('wholedir/only.js'), 'wholedir/only.js'), 'deleted');
  });
  it('sees a file removed by the merge commit itself', () => {
    git('checkout', '-q', '-b', 'side');
    write('src/side.js', 's\n');
    git('add', 'src/side.js');
    git('commit', '-q', '-m', 'side');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '--no-commit', 'side');
    git('rm', '-q', '-f', 'src/live.js');
    git('commit', '-q', '-m', 'merge dropping live.js');
    try {
      assert.equal(verdictOf(scan('src/live.js'), 'src/live.js'), 'deleted');
    } finally {
      git('reset', '-q', '--hard', 'HEAD~1');
      git('branch', '-q', '-D', 'side');
    }
  });
  it('reports a removed directory and a removed root file', () => {
    assert.equal(verdictOf(scan('`wholedir`/x `wholedir/`'), 'wholedir'), 'deleted');
    write('ROOT.md', 'r\n');
    git('add', 'ROOT.md');
    git('commit', '-q', '-m', 'root');
    git('rm', '-q', 'ROOT.md');
    git('commit', '-q', '-m', 'rm root');
    assert.equal(verdictOf(scan('see `ROOT.md`'), 'ROOT.md'), 'deleted');
  });
  it('keeps a generated file exempt while another removed path is still reported', () => {
    const r = scan('docs/architecture-map.md src/gone.js', { kinds: ['path'] });
    assert.equal(r.findings.find((f) => f.ref === 'src/gone.js').verdict, 'deleted');
    assert.ok(!r.findings.some((f) => f.ref === 'docs/architecture-map.md' && f.verdict !== 'ignored'));
  });
  it('costs a constant number of git calls however many paths are missing', () => {
    const reader = createGitReader({ repoRoot: REPO });
    scan('src/gone.js src/never.js src/other.js src/more.js', { reader });
    assert.ok(reader.gitCalls <= 4, `calls: ${reader.gitCalls}`);
  });
  it('a budget breach is incomplete, never a clean scan', () => {
    const reader = createGitReader({ repoRoot: REPO, limits: { ...LIMITS, gitCallsPerRun: 0 } });
    const r = scan('src/live.js src/gone.js', { reader });
    assert.equal(r.summary.complete, false);
    assert.ok(r.summary.incomplete.includes('vocabulary'));
  });
  it('a missing package.json makes aliases unresolvable', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-nopkg-'));
    try {
      const r = scanReferences([{ label: 'n.md', text: 'npm run good:alias' }], { repoRoot: dir, kinds: ['npm'] });
      assert.equal(r.summary.unresolvedGated, 1);
      assert.equal(r.summary.complete, false);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
  it('pins never count toward the gated references', () => {
    assert.equal(gatedCount(scan('src/live.js:1 (deadbee)', { kinds: ['pin'] }).summary), 0);
  });
  it('a pin budget breach makes the scan incomplete', () => {
    const r = scan('src/live.js:1 (deadbee) src/live.js:2 (deadbee)', { limits: { ...LIMITS, citationsPerDocument: 1 } });
    assert.ok(r.summary.incomplete.includes('pin-budget'));
  });
  it('accepts a non-ASCII index link', () => {
    const r = scanReferences([{ label: 'MEMORY.md', text: '[a](café.md)' }], { repoRoot: REPO, kinds: ['index-link'], memoryEntries: new Set(['café.md']) });
    assert.equal(r.summary.ok, 1);
  });
  it('an npm-only scan never walks history', () => {
    const reader = createGitReader({ repoRoot: REPO });
    scan('npm run good:alias', { kinds: ['npm'], reader });
    assert.equal(reader.gitCalls, 0);
  });
  it('an input error makes the scan incomplete', () => {
    const r = scan('src/live.js', { inputErrors: [{ label: 'bad.md', reason: 'EACCES' }] });
    assert.equal(r.summary.complete, false);
  });
  it('index links: present ok, absent and outside-dir are link-missing', () => {
    const text = '[a](feedback_a.md) [b](feedback_b.md) [c](../x.md)';
    const r = scanReferences([{ label: 'MEMORY.md', text }], { repoRoot: REPO, kinds: ['index-link'], memoryEntries: new Set(['feedback_a.md']) });
    assert.equal(r.summary.parsed['index-link'], 3);
    assert.equal(r.summary['link-missing'], 2);
  });
});

describe('inputs', () => {
  let dir;
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-mem-'));
    fs.writeFileSync(path.join(dir, 'MEMORY.md'), 'x\n');
    fs.writeFileSync(path.join(dir, 'b.md'), 'y\n');
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

  it('reads direct markdown children', () => {
    const r = readMemoryInputs(dir);
    assert.deepEqual(r.inputs.map((i) => i.label), ['MEMORY.md', 'b.md']);
    assert.equal(r.inputErrors.length, 0);
  });
  it('an absent directory is null, not an empty scan', () => {
    assert.equal(readMemoryInputs(path.join(dir, 'nope')), null);
  });
  it('past the document budget is listed, not dropped', () => {
    assert.equal(readMemoryInputs(dir, { maxDocuments: 1 }).inputErrors[0].reason, 'document-budget');
  });
  it('refuses a symlinked entry', (t) => {
    const link = path.join(dir, 'link.md');
    try { fs.symlinkSync(path.join(dir, 'b.md'), link); } catch { return t.skip('symlinks unavailable'); }
    try {
      assert.ok(readMemoryInputs(dir).inputErrors.some((e) => e.label === 'link.md' && e.reason === 'symlink-refused'));
    } finally { fs.unlinkSync(link); }
    return undefined;
  });
  it('refuses an entry swapped between lstat and open', () => {
    const swapping = {
      ...fs,
      openSync: (p, flags) => fs.openSync(p.endsWith('b.md') ? path.join(dir, 'MEMORY.md') : p, flags),
    };
    const r = readMemoryInputs(dir, { fs: swapping });
    assert.ok(r.inputErrors.some((e) => e.label === 'b.md' && e.reason === 'entry-changed'));
  });
  it('named inputs are bounded and refuse a directory', () => {
    const r = readNamedInputs([path.join(dir, 'b.md'), dir]);
    assert.equal(r.inputs.length, 1);
    assert.equal(r.inputErrors[0].reason, 'not-a-file');
  });
  it('a directory far past the budget is refused', () => {
    for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(dir, `n${i}.txt`), '');
    try { assert.equal(readMemoryInputs(dir, { maxDocuments: 1 }), null); }
    finally { for (let i = 0; i < 12; i++) fs.unlinkSync(path.join(dir, `n${i}.txt`)); }
  });
  it('context inputs are bounded and read through the verified path', () => {
    const big = readContextInputs(dir, { limits: { ...LIMITS, documentsPerRun: 1 } });
    assert.ok(big.inputErrors.some((e) => e.label === 'CLAUDE.md' && e.reason === 'document-budget'));
    fs.mkdirSync(path.join(dir, 'AGENTS.md'));
    try {
      assert.ok(readContextInputs(dir).inputErrors.some((e) => e.label === 'AGENTS.md' && e.reason === 'not-a-file'));
    } finally { fs.rmdirSync(path.join(dir, 'AGENTS.md')); }
  });
  it('a dead command in the declared slim instruction file is read and reported', () => {
    const rel = 'docs/declared-slim[1].md';   // git would glob this
    const config = '.claude-context-allowlist.json';
    write(rel, 'Run `npm run no-such-script-here`.\n');
    write(config, JSON.stringify({ slimImport: { path: rel, sha256: 'a'.repeat(64) } }));
    git('add', rel);
    try {
      const { inputs } = readContextInputs(REPO);
      const found = scanReferences(inputs, { repoRoot: REPO, kinds: KINDS });
      assert.equal(found.findings.find((f) => f.ref === 'no-such-script-here')?.verdict, 'alias-missing');
    } finally {
      git('rm', '-q', '-f', `:(literal)${rel}`);
      fs.rmSync(path.join(REPO, config), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
  it('context inputs require AGENTS.md and CLAUDE.md', () => {
    const r = readContextInputs(REPO);
    assert.deepEqual(r.inputErrors.map((e) => e.label), ['AGENTS.md', 'CLAUDE.md']);
  });
});
