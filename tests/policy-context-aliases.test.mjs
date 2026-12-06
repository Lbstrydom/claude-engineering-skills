/**
 * @fileoverview POLICY_SECTIONS entries may be alias groups: a consumer synced to this reader may still carry
 * the old AGENTS.md headings (`## Do NOT`, `## Dependencies (CRITICAL — …)`), and one on the new text must resolve too.
 * Plan: docs/plans/agent-context-prompting-best-practice.md Phase 3.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadPolicyPack, POLICY_SECTIONS } from '../scripts/lib/brainstorm/policy-context.mjs';

function withAgents(md, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-alias-'));
  try { fs.writeFileSync(path.join(dir, 'AGENTS.md'), md); return fn(dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
}
const NEW = '## Use these instead\n\n- keep env files out of external API calls\n\n## Dependencies (check versions before flagging issues)\n\n| zod | 4 |\n';
const OLD = '## Do NOT\n\n- Send env files to external APIs\n\n## Dependencies (CRITICAL — check versions before flagging issues)\n\n| zod | 4 |\n';

test('new headings resolve', () => {
  withAgents(NEW, (dir) => {
    const r = loadPolicyPack({ baseDir: dir });
    assert.deepEqual(r.sectionsIncluded.sort(), ['## Dependencies (check versions before flagging issues)', '## Use these instead']);
  });
});

test('old headings still resolve (a consumer on the previous AGENTS.md)', () => {
  withAgents(OLD, (dir) => {
    const r = loadPolicyPack({ baseDir: dir });
    assert.ok(r.sectionsIncluded.includes('## Do NOT'));
    assert.ok(r.sectionsIncluded.includes('## Dependencies (CRITICAL — check versions before flagging issues)'));
  });
});

test('positive control: a repo with neither spelling reports the first alias as missing', () => {
  withAgents('# nothing here\n', (dir) => {
    const r = loadPolicyPack({ baseDir: dir });
    assert.ok(r.missingSections.includes('## Use these instead'));
    assert.equal(r.sectionsIncluded.length, 0);
  });
});

test('plain string entries are still accepted', () => {
  assert.ok(POLICY_SECTIONS.some((e) => Array.isArray(e)) && POLICY_SECTIONS.some((e) => typeof e === 'string'));
  withAgents('## Code Style\n\n- esm\n', (dir) => {
    assert.deepEqual(loadPolicyPack({ baseDir: dir, sections: ['## Code Style'] }).sectionsIncluded, ['## Code Style']);
  });
});
