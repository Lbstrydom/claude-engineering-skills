/**
 * @fileoverview The pure rule of docs/plans/drift-new-copies-rule.md section 2.1:
 * a copy is red only when it is new. Each `it` name maps to a row of the plan's proof plan.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  qualifyClusters, parseCopiesList, assessCopies, nextCopiesList, serializeCopiesList,
  isCopyEligiblePath, LARGE_COPY_MIN_LINES, SMALL_COPY_MIN_FILES,
} from '../scripts/lib/symbol-index/copy-baseline.mjs';

const row = (name, files, hash = `h-${name}`, kind = 'function') => ({
  signatureHash: hash, kind, symbolNames: [name], filePaths: files, fileCount: files.length, examplePurpose: null,
});
const list = (...copies) => ({ schemaVersion: 1, copies });
const entry = (name, files, kind = 'function') => ({ kind, name, files });

/** `big` = which rows survive the floor-6 read. */
const measure = (all, big = []) => qualifyClusters(all, big);
const verdict = (all, big, l, fileExists) => assessCopies({ clusters: measure(all, big), list: l, fileExists });

describe('constants and path rule', () => {
  it('the limits are the plan\'s', () => {
    assert.equal(LARGE_COPY_MIN_LINES, 6);
    assert.equal(SMALL_COPY_MIN_FILES, 3);
  });
  it('tests and doc examples are not production', () => {
    assert.equal(isCopyEligiblePath('src/a.ts'), true);
    assert.equal(isCopyEligiblePath('tests/a.test.mjs'), false);
    assert.equal(isCopyEligiblePath('docs/example.js'), false);
    assert.equal(isCopyEligiblePath('src/a.spec.ts'), false);
    assert.equal(isCopyEligiblePath(''), false);
  });
});

describe('a new production copy turns the check red', () => {
  const l = list(entry('f', ['src/A.js', 'src/B.js']));
  it('A, B listed, group A, B, C: new, naming C', () => {
    const all = [row('f', ['src/A.js', 'src/B.js', 'src/C.js'])];
    const r = verdict(all, all, l);
    assert.equal(r.new.length, 1);
    assert.deepEqual(r.new[0].newFiles, ['src/C.js']);
  });
  it('the same input without C is not new', () => {
    const all = [row('f', ['src/A.js', 'src/B.js'])];
    assert.equal(verdict(all, all, l).new.length, 0);
  });
});

describe('removing one copy does not pay for another', () => {
  it('A, B listed, group A, C, B still exists: new', () => {
    const all = [row('f', ['src/A.js', 'src/C.js'])];
    const r = verdict(all, all, list(entry('f', ['src/A.js', 'src/B.js'])), () => true);
    assert.deepEqual(r.new[0].newFiles, ['src/C.js']);
    assert.deepEqual(r.new[0].possibleRenames, []);
  });
});

describe('a rename is red, with a hint', () => {
  it('A, B listed, group A, C, B missing at the commit: new and "possible rename of B"', () => {
    const all = [row('f', ['src/A.js', 'src/C.js'])];
    const r = verdict(all, all, list(entry('f', ['src/A.js', 'src/B.js'])), (f) => f !== 'src/B.js');
    assert.equal(r.new.length, 1);
    assert.deepEqual(r.new[0].possibleRenames, ['src/B.js']);
  });
});

describe('editing both copies the same way is not new', () => {
  it('same files, different hash: not new', () => {
    const l = list(entry('f', ['src/A.js', 'src/B.js']));
    const all = [row('f', ['src/A.js', 'src/B.js'], 'a-different-hash')];
    assert.equal(verdict(all, all, l).new.length, 0);
  });
});

describe('an old backlog alone is not red', () => {
  it('every pair listed: nothing new, whatever the score would be', () => {
    const files = Array.from({ length: 10 }, (_, i) => `src/f${i}.js`);
    const all = [row('big', files)];
    const r = verdict(all, all, list(entry('big', files)));
    assert.equal(r.new.length, 0);
    assert.equal(r.listed, 1);
  });
});

