/**
 * @fileoverview The pure decision, config parser and vitest-output parsers behind scripts/prepush-affected-tests.mjs.
 * Every row of the plan's decision table (docs/plans/prepush-affected-tests.md) with its reason id.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parsePrepushTestsConfig, refusedVitestArg } from '../scripts/lib/prepush-affected/config.mjs';
import {
  decide, REASONS, isTestInert, parseNameStatusZ, resolveSelection, judgeRun, summaryLine, targetOf, recheckAfterLint, headField,
  MAX_SELECTION_CHARS,
} from '../scripts/lib/prepush-affected/decide.mjs';
import { parseListJson, parseRunReport, listArgs, runArgs } from '../scripts/lib/prepush-affected/vitest-adapter.mjs';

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
    assert.equal(resolveSelection({ ok: true, files: ['x'.repeat(MAX_SELECTION_CHARS)] }).reason, REASONS.SELECTION_TOO_LARGE);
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
    assert.equal(judgeRun({ status: 0, report: rep() }, ['a']).reason, REASONS.NO_TESTS_EXECUTED);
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
  it('lint that moved HEAD or dirtied the tree turns affected into full', () => {
    const d = { mode: 'affected', reason: null };
    assert.deepEqual(recheckAfterLint(d, { pushHead: H, checkoutHeadAfterLint: H, cleanAfterLint: true }), d);
    assert.equal(recheckAfterLint(d, { pushHead: H, checkoutHeadAfterLint: H, cleanAfterLint: false }).reason, REASONS.LINT_DIRTIED);
    assert.equal(recheckAfterLint(d, { pushHead: H, checkoutHeadAfterLint: B, cleanAfterLint: true }).reason, REASONS.LINT_DIRTIED);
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
    ['reporter', { vitestArgs: ['--reporter=dot'] }], ['outputFile.json', { vitestArgs: ['--outputFile.json=x'] }],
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
  });
  it('parseRunReport: the jest-compatible fields or a failure', () => {
    const rep = { numTotalTests: 3, numPassedTests: 3, testResults: [{ name: path.join(root, 'tests', 'a.test.js') }] };
    assert.deepEqual(parseRunReport(JSON.stringify(rep), root), { ok: true, total: 3, passed: 3, files: ['tests/a.test.js'] });
    assert.equal(parseRunReport(JSON.stringify({ numTotalTests: 3 }), root).ok, false);
    assert.equal(parseRunReport('x', root).ok, false);
  });
});
