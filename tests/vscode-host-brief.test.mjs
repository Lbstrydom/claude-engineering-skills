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
  assert.match(s, /`doc` = VS Code docs, `obs MM-DD` = this repo's own run on that 2026 date \(VS Code \d+\.\d+/, 'legend with the label form and a VS Code version');
  const docs = s.match(/\(doc[,)]/g) ?? [];
  const dated = s.match(/\(obs \d{2}-\d{2}[,)]/g) ?? [];
  assert.ok(docs.length >= 3, `expected doc labels on documented lines, found ${docs.length}`);
  assert.ok(dated.length >= 4, `every observation carries its OWN date so a partial smoke run can refresh only what it exercised; found ${dated.length}`);
  assert.doesNotMatch(s, /\(obs[,)]/, 'a bare (obs) has no date: write (obs MM-DD)');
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

// The Copilot harness reads the .github copy and never .claude/rules, so BOTH are checked on their own; the twin census
// (tests/path-scoped-instructions-twins.test.mjs) additionally pins them byte-identical.
for (const pointer of [POINTER, path.join(REPO, '.github/instructions/vscode-host.instructions.md')]) {
  test(`pointer ${path.relative(REPO, pointer).split(path.sep).join('/')} exists, is path-scoped, names a section that exists and carries the rules in short form`, () => {
    assert.ok(fs.existsSync(pointer), 'the pointer file must exist');
    const p = norm(fs.readFileSync(pointer, 'utf8'));
    assert.match(p, /^applyTo: '[^']*skills\/fleet\/\*\*/m, 'applyTo scopes it to fleet files');
    assert.match(p, /^paths:\n(?:  - "[^"]+"\n)+/m, 'paths scopes it too');
    assert.match(p, /skills\/fleet\/references\/hosts\.md/);
    assert.match(p, /section "Host brief"/);
    assert.ok(fs.existsSync(HOSTS));
    briefSection(); // throws when the heading it points at is gone
    for (const re of [/desktop-app session tools/, /committed base/, /mandatory consultations/, /approval/]) assert.match(p, re);
    assert.ok(p.length < 2500, 'the pointer is a pointer, not a second copy of the brief');
  });
}

test('the smoke runbook tests the guard on a file it protects in both layouts, never on a new one', () => {
  const runbook = fs.readFileSync(path.join(REPO, 'docs/runbooks/vscode-host-smoke.md'), 'utf8');
  const step = /## 5\. [\s\S]*?\n2\. `([^`]*)`/.exec(runbook)[1];
  const named = /\S+\/SKILL\.md/.exec(step)?.[0];
  assert.ok(named?.startsWith('.claude/skills/'), step);
  assert.ok(fs.existsSync(path.join(REPO, named)), `${named} exists`);
});

test('an agent is told to run a command, not to judge it by a file search, where it reads the commands', () => {
  for (const rel of ['docs/audit/shared-references/host-tools.md', 'skills/audit-plan/references/host-tools.md', 'skills/explain/SKILL.md']) {
    const text = fs.readFileSync(path.join(REPO, rel), 'utf8');
    assert.match(text, /search skips git-ignored folders/, rel);
    assert.match(text, /cannot find module/, rel);
  }
});
