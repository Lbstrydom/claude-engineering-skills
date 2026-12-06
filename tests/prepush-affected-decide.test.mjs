/**
 * @fileoverview The pure decision, config parser and vitest-output parsers behind scripts/prepush-affected-tests.mjs.
 * Every row of the plan's decision table (docs/plans/prepush-affected-tests.md) with its reason id.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parsePrepushTestsConfig, refusedVitestArg } from '../scripts/lib/prepush-affected/config.mjs';
import {
  decide, REASONS, isTestInert, parseNameStatusZ, resolveSelection, judgeRun, summaryLine, targetOf, recheckCheckout, headField,
  mergeReports,
} from '../scripts/lib/prepush-affected/decide.mjs';
import { parseListJson, parseRunReport, listArgs, runArgs, chunkFiles } from '../scripts/lib/prepush-affected/vitest-adapter.mjs';
import { alwaysRunFiles, alwaysRunUnmatched, candidateTests, mentionNeedles, mentionedTests, underFilters } from '../scripts/lib/prepush-affected/seeds.mjs';

const B = 'a'.repeat(40);
const H = 'b'.repeat(40);
const config = { ciSameHost: true, forceFullOn: ['package.json', 'tests/setup/**'], defaultBranches: ['main'] };
const facts = (over = {}) => ({
  config, forcedFull: false, range: { ok: true, base: B, head: H, trusted: true }, remoteRef: 'refs/heads/feat',
  publishedRefs: '1', checkoutHead: H, clean: true, changes: { ok: true, entries: [{ status: 'M', path: 'src/a.mjs' }] }, ...over,
});

describe('decide - first match wins, every non-affected row names its reason', () => {
  const rows = [
    ['forced', { forcedFull: true }, 'full', REASONS.FORCED_FULL],
    ['not declared', { config: { ...config, ciSameHost: false } }, 'full', REASONS.NOT_DECLARED],
    ['range failed', { range: { ok: false, reason: 'inference-forbidden' } }, 'full', REASONS.NO_PUSH_RANGE],
    ['range untrusted', { range: { ok: true, base: B, head: H, trusted: false } }, 'full', REASONS.NO_PUSH_RANGE],
    ['range head not a sha', { range: { ok: true, base: B, head: 'HEAD', trusted: true } }, 'full', REASONS.NO_PUSH_RANGE],
    ['no remote ref', { remoteRef: undefined }, 'full', REASONS.UNKNOWN_TARGET_REF],
    ['empty remote ref', { remoteRef: '' }, 'full', REASONS.UNKNOWN_TARGET_REF],
    ['tag', { remoteRef: 'refs/tags/v1' }, 'full', REASONS.UNKNOWN_TARGET_REF],
    ['ref with a space', { remoteRef: 'refs/heads/a b' }, 'full', REASONS.UNKNOWN_TARGET_REF],
    ['main', { remoteRef: 'refs/heads/main' }, 'full', REASONS.PUSHES_DEFAULT],
    ['count 2', { publishedRefs: '2' }, 'full', REASONS.REF_COUNT],
    ['count 0', { publishedRefs: '0' }, 'full', REASONS.REF_COUNT],
    ['count missing', { publishedRefs: undefined }, 'full', REASONS.REF_COUNT],
    ['count " 1"', { publishedRefs: ' 1' }, 'full', REASONS.REF_COUNT],
    ['head not checked out', { checkoutHead: B }, 'full', REASONS.HEAD_NOT_CHECKED_OUT],
    ['rev-parse failed', { checkoutHead: null }, 'full', REASONS.HEAD_NOT_CHECKED_OUT],
    ['dirty', { clean: false }, 'full', REASONS.DIRTY],
    ['status failed', { clean: null }, 'full', REASONS.DIRTY],
    ['diff failed', { changes: { ok: false } }, 'full', REASONS.DIFF_FAILED],
    ['diff not computed', { changes: null }, 'full', REASONS.DIFF_FAILED],
    ['force-full glob', { changes: { ok: true, entries: [{ status: 'M', path: 'tests/setup/global.js' }] } }, 'full', REASONS.FORCE_FULL_PATH],
    ['deleted code', { changes: { ok: true, entries: [{ status: 'D', path: 'src/b.mjs' }, { status: 'M', path: 'src/a.mjs' }] } }, 'full', REASONS.DELETED_CODE],
    ['deleted doc is fine', { changes: { ok: true, entries: [{ status: 'D', path: 'docs/x.md' }] } }, 'none', REASONS.NO_CODE_CHANGED],
    ['docs only', { changes: { ok: true, entries: [{ status: 'M', path: 'README.md' }, { status: 'A', path: 'img.png' }] } }, 'none', REASONS.NO_CODE_CHANGED],
    ['empty range', { changes: { ok: true, entries: [] } }, 'none', REASONS.NO_CODE_CHANGED],
    ['code', {}, 'affected', null],
  ];
  for (const [name, over, mode, reason] of rows) {
    it(`${name} -> ${mode}${reason ? ` (${reason})` : ''}`, () => assert.deepEqual(decide(facts(over)), { mode, reason }));
  }
});

describe('isTestInert', () => {
  for (const p of ['README.md', 'docs/a.markdown', 'notes.txt', 'img.png', 'LICENSE']) it(`${p} is inert`, () => assert.equal(isTestInert(p), true));
  for (const p of ['a.json', 'a.yml', 'a.sql', 'a.html', 'a.css', 'a.mdx', 'src/a.mjs', 'Makefile2', 'weird']) {
    it(`${p} is test-affecting`, () => assert.equal(isTestInert(p), false));
  }
});

describe('parseNameStatusZ', () => {
  it('parses NUL pairs, keeping whitespace and tabs in paths', () => {
    assert.deepEqual(parseNameStatusZ('M\0src/a b.mjs\0D\0x\ty.js\0'), { ok: true, entries: [{ status: 'M', path: 'src/a b.mjs' }, { status: 'D', path: 'x\ty.js' }] });
  });
  it('empty output is an empty range', () => assert.deepEqual(parseNameStatusZ(''), { ok: true, entries: [] }));
  for (const [name, text] of [['odd count', 'M\0a\0D\0'], ['rename status', 'R100\0a\0'], ['empty path', 'M\0\0'], ['not a string', null]]) {
    it(`${name} is a failure`, () => assert.equal(parseNameStatusZ(text).ok, false));
  }
});

describe('selection, judgement and the summary', () => {
  it('selector failure and zero selected go full', () => {
    assert.equal(resolveSelection({ ok: false, reason: 'x' }).reason, REASONS.SELECTOR_FAILED);
    assert.equal(resolveSelection({ ok: true, files: [] }).reason, REASONS.NOTHING_SELECTED);
    assert.equal(resolveSelection({ ok: true, files: ['t/a.test.js'] }, { mentions: { ok: false, reason: 'r' } }).reason, REASONS.SELECTOR_FAILED);
    assert.equal(resolveSelection({ ok: true, files: [] }, { always: ['c/x.test.js'] }).reason, REASONS.NOTHING_SELECTED, 'alwaysRun alone is not a selection for a code change');
    assert.deepEqual(resolveSelection({ ok: true, files: [] }, { mentions: { ok: true, files: ['t/m.test.js'] }, always: ['c/x.test.js'] }).files, ['c/x.test.js', 't/m.test.js']);
    assert.deepEqual(resolveSelection({ ok: true, files: ['t/a.test.js'] }), { mode: 'affected', reason: null, files: ['t/a.test.js'] });
  });
  it('a pass needs exit 0 AND executed, passing tests AND (affected) the selected set', () => {
    const rep = (o) => ({ ok: true, total: 2, passed: 2, files: ['a', 'b'], ...o });
    assert.equal(judgeRun({ status: 0, report: rep() }, ['a', 'b']).verdict, 'pass');
    assert.equal(judgeRun({ status: 0, report: rep() }, null).verdict, 'pass');
    assert.equal(judgeRun({ status: 1, report: rep() }, null).verdict, 'fail');
    assert.equal(judgeRun({ status: 0, report: { ok: false, reason: 'x' } }, null).reason, REASONS.NO_TESTS_EXECUTED);
    assert.equal(judgeRun({ status: 0, report: rep({ total: 0, passed: 0 }) }, null).reason, REASONS.NO_TESTS_EXECUTED);
    assert.equal(judgeRun({ status: 0, report: rep({ passed: 0 }) }, null).reason, REASONS.NO_TESTS_EXECUTED);
    assert.equal(judgeRun({ status: 0, report: rep() }, ['a']).verdict, 'pass', 'an EXTRA executed file (vitest substring filter) is not a failure');
    assert.equal(judgeRun({ status: 0, report: rep() }, ['a', 'c']).reason, REASONS.NO_TESTS_EXECUTED, 'a selected file that did not run is');
  });
  it('mode none can never print pass', () => {
    assert.throws(() => summaryLine({ mode: 'none', reason: 'x', selected: 0, verdict: 'pass', target: 'head', head: '-' }));
    assert.equal(summaryLine({ mode: 'affected', reason: null, selected: 3, verdict: 'pass', target: 'head', head: 'abcdef12' }),
      'prepush-tests/v1 mode=affected reason=- selected=3 verdict=pass target=head head=abcdef12');
  });
  it('target is head only when every fact holds, independently of the row that decided', () => {
    assert.equal(targetOf(facts(), true, H), 'head');
    assert.equal(targetOf(facts({ remoteRef: 'refs/heads/main' }), true, H), 'head', 'a full run on main still tested the pushed head');
    assert.equal(targetOf(facts({ forcedFull: true, clean: false }), true, H), 'checkout');
    assert.equal(targetOf(facts(), false, H), 'checkout');
    assert.equal(targetOf(facts(), null, null), 'checkout');
    assert.equal(targetOf(facts({ publishedRefs: '2' }), true, H), 'checkout');
    assert.equal(headField(facts({ range: { ok: false } })), '-');
  });
  it('a step that moved HEAD or dirtied the tree turns affected OR none into full', () => {
    const r = REASONS.LINT_DIRTIED;
    for (const d of [{ mode: 'affected', reason: null }, { mode: 'none', reason: REASONS.NO_CODE_CHANGED }]) {
      assert.deepEqual(recheckCheckout(d, { pushHead: H, checkoutHeadAfter: H, cleanAfter: true, reason: r }), d);
      assert.equal(recheckCheckout(d, { pushHead: H, checkoutHeadAfter: H, cleanAfter: false, reason: r }).reason, r);
      assert.equal(recheckCheckout(d, { pushHead: H, checkoutHeadAfter: B, cleanAfter: true, reason: r }).reason, r);
    }
    const full = { mode: 'full', reason: REASONS.FORCED_FULL };
    assert.deepEqual(recheckCheckout(full, { pushHead: H, checkoutHeadAfter: B, cleanAfter: false, reason: r }), full);
  });
});

describe('parsePrepushTestsConfig', () => {
  const ok = (o) => parsePrepushTestsConfig(JSON.stringify({ version: 1, ciSameHost: true, ...o }));
  it('accepts the documented example with defaults', () => {
    const r = ok({ runner: 'vitest', filters: ['tests/unit'], vitestArgs: ['--config=vitest.unit.mjs'], lintScript: 'lint', forceFullOn: ['package.json'] });
    assert.equal(r.ok, true);
    assert.deepEqual(r.config.defaultBranches, ['main']);
    assert.equal(ok({}).config.runner, 'vitest');
  });
  for (const [name, o] of [
    ['unknown key', { fullScript: 'test' }], ['__proto__ key', JSON.parse('{"__proto__": {"x": 1}}')], ['bad version', { version: 2 }],
    ['ciSameHost not boolean', { ciSameHost: 'yes' }], ['jest', { runner: 'jest' }], ['filters not strings', { filters: [1] }],
    ['positional vitestArgs', { vitestArgs: ['tests'] }], ['passWithNoTests', { vitestArgs: ['--passWithNoTests'] }],
    ['reporter', { vitestArgs: ['--reporter=dot'] }], ['update', { vitestArgs: ['--update'] }], ['-u', { vitestArgs: ['-u'] }], ['outputFile.json', { vitestArgs: ['--outputFile.json=x'] }],
    ['flag in filters', { filters: ['--run'] }], ['lintScript with a space', { lintScript: 'lint; rm' }], ['empty defaultBranches', { defaultBranches: [] }],
  ]) {
    it(`rejects ${name}`, () => assert.equal(ok(o).ok, false));
  }
  it('rejects non-JSON and non-objects', () => {
    assert.equal(parsePrepushTestsConfig('{').ok, false);
    assert.equal(parsePrepushTestsConfig('[]').ok, false);
  });
  it('refusedVitestArg allows --config and --project', () => {
    assert.equal(refusedVitestArg('--config=x'), null);
    assert.equal(refusedVitestArg('--project'), null);
  });
});

describe('vitest adapter', () => {
  const root = path.resolve('/repo');
  it('list and run argv', () => {
    assert.deepEqual(listArgs({ base: B, vitestArgs: ['--project=u'], filters: ['tests'], jsonPath: 'l.json' }),
      ['list', '--changed', B, '--filesOnly', '--json=l.json', '--project=u', 'tests']);
    assert.deepEqual(runArgs({ vitestArgs: [], targets: ['tests/a.test.js'], reportPath: 'r.json' }),
      ['run', '--reporter=default', '--reporter=json', '--outputFile.json=r.json', 'tests/a.test.js']);
  });
  it('parseListJson: repo-relative, deduplicated, strict', () => {
    const text = JSON.stringify([{ file: path.join(root, 'tests', 'b.test.js') }, { file: path.join(root, 'tests', 'a.test.js') }, { file: path.join(root, 'tests', 'a.test.js') }]);
    assert.deepEqual(parseListJson(text, root), { ok: true, files: ['tests/a.test.js', 'tests/b.test.js'] });
    assert.equal(parseListJson('{}', root).ok, false);
    assert.equal(parseListJson(JSON.stringify([{ file: path.resolve('/other/x.test.js') }]), root).ok, false);
    assert.equal(parseListJson(JSON.stringify([{}]), root).ok, false);
    assert.equal(parseListJson(null, root).ok, false);
    assert.deepEqual(parseListJson(JSON.stringify([{ file: path.join(root, '..integration', 'x.test.js') }]), root), { ok: true, files: ['..integration/x.test.js'] });
  });
  it('parseRunReport: the jest-compatible fields or a failure', () => {
    const rep = { numTotalTests: 3, numPassedTests: 3, testResults: [{ name: path.join(root, 'tests', 'a.test.js') }] };
    assert.deepEqual(parseRunReport(JSON.stringify(rep), root), { ok: true, total: 3, passed: 3, files: ['tests/a.test.js'] });
    assert.equal(parseRunReport(JSON.stringify({ numTotalTests: 3 }), root).ok, false);
    assert.equal(parseRunReport('x', root).ok, false);
  });
});

describe('declared seeds (wine design: alwaysRun + mentionScan)', () => {
  const tracked = ['tests/unit/contracts/hook.test.js', 'tests/unit/a.test.js', 'tests/unit/b.spec.mjs', 'tests/e2e/x.test.js', 'src/db/schema.sql',
    'src/a.js', 'src/x/index.js', 'src/y/index.js', 'src/z/index.js', 'src/w/index.js'];
  it('candidateTests keeps test-named files under the filters', () => {
    assert.deepEqual(candidateTests(tracked, ['tests/unit']), ['tests/unit/contracts/hook.test.js', 'tests/unit/a.test.js', 'tests/unit/b.spec.mjs']);
    assert.equal(underFilters('tests/unit/contracts/p.test.js', ['contracts']), true, 'vitest filters are substrings');
    assert.equal(underFilters('tests/e2e/x.test.js', ['tests/unit']), false);
  });
  it('alwaysRunFiles matches globs over tracked files', () => {
    assert.deepEqual(alwaysRunFiles(tracked, ['tests/unit/contracts/**']), ['tests/unit/contracts/hook.test.js']);
    assert.deepEqual(alwaysRunFiles(tracked, []), []);
  });
  it('alwaysRunFiles selects TEST files only (e0f7edb2): fixtures, helpers and allowlists under the glob never run', () => {
    const t = ['tests/c/a.test.js', 'tests/c/__fixtures__/m.json', 'tests/c/_lib/h.mjs', 'tests/c/_allow/x.mjs', 'tests/other/z.test.js'];
    assert.deepEqual(alwaysRunFiles(t, ['tests/c/**']), ['tests/c/a.test.js']);
    assert.deepEqual(alwaysRunFiles(t, ['tests/**'], ['tests/c']), ['tests/c/a.test.js'], 'the vitest filters rule applies too');
    assert.deepEqual(alwaysRunFiles(t, ['tests/c/__fixtures__/**']), [], 'a glob matching only non-test files selects nothing (the caller fails loud)');
    assert.deepEqual(alwaysRunFiles(['tests/c/check-contract.js'], ['tests/c/check-contract.js']), ['tests/c/check-contract.js'], 'a LITERAL path names a custom-named test and still selects');
    assert.deepEqual(alwaysRunUnmatched(t, ['tests/c/**', 'tests/c/__fixtures__/**', 'tests/none/**']), ['tests/c/__fixtures__/**', 'tests/none/**'], 'per glob: a live glob never hides a dead one');
  });
  it('mentionNeedles: path always; basename only when >= 6 chars and shared by <= 3 tracked files', () => {
    const n = mentionNeedles(['src/db/schema.sql', 'src/x/index.js', 'src/a.js'], tracked);
    assert.ok(n.includes('src/db/schema.sql') && n.includes('schema.sql'));
    assert.ok(n.includes('src/x/index.js') && !n.includes('index.js'), 'index.js is shared by 4 tracked files');
    assert.ok(n.includes('src/a.js') && !n.includes('a.js'), 'a.js is shorter than 6');
  });
  it('mentionedTests selects tests naming a needle; an unreadable test is a failure, never a skip', () => {
    const texts = { 't/1.test.js': "fs.readFileSync('src/db/schema.sql')", 't/2.test.js': 'nothing here' };
    assert.deepEqual(mentionedTests(Object.keys(texts), ['schema.sql'], (p) => texts[p]), { ok: true, files: ['t/1.test.js'] });
    assert.equal(mentionedTests(['t/3.test.js'], ['x'], () => null).ok, false);
    assert.deepEqual(mentionedTests(['t/1.test.js'], [], () => null), { ok: true, files: [] });
    assert.deepEqual(mentionedTests(['t/1.test.js'], ['a.b(c)'], () => 'x a.b(c) y'), { ok: true, files: ['t/1.test.js'] }, 'needles are literals, not regex');
    assert.deepEqual(mentionedTests(['t/1.test.js'], ['a.b'], () => 'axb'), { ok: true, files: [] });
  });
});

describe('batching and merged reports', () => {
  it('chunkFiles keeps every file, in order, each batch within the cap', () => {
    const files = Array.from({ length: 50 }, (_, i) => `tests/unit/f${i}.test.js`);
    const b = chunkFiles(files, 100);
    assert.deepEqual(b.flat(), files);
    for (const x of b) assert.ok(x.length === 1 || x.reduce((n, f) => n + f.length + 1, 0) <= 100);
    assert.ok(b.length > 1);
    assert.deepEqual(chunkFiles(['x'.repeat(300)], 100), [['x'.repeat(300)]]);
    assert.deepEqual(chunkFiles([], 100), []);
  });
  it('mergeReports sums and unions; any bad batch makes the whole run unproven', () => {
    assert.deepEqual(mergeReports([{ ok: true, total: 2, passed: 2, files: ['a'] }, { ok: true, total: 3, passed: 1, files: ['b', 'a'] }]),
      { ok: true, total: 5, passed: 3, files: ['a', 'b'] });
    assert.equal(mergeReports([{ ok: true, total: 1, passed: 1, files: ['a'] }, { ok: false, reason: 'x' }]).ok, false);
    assert.equal(mergeReports([]).ok, false);
  });
});
