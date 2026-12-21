/**
 * @fileoverview The duplication detector against real temp git repos: changed functions come from git, look-alikes from the
 * working tree. No store, key or provider is configured anywhere in this file.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from '../scripts/lib/child-process.mjs';
import { runDuplicationAnalysis, isEligibleChange, pairClassOf, isReportablePair, IDENTICAL_MIN_TOKENS } from '../scripts/lib/audit/duplication-detector.mjs';
import { DETECTOR_FAILURE_CODES } from '../scripts/lib/audit/duplication-report.mjs';
import { _resetDegradedScanNotes, degradedScanNotesSoFar } from '../scripts/lib/disowned-paths.mjs';
import * as S from './fixtures/lookalike-sources.mjs';

const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

function repo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dup-detector-'));
  dirs.push(root);
  const g = (...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
  g('init', '-q'); g('config', 'user.email', 't@example.invalid'); g('config', 'user.name', 't');
  write(root, files); g('add', '-A'); g('commit', '-q', '-m', 'base');
  return root;
}
function write(root, files) {
  for (const [p, text] of Object.entries(files)) {
    if (text === null) { fs.unlinkSync(path.join(root, p)); continue; }
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), text);
  }
}
const run = (root, changedFiles, extra = {}) => runDuplicationAnalysis({ repoRoot: root, changedFiles, auditBaseCommit: 'HEAD', ...extra });
const added = (...ps) => ps.map((p) => ({ status: 'added', currentPath: p }));
const modified = (...ps) => ps.map((p) => ({ status: 'modified', currentPath: p }));
const bPaths = (r) => r.pairs.map((p) => p.b.path).sort();

describe('moved and copied code', () => {
  it('a function moved to a new file is not matched to its former location', async () => {
    const root = repo({ 'old.mjs': S.PARSE_ROWS, 'keep.mjs': S.SUM_PRICES });
    write(root, { 'old.mjs': null, 'lib/new.mjs': S.PARSE_ROWS });
    const r = await run(root, [...added('lib/new.mjs'), { status: 'deleted', currentPath: 'old.mjs' }]);
    assert.equal(r.state, 'clean');
    assert.deepEqual(r.pairs, []);
  });

  it('control: the same function COPIED (the old file stays) is found, identical, at the old file', async () => {
    const root = repo({ 'old.mjs': S.PARSE_ROWS, 'keep.mjs': S.SUM_PRICES });
    write(root, { 'lib/new.mjs': S.PARSE_ROWS });
    const r = await run(root, added('lib/new.mjs'));
    assert.equal(r.state, 'findings');
    assert.deepEqual(bPaths(r), ['old.mjs']);
    assert.equal(r.pairs[0].identical, true);
    assert.equal(r.pairs[0].a.path, 'lib/new.mjs');
  });

  it('finds a renamed and an edited copy, orders them, and leaves unrelated code alone', async () => {
    const root = repo({ 'a.mjs': S.PARSE_ROWS, 'd.mjs': S.SUM_PRICES, 'e.mjs': S.FORMAT_DATE });
    write(root, { 'c.mjs': S.PARSE_ROWS_RENAMED, 'b.mjs': S.READ_TABLE });
    const r = await run(root, added('c.mjs', 'b.mjs'));
    const fromC = r.pairs.filter((p) => p.a.path === 'c.mjs').map((p) => p.b.path);
    assert.ok(fromC.includes('a.mjs'));
    assert.ok(r.pairs.every((p) => !['d.mjs', 'e.mjs'].includes(p.b.path)), 'unrelated functions are never selected');
    assert.ok(r.pairs.some((p) => p.a.path === 'b.mjs' && p.b.path === 'a.mjs' && !p.identical));
    assert.deepEqual(r.pairs.map((p) => p.overlap), [...r.pairs.map((p) => p.overlap)].sort((x, y) => y - x));
    assert.equal(r.coverage.unmeasured, false);
  });

  it('a repo with no other symbols is clean, and complete', async () => {
    const root = repo({ 'only.mjs': S.PARSE_ROWS });
    write(root, { 'only.mjs': S.PARSE_ROWS.replace('rows.push(cells)', 'rows.push(cells, 1)') });
    const r = await run(root, modified('only.mjs'));
    assert.equal(r.state, 'clean');
    assert.equal(r.coverage.unmeasured, false);
  });
});

describe('what counts as a changed function', () => {
  it('an unchanged function is not a probe, and then the repo is never listed', async () => {
    const root = repo({ 'a.mjs': S.PARSE_ROWS });
    write(root, { 'a.mjs': `// a comment only\n${S.PARSE_ROWS}` });
    let listed = 0;
    const r = await run(root, modified('a.mjs'), { adapters: { async loadSymbols() { listed++; throw new Error('must not list'); } } });
    assert.equal(r.state, 'clean');
    assert.equal(listed, 0);
  });

  it('a docs-only change never parses or lists anything', async () => {
    const root = repo({ 'README.md': '# x\n' });
    let touched = 0;
    const r = await run(root, modified('README.md'), { adapters: { async loadFileSymbols() { touched++; }, async loadSymbols() { touched++; } } });
    assert.equal(r.state, 'clean');
    assert.equal(touched, 0);
  });

  it('a body edit makes the function a probe (control for the unchanged case)', async () => {
    const root = repo({ 'a.mjs': S.PARSE_ROWS, 'b.mjs': S.PARSE_ROWS_RENAMED.replace('parseRows', 'parseOther') });
    write(root, { 'a.mjs': S.PARSE_ROWS.replace('rows.push(cells)', 'rows.push(cells, 1)') });
    const r = await run(root, modified('a.mjs'));
    assert.equal(r.state, 'findings');
    assert.equal(r.pairs[0].a.path, 'a.mjs');
  });

  it('an unsafe base revision is refused first', async () => {
    const r = await runDuplicationAnalysis({ repoRoot: '/nope', changedFiles: added('a.mjs'), auditBaseCommit: '--upload-pack=x y' });
    assert.equal(r.state, 'unavailable');
    assert.match(r.reason, /unsafe auditBaseCommit/);
  });

  it('isEligibleChange: JS/TS that is not deleted and not on the exclusion list', () => {
    assert.equal(isEligibleChange({ status: 'added', currentPath: 'a.mjs' }), true);
    assert.equal(isEligibleChange({ status: 'deleted', currentPath: 'a.mjs' }), false);
    assert.equal(isEligibleChange({ status: 'added', currentPath: 'a.py' }), false);
    assert.equal(isEligibleChange({ status: 'added', currentPath: 'tests/arch-intent-adapter-java.test.mjs' }), false);
  });
});

describe('pair classes and size rules', () => {
  it('a test and production code → test-copies-production; two tests → test-helper; neither → production', () => {
    const at = (p) => ({ path: p });
    assert.equal(pairClassOf(at('tests/a.test.mjs'), at('src/b.mjs')), 'test-copies-production');
    assert.equal(pairClassOf(at('src/b.mjs'), at('tests/a.test.mjs')), 'test-copies-production');
    assert.equal(pairClassOf(at('tests/a.test.mjs'), at('tests/b.test.mjs')), 'test-helper');
    assert.equal(pairClassOf(at('src/a.mjs'), at('src/b.mjs')), 'production');
  });

  describe('isReportablePair — the one rule for what may be reported', () => {
    const sym = (path, tokenCount, lines = 10) => ({ path, tokenCount, startLine: 1, endLine: lines });
    it('production identical pairs need 45 tokens on each side', () => {
      assert.equal(IDENTICAL_MIN_TOKENS, 45);
      assert.equal(isReportablePair(sym('src/a.mjs', 44), sym('src/b.mjs', 90), { identical: true }), false);
      assert.equal(isReportablePair(sym('src/a.mjs', 90), sym('src/b.mjs', 44), { identical: true }), false);
      assert.equal(isReportablePair(sym('src/a.mjs', 45), sym('src/b.mjs', 45), { identical: true }), true);
      assert.equal(isReportablePair(sym('tests/a.test.mjs', 45), sym('src/b.mjs', 45), { identical: true }), true);
      assert.equal(isReportablePair(sym('tests/a.test.mjs', 44), sym('src/b.mjs', 90), { identical: true }), false);
    });
    it('a similar pair with at least one production file is unaffected by the token rule', () => {
      assert.equal(isReportablePair(sym('src/a.mjs', 5), sym('src/b.mjs', 5), { identical: false }), true);
      assert.equal(isReportablePair(sym('tests/a.test.mjs', 5), sym('src/b.mjs', 5), { identical: false }), true);
    });
    it('two test files: identical only, 6+ lines, whatever the tokens', () => {
      assert.equal(isReportablePair(sym('tests/a.test.mjs', 10, 6), sym('tests/b.test.mjs', 10, 6), { identical: true }), true);
      assert.equal(isReportablePair(sym('tests/a.test.mjs', 500, 5), sym('tests/b.test.mjs', 500, 9), { identical: true }), false);
      assert.equal(isReportablePair(sym('tests/a.test.mjs', 500, 50), sym('tests/b.test.mjs', 500, 50), { identical: false }), false);
    });
  });

  it('two test files that are merely similar are never selected, even when one copy was just edited', async () => {
    const root = repo({ 'tests/a.test.mjs': S.PARSE_ROWS, 'tests/keep.test.mjs': S.SUM_PRICES });
    write(root, { 'tests/b.test.mjs': S.READ_TABLE });
    assert.deepEqual((await run(root, added('tests/b.test.mjs'))).pairs, []);
    write(root, { 'tests/a.test.mjs': S.PARSE_ROWS.replace('rows.push(cells)', 'rows.push(cells, 1)') });
    assert.deepEqual((await run(root, modified('tests/a.test.mjs'))).pairs, [], 'an edit does not bring it back');
    // control: the same similar pair with a production side is selected
    const prod = repo({ 'src/a.mjs': S.PARSE_ROWS });
    write(prod, { 'tests/b.test.mjs': S.READ_TABLE });
    assert.equal((await run(prod, added('tests/b.test.mjs'))).pairs.length, 1);
  });

  let seen = 0;
  it('an identical production pair of 25-44 tokens is not selected; a 45+ one is (control)', async () => {
    const MID = (name) => `export function ${name}(input) {\n  const out = [];\n  for (const ln of input.split('\\n')) out.push(ln.trim());\n  return out;\n}\n`;
    const root = repo({ 'src/x.mjs': MID('lines') });
    write(root, { 'src/y.mjs': MID('lines') });
    const probe = await run(root, added('src/y.mjs'), { adapters: { async loadFileSymbols(...args) { const r = await (await import('../scripts/lib/symbol-index/lookalike-corpus.mjs')).loadFileSymbols(...args); seen = r.symbols[0]?.tokenCount; return r; } } });
    assert.ok(seen >= 25 && seen < 45, `fixture is mid-sized (${seen} tokens)`);
    assert.deepEqual(probe.pairs, []);
    const root2 = repo({ 'src/x.mjs': S.PARSE_ROWS });
    write(root2, { 'src/y.mjs': S.PARSE_ROWS });
    const big = await run(root2, added('src/y.mjs'));
    assert.equal(big.pairs.length, 1);
    assert.ok(big.pairs[0].a.tokenCount >= 45 && big.pairs[0].identical);
  });

  const SMALL = (n) => `export function helper${n}() {\n  const a = 1;\n  const b = 2;\n  const c = 3;\n  return a;\n}\n`;
  const SMALL_SAME = (name) => SMALL('').replace('helper()', `${name}()`);

  it('a small identical pair: left out between production files, kept between two test files (6 lines)', async () => {
    const root = repo({ 'src/x.mjs': SMALL_SAME('same'), 'tests/x.test.mjs': SMALL_SAME('same') });
    write(root, { 'src/y.mjs': SMALL_SAME('same'), 'tests/y.test.mjs': SMALL_SAME('same') });
    const prod = await run(root, added('src/y.mjs'));
    assert.deepEqual(prod.pairs.filter((p) => p.b.path.startsWith('src/')), [], 'under 25 tokens, production');
    const tests = await run(root, added('tests/y.test.mjs'));
    const hit = tests.pairs.find((p) => p.b.path === 'tests/x.test.mjs');
    assert.ok(hit, 'two test files, 6 lines');
    assert.equal(hit.pairClass, 'test-helper');
    assert.ok(hit.a.tokenCount < 25 && hit.a.endLine - hit.a.startLine + 1 >= 6);
  });

  it('a 5-line identical pair of two test files is left out', async () => {
    const five = 'export function tiny() {\n  const a = 1;\n  const b = 2;\n  return a + b;\n}\n';
    const root = repo({ 'tests/x.test.mjs': five });
    write(root, { 'tests/y.test.mjs': five });
    assert.deepEqual((await run(root, added('tests/y.test.mjs'))).pairs, []);
  });
});

describe('justification pragmas', () => {
  const PRAGMA = (file, name) => `// @duplicate-justification: target=${file}:${name} reason=separate runtime\n`;
  const probe = (head = '') => `${head}${S.PARSE_ROWS_RENAMED.replace('parseRows', 'probeRows')}`;

  it('a pragma on the changed side suppresses that pair; without it the pair is reported (control)', async () => {
    const root = repo({ 'a.mjs': S.PARSE_ROWS });
    write(root, { 'p.mjs': probe() });
    assert.equal((await run(root, added('p.mjs'))).pairs.length, 1);
    write(root, { 'p.mjs': probe(PRAGMA('a.mjs', 'parseRows')) });
    const r = await run(root, added('p.mjs'));
    assert.equal(r.state, 'clean');
  });

  it('a pragma on the OTHER side naming the changed function suppresses it too', async () => {
    const root = repo({ 'a.mjs': PRAGMA('p.mjs', 'probeRows') + S.PARSE_ROWS });
    write(root, { 'p.mjs': probe() });
    assert.equal((await run(root, added('p.mjs'))).state, 'clean');
  });

  it('suppresses only its own pair: another look-alike of the same function is still reported', async () => {
    const root = repo({ 'a.mjs': S.PARSE_ROWS, 'z.mjs': S.PARSE_ROWS_RENAMED.replace('parseRows', 'parseZ') });
    write(root, { 'p.mjs': probe(PRAGMA('a.mjs', 'parseRows')) });
    const r = await run(root, added('p.mjs'));
    assert.deepEqual(bPaths(r), ['z.mjs']);
  });

  it('a pragma on the match side does not hide it when it names a different symbol', async () => {
    const root = repo({ 'a.mjs': PRAGMA('other.mjs', 'other') + S.PARSE_ROWS });
    write(root, { 'p.mjs': probe() });
    assert.equal((await run(root, added('p.mjs'))).pairs.length, 1);
  });

  it('a copy edited since the base is reviewed despite the pragma, and says it diverged', async () => {
    // Base: the two were identical. Now only this copy is edited, and it carries a pragma naming the other.
    const root = repo({ 'a.mjs': S.PARSE_ROWS, 'p.mjs': S.PARSE_ROWS.replace('parseRows', 'probeRows') });
    const edited = S.PARSE_ROWS.replace('parseRows', 'probeRows').replace('rows.push(cells)', 'rows.push(cells.slice(0, 3))\n    rows.length;');
    write(root, { 'p.mjs': PRAGMA('a.mjs', 'parseRows') + edited });
    const r = await run(root, modified('p.mjs'));
    assert.equal(r.pairs.length, 1);
    assert.equal(r.pairs[0].diverged, true);
    // control: an unedited-by-base copy with the same pragma is suppressed (an ADDED function has no base)
    const fresh = repo({ 'a.mjs': S.PARSE_ROWS });
    write(fresh, { 'q.mjs': PRAGMA('a.mjs', 'parseRows') + S.PARSE_ROWS.replace('parseRows', 'qRows').replace('rows.push(cells)', 'rows.push(cells, 2)') });
    assert.equal((await run(fresh, added('q.mjs'))).pairs.length, 0);
  });

  it('diverged is false for a pair when the base never looked like the match', async () => {
    const root = repo({ 'a.mjs': S.PARSE_ROWS, 'p.mjs': S.SUM_PRICES.replace('sumPrices', 'probeRows') });
    write(root, { 'p.mjs': S.PARSE_ROWS_RENAMED.replace('parseRows', 'probeRows') });
    const r = await run(root, modified('p.mjs'));
    assert.equal(r.pairs.length, 1);
    assert.equal(r.pairs[0].diverged, false);
  });

  describe('an orphaned pragma is one whose target is really gone', () => {
    const orphaned = async (files, target) => {
      const root = repo({ 'keep.mjs': S.SUM_PRICES, ...files });
      write(root, { 'p.mjs': probe(PRAGMA(...target)) });
      return (await run(root, added('p.mjs'))).deterministicFindings.map((f) => f.type);
    };
    it('file missing from the working tree: orphaned', async () => {
      assert.deepEqual(await orphaned({}, ['gone.mjs', 'parseRows']), ['orphaned-pragma']);
    });
    it('file present and never names the symbol: orphaned', async () => {
      assert.deepEqual(await orphaned({ 'a.mjs': S.SUM_PRICES }, ['a.mjs', 'parseRows']), ['orphaned-pragma']);
    });
    it('a substring is not the name (whole word only): orphaned', async () => {
      assert.deepEqual(await orphaned({ 'a.mjs': 'export const parseRowsLater = 1;\n' }, ['a.mjs', 'parseRows']), ['orphaned-pragma']);
    });
    it('a constant, a method, and a thin delegate are not orphaned', async () => {
      assert.deepEqual(await orphaned({ 'a.mjs': 'export const LIMITS = { a: 1, b: 2 };\n' }, ['a.mjs', 'LIMITS']), []);
      assert.deepEqual(await orphaned({ 'a.mjs': 'export class Box {\n  parseRows(x) { return x.split(","); }\n}\n' }, ['a.mjs', 'parseRows']), []);
      assert.deepEqual(await orphaned({ 'a.mjs': 'import { real } from "./r.mjs";\nexport function wrap(x) { return real(x); }\n' }, ['a.mjs', 'wrap']), []);
    });
    it('a target the policy excludes, or in a non-JS file, is not orphaned', async () => {
      assert.deepEqual(await orphaned({ 'tests/arch-intent-adapter-java.test.mjs': 'export function fixtureOnly() {}\n' }, ['tests/arch-intent-adapter-java.test.mjs', 'fixtureOnly']), []);
      assert.deepEqual(await orphaned({ 'tool.py': 'def parse_rows(x):\n  return x\n' }, ['tool.py', 'parse_rows']), []);
      assert.deepEqual(await orphaned({ 'notes.md': 'nothing here\n' }, ['notes.md', 'parseRows']), [], 'refused by the extension allowlist: unknown, not gone');
    });
    it('a sensitive or repo-escaping target is not orphaned and is never read', async () => {
      assert.deepEqual(await orphaned({ 'secrets/key.mjs': 'export const x = 1;\n' }, ['secrets/key.mjs', 'nothing']), []);
      assert.deepEqual(await orphaned({}, ['../outside.mjs', 'parseRows']), []);
    });
    it('a target file that cannot be read is not orphaned', async () => {
      const root = repo({ 'keep.mjs': S.SUM_PRICES, 'a.mjs': S.SUM_PRICES });
      write(root, { 'p.mjs': probe(PRAGMA('a.mjs', 'parseRows')) });
      const r = await run(root, added('p.mjs'), { adapters: { findNameInFile: () => ({ status: 'unknown' }) } });
      assert.deepEqual(r.deterministicFindings, []);
    });
  });

  it('a target that no longer exists is orphaned; one that exists but is not a match is not', async () => {
    const root = repo({ 'a.mjs': S.PARSE_ROWS, 'keep.mjs': S.SUM_PRICES });
    write(root, { 'p.mjs': probe(PRAGMA('gone.mjs', 'parseRows')) });
    let r = await run(root, added('p.mjs'));
    assert.deepEqual(r.deterministicFindings.map((f) => [f.type, f.target.file]), [['orphaned-pragma', 'gone.mjs']]);
    write(root, { 'p.mjs': probe(PRAGMA('keep.mjs', 'sumPrices')) });
    r = await run(root, added('p.mjs'));
    assert.deepEqual(r.deterministicFindings, []);
    assert.equal(r.pairs.length, 1, 'the real look-alike is still reviewed');
  });
});

describe('limits and gaps are visible', () => {
  const variant = (i) => S.PARSE_ROWS.replace('parseRows', `load${i}`).replace('rows.push(cells)', `rows.push(cells, ${i})`);
  const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}.mjs`, variant(i)]));

  it('too many changed functions: the count left out is reported and the wave is unmeasured', async () => {
    const root = repo({ 'base.mjs': S.PARSE_ROWS });
    write(root, many(4));
    const r = await run(root, added('m0.mjs', 'm1.mjs', 'm2.mjs', 'm3.mjs'), { searchOptions: { maxProbes: 2 } });
    assert.equal(r.coverage.omitted.probes, 2);
    assert.equal(r.coverage.unmeasured, true);
  });

  it('too many pairs: the count past the limit is reported', async () => {
    const root = repo({ 'base.mjs': S.PARSE_ROWS });
    write(root, many(4));
    const r = await run(root, added('m0.mjs', 'm1.mjs', 'm2.mjs', 'm3.mjs'), { searchOptions: { maxPairs: 3, maxPerProbe: 10 } });
    assert.equal(r.pairs.length, 3);
    assert.ok(r.coverage.omitted.pairs > 0 && r.coverage.unmeasured);
  });

  it('a strong fourth match is counted', async () => {
    const root = repo({ ...many(5), 'base.mjs': S.PARSE_ROWS });
    write(root, { 'probe.mjs': S.PARSE_ROWS.replace('parseRows', 'probeAll') });
    const r = await run(root, added('probe.mjs'));
    assert.equal(r.pairs.length, 3);
    assert.ok(r.coverage.omitted.strongMatches >= 1);
    assert.equal(r.coverage.unmeasured, true);
  });

  it('control: within every limit nothing is unmeasured', async () => {
    const root = repo({ 'base.mjs': S.PARSE_ROWS });
    write(root, { 'probe.mjs': S.PARSE_ROWS.replace('parseRows', 'probeAll') });
    const r = await run(root, added('probe.mjs'));
    assert.deepEqual(r.coverage.omitted, { probes: 0, pairs: 0, strongMatches: 0 });
    assert.equal(r.coverage.unmeasured, false);
  });

  it('an oversized file in the repo is a gap: unmeasured with the number, even with no pair', async () => {
    const root = repo({ 'big.mjs': `export const data = '${'x'.repeat(600 * 1024)}';\n`, 'keep.mjs': S.SUM_PRICES });
    write(root, { 'p.mjs': S.FORMAT_DATE });
    const r = await run(root, added('p.mjs'));
    assert.equal(r.state, 'clean');
    assert.equal(r.coverage.gaps, 1);
    assert.equal(r.coverage.unmeasured, true);
  });

  it('a changed file that cannot be read is a gap too, and does not stop the rest', async () => {
    const root = repo({ 'keep.mjs': S.SUM_PRICES });
    write(root, { 'big.mjs': `export const data = '${'x'.repeat(600 * 1024)}';\n` });
    const r = await run(root, added('big.mjs'));
    assert.equal(r.state, 'clean');
    assert.equal(r.coverage.gaps, 1);
    assert.equal(r.coverage.unmeasured, true);
  });

  it('a changed oversized file is one gap, not two, when the corpus walk also meets it', async () => {
    const root = repo({ 'base.mjs': S.PARSE_ROWS });
    write(root, { 'big.mjs': `export const data = '${'x'.repeat(600 * 1024)}';\n`, 'probe.mjs': S.PARSE_ROWS.replace('parseRows', 'probeAll') });
    const r = await run(root, added('big.mjs', 'probe.mjs'));
    assert.ok(r.pairs.length > 0, 'the corpus was walked: probe.mjs has a candidate');
    assert.equal(r.coverage.gaps, 1);
    assert.equal(r.coverage.unmeasured, true);
  });

  it('a policy exclusion (sensitive path) is counted but is not a gap', async () => {
    const root = repo({ 'keep.mjs': S.SUM_PRICES });
    write(root, { 'secrets/key.mjs': S.PARSE_ROWS });
    const r = await run(root, added('secrets/key.mjs'));
    assert.equal(r.state, 'clean');
    assert.equal(r.coverage?.unmeasured ?? false, false);
  });
});

describe('sensitive code never enters the corpus', () => {
  it('a copy under a sensitive path is not matched, and its text is read by nobody', async () => {
    const root = repo({ 'secrets/key.mjs': S.PARSE_ROWS, 'keep.mjs': S.SUM_PRICES });
    write(root, { 'p.mjs': S.PARSE_ROWS_RENAMED.replace('parseRows', 'probeRows') });
    const r = await run(root, added('p.mjs'));
    assert.equal(r.state, 'clean');
    // control: the same copy under an ordinary path is found
    write(root, { 'ok/key.mjs': S.PARSE_ROWS });
    assert.equal((await run(root, added('p.mjs'))).pairs.length, 1);
  });

  it('the test-fixture exclusion applies to both sides', async () => {
    const root = repo({ 'tests/arch-intent-adapter-java.test.mjs': S.PARSE_ROWS });
    write(root, { 'p.mjs': S.PARSE_ROWS_RENAMED.replace('parseRows', 'probeRows') });
    assert.equal((await run(root, added('p.mjs'))).state, 'clean');
  });
});

describe('failure codes are a closed list and never carry the raw message', () => {
  const sym = { path: 'a.mjs', name: 'foo', kind: 'function', startLine: 1, endLine: 9, signatureHash: 'h', tokenCount: 30, tokens: ['x'], words: [], calls: [], identity: 'i', justification: null, excerpt: '' };
  const okFile = async () => ({ status: 'ok', symbols: [sym] });
  const secret = 'ENOENT C:\\Users\\me\\.env key=sk-123';

  it('GIT_SHOW_FAILED, ENUMERATION_FAILED, INTERNAL and PARSER_UNAVAILABLE are each reachable', async () => {
    const cases = {
      GIT_SHOW_FAILED: { loadFileSymbols: okFile, gitShowAtRevision: async () => ({ ok: false, error: { code: 'WORKING_TREE_UNREADABLE', message: secret } }) },
      ENUMERATION_FAILED: { loadFileSymbols: okFile, loadSymbols: async () => { throw new Error(secret); } },
      INTERNAL: { loadFileSymbols: async () => { throw new TypeError(secret); } },
    };
    for (const [code, adapters] of Object.entries(cases)) {
      const r = await run('/repo', [{ status: code === 'GIT_SHOW_FAILED' ? 'modified' : 'added', currentPath: 'a.mjs' }], { adapters });
      assert.equal(r.state, 'failed', code);
      assert.equal(r.code, code);
      assert.ok(!JSON.stringify(r).includes('sk-123') && !JSON.stringify(r).includes('Users'), `${code}: the message stays out of the report`);
    }
    const parser = await run('/repo', added('a.mjs'), { adapters: { loadFileSymbols: async () => { throw Object.assign(new Error(secret), { code: 'PARSER_UNAVAILABLE' }); } } });
    assert.deepEqual([parser.state, parser.code], ['unavailable', 'PARSER_UNAVAILABLE']);
    assert.deepEqual([...DETECTOR_FAILURE_CODES].sort(), ['ENUMERATION_FAILED', 'GIT_SHOW_FAILED', 'INTERNAL', 'PARSER_UNAVAILABLE']);
  });

  it('a path that did not exist at the base is "no base side", not a failure', async () => {
    const r = await run('/repo', [{ status: 'modified', currentPath: 'a.mjs' }], {
      adapters: { loadFileSymbols: okFile, loadSymbols: async () => ({ symbols: [sym], excluded: 0, gaps: [], degraded: false }), gitShowAtRevision: async () => ({ ok: false, error: { code: 'BAD_REVISION', message: 'x' } }) },
    });
    assert.equal(r.state, 'clean');
  });

  it('a degraded ownership scan is noted for the verdict', async () => {
    _resetDegradedScanNotes();
    await run('/repo', added('a.mjs'), { adapters: { loadFileSymbols: okFile, loadSymbols: async () => ({ symbols: [sym], excluded: 0, gaps: [], degraded: 'git exit 128' }) } });
    assert.deepEqual(degradedScanNotesSoFar(), ['git exit 128']);
    _resetDegradedScanNotes();
  });
});

describe('no store, provider or subprocess', () => {
  it('the detector, the review stage and the search core import none of them', () => {
    const files = ['scripts/lib/audit/duplication-detector.mjs', 'scripts/lib/audit/duplication-review.mjs', 'scripts/lib/symbol-index/lookalike-corpus.mjs', 'scripts/lib/symbol-index/lookalike-search.mjs'];
    const banned = /learning-store|neighbourhood-query|embed-text|provider-availability|subprocess\.mjs|files-manifest|child_process|child-process/;
    for (const f of files) {
      const imports = fs.readFileSync(f, 'utf8').split('\n').filter((l) => /^import\b|\bimport\(/.test(l));
      assert.ok(imports.length > 0, `${f}: the check sees its imports (vacuous-pass guard)`);
      assert.deepEqual(imports.filter((l) => banned.test(l)), [], f);
    }
  });

  it('the search core does not reach the audit layer, and does not name its concerns', () => {
    for (const f of ['scripts/lib/symbol-index/lookalike-corpus.mjs', 'scripts/lib/symbol-index/lookalike-search.mjs']) {
      const text = fs.readFileSync(f, 'utf8');
      assert.doesNotMatch(text, /from '[^']*\/audit\//, f);
      assert.doesNotMatch(text, /\b(LLM|finding|exit code|audit)\b/i, f);
    }
  });
});

describe('the old path of a renamed file is classified before git is asked for it', () => {
  const sym = { path: 'a.mjs', name: 'foo', kind: 'function', startLine: 1, endLine: 9, signatureHash: 'h', tokenCount: 60, tokens: ['x'], words: [], calls: [], identity: 'i', justification: null, excerpt: '' };
  const run1 = async (previousPath) => {
    let asked = 0;
    const r = await runDuplicationAnalysis({
      repoRoot: '/repo', auditBaseCommit: 'HEAD', changedFiles: [{ status: 'renamed', currentPath: 'a.mjs', previousPath }],
      adapters: {
        async loadFileSymbols() { return { status: 'ok', symbols: [sym] }; },
        async loadSymbols() { return { symbols: [sym], excluded: 0, gaps: [], degraded: false }; },
        async gitShowAtRevision() { asked++; return { ok: true, content: 'export function foo() {}' }; },
        async parseSymbols() { return []; },
      },
    });
    return { r, asked };
  };
  it('a sensitive old path is never handed to git; the file is a gap, so the wave is unmeasured', async () => {
    for (const old of ['secrets/old.mjs', '.env.production', 'config/credentials.json']) {
      const { r, asked } = await run1(old);
      assert.equal(asked, 0, old);
      assert.equal(r.coverage.gaps, 1, old);
      assert.equal(r.coverage.unmeasured, true, old);
    }
  });
  it('control: an ordinary old path is read, and is no gap', async () => {
    const { r, asked } = await run1('src/old.mjs');
    assert.equal(asked, 1);
    assert.equal(r.coverage.gaps, 0);
  });
});

describe('a base file with a syntax error is a gap, not a clean base', () => {
  it('the base side counts as a gap, so the wave is unmeasured', async () => {
    const root = repo({ 'a.mjs': 'export function foo(a) {\n  const b = ;\n  return b;\n}\n', 'keep.mjs': S.SUM_PRICES });
    write(root, { 'a.mjs': S.PARSE_ROWS });
    const r = await run(root, modified('a.mjs'));
    assert.equal(r.coverage.gaps, 1);
    assert.equal(r.coverage.unmeasured, true);
  });
});

describe('eligibility is one predicate', () => {
  it('drift-exempt and query-excluded files are not eligible; a plain one is', () => {
    const e = (p) => isEligibleChange({ status: 'modified', currentPath: p });
    assert.equal(e('scripts/lib/agents-md-ablation/x.mjs'), false);
    assert.equal(e('tests/fixtures/anchor-contract/files/x.mjs'), false);
    assert.equal(e('tests/arch-intent-adapter-java.test.mjs'), false);
    assert.equal(e('scripts/lib/rng.mjs'), true);
  });
  it('a change holding only exempt files reaches the analysis as nothing to examine', async () => {
    const r = await runDuplicationAnalysis({ repoRoot: '/repo', auditBaseCommit: 'HEAD', changedFiles: [{ status: 'modified', currentPath: 'scripts/lib/agents-md-ablation/x.mjs' }], adapters: { loadFileSymbols: async () => { throw new Error('must not read'); } } });
    assert.equal(r.state, 'clean');
  });
});

describe('detector error text is redacted', () => {
  it('a key-shaped string in a failure never reaches stderr', async () => {
    const captureStderr = async (fn) => {
      const orig = process.stderr.write.bind(process.stderr);
      let text = '';
      process.stderr.write = (c) => { text += String(c); return true; };
      try { return { res: await fn(), text }; } finally { process.stderr.write = orig; }
    };
    // Built at run time: no secret-shaped literal is committed.
    const fakeKey = () => `${'AKIA'}${'ABCDEFGHIJKLMNOP'}`;
    
    const key = fakeKey();
    const { text, res } = await captureStderr(() => runDuplicationAnalysis({ repoRoot: '/repo', auditBaseCommit: 'HEAD', changedFiles: [{ status: 'added', currentPath: 'a.mjs' }], adapters: { loadFileSymbols: async () => { throw new Error(`boom ${key}`); } } }));
    assert.equal(res.state, 'failed');
    assert.match(text, /failed:/, 'vacuous-pass guard');
    assert.ok(!text.includes(key));
  });
});

// ── The repo's own skip list (docs/plans/duplication-skip-paths.md §9 items 3–6) ──
describe('a repo skip list (.audit-loop/duplication-skip.json)', () => {
  const REASON = 'Translation string tables: no functions to compare.';
  const rule = (p) => ({ path: p, reason: REASON });
  const skipFile = (skip) => ({ '.audit-loop/duplication-skip.json': JSON.stringify({ schemaVersion: 1, skip }) });
  const BIG = `export const en = {};\n${'// padding\n'.repeat(60000)}`; // ~660 KB, over the 500 KB read limit
  const base = (extra = {}) => ({ 'old.mjs': S.PARSE_ROWS, 'src/i18n/en.ts': BIG, ...extra });

  it('an oversized file under a rule is skipped, not a gap, and the wave is not unmeasured (control: without the rule it is a gap)', async () => {
    const withRule = repo(base(skipFile([rule('src/i18n/*.ts')])));
    write(withRule, { 'lib/new.mjs': S.PARSE_ROWS });
    const r = await run(withRule, added('lib/new.mjs'));
    assert.equal(r.state, 'findings', 'the real pair is still found');
    assert.equal(r.coverage.gaps, 0);
    assert.equal(r.coverage.unmeasured, false);
    assert.equal(r.coverage.skipped, 1);
    assert.deepEqual(r.coverage.skipRules, [{ path: 'src/i18n/*.ts', reason: REASON, fileCount: 1, files: ['src/i18n/en.ts'], truncated: false }]);
    assert.deepEqual(r.coverage.skipProblems, []);
    assert.equal(r.coverage.skipScope, 'repo');
    assert.equal(r.coverage.staleChecked, true);
    assert.equal(r.coverage.skipConfig.path, '.audit-loop/duplication-skip.json');
    assert.equal(r.coverage.skipConfig.gitState, 'committed');
    assert.match(r.coverage.skipConfig.sha256, /^[0-9a-f]{64}$/);
    assert.ok(r.coverage.excluded >= 1, 'excluded still includes rule skips');

    const without = repo(base());
    write(without, { 'lib/new.mjs': S.PARSE_ROWS });
    const c = await run(without, added('lib/new.mjs'));
    assert.equal(c.coverage.gaps, 1);
    assert.equal(c.coverage.unmeasured, true);
    assert.equal(c.coverage.skipped, 0);
    assert.deepEqual(c.coverage.skipRules, []);
    assert.equal(c.coverage.skipConfig.gitState, 'absent');
  });

  it('a file both changed and in the walk counts once, and two overlapping rules each list it', async () => {
    const root = repo(base(skipFile([rule('src/i18n/*.ts'), rule('src/**/en.ts')])));
    write(root, { 'lib/new.mjs': S.PARSE_ROWS, 'src/i18n/en.ts': `${BIG}// edited\n` });
    const r = await run(root, added('lib/new.mjs', 'src/i18n/en.ts'));
    assert.equal(r.coverage.skipped, 1);
    assert.deepEqual(r.coverage.skipRules.map((x) => x.files), [['src/i18n/en.ts'], ['src/i18n/en.ts']]);
    assert.equal(r.coverage.gaps, 0);
  });

  it('a file a rule matches but a built-in list already excludes is not counted as skipped, yet counts as a hit', async () => {
    const root = repo({
      'old.mjs': S.PARSE_ROWS,
      'scripts/lib/agents-md-ablation/x.mjs': S.SUM_PRICES,
      ...skipFile([rule('scripts/lib/agents-md-ablation/*.mjs')]),
    });
    write(root, { 'lib/new.mjs': S.PARSE_ROWS });
    const r = await run(root, added('lib/new.mjs'));
    assert.equal(r.coverage.skipped, 0);
    assert.deepEqual(r.coverage.skipRules[0].files, ['scripts/lib/agents-md-ablation/x.mjs']);
  });

  it('reach: a changed function in a skipped file is never a candidate, and a skipped file is never in the corpus (control: no rule finds both)', async () => {
    const files = { 'gen/big.mjs': S.PARSE_ROWS, 'keep.mjs': S.SUM_PRICES };
    const withRule = repo({ ...files, ...skipFile([rule('gen/*.mjs')]) });
    write(withRule, { 'gen/big.mjs': S.PARSE_ROWS.replace('rows.push(cells)', 'rows.push(cells, 1)') });
    const asProbe = await run(withRule, modified('gen/big.mjs'));
    assert.equal(asProbe.state, 'clean');
    assert.deepEqual(asProbe.pairs, []);

    write(withRule, { 'lib/new.mjs': S.PARSE_ROWS });
    const asCorpus = await run(withRule, added('lib/new.mjs'));
    assert.deepEqual(asCorpus.pairs, [], 'the skipped copy is not compared against');

    const control = repo(files);
    write(control, { 'lib/new.mjs': S.PARSE_ROWS });
    assert.deepEqual(bPaths(await run(control, added('lib/new.mjs'))), ['gen/big.mjs']);
  });

  it('atomic: 2 good rules and 1 bad one apply none, the oversized file stays a gap, and the problem is reported', async () => {
    const root = repo(base(skipFile([rule('src/i18n/*.ts'), rule('other/*.ts'), rule('**')])));
    write(root, { 'lib/new.mjs': S.PARSE_ROWS });
    const r = await run(root, added('lib/new.mjs'));
    assert.equal(r.coverage.gaps, 1);
    assert.equal(r.coverage.skipped, 0);
    assert.equal(r.coverage.skipProblems.length, 1);
    assert.deepEqual(r.coverage.skipRules, []);
  });

  it('atomic: 51 good rules apply none', async () => {
    const many = Array.from({ length: 50 }, (_, i) => rule(`pkg${i}/gen.ts`)).concat(rule('src/i18n/*.ts'));
    const root = repo(base(skipFile(many)));
    write(root, { 'lib/new.mjs': S.PARSE_ROWS });
    const r = await run(root, added('lib/new.mjs'));
    assert.equal(r.coverage.gaps, 1);
    assert.equal(r.coverage.skipped, 0);
    assert.equal(r.coverage.skipProblems.length, 1);
  });

  it('staleness: a full walk where a rule matched nothing says so; a run with no candidate does not check', async () => {
    const full = repo({ 'old.mjs': S.PARSE_ROWS, ...skipFile([rule('nowhere/*.ts')]) });
    write(full, { 'lib/new.mjs': S.PARSE_ROWS });
    const r = await run(full, added('lib/new.mjs'));
    assert.equal(r.coverage.staleChecked, true);
    assert.deepEqual(r.coverage.skipRules[0].files, []);

    const none = repo({ 'a.mjs': S.PARSE_ROWS, ...skipFile([rule('nowhere/*.ts')]) });
    write(none, { 'a.mjs': `// a comment only\n${S.PARSE_ROWS}` });
    const q = await run(none, modified('a.mjs'));
    assert.equal(q.state, 'clean');
    assert.equal(q.coverage.staleChecked, false);
    assert.equal(q.coverage.skipScope, 'changed-files');
    assert.equal(q.coverage.skipped, 0);
  });

  it('a degraded walk is not a stale check and says so in its scope', async () => {
    _resetDegradedScanNotes();
    const root = repo({ 'old.mjs': S.PARSE_ROWS, ...skipFile([rule('nowhere/*.ts')]) });
    write(root, { 'lib/new.mjs': S.PARSE_ROWS });
    const r = await run(root, added('lib/new.mjs'), { adapters: { async loadSymbols() { return { symbols: [], excluded: 0, gaps: [], degraded: 'git could not say which files the repo owns' }; } } });
    _resetDegradedScanNotes();
    assert.equal(r.coverage.staleChecked, false);
    assert.equal(r.coverage.skipScope, 'repo-degraded');
  });

  it('the rule loader is an injected adapter: its rules, problems and provenance land in coverage', async () => {
    const root = repo({ 'old.mjs': S.PARSE_ROWS });
    write(root, { 'lib/new.mjs': S.PARSE_ROWS });
    const config = { path: '.audit-loop/duplication-skip.json', sha256: 'f'.repeat(64), gitState: 'differs-from-HEAD' };
    const r = await run(root, added('lib/new.mjs'), { adapters: { loadSkipRules: () => ({ rules: [rule('old.mjs')], problems: [], config }) } });
    assert.deepEqual(r.coverage.skipConfig, config);
    assert.deepEqual(r.coverage.skipRules.map((x) => x.files), [['old.mjs']]);
    assert.deepEqual(r.pairs, [], 'the injected rule took old.mjs out of the corpus');
    // a loader that reports a problem has its rules ignored even if it handed some back, and the problem lands in coverage
    const p = await run(root, added('lib/new.mjs'), { adapters: { loadSkipRules: () => ({ rules: [rule('old.mjs')], problems: ['heads-up'], config }) } });
    assert.deepEqual(p.coverage.skipProblems, ['heads-up']);
    assert.equal(p.pairs.length, 1, 'no rule applied');
  });

  it('a run whose changed files are all ineligible still reads the skip list and reports it, scoped to changed files', async () => {
    const root = repo({ 'README.md': '# x\n' });
    let loads = 0;
    const config = { path: '.audit-loop/duplication-skip.json', sha256: null, gitState: 'not-in-HEAD' };
    const r = await run(root, modified('README.md'), { adapters: { loadSkipRules: () => { loads++; return { rules: [], problems: ['entry 0: reason too short'], config }; } } });
    assert.equal(loads, 1);
    assert.equal(r.state, 'clean');
    assert.equal(r.coverage.unmeasured, false);
    assert.equal(r.coverage.gaps, 0);
    assert.equal(r.coverage.skipScope, 'changed-files');
    assert.equal(r.coverage.staleChecked, false);
    assert.deepEqual(r.coverage.skipProblems, ['entry 0: reason too short']);
    assert.deepEqual(r.coverage.skipConfig, config);
  });

  it('a run that changes only the skip list reports a broken list (real loader, no eligible source change)', async () => {
    const root = repo({ 'README.md': '# x\n' });
    write(root, { '.audit-loop/duplication-skip.json': JSON.stringify({ schemaVersion: 1, skip: [{ path: '**', reason: REASON }] }) });
    const r = await run(root, added('.audit-loop/duplication-skip.json'));
    assert.equal(r.state, 'clean');
    assert.equal(r.coverage.skipProblems.length, 1);
    assert.equal(r.coverage.skipConfig.gitState, 'not-in-HEAD');
  });
});
