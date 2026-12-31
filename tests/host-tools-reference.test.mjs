/**
 * The host-tools reference reaches the five skills that start paid, long runs, and says something for every role on
 * every host (docs/plans/skills-on-vscode.md §2.3).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readerOf } from './helpers/fixtures.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = readerOf(REPO);
const SKILLS = ['audit-plan', 'audit-code', 'cycle', 'brainstorm', 'ship-checked'];
const ROLES = ['ask the user', 'start a subagent', 'open another skill', 'write a file', 'run in the background', 'wait for the finish'];

/** Rows of the role table: each role with a non-empty cell per host and a fallback. */
export function roleGaps(text) {
  const rows = new Map(text.split('\n').filter((l) => l.startsWith('| ')).map((l) => {
    const cells = l.split('|').slice(1, -1).map((c) => c.trim());
    return [cells[0], cells.slice(1)];
  }));
  return ROLES.filter((r) => !rows.has(r) || rows.get(r).length !== 4 || rows.get(r).some((c) => !c));
}

describe('host-tools reference', () => {
  const canonical = () => read('docs/audit/shared-references/host-tools.md');

  test('every role has a cell for Claude Code, Claude in VS Code, Copilot and a fallback', () => {
    assert.deepEqual(roleGaps(canonical()), []);
  });

  test('negative control: a removed row is reported', () => {
    const without = canonical().split('\n').filter((l) => !l.startsWith('| open another skill')).join('\n');
    assert.deepEqual(roleGaps(without), ['open another skill']);
  });

  test('no bash-only shell variable in any command block', () => {
    const blocks = [...canonical().matchAll(/```(?:bash|powershell)\n([\s\S]*?)```/g)].map((m) => m[1]);
    assert.ok(blocks.length >= 4, 'vacuous-pass guard');
    for (const b of blocks) assert.doesNotMatch(b.replace(/\$(env:\w+|old)\b/g, ''), /\$[({A-Za-z]/);
  });

  for (const skill of SKILLS) {
    test(`/${skill} points at it from its steps and ships a copy`, () => {
      const md = read(`skills/${skill}/SKILL.md`);
      const [steps] = md.split('## Reference files');
      assert.ok(steps.includes('references/host-tools.md'), 'a pointer before the reference table');
      assert.ok(md.includes('| `references/host-tools.md` |'), 'a reference-table row');
      assert.match(read(`skills/${skill}/references/host-tools.md`), /Check the provider first/);
    });
  }
});
