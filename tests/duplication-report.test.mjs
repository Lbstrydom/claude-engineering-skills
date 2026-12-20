/**
 * @fileoverview Findings from the duplication wave: display cap and order, grouping, advice per pair class, the failure
 * findings, and the exclusion list.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  isDuplicationQueryExcluded, isDuplicationReportClean, MAX_SHOWN_MATCHES, selectShown, fallbackMatches, buildReviewFindings,
  buildReviewerFailedFinding, buildDetectorFailedFinding, finalizeDeterministicFindings, describePair, _resetDuplicationIdCounter,
  DETECTOR_FAILURE_CODES,
} from '../scripts/lib/audit/duplication-report.mjs';
import { fakePair } from './helpers/lookalike-pairs.mjs';

beforeEach(() => _resetDuplicationIdCounter());
const match = (over = {}, extra = {}) => ({ pair: fakePair(over), severity: 'MEDIUM', rationale: 'same job', direct: false, ...extra });

describe('exclusions and cleanliness', () => {
  it('excludes the fixture test and nothing like it', () => {
    assert.equal(isDuplicationQueryExcluded('tests/arch-intent-adapter-java.test.mjs'), true);
    assert.equal(isDuplicationQueryExcluded('tests/arch-intent-adapter-other.test.mjs'), false);
  });
  it('only state clean is clean', () => {
    assert.equal(isDuplicationReportClean({ state: 'clean' }), true);
    for (const state of ['unavailable', 'failed', 'findings']) assert.equal(isDuplicationReportClean({ state }), false);
  });
});

describe('selectShown — at most 10, in the stated order', () => {
  it('12 matches show 10 and report 2 cut; the cut ones are the last in order', () => {
    const ms = [
      ...Array.from({ length: 5 }, (_, i) => match({ id: `p${i}`, pairClass: 'production', overlap: 0.6 + i / 100 })),
      ...Array.from({ length: 4 }, (_, i) => match({ id: `h${i}`, pairClass: 'test-helper', overlap: 0.9 })),
      ...Array.from({ length: 3 }, (_, i) => match({ id: `t${i}`, pairClass: 'test-copies-production', overlap: 0.7 + i / 100 })),
    ];
    const { shown, cut } = selectShown(ms);
    assert.equal(MAX_SHOWN_MATCHES, 10);
    assert.equal(shown.length, 10);
    assert.equal(cut.length, 2);
    assert.deepEqual(shown.slice(0, 3).map((m) => m.pair.pairClass), Array(3).fill('test-copies-production'));
    assert.deepEqual(shown.slice(3, 8).map((m) => m.pair.pairClass), Array(5).fill('production'));
    assert.deepEqual(cut.map((m) => m.pair.pairClass), ['test-helper', 'test-helper']);
    // control: with room for all twelve, nothing is cut
    assert.equal(selectShown(ms, 12).cut.length, 0);
  });

  it('identical comes before similar within a class, then by overlap', () => {
    const ms = [
      match({ id: 's-hi', overlap: 0.95 }), match({ id: 'same', identical: true, overlap: 1 }), match({ id: 's-lo', overlap: 0.6 }),
    ];
    assert.deepEqual(selectShown(ms).shown.map((m) => m.pair.id), ['same', 's-hi', 's-lo']);
  });
});

describe('buildReviewFindings', () => {
  it('one finding per changed function, at the highest severity, naming the others', () => {
    const ms = [
      match({ id: 'x1', b: { path: 'src/b.mjs', name: 'one' } }),
      match({ id: 'x2', b: { path: 'src/c.mjs', name: 'two' } }, { severity: 'HIGH' }),
      match({ id: 'y1', a: { name: 'other' } }),
    ];
    const f = buildReviewFindings(ms);
    assert.equal(f.length, 2);
    assert.equal(f[0].severity, 'HIGH');
    assert.match(f[0].detail, /Also matches: src\/c\.mjs:two/);
    assert.equal(f[1].severity, 'MEDIUM');
  });

  it('is_quick_fix is always true; is_mechanical only when no model judged it', () => {
    const [judged] = buildReviewFindings([match()]);
    const [direct] = buildReviewFindings([match({ identical: true, overlap: 1 }, { direct: true, rationale: null })]);
    assert.deepEqual([judged.is_quick_fix, judged.is_mechanical, direct.is_quick_fix, direct.is_mechanical], [true, false, true, true]);
    assert.match(direct.detail, /is an identical copy of/);
  });

  it('gives the advice of the pair class', () => {
    const prod = buildReviewFindings([match({ pairClass: 'production' })])[0];
    assert.match(prod.recommendation, /Import\/reuse src\/b\.mjs:bar/);
    const helper = buildReviewFindings([match({ pairClass: 'test-helper' })])[0];
    assert.match(helper.recommendation, /shared test helpers/);
    assert.match(helper.recommendation, /its own test if it contains logic/);
    const copies = buildReviewFindings([match({ pairClass: 'test-copies-production', a: { path: 'tests/x.test.mjs' }, b: { path: 'src/lib.mjs', name: 'real' } })])[0];
    assert.match(copies.recommendation, /Import src\/lib\.mjs:real in the test/);
    assert.match(copies.recommendation, /checks its own copy/);
    assert.equal(copies.pairClass, 'test-copies-production');
    // control: the classes do not share advice
    assert.doesNotMatch(prod.recommendation, /shared test helpers/);
  });

  it('says when only this copy was edited', () => {
    const [f] = buildReviewFindings([match({ diverged: true })]);
    assert.match(f.detail, /only this copy was edited/);
    assert.doesNotMatch(buildReviewFindings([match()])[0].detail, /only this copy was edited/);
  });
});

describe('a failed review', () => {
  it('only near-identical pairs of at least 25 tokens stand on their own', () => {
    const big = fakePair({ id: 'big', overlap: 0.9 });
    const lowOverlap = fakePair({ id: 'low', overlap: 0.7 });
    const small = fakePair({ id: 'small', overlap: 0.95, a: { tokenCount: 24 } });
    const got = fallbackMatches([big, lowOverlap, small]);
    assert.deepEqual(got.map((m) => m.pair.id), ['big']);
    assert.deepEqual([got[0].severity, got[0].fallback, got[0].rationale], ['MEDIUM', true, null]);
  });

  it('one control finding states the count', () => {
    const f = buildReviewerFailedFinding(7);
    assert.match(f.detail, /^REVIEWER_FAILED: 7 look-alike pair\(s\) were not reviewed/);
    assert.equal(f.is_quick_fix, true);
  });
});

describe('detector failure finding', () => {
  it('keeps its prefix and carries only a code from the closed list', () => {
    for (const code of DETECTOR_FAILURE_CODES) assert.match(buildDetectorFailedFinding(code).detail, new RegExp(`^DUPLICATION_DETECTOR_FAILED: ${code} `));
    const f = buildDetectorFailedFinding('ENOENT: no such file C:\\Users\\me\\.env key=sk-123');
    assert.match(f.detail, /^DUPLICATION_DETECTOR_FAILED: INTERNAL /);
    assert.ok(!f.detail.includes('sk-123') && !f.detail.includes('Users'));
    assert.equal(f.is_quick_fix, true);
  });
});

describe('pairs in the result JSON carry paths and names, never code', () => {
  it('describePair', () => {
    const d = describePair(fakePair({ overlap: 0.91234 }), 'different job');
    assert.deepEqual(d, { id: 'dup-synth1', class: 'production', a: 'src/a.mjs:foo', b: 'src/b.mjs:bar', overlap: 0.912, identical: false, rationale: 'different job' });
    assert.ok(!JSON.stringify(d).includes('return a + 1'));
  });
});

describe('orphaned pragma', () => {
  it('becomes a MEDIUM finding saying the target is gone', () => {
    const [f] = finalizeDeterministicFindings([{ type: 'orphaned-pragma', filePath: 'a.mjs', symbolName: 'foo', target: { file: 'gone.mjs', symbolName: 'bar' }, reason: 'frozen' }]);
    assert.equal(f.severity, 'MEDIUM');
    assert.match(f.detail, /no longer exists in the working tree/);
    assert.throws(() => finalizeDeterministicFindings([{ type: 'x' }]));
  });
  it('long paths and a long reason still fit the finding schema', async () => {
    const { FindingSchema } = await import('../scripts/lib/schemas.mjs');
    const filePath = `${'a'.repeat(300)}/file.mjs`;
    const [f] = finalizeDeterministicFindings([{ type: 'orphaned-pragma', filePath, symbolName: 'foo', target: { file: `${'b'.repeat(300)}/gone.mjs`, symbolName: 'bar' }, reason: 'r'.repeat(200) }]);
    assert.equal(FindingSchema.safeParse(f).success, true);
    assert.deepEqual(f.affectedFiles, [filePath]);
  });
});

describe('buildReviewFindings — text stays inside the finding schema', () => {
  it('two 310-character paths and several matches parse with the real schema, in the stated cut order', async () => {
    const { FindingSchema } = await import('../scripts/lib/schemas.mjs');
    const long = (c) => `${c.repeat(300)}/file.mjs`;
    const probe = { path: long('a'), name: 'probeFn' };
    const ms = ['b', 'c', 'd'].map((c, i) => match({ id: `p${i}`, a: probe, b: { path: long(c), name: `other${i}` }, diverged: true }, { rationale: 'R'.repeat(200) }));
    const [f] = buildReviewFindings(ms);
    assert.ok(f.detail.length <= 600 && f.recommendation.length <= 600 && f.section.length <= 120, 'all three capped');
    assert.ok(f.detail.endsWith('\u2026') && f.recommendation.endsWith('\u2026') && f.section.endsWith('\u2026'));
    assert.ok(f.detail.startsWith(`${probe.path}:probeFn`.slice(0, 100)), 'the pair reference leads and survives');
    assert.ok(!f.detail.includes('Also matches'), 'the least important part is the one cut');
    assert.deepEqual(f.affectedFiles.sort(), [probe.path, long('b'), long('c'), long('d')].sort(), 'affectedFiles keeps full paths');
    assert.equal(FindingSchema.safeParse(f).success, true);
    // control: a short finding is unchanged and has no ellipsis
    const [s] = buildReviewFindings([match()]);
    assert.ok(!s.detail.endsWith('\u2026') && FindingSchema.safeParse(s).success);
  });
});
