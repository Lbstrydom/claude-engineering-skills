/**
 * @fileoverview The duplicate-code check's own skip list (`.audit-loop/duplication-skip.json`): loader validation, the
 * matcher, the bounded read, the git provenance of the bytes read, and the log-line renderer.
 * Plan: docs/plans/duplication-skip-paths.md §9 items 1, 2, 6, 7.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from '../scripts/lib/child-process.mjs';
import {
  loadDuplicationSkipRules, createSkipMatcher, renderDiagnosticValue, SKIP_FILE_REL, MAX_FILES_PER_RULE,
} from '../scripts/lib/audit/duplication-skip.mjs';

const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

const REASON = 'Translation string tables: no functions to compare.';
const ok = (p, reason = REASON) => ({ path: p, reason });
const file = (skip, extra = {}) => JSON.stringify({ schemaVersion: 1, skip, ...extra });

function tmp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-skip-'));
  dirs.push(root);
  return root;
}
function put(root, text) {
  fs.mkdirSync(path.join(root, '.audit-loop'), { recursive: true });
  fs.writeFileSync(path.join(root, SKIP_FILE_REL), text);
}
function withFile(text) { const root = tmp(); put(root, text); return root; }
const load = (text) => loadDuplicationSkipRules(withFile(text));
const git = (root, ...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
function gitRepo() {
  const root = tmp();
  git(root, 'init', '-q'); git(root, 'config', 'user.email', 't@example.invalid'); git(root, 'config', 'user.name', 't');
  return root;
}
const commitAll = (root, msg = 'c') => { git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', msg); };

describe('loadDuplicationSkipRules — absent and unreadable', () => {
  it('an absent file (ENOENT) is no rules and no problem, state absent', () => {
    const r = loadDuplicationSkipRules(tmp());
    assert.deepEqual(r.rules, []);
    assert.deepEqual(r.problems, []);
    assert.equal(r.config.gitState, 'absent');
    assert.equal(r.config.path, '.audit-loop/duplication-skip.json');
  });

  it('a directory in place of the file is a problem naming the cause, and no rules', () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, SKIP_FILE_REL), { recursive: true });
    const r = loadDuplicationSkipRules(root);
    assert.deepEqual(r.rules, []);
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /not a regular file/);
  });

  it('a symlink at the path is refused before it is opened', (t) => {
    const root = tmp();
    fs.mkdirSync(path.join(root, '.audit-loop'));
    fs.writeFileSync(path.join(root, 'real.json'), file([ok('a/b.ts')]));
    try { fs.symlinkSync(path.join(root, 'real.json'), path.join(root, SKIP_FILE_REL)); } catch { t.skip('symlinks not permitted here'); return; }
    const r = loadDuplicationSkipRules(root);
    assert.deepEqual(r.rules, []);
    assert.match(r.problems[0], /not a regular file/);
  });

  it('a FIFO is refused by lstat in a bounded subprocess instead of hanging (POSIX)', (t) => {
    if (process.platform === 'win32') { t.skip('no FIFOs on Windows'); return; }
    const root = tmp();
    fs.mkdirSync(path.join(root, '.audit-loop'));
    execFileSync('mkfifo', [path.join(root, SKIP_FILE_REL)]);
    const here = new URL('../scripts/lib/audit/duplication-skip.mjs', import.meta.url).href;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e',
      `import(${JSON.stringify(here)}).then((m) => console.log(JSON.stringify(m.loadDuplicationSkipRules(${JSON.stringify(root)}))))`],
    { timeout: 10_000, encoding: 'utf8' });
    const r = JSON.parse(out);
    assert.deepEqual(r.rules, []);
    assert.match(r.problems[0], /not a regular file/);
  });

  it('64 KB exactly is read; 64 KB + 1 byte is refused, and a file of that size is never parsed', () => {
    const base = file([ok('a/b.ts')]);
    const exact = base + ' '.repeat(65536 - Buffer.byteLength(base));
    assert.equal(Buffer.byteLength(exact), 65536);
    assert.equal(load(exact).rules.length, 1);
    const over = load(exact + ' ');
    assert.deepEqual(over.rules, []);
    assert.match(over.problems[0], /larger than 64 KB/);
  });
});

describe('loadDuplicationSkipRules — what a malformed file says', () => {
  const longPath = `${'a'.repeat(100)}/${'b'.repeat(100)}/x.ts`; // 207 chars
  const cases = [
    ['bad JSON', '{nope', /not valid JSON/],
    ['an array root', '[]', /must be a JSON object/],
    ['a null root', 'null', /must be a JSON object/],
    ['a wrong version', JSON.stringify({ schemaVersion: 2, skip: [] }), /schemaVersion/],
    ['skip not an array', JSON.stringify({ schemaVersion: 1, skip: {} }), /"skip" must be an array/],
    ['an entry that is a string', file(['src/a.ts']), /entry 0.*object/],
    ['a path that is a number', file([{ path: 5, reason: REASON }]), /entry 0.*"path"/],
    ['a reason that is missing', file([{ path: 'a/b.ts' }]), /entry 0.*"reason"/],
    ['a whitespace-only reason', file([ok('a/b.ts', '          ')]), /entry 0.*reason/],
    ['a 9-character reason', file([ok('a/b.ts', '123456789')]), /entry 0.*reason/],
    ['an absolute path', file([ok('/abs')]), /entry 0.*absolute/],
    ['a drive letter', file([ok('C:/x')]), /entry 0.*drive/],
    ['a .. segment', file([ok('a/../b')]), /entry 0.*"\.\."/],
    ['an empty segment', file([ok('a//b')]), /entry 0.*empty/],
    ['a . segment', file([ok('./a')]), /entry 0.*"\."/],
    ['**', file([ok('**')]), /entry 0.*literal/],
    ['**/*', file([ok('**/*')]), /entry 0.*literal/],
    ['*', file([ok('*')]), /entry 0.*literal/],
    ['*/**', file([ok('*/**')]), /entry 0.*literal/],
    ['a 201+ character path', file([ok(longPath)]), /entry 0.*200/],
  ];
  for (const [name, text, pattern] of cases) {
    it(`${name}: a named problem and no rules`, () => {
      const r = load(text);
      assert.deepEqual(r.rules, []);
      assert.ok(r.problems.length >= 1);
      assert.match(r.problems.join('\n'), pattern);
    });
  }

  it('a path with a control or formatting character is refused: LF, ESC, U+0085, U+2028, U+2029, U+202E', () => {
    for (const ch of ['\n', '\u001b', '\u0085', '\u2028', '\u2029', '\u202e']) {
      const r = load(file([ok(`src/a${ch}b.ts`)]));
      assert.deepEqual(r.rules, [], JSON.stringify(ch));
      assert.match(r.problems.join('\n'), /control or formatting character/, JSON.stringify(ch));
      assert.ok(!/[\u0000-\u001f\u0085\u2028\u2029\u202e]/.test(r.problems.join('\n')), 'the problem text carries no raw character');
    }
  });

  it('a valid file with a backslash path gives the folded rule, reason trimmed', () => {
    const r = load(file([ok('src\\i18n\\*.ts', `  ${REASON}  `)]));
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.rules, [{ path: 'src/i18n/*.ts', reason: REASON }]);
  });

  it('atomic: 2 good rules and 1 bad one apply NO rule, and the bad entry is named by index', () => {
    const r = load(file([ok('a/b.ts'), ok('c/*.ts'), ok('**')]));
    assert.deepEqual(r.rules, []);
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /entry 2/);
  });

  it('every problem is reported, not only the first', () => {
    const r = load(file([ok('**'), ok('/abs'), ok('good/x.ts')]));
    assert.equal(r.problems.length, 2);
  });

  it('50 rules are accepted; 51 good rules are rejected whole', () => {
    const many = (n) => Array.from({ length: n }, (_, i) => ok(`pkg${i}/gen.ts`));
    assert.equal(load(file(many(50))).rules.length, 50);
    const r = load(file(many(51)));
    assert.deepEqual(r.rules, []);
    assert.match(r.problems.join('\n'), /at most 50/);
  });
});

describe('createSkipMatcher', () => {
  const m = () => createSkipMatcher([{ path: 'src/i18n/*.ts', reason: REASON }]);

  it('src/i18n/*.ts matches src/i18n/en.ts and src\\i18n\\en.ts, not a subfolder or a sibling folder', () => {
    const x = m();
    assert.equal(x.matches('src/i18n/en.ts'), true);
    assert.equal(x.matches('src\\i18n\\en.ts'), true);
    assert.equal(x.matches('src/i18n/sub/x.ts'), false);
    assert.equal(x.matches('src/i18nx/en.ts'), false);
  });

  it('hits() lists each rule with its sorted, distinct files; a rule that matched nothing has an empty list', () => {
    const x = createSkipMatcher([{ path: 'src/i18n/*.ts', reason: REASON }, { path: 'nowhere/*.ts', reason: REASON }]);
    x.matches('src/i18n/types.ts'); x.matches('src/i18n/en.ts'); x.matches('src/i18n/en.ts');
    assert.deepEqual(x.hits(), [
      { path: 'src/i18n/*.ts', reason: REASON, fileCount: 2, files: ['src/i18n/en.ts', 'src/i18n/types.ts'], truncated: false },
      { path: 'nowhere/*.ts', reason: REASON, fileCount: 0, files: [], truncated: false },
    ]);
  });

  it('a rule matching more than MAX_FILES_PER_RULE files keeps an exact count and says its list is cut', () => {
    const x = createSkipMatcher([{ path: 'gen/*.ts', reason: REASON }]);
    for (let i = 0; i < MAX_FILES_PER_RULE + 5; i++) x.matches(`gen/f${String(i).padStart(5, '0')}.ts`);
    const [h] = x.hits();
    assert.equal(h.fileCount, MAX_FILES_PER_RULE + 5);
    assert.equal(h.files.length, MAX_FILES_PER_RULE);
    assert.equal(h.truncated, true);
  });

  it('two overlapping rules both list a file they both match', () => {
    const x = createSkipMatcher([{ path: 'src/i18n/*.ts', reason: REASON }, { path: 'src/**/en.ts', reason: REASON }]);
    assert.equal(x.matches('src/i18n/en.ts'), true);
    assert.deepEqual(x.hits().map((h) => h.files), [['src/i18n/en.ts'], ['src/i18n/en.ts']]);
  });

  it('no rules: nothing matches', () => {
    assert.equal(createSkipMatcher([]).matches('a.ts'), false);
  });
});