describe('short copies count from the third file', () => {
  const small = (files) => [row('s', files)]; // no row survives the floor: all under 6 lines
  it('2 production files: belowRule, not qualifying', () => {
    const c = measure(small(['src/a.js', 'src/b.js']));
    assert.equal(c.qualifying.length, 0);
    assert.equal(c.belowRule.length, 1);
  });
  it('3 production files: qualifies, so a repo with an empty list sees it as new', () => {
    const r = verdict(small(['src/a.js', 'src/b.js', 'src/c.js']), [], list());
    assert.equal(r.new.length, 1);
  });
  it('2 production and 5 test files: belowRule only', () => {
    const files = ['src/a.js', 'src/b.js', ...Array.from({ length: 5 }, (_, i) => `tests/t${i}.test.js`)];
    const c = measure(small(files));
    assert.equal(c.qualifying.length, 0);
    assert.deepEqual(c.belowRule[0].files, ['src/a.js', 'src/b.js']);
  });
  it('a large copy in 2 production files qualifies; one production file and a test does not', () => {
    const two = [row('l', ['src/a.js', 'src/b.js'])];
    assert.equal(measure(two, two).qualifying.length, 1);
    const one = [row('l', ['src/a.js', 'tests/a.test.js'])];
    const c = measure(one, one);
    assert.equal(c.qualifying.length, 0);
    assert.equal(c.belowRule.length, 0);
  });
  it('a group is large only when the floor-6 read still holds two production files', () => {
    const all = [row('l', ['src/a.js', 'src/b.js', 'tests/a.test.js'])];
    const bigOnlyTest = [row('l', ['src/a.js', 'tests/a.test.js'])];
    assert.equal(measure(all, bigOnlyTest).qualifying.length, 0);
  });
});

describe('edge cases of the test', () => {
  it('two different functions with the same name stay separate entries', () => {
    const l = list(entry('dup', ['src/a.js', 'src/b.js']), entry('dup', ['src/c.js', 'src/d.js']));
    const all = [row('dup', ['src/a.js', 'src/b.js'], 'h1'), row('dup', ['src/c.js', 'src/d.js'], 'h2')];
    assert.equal(verdict(all, all, l).new.length, 0);
  });
  it('two listed groups that become identical: the extras are new, never silently merged', () => {
    const l = list(entry('dup', ['src/a.js', 'src/b.js']), entry('dup', ['src/c.js', 'src/d.js']));
    const all = [row('dup', ['src/a.js', 'src/b.js', 'src/c.js', 'src/d.js'])];
    const r = verdict(all, all, l);
    assert.equal(r.new.length, 1);
    assert.deepEqual(r.new[0].newFiles, ['src/c.js', 'src/d.js']);
  });
  it('a whole folder renamed is new, with hints for the missing files', () => {
    const l = list(entry('f', ['old/a.js', 'old/b.js']));
    const all = [row('f', ['new/a.js', 'new/b.js'])];
    const r = verdict(all, all, l, () => false);
    assert.deepEqual(r.new[0].newFiles, ['new/a.js', 'new/b.js']);
  });
  it('a kind difference is a different entry', () => {
    const l = list(entry('f', ['src/a.js', 'src/b.js'], 'method'));
    const all = [row('f', ['src/a.js', 'src/b.js'])];
    assert.equal(verdict(all, all, l).new.length, 1);
  });
});

describe('a large group stays cheap and readable', () => {
  it('1,000 files: assessed in one pass; the result carries every file for --json', () => {
    const files = Array.from({ length: 1000 }, (_, i) => `src/f${String(i).padStart(4, '0')}.js`);
    const all = [row('huge', files)];
    const l = list(entry('huge', files.slice(0, 2)));
    const r = verdict(all, all, l);
    assert.equal(r.new[0].newFiles.length, 998);
    assert.equal(r.new[0].files.length, 1000);
  });
});

describe('gone copies are reported and never red', () => {
  it('a listed file with no identical copy left is gone, and nothing is new', () => {
    const l = list(entry('f', ['src/A.js', 'src/B.js', 'src/C.js']));
    const all = [row('f', ['src/A.js', 'src/B.js'])];
    const r = verdict(all, all, l);
    assert.equal(r.new.length, 0);
    assert.deepEqual(r.gone[0].files, ['src/C.js']);
  });
  it('a group that no longer qualifies makes its listed files gone', () => {
    const l = list(entry('f', ['src/A.js', 'src/B.js']));
    const r = verdict([row('f', ['src/A.js', 'src/B.js'])], [], l); // short copies in two files
    assert.deepEqual(r.gone[0].files, ['src/A.js', 'src/B.js']);
    assert.equal(r.belowRule.length, 1);
  });
});

