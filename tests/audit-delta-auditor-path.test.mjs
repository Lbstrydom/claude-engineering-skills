// audit-delta spawns openai-audit.mjs as its SIBLING, so it resolves in both the source layout (scripts/) and the
// consumer layout (scripts/.claude-skills/). Upstream report 743d33e8: a repo-root-relative path produced
// scripts/scripts/openai-audit.mjs in every consumer and refused every delta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditorScriptFor } from '../scripts/audit-delta.mjs';
import { sourceRelToDestRel } from '../scripts/lib/sync-path-map.mjs';
import { CORE_ENTRY } from '../scripts/lib/sync-entry-lists.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sourceModule = path.resolve(here, '..', 'scripts', 'audit-delta.mjs');

test('the real sync layout ships both files and puts the auditor where audit-delta looks for it', () => {
  // Both must be synced, or a consumer has the caller without the callee.
  assert.ok(CORE_ENTRY.includes('scripts/audit-delta.mjs'), 'audit-delta.mjs is not in CORE_ENTRY');
  assert.ok(CORE_ENTRY.includes('scripts/openai-audit.mjs'), 'openai-audit.mjs is not in CORE_ENTRY');
  // Resolve each file's consumer destination through the sync's own path map, never a hand-built string.
  const consumerRoot = path.join(path.sep, 'consumer');
  const destCaller = path.join(consumerRoot, sourceRelToDestRel('scripts/audit-delta.mjs'));
  const destAuditor = path.join(consumerRoot, sourceRelToDestRel('scripts/openai-audit.mjs'));
  assert.equal(auditorScriptFor(destCaller), destAuditor);
});

test('source layout: the auditor resolves to a file that exists', () => {
  const p = auditorScriptFor(sourceModule);
  assert.equal(p, path.resolve(here, '..', 'scripts', 'openai-audit.mjs'));
  assert.ok(fs.existsSync(p), `expected ${p} to exist`);
});

test('consumer layout: the auditor is the sibling inside scripts/.claude-skills', () => {
  const consumerModule = path.join(path.sep, 'repo', 'scripts', '.claude-skills', 'audit-delta.mjs');
  assert.equal(auditorScriptFor(consumerModule), path.join(path.sep, 'repo', 'scripts', '.claude-skills', 'openai-audit.mjs'));
});

test('negative control: the old repo-root formula doubles scripts/ in the consumer layout', () => {
  const consumerModule = path.join(path.sep, 'repo', 'scripts', '.claude-skills', 'audit-delta.mjs');
  const oldRoot = path.resolve(path.dirname(consumerModule), '..');
  const old = path.join(oldRoot, 'scripts', 'openai-audit.mjs');
  assert.notEqual(old, auditorScriptFor(consumerModule));
  assert.match(old, /scripts[\\/]scripts[\\/]openai-audit\.mjs$/);
});

test('audit-delta.mjs no longer builds the auditor path from a repo root', () => {
  const src = fs.readFileSync(sourceModule, 'utf8');
  assert.doesNotMatch(src, /join\(ROOT,\s*'scripts'/);
});
