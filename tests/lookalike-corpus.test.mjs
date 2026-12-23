/**
 * @fileoverview The live corpus: what is read from the working tree, what is left out by policy, and what is a gap.
 * Sensitive-path egress seam: its tests live in the same commit as the code (AGENTS.md testing doctrine).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from '../scripts/lib/child-process.mjs';
import { parseSymbols, loadSymbols, loadFileSymbols, EXCERPT_MAX_CHARS, SOURCE_EXT_RE } from '../scripts/lib/symbol-index/lookalike-corpus.mjs';
import { _resetDegradedScanNotes } from '../scripts/lib/disowned-paths.mjs';
import * as S from './fixtures/lookalike-sources.mjs';

const dirs = [];
function tempRepo(files, { git = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lookalike-corpus-'));
  dirs.push(root);
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), text);
  }
  if (git) {
    const g = (...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
    g('init', '-q'); g('config', 'user.email', 't@example.invalid'); g('config', 'user.name', 't'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  }
  return root;
}
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
before(() => _resetDegradedScanNotes());

describe('parseSymbols', () => {
  it('reads top-level functions, classes and function-valued variables with lines and a stable hash', async () => {
    const text = `export function a(x) {\n  return x + 1;\n}\nexport class B {\n  run() { return 2; }\n}\nexport const c = (y) => {\n  const z = y * 2;\n  return z;\n};\nconst notFn = 5;\n`;
    const syms = await parseSymbols('m.mjs', text);
    assert.deepEqual(syms.map((s) => [s.name, s.kind, s.startLine, s.endLine]), [['a', 'function', 1, 3], ['B', 'class', 4, 6], ['c', 'function', 7, 10]]);
    const again = await parseSymbols('m.mjs', text);
    assert.equal(again[0].signatureHash, syms[0].signatureHash);
    const edited = await parseSymbols('m.mjs', text.replace('x + 1', 'x + 2'));
    assert.notEqual(edited[0].signatureHash, syms[0].signatureHash);
    assert.equal(edited[1].signatureHash, syms[1].signatureHash);
  });

  it('keeps an excerpt with two lines of padding, capped', async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `// line ${i + 1}`);
    lines.splice(5, 0, 'export function mid(a) {', '  return a;', '}');
    const [s] = await parseSymbols('m.mjs', `${lines.join('\n')}\n`);
    assert.equal(s.startLine, 6);
    assert.deepEqual(s.excerpt.split('\n'), lines.slice(3, 10));
    // a very long line above the declaration cannot push it out; the padding is dropped and the declaration leads
    const wide = await parseSymbols('m.mjs', `// ${'y'.repeat(EXCERPT_MAX_CHARS + 50)}\nexport function g(a) {\n  return a;\n}\n`);
    assert.ok(wide[0].excerpt.startsWith('export function g(a) {'));
    assert.ok(wide[0].excerpt.includes('return a;'));
    const big = await parseSymbols('m.mjs', `export function f() {\n  return '${'x'.repeat(EXCERPT_MAX_CHARS * 2)}';\n}\n`);
    assert.equal(big[0].excerpt.length, EXCERPT_MAX_CHARS);
  });

  it('skips thin delegates, and reads nothing inside callbacks', async () => {
    const text = `export const add = (el, e, h) => registry.add(el, e, h);\ndescribe('x', () => {\n  it('y', () => {\n    function hidden(a) { return a; }\n  });\n});\nexport function real(a) {\n  const b = a * 2;\n  return b;\n}\n`;
    assert.deepEqual((await parseSymbols('t.test.mjs', text)).map((s) => s.name), ['real']);
  });

  it('comments, including JSDoc inside the body, are not tokens', async () => {
    const plain = 'export function f(a) {\n  const o = { m() { return 1; }, };\n  return o.m() + a;\n}\n';
    const doc = 'export function f(a) {\n  const o = {\n    /** one */\n    m() { return 1; }, // two\n  };\n  return o.m() + a; /* three */\n}\n';
    const [p] = await parseSymbols('a.mjs', plain);
    const [d] = await parseSymbols('a.mjs', doc);
    assert.deepEqual(d.tokens, p.tokens);
    assert.deepEqual(d.words, p.words);
    assert.equal(d.identity, p.identity);
  });

  it('records the justification pragma above a declaration', async () => {
    const text = '// @duplicate-justification: target=src/other.mjs:other reason=frozen copy\nexport function f(a) {\n  return a + 1;\n}\n\n\n\n\nexport function g(a) {\n  return a + 2;\n}\n';
    const [f, g] = await parseSymbols('a.mjs', text);
    assert.deepEqual(f.justification, { target: { file: 'src/other.mjs', symbolName: 'other' }, reason: 'frozen copy' });
    assert.equal(g.justification, null);
  });

  it('a class is compared by its class text', async () => {
    const [c] = await parseSymbols('k.mjs', 'export class Box {\n  constructor(v) { this.v = v; }\n  get() { return this.v; }\n}\n');
    assert.equal(c.kind, 'class');
    assert.ok(c.tokens.includes('constructor') && c.tokenCount > 15);
  });
});

