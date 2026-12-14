/**
 * @fileoverview `statedIn` may cite a path-scoped rule file (`.claude/rules/<name>.md`): the spelling, the sentence,
 * and that the rule actually loads for the gate's implementation.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateCliGateContract, isApprovedStatedInSource } from '../scripts/lib/gate-honesty/schema.mjs';
import { useTempDirs } from './helpers/fixtures.mjs';

const mkTmp = useTempDirs(after);
const STATED = 'An exit that stdout can reach must drain first';
const scoped = (paths, body = STATED) => `---\npaths:\n  - "${paths}"\n---\n- ${body}.\n`;

function fixture({ ruleText, statedIn = '.claude/rules/drain.md' }) {
  const root = mkTmp(path.join(os.tmpdir(), 'gh-rule-'));
  for (const [rel, text] of Object.entries({ 'scripts/impl.mjs': '// impl\n', 'tests/impl.test.mjs': '// gate id: drain-gate-demo\n', ...(ruleText === undefined ? {} : { '.claude/rules/drain.md': ruleText }) })) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  const contract = {
    version: 1, gate: 'demo:gate', guards: 'x',
    gates: [{
      id: 'drain-gate-demo', kind: 'executable', statedIn, stated: STATED, implementation: 'scripts/impl.mjs', tests: ['tests/impl.test.mjs'],
      proof: 'process', oracle: 'poison-pill',
      poisonPill: { isolation: 'tmpdir', argv: ['x.mjs'], mutate: { 'scripts/impl.mjs': { path: 'a', value: 1 } }, expectStderr: 'boom', why: 'demo' },
    }],
  };
  return validateCliGateContract(contract, root);
}

test('the policy admits a rule file and refuses near-misses', () => {
  assert.equal(isApprovedStatedInSource('.claude/rules/drain.md', 'ship'), true);
  for (const bad of ['.claude/rules/../drain.md', '.claude/rules/sub/drain.md', '.github/instructions/drain.instructions.md', '.claude/rules/Drain_It.md', 'docs/drain.md']) {
    assert.equal(isApprovedStatedInSource(bad, 'ship'), false, bad);
  }
});

test('a path-scoped rule covering the implementation and carrying the sentence passes', () => {
  const r = fixture({ ruleText: scoped('scripts/**') });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

for (const [name, ruleText, expected] of [
  ['a missing rule file', undefined, /does not exist/],
  ['a sentence the rule does not carry', scoped('scripts/**', 'Something else'), /not found verbatim/],
  ['an unconditional rule', `- ${STATED}.\n`, /unconditional/],
  ['an invalid rule', `---\npaths: 3\n---\n- ${STATED}.\n`, /invalid/],
  ['a rule whose paths miss the implementation', scoped('docs/**'), /no `paths:` glob matches/],
]) {
  test(`refused: ${name}`, () => {
    const r = fixture({ ruleText });
    assert.equal(r.ok, false);
    assert.match(r.errors.join(' '), expected);
  });
}
