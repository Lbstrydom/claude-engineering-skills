/**
 * Upstream e7bd717e: a gap-challenge pass that did not run must not read as "no gap". It is stored as `gap: null`, it
 * cannot clear a recorded review verdict, and `extract` reports it with exit 3.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reconcile, applyGapAssessments } from '../scripts/lib/requirements/ledger.mjs';
import { classifyGaps } from '../scripts/lib/requirements/gap-challenge.mjs';
import { renderRequirementsMap } from '../scripts/lib/requirements/render.mjs';
import { cmdExtract } from '../scripts/requirements.mjs';

const ID = 'REQ-safety-0000aaaa';
const F = 'a.mjs';
const cand = (over = {}) => ({ id: ID, assertion: 'The worker never retries a 400.', kind: 'safety', checkable: true, provenance: [{ file: F, anchor: 'retry' }], appliesTo: [], evidence: { code: [], tests: [] }, confidence: 'high', seenInRuns: 2, ...over });
const timedOut = () => classifyGaps([cand()], { call: async () => ({ state: 'timeout' }) });
const genuine = (gap, rationale = 'looks like a bug') => ({ requirementId: ID, gap, conflictsWith: [], rationale });
const run = (gapAssessments, priorLedger) => reconcile({ candidates: [cand()], coveredFiles: [F], gapAssessments, priorLedger });

const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

describe('a degraded gap pass is unmeasured, never "none"', () => {
  it('reconcile records gap: null', async () => {
    assert.equal(run(await timedOut()).requirements[0].gap, null);
  });

  it('control: a genuine "none" is kept', () => {
    assert.equal(run([genuine('none', 'sound')]).requirements[0].gap.gap, 'none');
  });

  it('a degraded re-read cannot clear a recorded review verdict or promote the rule', async () => {
    const prior = run([genuine('observed-but-unintended')]);
    const after2 = run(await timedOut(), prior).requirements[0];
    assert.equal(after2.gap.gap, 'observed-but-unintended');
    assert.equal(after2.status, 'needs-review');
  });

  it('reassess keeps an entry unchanged when its new assessment is degraded', async () => {
    const [req] = run(await timedOut()).requirements;
    applyGapAssessments([req], await timedOut(), {});
    assert.equal(req.gap, null);
  });

  it('the map states how many rules were not assessed, and says nothing when all were', async () => {
    assert.match(renderRequirementsMap(run(await timedOut())), /gap pass did not assess 1 requirement/i);
    assert.doesNotMatch(renderRequirementsMap(run([genuine('none', 'sound')])), /did not assess/);
  });

  it('cmdExtract reports the number of candidates it could not assess', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-gap-')); dirs.push(dir);
    fs.mkdirSync(path.join(dir, '.requirements'));
    const usage = { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unknownCostCalls: 0 };
    const stats = { groups: 0, fallbackGroups: 0, sameCount: 0, containsCount: 0, overlapCount: 0, refusedNumbers: 0, refusedInvalid: 0, droppedDuplicates: 0, usage };
    const deps = {
      extract: async () => ({ candidates: [cand()], coveredFiles: [F], runsSucceeded: 2, runsRequested: 2, pairing: stats, usage }),
      pairPriors: async () => ({ rewords: [], judgedFiles: [], stats }),
    };
    const out = [process.stdout.write, process.stderr.write];
    process.stderr.write = () => true;
    let degraded; let clean;
    try {
      degraded = await cmdExtract(['--files', F], dir, { ...deps, classifyBatched: timedOut });
      clean = await cmdExtract(['--files', F], dir, { ...deps, classifyBatched: async () => [genuine('none', 'sound')] });
    } finally { [process.stdout.write, process.stderr.write] = out; }
    assert.equal(degraded.gapUnassessed, 1);
    assert.equal(clean.gapUnassessed, 0);
  });

  it('the extract command exits 3 on an unassessed candidate (the refresh, which calls cmdExtract in-process, is not affected)', () => {
    const src = fs.readFileSync(new URL('../scripts/requirements.mjs', import.meta.url), 'utf-8');
    assert.match(src, /gapUnassessed > 0\) process\.exitCode = 3/);
  });
});