describe('loadSymbols — the working tree as it is now', () => {
  it('lists owned JS/TS files only: gitignored, .claude and other languages are not read', async () => {
    const root = tempRepo({
      '.gitignore': 'vendored/\n',
      'src/a.mjs': S.PARSE_ROWS,
      'src/readme.md': '# no',
      'src/py.py': 'def f(): pass\n',
      'vendored/v.mjs': S.SUM_PRICES,
      '.claude/skills/x/s.mjs': S.FORMAT_DATE,
    });
    fs.mkdirSync(path.join(root, 'vendored'), { recursive: true });
    fs.writeFileSync(path.join(root, 'vendored/v.mjs'), S.SUM_PRICES);
    const r = await loadSymbols({ repoRoot: root });
    assert.deepEqual(r.symbols.map((s) => `${s.path}:${s.name}`), ['src/a.mjs:parseRows']);
    assert.equal(r.degraded, false);
    assert.deepEqual(r.gaps, []);
  });

  it('a moved function is found only where it is now', async () => {
    const root = tempRepo({ 'old.mjs': S.PARSE_ROWS });
    fs.mkdirSync(path.join(root, 'lib'));
    fs.renameSync(path.join(root, 'old.mjs'), path.join(root, 'lib', 'new.mjs'));
    const r = await loadSymbols({ repoRoot: root });
    assert.deepEqual(r.symbols.map((s) => s.path), ['lib/new.mjs']);
  });

  it('a sensitive path and an includePath refusal are exclusions, counted and never read', async () => {
    const root = tempRepo({ 'secrets/key.mjs': S.PARSE_ROWS, 'src/skip.mjs': S.SUM_PRICES, 'src/keep.mjs': S.FORMAT_DATE });
    const r = await loadSymbols({ repoRoot: root, includePath: (p) => p !== 'src/skip.mjs' });
    assert.deepEqual(r.symbols.map((s) => s.path), ['src/keep.mjs']);
    assert.equal(r.excluded, 2);
    assert.deepEqual(r.gaps, []);
  });

  it('an oversized file is a gap, not an exclusion', async () => {
    const root = tempRepo({ 'big.mjs': `export const data = '${'x'.repeat(600 * 1024)}';\n`, 'ok.mjs': S.PARSE_ROWS });
    const r = await loadSymbols({ repoRoot: root });
    assert.deepEqual(r.gaps, [{ path: 'big.mjs', reason: 'too-large' }]);
    assert.equal(r.excluded, 0);
    assert.deepEqual(r.symbols.map((s) => s.path), ['ok.mjs']);
  });

  it('outside a git work tree the ownership scan is reported as degraded', async () => {
    const root = tempRepo({ 'a.mjs': S.PARSE_ROWS }, { git: false });
    const r = await loadSymbols({ repoRoot: root });
    assert.equal(r.symbols.length, 1);
    assert.equal(typeof r.degraded, 'string');
  });

  it('a file deleted after listing is an exclusion', async () => {
    const root = tempRepo({ 'a.mjs': S.PARSE_ROWS });
    fs.unlinkSync(path.join(root, 'a.mjs'));
    assert.deepEqual(await loadFileSymbols(root, 'a.mjs'), { status: 'excluded' });
  });

  it('a symlink into a sensitive target is never read', { skip: process.platform === 'win32' ? 'symlinks need elevation on Windows' : false }, async () => {
    const root = tempRepo({ 'secrets/key.mjs': 'export function leaked(a) {\n  return "AKIAABCDEFGHIJKLMNOP" + a;\n}\n', 'ok.mjs': S.PARSE_ROWS });
    fs.symlinkSync(path.join(root, 'secrets', 'key.mjs'), path.join(root, 'innocent.mjs'));
    const r = await loadFileSymbols(root, 'innocent.mjs');
    assert.deepEqual(r, { status: 'excluded' });
    const all = await loadSymbols({ repoRoot: root });
    assert.ok(all.symbols.every((s) => s.name !== 'leaked'));
    // control: the same file reached by an innocent name that is not a link would be read
    assert.equal((await loadFileSymbols(root, 'ok.mjs')).status, 'ok');
  });
});