describe('loadDuplicationSkipRules — provenance of the bytes read', () => {
  const body = () => file([ok('src/i18n/*.ts')]);

  it('sha256 is the hash of the exact bytes read', () => {
    const text = body();
    const r = load(text);
    assert.equal(r.config.sha256, crypto.createHash('sha256').update(text).digest('hex'));
  });

  it('committed: the bytes read hash to the blob in HEAD', () => {
    const root = gitRepo(); put(root, body()); commitAll(root);
    assert.equal(loadDuplicationSkipRules(root).config.gitState, 'committed');
  });

  it('edited, and edited then staged: differs-from-HEAD', () => {
    const root = gitRepo(); put(root, body()); commitAll(root);
    put(root, file([ok('src/i18n/*.ts'), ok('more/*.ts')]));
    assert.equal(loadDuplicationSkipRules(root).config.gitState, 'differs-from-HEAD');
    git(root, 'add', SKIP_FILE_REL);
    assert.equal(loadDuplicationSkipRules(root).config.gitState, 'differs-from-HEAD');
  });

  it('untracked, ignored, and added-but-not-committed: not-in-HEAD', () => {
    const root = gitRepo();
    fs.writeFileSync(path.join(root, 'seed.txt'), 'x'); commitAll(root); // HEAD exists, without the skip file
    put(root, body());
    assert.equal(loadDuplicationSkipRules(root).config.gitState, 'not-in-HEAD', 'untracked');
    git(root, 'add', SKIP_FILE_REL);
    assert.equal(loadDuplicationSkipRules(root).config.gitState, 'not-in-HEAD', 'added, not committed');
    git(root, 'rm', '-q', '--cached', SKIP_FILE_REL);
    fs.writeFileSync(path.join(root, '.gitignore'), '.audit-loop/\n');
    assert.equal(loadDuplicationSkipRules(root).config.gitState, 'not-in-HEAD', 'ignored');
  });

  it('a git that fails, no repo, or no HEAD: unknown', () => {
    const noRepo = withFile(body());
    assert.equal(loadDuplicationSkipRules(noRepo, { git: () => ({ ok: false }) }).config.gitState, 'unknown', 'injected failure');
    const root = gitRepo(); put(root, body()); // a repo with no commit: HEAD does not resolve
    assert.equal(loadDuplicationSkipRules(root).config.gitState, 'unknown', 'no HEAD');
  });

  it('under core.autocrlf=true a file committed (as LF) and checked out as CRLF still reads committed; an edit still differs', () => {
    const root = gitRepo(); git(root, 'config', 'core.autocrlf', 'true');
    const lf = `${JSON.stringify({ schemaVersion: 1, skip: [ok('src/i18n/*.ts')] }, null, 2)}\n`;
    put(root, lf.replace(/\n/g, '\r\n')); commitAll(root);
    const r = loadDuplicationSkipRules(root);
    assert.equal(r.problems.length, 0);
    assert.equal(r.config.gitState, 'committed');
    put(root, lf.replace(/\n/g, '\r\n').replace('src/i18n', 'src/other'));
    assert.equal(loadDuplicationSkipRules(root).config.gitState, 'differs-from-HEAD');
  });
});

describe('renderDiagnosticValue', () => {
  it('wraps in double quotes and leaves plain text alone', () => {
    assert.equal(renderDiagnosticValue('src/i18n/*.ts'), '"src/i18n/*.ts"');
  });
  it('escapes " and \\ with a backslash', () => {
    assert.equal(renderDiagnosticValue('a"b\\c'), '"a\\"b\\\\c"');
  });
  it('writes LF, ESC, DEL, U+0085, U+2028, U+2029 and U+202E as \\u + 4 hex, so no raw character survives', () => {
    const out = renderDiagnosticValue('a\nb\u001bc\u007fd\u0085e\u2028f\u2029g\u202eh');
    assert.equal(out, '"a\\u000ab\\u001bc\\u007fd\\u0085e\\u2028f\\u2029g\\u202eh"');
    assert.ok(!/[\u0000-\u001f\u007f\u0085\u2028\u2029\u202e]/.test(out));
  });
  it('a non-string value is stringified, not thrown on', () => {
    assert.equal(renderDiagnosticValue(5), '"5"');
    assert.equal(renderDiagnosticValue(null), '"null"');
  });
});
