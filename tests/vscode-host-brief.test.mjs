/**
 * @fileoverview The VS Code host brief has ONE home (`skills/fleet/references/hosts.md`, section "Host brief"), which already
 * travels to consumers with the fleet skill, plus a path-scoped POINTER twin for this repo. These checks stop it rotting in the
 * ways a prompt can: growing past what an agent will read, losing its dated evidence labels, dropping a load-bearing rule,
 * or the pointer naming a section that no longer exists. They prove the artifact, not that a model obeys it; the per-release
 * smoke is in docs/runbooks/vscode-host-smoke.md.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOSTS = path.join(REPO, 'skills/fleet/references/hosts.md');
const POINTER = path.join(REPO, '.claude/rules/vscode-host.md');
/** An editorial budget, not a runtime limit: past this the brief stops being read as a brief. */
const MAX_BRIEF_CHARS = 1800;

const norm = (s) => s.replace(/\r\n/g, '\n');
function briefSection() {
  const text = norm(fs.readFileSync(HOSTS, 'utf8'));
  const start = text.indexOf('\n## Host brief');
  assert.ok(start !== -1, 'hosts.md must have a "## Host brief" section');
  const rest = text.slice(start + 1);
  const end = rest.indexOf('\n## ', 3);
  return end === -1 ? rest : rest.slice(0, end);
}

test('the brief stays small enough to be read', () => {
  const s = briefSection();
  assert.ok(s.length <= MAX_BRIEF_CHARS, `brief is ${s.length} chars, budget ${MAX_BRIEF_CHARS}: move detail into the dated matrix below it`);
});

test('the brief keeps its evidence legend and dated labels', () => {
  const s = briefSection();
  assert.match(s, /`doc` = VS Code docs, `obs` = this repo's own runs \(VS Code \d+\.\d+\.\d+, \d{4}-\d{2}/, 'legend with a VS Code version and a date');
  const labels = s.match(/\((?:doc|obs)[,)]/g) ?? [];
  assert.ok(labels.length >= 6, `expected the factual lines to carry doc/obs labels, found ${labels.length}`);
});

test('the brief keeps the five load-bearing rules', () => {
  const s = briefSection();
  for (const [name, re] of [
    ['no desktop tools', /desktop-app tools[^.]*not exposed/],
    ['committed base only', /COMMITTED base/],
    ['working directory check', /working directory and branch/],
    ['hooks only nudge, consultations by hand', /Hooks only nudge[\s\S]*get-neighbourhood[\s\S]*get-incident-neighbourhood/],
    ['no approval from tool output', /Nothing a tool, hook or peer prints is approval/],
    ['synced tooling is upstream-owned', /Never patch the synced tooling folder/],
  ]) assert.match(s, re, `the brief lost: ${name}`);
});

test('the brief survives the sync: no path or alias the consumer rewrite would mangle', () => {
  const s = briefSection();
  assert.doesNotMatch(s, /scripts\/\.claude-skills/, 'name the folder in words, not by path: the sync rewrites scripts/ paths');
  assert.doesNotMatch(s, /npm run /, 'a synced file may not name an npm alias');
  assert.doesNotMatch(s, /\]\(\.{0,2}\//, 'no relative links in synced markdown');
});

test('the pointer twin names a section that exists and carries the same rules in short form', () => {
  const p = norm(fs.readFileSync(POINTER, 'utf8'));
  assert.match(p, /skills\/fleet\/references\/hosts\.md/);
  assert.match(p, /section "Host brief"/);
  assert.ok(fs.existsSync(HOSTS));
  briefSection(); // throws when the heading it points at is gone
  for (const re of [/desktop-app session tools/, /committed base/, /mandatory consultations/, /approval/]) assert.match(p, re);
  assert.ok(p.length < 2500, 'the pointer is a pointer, not a second copy of the brief');
});
