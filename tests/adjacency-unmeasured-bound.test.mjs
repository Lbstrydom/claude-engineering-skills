/**
 * @fileoverview AIO-5 (docs/plans/drift-backlog-burndown.md Phase 3): an adjacency LIMIT that was reached adds an UNMEASURED coverage
 * notice naming the setting, and keeps its blocking MEDIUM quick-fix control finding (REQ-safety-01c256d4, REQ-safety-38b1baaa: the plan's first
 * design, replacing the finding with the notice, was reverted in cluster C round 2). A FAILURE to read stays a blocking finding. Each test
 * drives both bound kinds end to end: detector record -> composed result -> pass -> coverage ledger -> summary line -> final-gate envelope.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { INCOMPLETENESS_KINDS, incompleteness, boundOf, isBoundHit } from '../scripts/lib/audit/adjacency-state.mjs';
import { composeAdjacencyResult, unmeasuredBounds } from '../scripts/lib/audit/adjacency-compose.mjs';
import { runAdjacencyPass } from '../scripts/lib/audit/adjacency-pass.mjs';
import { createCoverageRecorder, buildCoverageReport } from '../scripts/lib/audit/file-coverage.mjs';
import { formatAuditSummaryLine } from '../scripts/lib/audit/findings-pipeline.mjs';
import { coverageBlockFor } from '../scripts/lib/final-review/envelope.mjs';

const analysisWith = (inc) => ({ coverage: { containersEnumerated: 3, statementsJudged: 3 }, candidates: [], incompleteness: inc, threw: null });
const ENUM = incompleteness(INCOMPLETENESS_KINDS.ENUMERATION_BOUND, 'a.mjs', 'maxContainers=20 reached', boundOf('maxContainers', 20));
const INPUT = incompleteness(INCOMPLETENESS_KINDS.INPUT_BOUND, 'diff', '99 changed files exceeds maxChangedFiles=60', boundOf('maxChangedFiles', 60));
const FAILURE = incompleteness(INCOMPLETENESS_KINDS.INPUT_BOUND, 'diff', 'numstat failed: EXEC_FAILED');   // no bound tag: it could not look

describe('the bound tag is the discriminator', () => {
  test('boundOf names the setting that raises each limit; an untagged record is not a bound hit', () => {
    assert.equal(boundOf('maxContainers', 20).setting, 'ADJACENCY_MAX_CONTAINERS');
    assert.equal(boundOf('maxChangedFiles', 60).setting, 'ADJACENCY_MAX_CHANGED_FILES');
    assert.equal(isBoundHit(ENUM) && isBoundHit(INPUT), true);
    assert.equal(isBoundHit(FAILURE), false);
  });
  test('compose: EVERY record, a bound hit included, keeps its blocking control finding (REQ-safety-01c256d4 / 38b1baaa)', () => {
    for (const rec of [ENUM, INPUT]) {
      const c = composeAdjacencyResult({ analysis: analysisWith([rec]) });
      assert.equal(c.findings.length, 1, `${rec.kind}: still one separate control finding`);
      assert.deepEqual([c.findings[0].severity, c.findings[0].is_quick_fix], ['MEDIUM', true], 'incompleteness blocks convergence');
      assert.match(c.findings[0].recommendation, new RegExp(rec.bound.setting));
      assert.deepEqual(unmeasuredBounds(c.result).map((b) => b.name), [rec.bound.name]);
    }
    const f = composeAdjacencyResult({ analysis: analysisWith([FAILURE]) });
    assert.ok(f.findings.some((x) => x.category.includes('coverage incomplete') && x.severity === 'MEDIUM' && x.is_quick_fix === true), 'a failure to read stays a blocking finding');
    assert.deepEqual(unmeasuredBounds(f.result), []);
  });
});

describe('end to end: both bound kinds reach the ledger, the summary line and the final-gate envelope', () => {
  for (const [label, rec, setting] of [['enumeration bound', ENUM, 'ADJACENCY_MAX_CONTAINERS'], ['input bound', INPUT, 'ADJACENCY_MAX_CHANGED_FILES']]) {
    test(label, async () => {
      const out = await runAdjacencyPass({
        openai: null, passPrompt: () => ({}), auditBaseCommit: 'HEAD',
        ctx: { changedFiles: ['a.mjs'], __runAdjacencyAnalysis: async () => analysisWith([rec]) },
      });
      assert.equal(out.result.findings.filter((f) => f.severity === 'MEDIUM' && f.is_quick_fix).length, 1, 'the limit still blocks convergence');
      assert.equal(out._wave.state, 'unmeasured');
      assert.match(out._wave.reason, new RegExp(setting));

      const rec2 = createCoverageRecorder();
      rec2.recordRead('backend', { requested: 0, full: ['a.mjs'], headTruncated: [], budgetOmitted: [], unreadable: [], sensitiveExcluded: [], redactionShortened: [], charsRendered: 0, charsOnDisk: 0 });
      rec2.markPass('backend', true);
      const cov = buildCoverageReport({ changed: ['a.mjs'], recorder: rec2, existsOnDisk: () => true, waves: [{ id: 'adjacency', ...out._wave }] });
      const line = formatAuditSummaryLine({ verdict: 'PASS', high: 0, medium: 0, low: 0, latencyMs: 1000, coverage: cov });
      assert.match(line, /UNMEASURED: adjacency/);
      assert.match(line, new RegExp(setting));
      assert.match(coverageBlockFor({ rounds: [{ _coverage: cov }] }), /UNMEASURED +adjacency/);
    });
  }
  test('control: a wave that measured everything adds no UNMEASURED segment', async () => {
    const out = await runAdjacencyPass({ openai: null, passPrompt: () => ({}), auditBaseCommit: 'HEAD', ctx: { changedFiles: ['a.mjs'], __runAdjacencyAnalysis: async () => analysisWith([]) } });
    assert.equal(out._wave.state, 'completed');
  });
});