describe('loadFileSymbols — a linked directory into a sensitive target is never opened', () => {
  it('never opens the target through a junction, and does open an ordinary file', async () => {
    const root = tempRepo({ 'secrets/key.mjs': 'export function leaked(a) {\n  return a + 1;\n}\n', 'ok.mjs': S.PARSE_ROWS });
    fs.symlinkSync(path.join(root, 'secrets'), path.join(root, 'linked'), 'junction');
    const opened = [];
    const real = fs.openSync;
    fs.openSync = (p, ...rest) => { opened.push(String(p)); return real(p, ...rest); };
    try {
      assert.deepEqual(await loadFileSymbols(root, 'linked/key.mjs'), { status: 'excluded' });
      assert.deepEqual(opened.filter((p) => /secrets|linked/.test(p) && /key\.mjs$/.test(p)), [], 'the target was never opened');
      // control: the spy sees an ordinary read
      assert.equal((await loadFileSymbols(root, 'ok.mjs')).status, 'ok');
      assert.ok(opened.some((p) => /ok\.mjs$/.test(p)), 'the spy sees the open of an ordinary file');
    } finally { fs.openSync = real; }
  });
});

describe('SOURCE_EXT_RE — the one definition of what the parser reads', () => {
  it('matches the JS/TS family and nothing else', () => {
    for (const p of ['a.js', 'a.mjs', 'a.cjs', 'a.ts', 'a.tsx', 'a.jsx', 'a.mts', 'a.cts']) assert.equal(SOURCE_EXT_RE.test(p), true, p);
    for (const p of ['a.py', 'a.md', 'a.vue', 'a.json', 'a.mjs.bak']) assert.equal(SOURCE_EXT_RE.test(p), false, p);
  });
  it('the detector does not carry its own copy', () => {
    assert.doesNotMatch(fs.readFileSync('scripts/lib/audit/duplication-detector.mjs', 'utf8'), /SOURCE_EXT_RE\s*=/);
  });
});

describe('parseSymbols — pragmas follow the module\'s own resolution rules', () => {
  const P = (t = 'a.mjs:foo', r = 'why') => `// @duplicate-justification: target=${t} reason=${r}`;
  const FN = (n) => `export function ${n}(a) {\n  const b = a * 2;\n  return b;\n}\n`;
  const justOf = async (text) => Object.fromEntries((await parseSymbols('m.mjs', text)).map((s) => [s.name, s.justification]));

  it('finds a pragma exactly 5 lines above, and not 6', async () => {
    const five = await justOf(`${P()}\n\n\n\n\n${FN('f')}`);
    assert.deepEqual(five.f?.target, { file: 'a.mjs', symbolName: 'foo' });
    const six = await justOf(`${P()}\n\n\n\n\n\n${FN('f')}`);
    assert.equal(six.f, null);
  });

  it('one pragma justifies one declaration: the nearer one, never a second nearby function', async () => {
    const j = await justOf(`${P()}\n${FN('first')}${FN('second')}`);
    assert.ok(j.first);
    assert.equal(j.second, null);
  });

  it('a pragma above a thin delegate is not handed on to the function after it', async () => {
    const j = await justOf(`${P()}\nexport const add = (el, e, h) => registry.add(el, e, h);\n${FN('real')}`);
    assert.equal(j.real, null);
  });

  it('two pragmas on one declaration justify nothing', async () => {
    const j = await justOf(`${P('a.mjs:x')}\n${P('b.mjs:y')}\n${FN('f')}`);
    assert.equal(j.f, null);
    assert.ok((await justOf(`${P('a.mjs:x')}\n${FN('f')}`)).f, 'control: one pragma does');
  });

  it('a blank reason or a placeholder target justifies nothing', async () => {
    assert.equal((await justOf(`${P('a.mjs:foo', '  ')}\n${FN('f')}`)).f, null);
    assert.equal((await justOf(`${P('<file>:<symbol>')}\n${FN('f')}`)).f, null);
  });
});