describe('parseCopiesList: an invalid list is never treated as empty', () => {
  const ok = JSON.stringify({ schemaVersion: 1, copies: [entry('f', ['b', 'a'])] });
  it('reads a valid list and sorts the files', () => {
    const r = parseCopiesList(ok);
    assert.equal(r.ok, true);
    assert.deepEqual(r.list.copies[0].files, ['a', 'b']);
  });
  const bad = [
    ['bad JSON', '{nope'],
    ['unknown version', JSON.stringify({ schemaVersion: 2, copies: [] })],
    ['missing copies', JSON.stringify({ schemaVersion: 1 })],
    ['an extra key', JSON.stringify({ schemaVersion: 1, copies: [], note: 'x' })],
    ['an entry with one file', JSON.stringify({ schemaVersion: 1, copies: [entry('f', ['a'])] })],
    ['an entry without a name', JSON.stringify({ schemaVersion: 1, copies: [{ kind: 'function', files: ['a', 'b'] }] })],
    ['a file listed twice in one entry', JSON.stringify({ schemaVersion: 1, copies: [entry('f', ['a', 'a'])] })],
    ['a backslash path', JSON.stringify({ schemaVersion: 1, copies: [entry('f', ['a\\x', 'b'])] })],
    ['a duplicate entry', JSON.stringify({ schemaVersion: 1, copies: [entry('f', ['a', 'b']), entry('f', ['a', 'b'])] })],
    ['two entries of one name sharing a file', JSON.stringify({ schemaVersion: 1, copies: [entry('f', ['a', 'b']), entry('f', ['b', 'c'])] })],
  ];
  for (const [name, text] of bad) {
    it(`refuses ${name}`, () => {
      const r = parseCopiesList(text);
      assert.equal(r.ok, false);
      assert.ok(r.reason.length > 0);
    });
  }
  it('the same file under a different name is fine', () => {
    assert.equal(parseCopiesList(JSON.stringify({ schemaVersion: 1, copies: [entry('f', ['a', 'b']), entry('g', ['a', 'b'])] })).ok, true);
  });
});

describe('nextCopiesList: the tool only ever shrinks', () => {
  it('no list: records every qualifying group', () => {
    const all = [row('f', ['src/a.js', 'src/b.js']), row('g', ['src/c.js', 'src/d.js', 'src/e.js'])];
    const c = measure(all, [all[0]]);
    const r = nextCopiesList(assessCopies({ clusters: c, list: list() }), null, c);
    assert.equal(r.ok, true);
    assert.equal(r.list.copies.length, 2);
  });
  it('a new copy refuses', () => {
    const all = [row('f', ['src/a.js', 'src/b.js', 'src/c.js'])];
    const c = measure(all, all);
    const l = list(entry('f', ['src/a.js', 'src/b.js']));
    const r = nextCopiesList(assessCopies({ clusters: c, list: l }), l, c);
    assert.equal(r.ok, false);
    assert.equal(r.new[0].newFiles[0], 'src/c.js');
  });
  it('gone files leave; an entry down to one file leaves; the rest is untouched', () => {
    const l = list(entry('f', ['src/a.js', 'src/b.js', 'src/c.js']), entry('g', ['src/x.js', 'src/y.js']), entry('h', ['src/p.js', 'src/q.js']));
    const all = [row('f', ['src/a.js', 'src/b.js']), row('h', ['src/p.js', 'src/q.js'])];
    const c = measure(all, all);
    const r = nextCopiesList(assessCopies({ clusters: c, list: l }), l, c);
    assert.deepEqual(r.list.copies, [entry('f', ['src/a.js', 'src/b.js']), entry('h', ['src/p.js', 'src/q.js'])]);
  });
});

describe('serializeCopiesList', () => {
  it('is deterministic: sorted, LF, trailing newline, no dates', () => {
    const a = serializeCopiesList(list(entry('z', ['b', 'a']), entry('a', ['d', 'c'])));
    const b = serializeCopiesList(list(entry('a', ['c', 'd']), entry('z', ['a', 'b'])));
    assert.equal(a, b);
    assert.ok(a.endsWith('}\n'));
    assert.ok(!a.includes('\r'));
    assert.ok(a.indexOf('"a"') < a.indexOf('"z"'));
  });
  it('round-trips through the parser', () => {
    const text = serializeCopiesList(list(entry('f', ['a', 'b'])));
    assert.equal(parseCopiesList(text).ok, true);
  });
});

describe('qualifyClusters refuses malformed rows', () => {
  it('throws on a row without filePaths', () => {
    assert.throws(() => qualifyClusters([{ signatureHash: 'x', kind: 'function', symbolNames: ['f'] }], []), TypeError);
    // The hash covers the name: a group with two names (or none) is not a group this rule can identify.
    for (const symbolNames of [['f', 'g'], []]) {
      assert.throws(() => qualifyClusters([{ signatureHash: 'x', kind: 'function', symbolNames, filePaths: ['src/a.js', 'src/b.js'] }], []), /must have one/);
    }
    assert.throws(() => qualifyClusters(null, []), TypeError);
  });
});
