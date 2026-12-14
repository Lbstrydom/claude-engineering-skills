/**
 * @fileoverview The pilot instrument is FROZEN (verification-lessons Phase 5 redesign): the sha256 of the checklist, the matcher and
 * the scoring code are pinned constants, and a confirmation run refuses to start if any differs. Editing one of the three is
 * allowed but ends the freeze: update `frozen.mjs` and the pilot doc's Freeze section together, and start a new confirmation window.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { FROZEN, verifyFrozen } from '../scripts/lib/checklist/frozen.mjs';
import { execFileSync, spawnSync } from '../scripts/lib/child-process.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const TMP = [];
after(() => { for (const d of TMP) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

/** Pins taken from a copy, so the detection mechanism stays tested although the repo's own files are no longer pinned. */
const pinsOf = (root) => Object.fromEntries(Object.entries(FROZEN.files).map(([name, { path: rel }]) => [name,
  { path: rel, sha256: createHash('sha256').update(fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')).digest('hex') }]));

test('the pilot is retired: drift no longer fails, and the result says why', () => {
  const v = verifyFrozen(os.tmpdir(), { checklistFile: 'no-such-checklist.json' });
  assert.equal(v.ok, true);
  assert.deepEqual(v.mismatches, []);
  assert.match(v.retired.reason, /#693/);
  assert.equal(verifyFrozen(os.tmpdir(), { retired: null }).ok, false, 'control: unretired, absent files are mismatches');
});

test('the pinned doc section names the same three hashes', () => {
  const doc = fs.readFileSync(path.join(REPO, 'docs', 'research', 'checklist-pilot-2026-11.md'), 'utf8');
  for (const { sha256 } of Object.values(FROZEN.files)) assert.ok(doc.includes(sha256), `the doc does not record ${sha256}`);
});

test('the instrument is seen to fail: a one-byte change to any of the three is reported, (unretired)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'checklist-frozen-'));
  TMP.push(tmp);
  for (const { path: rel } of Object.values(FROZEN.files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), path.join(tmp, rel));
  }
  const pinned = { retired: null, files: pinsOf(tmp) };
  assert.equal(verifyFrozen(tmp, pinned).ok, true, 'control: an untouched copy verifies');
  for (const [name, { path: rel }] of Object.entries(FROZEN.files)) {
    const abs = path.join(tmp, rel);
    const original = fs.readFileSync(abs, 'utf8');
    fs.writeFileSync(abs, `${original} `);
    const v = verifyFrozen(tmp, pinned);
    assert.deepEqual(v.mismatches.map((m) => m.name), [name]);
    fs.writeFileSync(abs, original);
  }
});

test('retired: --confirmation runs on the drifted instrument and its record says retired', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'checklist-retired-'));
  TMP.push(out);
  // Control: this repo's matcher and scoring code have moved off the historical pins.
  assert.equal(verifyFrozen(REPO, { retired: null }).ok, false);
  const tip = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
  const cli = path.join(REPO, 'scripts', 'checklist-pilot.mjs');
  const r = spawnSync(process.execPath, [cli, '--replay', '--confirmation', '--tip', tip, '--count', '1', '--out-dir', path.join(out, 'o'), '--json'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).confirmation.retired.reason, /#693/);
});
