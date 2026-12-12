/**
 * @fileoverview The checklist is a Category B generated artifact, and the pilot's figures are reproducible code
 * (verification-lessons Phase 5): regeneration is byte-identical, a hand edit or a drifted contract is detected, and the
 * replay / kernel measurements run from a pinned tip.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { sanitizeGitEnv } from '../scripts/lib/git-env-sanitize.mjs';
import { buildChecklistText } from '../scripts/lib/checklist/gen.mjs';
import { replayWindow, kernelEstimate } from '../scripts/lib/checklist/pilot.mjs';

// Every temp dir this file makes is removed when it finishes.
const TMP_DIRS = [];
function mkTmp(prefix) { const d = fs.mkdtempSync(prefix); TMP_DIRS.push(d); return d; }
after(() => { for (const d of TMP_DIRS) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });


const REPO = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

// Gate contract: checklist-gen-check-detects-a-hand-edit (scripts/gate-contracts/checklist-gen-check.json)
test('regeneration is byte-identical to the committed .audit-loop/checklist.json', () => {
  assert.equal(buildChecklistText(REPO), read(path.join(REPO, '.audit-loop', 'checklist.json')));
});

test('the freshness check passes on the repo and the instrument is seen to fail on a drifted contract', () => {
  const ok = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'checklist-gen.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  // Negative control: a contract whose `stated` changed makes the regeneration differ (the entry quotes it), so a stale file is detected.
  const tmp = mkTmp(path.join(os.tmpdir(), 'checklist-gen-'));
  fs.cpSync(path.join(REPO, 'scripts', 'gate-contracts'), path.join(tmp, 'scripts', 'gate-contracts'), { recursive: true });
  fs.cpSync(path.join(REPO, 'skills', 'audit-code', 'gate-contract.json'), path.join(tmp, 'skills', 'audit-code', 'gate-contract.json'));
  fs.cpSync(path.join(REPO, '.skill-size-baseline.json'), path.join(tmp, '.skill-size-baseline.json'));
  const committed = read(path.join(REPO, '.audit-loop', 'checklist.json'));
  assert.equal(buildChecklistText(tmp), committed, 'the copied inputs regenerate the committed file (so the next two differences are the edits)');
  const f = path.join(tmp, 'scripts', 'gate-contracts', 'stdout-flush-gate.json');
  const original = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, original.replace('"stated": "An exit that stdout can reach must drain first"', '"stated": "An exit that stdout can reach must drain first, reworded"'));
  assert.notEqual(buildChecklistText(tmp), committed);
  fs.writeFileSync(f, original);
  // The size-ratchet trigger is the baseline's own file list: a file newly pinned in the baseline changes the checklist.
  const b = path.join(tmp, '.skill-size-baseline.json');
  const j = JSON.parse(fs.readFileSync(b, 'utf8'));
  j.files['skills/newly-oversized/SKILL.md'] = 12500;
  fs.writeFileSync(b, JSON.stringify(j));
  const regenerated = buildChecklistText(tmp);
  assert.notEqual(regenerated, committed);
  assert.ok(JSON.parse(regenerated).entries.find((e) => e.id === 'skill-markdown-size-ratchet').trigger.paths.includes('skills/newly-oversized/SKILL.md'));
  // An empty baseline (every file shrank under the limit) is valid: the entry keeps the baseline and ratchet paths.
  j.files = {};
  fs.writeFileSync(b, JSON.stringify(j));
  const emptied = JSON.parse(buildChecklistText(tmp)).entries.find((e) => e.id === 'skill-markdown-size-ratchet');
  assert.deepEqual(emptied.trigger.paths, ['.skill-size-baseline.json', 'scripts/skill-size-ratchet.mjs']);
});

test('a prefix that matches no gate is an error, never a silently dropped entry', () => {
  const tmp = mkTmp(path.join(os.tmpdir(), 'checklist-gen-empty-'));
  fs.mkdirSync(path.join(tmp, 'scripts', 'gate-contracts'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'skills'), { recursive: true });
  assert.throws(() => buildChecklistText(tmp), /matches 0 gates/);
});

test('replayWindow takes PR squash commits first-parent from a pinned tip, honours skip, and counts every entry', () => {
  const dir = mkTmp(path.join(os.tmpdir(), 'checklist-replay-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: sanitizeGitEnv(dir) });
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@x.test'); git('config', 'user.name', 't'); git('config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(dir, '.audit-loop'));
  const entry = { id: 'sql', trigger: { patterns: ['DROP TABLE'] }, check: 'c', incident: 'i', control: { path: 'a.sql', text: 'DROP TABLE x' } };
  fs.writeFileSync(path.join(dir, '.audit-loop', 'checklist.json'), JSON.stringify({ version: 1, entries: [entry] }));
  fs.writeFileSync(path.join(dir, 'a.sql'), 'SELECT 1;\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base (#1)');
  for (const [n, body] of [[2, 'DROP TABLE a;\n'], [3, 'SELECT 3;\n'], [4, 'SELECT 4;\n']]) {
    fs.appendFileSync(path.join(dir, 'a.sql'), body);
    git('commit', '-q', '-am', `change ${n} (#${n})`);
  }
  const tip = git('rev-parse', 'HEAD').trim();
  const out = path.join(dir, 'out');
  const w = replayWindow({ repoRoot: dir, tip, count: 2, outDir: out });
  assert.deepEqual(w.perPr.map((p) => p.pr), [4, 3]);
  assert.equal(w.noise.max, 0);
  const held = replayWindow({ repoRoot: dir, tip, skip: 2, count: 2, outDir: out });
  assert.deepEqual(held.perPr.map((p) => p.pr), [2, 1]);
  assert.deepEqual([held.perPr[0].firedCount, held.noise.max], [1, 1], 'the held-out window sees the DROP TABLE PR');
  assert.deepEqual(held.perPr.map((p) => p.pr).filter((pr) => w.perPr.some((q) => q.pr === pr)), [], 'the windows are disjoint');
});

test('kernelEstimate anchors every entry in AGENTS.md and the range is ordered', () => {
  const k = kernelEstimate({ repoRoot: REPO });
  // These five sentences LEFT AGENTS.md for path-scoped rules (docs/plans/path-scoped-context.md). pilot.mjs is a frozen
  // instrument (checklist/frozen.mjs), so it is not taught the new location; instead the test proves each one is
  // unanchored only because it moved: its anchor (copied from pilot.mjs ANCHORS) is in .claude/rules and not in AGENTS.md.
  // Any OTHER unanchored entry still fails here.
  const MOVED = {
    'disposable-db-allowlist': '"Disposable" is an ALLOWLIST',
    'durable-write-registration': 'Every audit-store write in',
    'jsonb-write-seam': 'jsonb-safe write seam',
    'schema-error-is-not-empty-result': 'A SCHEMA ERROR IS NOT AN EMPTY RESULT',
    'sync-inventory-single-owner': "the sync layout's single source of truth is",
  };
  assert.deepEqual([...k.unanchored].sort(), Object.keys(MOVED).sort());
  const rulesDir = path.join(REPO, '.claude', 'rules');
  const rules = fs.readdirSync(rulesDir, { recursive: true }).filter((f) => f.endsWith('.md'))
    .map((f) => fs.readFileSync(path.join(rulesDir, f), 'utf8')).join('\n');
  const agents = fs.readFileSync(path.join(REPO, 'AGENTS.md'), 'utf8');
  for (const [id, anchor] of Object.entries(MOVED)) {
    assert.ok(rules.includes(anchor), `${id}: its anchor is in no .claude/rules file`);
    assert.ok(!agents.includes(anchor), `${id}: its anchor is back in AGENTS.md, so it should anchor there`);
  }
  assert.ok(k.kernelRemainingMin < k.kernelRemainingMax && k.kernelRemainingMax < k.agentsMdChars);
});
