import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recount } from '../scripts/checklist-recount.mjs';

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
  const many = { pr: 9, incomplete: [], fired: Array.from({ length: 7 }, () => ({ id: 'a' })) };
  const r = run({ replay: { ...replay, perPr: [many] } });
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
});
