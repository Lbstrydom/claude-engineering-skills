import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recount, flag } from '../scripts/checklist-recount.mjs';

const entries = [{ id: 'a', check: 'Do X. Never do Y.' }, { id: 'b', check: 'Keep Z.' }];
const counts = {
  checklistSha256: 'sha',
  rule: 'r',
  entries: [{ id: 'a', checks: 2, basis: ['Do X', 'Never do Y'] }, { id: 'b', checks: 1, basis: ['Keep Z'] }],
};
const pr = (n, ...ids) => ({ pr: n, incomplete: [], fired: ids.map((id) => ({ id })) });
const replay = { checklistSha256: 'sha', incompletePrs: [], perPr: [pr(1, 'a', 'b'), pr(2, 'b'), pr(3)] };
const run = (over = {}) => recount({ replay, counts, entries, ...over });

test('distinct checks are counted separately from entries', () => {
  const r = run();
  assert.deepEqual([r.entries.median, r.entries.max], [1, 2]);
  assert.deepEqual([r.checks.median, r.checks.max], [1, 3]);
  assert.equal(r.pass, true);
  assert.match(r.label, /sensitivity re-score/);
});

test('checks over the limit fail while entries pass', () => {
  const ids = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7'];
  const many = {
    entries: ids.map((id) => ({ id, check: 'P. Q.' })),
    counts: { ...counts, entries: ids.map((id) => ({ id, checks: 2, basis: ['P', 'Q'] })) },
    replay: { ...replay, perPr: [pr(9, ...ids)] },
  };
  const r = run(many);
  assert.equal(r.entries.max, 7);
  assert.equal(r.checks.max, 14);
  assert.equal(r.pass, false);
});

test('refuses input that would understate or misattribute a count', () => {
  const bad = (over, re) => assert.throws(() => run(over), re);
  bad({ counts: { ...counts, entries: counts.entries.slice(0, 1) } }, /no count for b/);
  bad({ counts: { ...counts, entries: [...counts.entries, counts.entries[0]] } }, /twice|unknown/);
  bad({ counts: { ...counts, entries: [counts.entries[0], { id: 'b', checks: 1, basis: ['not there'] }] } }, /not in the check text/);
  bad({ counts: { ...counts, entries: [counts.entries[0], { id: 'b', checks: 2, basis: ['Keep Z'] }] } }, /basis/);
  bad({ counts: { ...counts, checklistSha256: 'other' } }, /checklist/);
  bad({ replay: { ...replay, incompletePrs: [3] } }, /incomplete/);
  bad({ replay: { ...replay, perPr: [] } }, /no PRs/);
  bad({ replay: { ...replay, perPr: [pr(1, 'zzz')] } }, /zzz/);
  bad({ counts: { ...counts, entries: [{ id: 'a', checks: 2, basis: ['Do X', 'Do X'] }, counts.entries[1]] } }, /basis repeated/);
  bad({ replay: { ...replay, perPr: [{ ...pr(1, 'a'), incomplete: ['x.patch'] }] } }, /incomplete/);
  bad({ replay: { ...replay, perPr: [pr(1, 'a', 'a')] } }, /twice in one PR/);
  bad({ replay: { ...replay, perPr: [pr(3), pr(3)] } }, /PR listed twice/);
  bad({ replay: { ...replay, perPr: [{ ...pr(3), sha: 'x' }, { ...pr(3), sha: 'y' }] } }, /PR listed twice/);
  bad({ entries: [{ ...entries[0], checks: 3 }, entries[1]] }, /declares 3/);
  bad({ entries: [...entries, entries[1]] }, /has an id twice/);
});

test('a flag value is read in both spellings and never silently dropped', () => {
  assert.equal(flag(['--counts=c.json'], '--counts', 'd'), 'c.json');
  assert.equal(flag(['--counts', 'c.json'], '--counts', 'd'), 'c.json');
  assert.equal(flag([], '--counts', 'd'), 'd');
  assert.throws(() => flag(['--counts='], '--counts', 'd'), /requires a value/);
  assert.throws(() => flag(['--counts', '--json'], '--counts', 'd'), /requires a value/);
});
