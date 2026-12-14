/**
 * Upstream report e2a2aa6f: the extractor cut assertions it never told the model
 * to keep short, and gave one rule two ids when two runs disagreed on its kind.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXTRACTION_PROMPT, mergeRequirements } from '../scripts/lib/requirements/extract.mjs';
import { ASSERTION_MAX } from '../scripts/lib/requirements/schema.mjs';

const item = (kind, assertion, file = 'scripts/a.mjs') => ({ kind, assertion, provenance: [{ file, anchor: 'f' }] });
const RULE = 'Exact fingerprint matches must take precedence over fuzzy matches in every tier.';
const REWORD = 'Exact fingerprint matches must take precedence over all fuzzy matches in every tier';

test('the prompt states the stored assertion limit', () => {
  assert.match(EXTRACTION_PROMPT, new RegExp(`at most ${ASSERTION_MAX} characters`));
});

test('one rule labelled with two kinds in one file becomes one requirement', () => {
  const merged = mergeRequirements([[item('behavioural', RULE)], [item('correctness', REWORD)]], 2);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].seenInRuns, 2);
});

test('the kind, and so the id, does not depend on which run used which label', () => {
  const [a] = mergeRequirements([[item('behavioural', RULE)], [item('correctness', RULE)]], 2);
  const [b] = mergeRequirements([[item('correctness', RULE)], [item('behavioural', RULE)]], 2);
  assert.equal(a.kind, 'correctness');
  assert.equal(a.id, b.id);
});

test('one run’s two labels are two rules', () => {
  assert.equal(mergeRequirements([[item('behavioural', RULE), item('correctness', REWORD)]], 1).length, 2);
});

test('a negation or a different number blocks a cross-kind merge', () => {
  for (const [x, y] of [['Retries must stop after 3 attempts.', 'Retries must not stop after 3 attempts.'],
    ['Retries must stop after 3 attempts.', 'Retries must stop after 5 attempts.']]) {
    assert.equal(mergeRequirements([[item('safety', x)], [item('behavioural', y)]], 2).length, 2, y);
  }
});

test('different kinds with no shared provenance file stay separate', () => {
  const merged = mergeRequirements([[item('behavioural', RULE)], [item('correctness', REWORD, 'scripts/b.mjs')]], 2);
  assert.equal(merged.length, 2);
});

test('a same-kind match wins over an earlier cross-kind one', () => {
  const merged = mergeRequirements([[item('safety', RULE), item('behavioural', REWORD)], [item('behavioural', RULE)]], 2);
  assert.deepEqual(merged.map((r) => [r.kind, r.seenInRuns]), [['safety', 1], ['behavioural', 2]]);
});
