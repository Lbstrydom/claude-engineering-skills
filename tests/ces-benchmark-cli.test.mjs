/** The CES benchmark command line: what it refuses, and the figures and page it writes (docs/plans/ces-benchmark.md §6, §9). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from '../scripts/lib/child-process.mjs';
import { fileHashes, figures, rehearsalPage } from '../scripts/ces-benchmark.mjs';
import { REQUIRED_CHECKS } from '../scripts/lib/ces-benchmark/stage0.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Run the CLI with an empty home folder and no Docker on the path, so a test can never start anything. */
function cli(args) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-bench-home-'));
  try {
    return spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'ces-benchmark.mjs'), ...args],
      { encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot ?? '', HOME: home, USERPROFILE: home, PATH: '' } });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

test('a paid run is refused without a stage, a cap, a freeze and a key file', () => {
  for (const [args, why] of [[['run'], /--stage/], [['run', '--stage', '3', '--cap', '5'], /--stage/], [['run', '--stage', '1'], /--cap/],
    [['run', '--stage', '1', '--cap', '50'], /freeze\.json is missing|key file is missing/]]) {
    const out = cli(args);
    assert.equal(out.status, 1, args.join(' '));
    assert.match(out.stderr, why);
  }
});

test('freeze is refused when the free checks have not run, and unknown words are refused', () => {
  assert.match(cli(['freeze']).stderr, /free checks have not been run/);
  assert.match(cli(['chek']).stderr, /unknown command/);
  assert.match(cli(['run', '--force']).stderr, /unknown flag/);
});

test('figures count every row, and an unread cost is reported apart, never as measured', () => {
  const row = (o) => ({ iso: 0, strict: 0, core: 0, erosion: null, verbosity: null, minutes: null, claudeCostUsd: 0, gptCostUsd: 0, geminiCostUsd: 0,
    claudeUnreadableUsd: 0, gptUnreadableUsd: 0, geminiUnreadableUsd: 0, refusedHosts: [], auditEvidence: null, ...o });
  const f = figures([row({ iso: 1, strict: 1, core: 1, claudeCostUsd: 2, gptCostUsd: 1, minutes: 10, auditEvidence: 'ran' }),
    row({ claudeCostUsd: null, claudeUnreadableUsd: 0.5, refusedHosts: ['github.com'] })]);
  assert.deepEqual([f.steps, f.solvedIso, f.isoShare, f.measuredUsd, f.unreadableUsd, f.usdPerStep, f.usdPerSolvedStep, f.minutesPerStep, f.auditsRan, f.blockedHosts],
    [2, 1, 0.5, 3, 0.5, 1.5, 3, 10, 1, 1]);
  assert.equal(figures([]).usdPerStep, null);
  assert.equal(figures([row({})]).usdPerSolvedStep, null);
});

test('the page of the free checks states every failure', () => {
  const page = rehearsalPage({ at: 'now', scoreChangingKinds: ['conftest.py'], scorerVersions: null, results: [
    { id: 'a', status: 'pass', seconds: 1, evidence: [{ ok: true, text: 'fine' }] }, { id: 'b', status: 'fail', seconds: 2, evidence: [{ ok: false, text: 'broken' }] }] });
  assert.match(page, /1 of 2 checks passed/);
  assert.match(page, /NOT AS EXPECTED\*\*: broken/);
});

test('the frozen file list covers the code and the configs', () => {
  const files = Object.keys(fileHashes());
  for (const f of ['scripts/ces-benchmark.mjs', 'scripts/lib/ces-benchmark/gateway.mjs', 'docs/research/ces-benchmark/config/bench-claude.sh']) assert.ok(files.includes(f), f);
  assert.equal(new Set(REQUIRED_CHECKS).size, 12);
});