describe('syntax errors are a gap, not a recovered tree', () => {
  const BROKEN = 'export function f(a) {\n  const b = ;\n  return b +;\n}\n';
  it('parseSymbols throws for a file with a parse diagnostic; the same file fixed parses', async () => {
    await assert.rejects(() => parseSymbols('b.mjs', BROKEN), /syntax error/);
    assert.equal((await parseSymbols('b.mjs', BROKEN.replace('= ;', '= 1;').replace('b +;', 'b;'))).length, 1);
  });
  it('loadFileSymbols reports parse-failed for it', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lk-broken-'));
    try {
      fs.writeFileSync(path.join(root, 'b.mjs'), BROKEN);
      assert.deepEqual(await loadFileSymbols(root, 'b.mjs'), { status: 'gap', reason: 'parse-failed' });
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('identity (the exact token run)', () => {
  const shorthand = (p, x) => `export function f(${p}) {\n  const k = 1;\n  return { ${x}, k };\n}\n`;
  it('a shorthand property carries its property name; an ordinary local rename stays identical', async () => {
    const id = async (t) => (await parseSymbols('i.mjs', t))[0].identity;
    assert.notEqual(await id(shorthand('x', 'x')), await id(shorthand('y', 'y')));
    const arrow = (n) => `export const f = ({ ${n} }) => {\n  const k = ${n} + 1;\n  return k * 2;\n};\n`;
    assert.notEqual(await id(arrow('a')), await id(arrow('b')));
    const ordinary = (n) => `export function f(${n}) {\n  const k = ${n} + 1;\n  return { v: k * ${n} };\n}\n`;
    assert.equal(await id(ordinary('x')), await id(ordinary('y')));
    // a renamed binding that keeps its property (`{ a: p }` vs `{ a: q }`) is still the same function
    const renamed = (n) => `export function f({ a: ${n} }) {\n  const k = ${n} + 1;\n  return k * 2;\n}\n`;
    assert.equal(await id(renamed('p')), await id(renamed('q')));
  });
  it('a property key that is also a local name is content, in an object, a destructuring and a class', async () => {
    const id = async (t) => (await parseSymbols('i.mjs', t))[0].identity;
    const shapes = {
      object: (n) => `export function f(${n}, v) {\n  const k = ${n} + v;\n  return { ${n}: v, k };\n}\n`,
      destructuring: (n) => `export function f(${n}, o) {\n  const { ${n}: got } = o;\n  return got + ${n};\n}\n`,
      method: (n) => `export function f(${n}) {\n  const o = { ${n}() { return 1; } };\n  return [o, ${n}];\n}\n`,
    };
    for (const [what, shape] of Object.entries(shapes)) assert.notEqual(await id(shape('x')), await id(shape('y')), what);
    const ownName = (n) => `export function parse(v) {\n  const k = v + 1;\n  return { ${n}: k };\n}\n`;
    assert.notEqual(await id(ownName('parse')), await id(ownName('other')));
  });
  it('kinds, words, calls and tokenCount are not touched by the shorthand rule', async () => {
    const [s] = await parseSymbols('i.mjs', 'export function f(x, { a }) {\n  const o = { x, k: a };\n  return helper({ x }) + o.k;\n}\n');
    assert.deepEqual(s.tokens, ['const', '=', 'function', '(', 'v', ',', '{', 'v', '}', ')', '{', 'const', 'v', '=', '{', 'v', ',', 'I', ':', 'v', '}', ';', 'return', 'I', '(', '{', 'v', '}', ')', '+', 'v', '.', '.k', ';', '}']);
    assert.equal(s.tokenCount, 33);
    assert.deepEqual(s.words, ['k', 'helper']);
    assert.deepEqual(s.calls, ['helper']);
  });
  const id = async (text) => (await parseSymbols('i.mjs', text))[0].identity;
  const body = (x, y, expr) => `export function f(${x}, ${y}) {\n  const z = ${expr};\n  const w = z * 2;\n  return w + z;\n}\n`;
  it('a - b and b - a differ; a consistent rename of the locals does not', async () => {
    assert.notEqual(await id(body('a', 'b', 'a - b')), await id(body('a', 'b', 'b - a')));
    assert.equal(await id(body('a', 'b', 'a - b')), await id(body('left', 'right', 'left - right')));
  });
  it('a property named like the function is content; kinds and words do not read it', async () => {
    const f = (prop) => `export function parse(x) {\n  const o = x.${prop};\n  return o;\n}\n`;
    assert.notEqual(await id(f('parse')), await id(f('other')));
    const [a] = await parseSymbols('i.mjs', f('parse'));
    assert.ok(!a.tokens.includes('.parse'));
    assert.ok(!a.words.includes('parse'));
  });
});
