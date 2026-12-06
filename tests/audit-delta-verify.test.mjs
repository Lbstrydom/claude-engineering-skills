/**
 * Red-repro for upstream report 7a73f3f4: a capped audit followed by a small, tested fix needs an honest, cheap
 * verify that is NOT a way around the audit. Each NEVER in docs/plans/audit-delta-verify.md §3 has a test here that
 * must be seen to refuse, plus the positive control (an eligible delta) so a refuse-everything bug cannot pass.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateDelta, deltaVerdict, buildDeltaRecord, formatDeltaNote, DELTA_LIMITS, GOVERNANCE_PATTERNS,
} from '../scripts/lib/audit/delta-verify.mjs';

const FROM = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const parent = (o = {}) => ({ auditedSha: FROM, runId: 'run-12345678', auditedFiles: ['src/a.js', 'src/b.js', 'tests/a.test.js'], depth: 0, cumulativeLines: 0, ...o });
const range = (o = {}) => ({ from: FROM, isAncestor: true, mergeCommits: 0, patchBytes: 1000, files: [{ path: 'src/a.js', added: 5, deleted: 2 }], ...o });
const ev = (p = {}, r = {}, opts = {}) => evaluateDelta({ parent: parent(p), range: range(r), options: opts });
const codes = (res) => res.refusals.map((x) => x.code);

describe('evaluateDelta — positive control', () => {
  test('a small in-scope delta on a linear range is eligible', () => {
    const r = ev();
    assert.equal(r.eligible, true, JSON.stringify(r.refusals));
    assert.equal(r.summary.changedLines, 7);
    assert.equal(r.summary.files, 1);
  });
});

describe('evaluateDelta — what it must NEVER let through', () => {
  test('no parent audit evidence -> refused (a delta extends an audit; it cannot start one)', () => {
    assert.deepEqual(codes(evaluateDelta({ parent: null, range: range(), options: {} })), ['DELTA_PARENT_UNAUDITED']);
  });
  test('parent evidence for a different sha is not evidence for this one', () => {
    assert.ok(codes(ev({ auditedSha: 'c'.repeat(40) })).includes('DELTA_PARENT_UNAUDITED'));
  });
  test('not an ancestor (rebase / force-push rewrote history) -> refused', () => {
    assert.ok(codes(ev({}, { isAncestor: false })).includes('DELTA_NOT_ANCESTOR'));
  });
  test('a merge commit in the range (pulls in code nobody audited) -> refused', () => {
    assert.ok(codes(ev({}, { mergeCommits: 1 })).includes('DELTA_HAS_MERGE'));
  });
  test('an empty delta is not a pass, it is nothing to audit', () => {
    assert.deepEqual(codes(ev({}, { files: [] })), ['DELTA_EMPTY']);
  });
  test('over the line cap -> full round required, and no option lifts it', () => {
    const files = [{ path: 'src/a.js', added: DELTA_LIMITS.maxChangedLines, deleted: 1 }];
    assert.ok(codes(ev({}, { files }, { allowNewFiles: 'a long enough reason here' })).includes('DELTA_OVER_SIZE'));
  });
  test('exactly at the line cap is allowed (boundary)', () => {
    const files = [{ path: 'src/a.js', added: DELTA_LIMITS.maxChangedLines, deleted: 0 }];
    assert.equal(ev({}, { files }).eligible, true);
  });
  test('over the file cap -> refused', () => {
    const names = ['src/a.js', 'src/b.js', 'tests/a.test.js', 'src/c.js'];
    const files = names.map((path) => ({ path, added: 1, deleted: 0 }));
    assert.ok(codes(ev({ auditedFiles: names }, { files })).includes('DELTA_OVER_SIZE'));
  });
  test('a file outside the original audit scope -> refused by default', () => {
    const res = ev({}, { files: [{ path: 'src/new.js', added: 3, deleted: 0 }] });
    assert.deepEqual(codes(res), ['DELTA_OUT_OF_SCOPE']);
    assert.deepEqual(res.refusals[0].paths, ['src/new.js']);
  });
  test('out-of-scope is allowed only with a reason of 15+ chars, and still counts toward size', () => {
    const f = [{ path: 'src/new.js', added: 3, deleted: 0 }];
    assert.ok(codes(ev({}, { files: f }, { allowNewFiles: 'too short' })).includes('DELTA_OUT_OF_SCOPE'));
    const ok = ev({}, { files: f }, { allowNewFiles: 'extracted helper needed by the fix' });
    assert.equal(ok.eligible, true);
    assert.equal(ok.summary.allowedNewFiles, true);
  });
  test('governance paths are refused even WITH allowNewFiles (the audit cannot be edited out from under itself)', () => {
    for (const p of ['scripts/openai-audit.mjs', 'scripts/lib/audit/round-cap.mjs', '.githooks/pre-push', '.github/workflows/full-suite.yml',
      'package.json', 'package-lock.json', '.file-size-baseline.json', '.audit-loop/domain-map.json', 'CODEOWNERS', 'skills/audit-code/SKILL.md',
      'supabase/migrations/20261206_x.sql', 'scripts/ci-merge.mjs']) {
      const res = ev({ auditedFiles: [p] }, { files: [{ path: p, added: 1, deleted: 0 }] }, { allowNewFiles: 'a long enough reason here' });
      assert.ok(codes(res).includes('DELTA_GOVERNANCE_PATH'), `${p} must be refused: ${JSON.stringify(res.refusals)}`);
    }
  });
  test('every lockfile and nested manifest is governance, in scope or not', () => {
    for (const p of ['yarn.lock', 'uv.lock', 'Pipfile.lock', 'docs/CODEOWNERS', '.github/CODEOWNERS', 'pnpm-lock.yaml', 'packages/a/package.json', 'apps/web/package-lock.json', 'Cargo.lock', 'scripts/lib/cli-io.mjs']) {
      assert.ok(codes(ev({ auditedFiles: [p] }, { files: [{ path: p, added: 1, deleted: 0 }] })).includes('DELTA_GOVERNANCE_PATH'), p);
    }
  });
  test('a patch over the byte cap is refused even when it is one changed line (a 10 MiB line is not small)', () => {
    assert.ok(codes(ev({}, { patchBytes: DELTA_LIMITS.maxPatchBytes + 1 })).includes('DELTA_OVER_SIZE'));
  });
  test('an unknown patch size is over, never zero', () => {
    assert.ok(codes(ev({}, { patchBytes: undefined })).includes('DELTA_OVER_SIZE'));
    assert.ok(codes(ev({}, { patchBytes: Infinity })).includes('DELTA_OVER_SIZE'));
  });
  test('governance list is real, frozen and non-trivial', () => {
    assert.ok(Object.isFrozen(GOVERNANCE_PATTERNS));
    assert.ok(GOVERNANCE_PATTERNS.length >= 8);
  });
  test('sensitive paths are refused even when in scope', () => {
    const res = ev({ auditedFiles: ['.env'] }, { files: [{ path: '.env', added: 1, deleted: 0 }] });
    assert.ok(codes(res).includes('DELTA_SENSITIVE_PATH'));
  });
  test('a delta on a delta may not outgrow the cumulative cap (chain cannot launder a big change in small steps)', () => {
    const res = ev({ cumulativeLines: DELTA_LIMITS.maxCumulativeLines - 3, depth: 1 });
    assert.ok(codes(res).includes('DELTA_CUMULATIVE_OVER'));
  });
  test('chain depth is bounded', () => {
    assert.ok(codes(ev({ depth: DELTA_LIMITS.maxChainDepth })).includes('DELTA_CHAIN_TOO_LONG'));
  });
  test('binary / unknown line counts (added or deleted null) are treated as over size, never as zero', () => {
    const res = ev({}, { files: [{ path: 'src/a.js', added: null, deleted: null }] });
    assert.ok(codes(res).includes('DELTA_OVER_SIZE'));
  });
  test('renames and deletes of in-scope files are in scope; a rename INTO a new path is not', () => {
    assert.ok(codes(ev({}, { files: [{ path: 'src/z.js', oldPath: 'src/a.js', added: 1, deleted: 0 }] })).includes('DELTA_OUT_OF_SCOPE'));
  });
  test('all reasons are reported together, not first-fail', () => {
    const res = ev({}, { isAncestor: false, mergeCommits: 2 });
    assert.deepEqual(codes(res).sort(), ['DELTA_HAS_MERGE', 'DELTA_NOT_ANCESTOR']);
  });
});

describe('deltaVerdict — an unmeasured delta is never a pass', () => {
  const HT = 'c'.repeat(40);
  const expect_ = { headSha: HEAD, headTree: HT };
  const good = (o = {}) => ({ verdict: 'PASS', findings: [], runStatus: 'complete', _coverage: { status: 'complete', gate: 'pass' }, _auditedSha: HEAD, _auditedTree: HT, ...o });
  const dv = (r) => deltaVerdict(r, expect_);
  test('a complete, covered result for exactly this head, no findings -> PASS (positive control)', () => assert.equal(dv(good()).verdict, 'PASS'));
  test('{} is not a pass (fail closed)', () => assert.equal(dv({}).verdict, 'UNMEASURED'));
  test('an ERROR verdict with an empty findings list is not a pass', () => assert.equal(dv(good({ verdict: 'ERROR', runStatus: 'error' })).verdict, 'UNMEASURED'));
  test('ERROR verdict with a complete-looking runStatus is not a pass', () => assert.equal(dv(good({ verdict: 'ERROR' })).verdict, 'UNMEASURED'));
  test('a finding with a missing or unknown severity makes the result uncountable, not clean', () => {
    assert.equal(dv(good({ findings: [{ severity: 'critical' }] })).verdict, 'UNMEASURED');
    assert.equal(dv(good({ findings: [{}] })).verdict, 'UNMEASURED');
    assert.equal(dv(good({ findings: [null] })).verdict, 'UNMEASURED');
  });
  test('a missing or non-array findings list is not a pass', () => {
    const r = good(); delete r.findings;
    assert.equal(dv(r).verdict, 'UNMEASURED');
    assert.equal(dv(good({ findings: 'none' })).verdict, 'UNMEASURED');
  });
  test('partial coverage is not a pass', () => assert.equal(dv(good({ _coverage: { status: 'partial', gate: 'pass' } })).verdict, 'UNMEASURED'));
  test('a result for another sha or tree is not a pass', () => {
    assert.equal(dv(good({ _auditedSha: 'd'.repeat(40) })).verdict, 'UNMEASURED');
    assert.equal(dv(good({ _auditedTree: 'd'.repeat(40) })).verdict, 'UNMEASURED');
  });
  test('no expected subject -> not a pass', () => assert.equal(deltaVerdict(good(), undefined).verdict, 'UNMEASURED'));
  test('a HIGH or MEDIUM finding -> FAIL', () => {
    assert.equal(dv(good({ findings: [{ severity: 'MEDIUM' }] })).verdict, 'FAIL');
    assert.equal(dv(good({ findings: [{ severity: 'HIGH' }] })).verdict, 'FAIL');
  });
  test('LOW only -> PASS (reported, not blocking)', () => assert.equal(dv(good({ findings: [{ severity: 'LOW' }] })).verdict, 'PASS'));
  test('INCOMPLETE -> UNMEASURED, not PASS', () => assert.equal(dv(good({ verdict: 'INCOMPLETE' })).verdict, 'UNMEASURED'));
  test('missing result -> UNMEASURED', () => assert.equal(dv(null).verdict, 'UNMEASURED'));
  test('a model tag cannot excuse a finding (pre-existing / out-of-scope tags do not count)', () => {
    assert.equal(dv(good({ findings: [{ severity: 'HIGH', tags: ['pre-existing'] }] })).verdict, 'FAIL');
  });
});

describe('record and note', () => {
  const evald = ev({}, {}, { allowNewFiles: undefined });
  const rec = buildDeltaRecord({ parent: parent(), headSha: HEAD, headTree: 'c'.repeat(40), evaluation: evald, verdict: { verdict: 'PASS', high: 0, medium: 0, low: 1 }, nowIso: '2026-12-06T10:00:00Z', sid: 'audit-code-1' });
  test('the record names its parent run, sha, head and says it is not a round', () => {
    assert.equal(rec.kind, 'audit-delta/v1');
    assert.equal(rec.parent.runId, 'run-12345678');
    assert.equal(rec.parent.auditedSha, FROM);
    assert.equal(rec.headSha, HEAD);
    assert.equal(rec.countsAsRound, false);
    assert.equal(rec.depth, 1);
    assert.equal(rec.cumulativeLines, 7);
  });
  test('the PR-body note is one line with both shas, size, verdict, and says delta-not-full', () => {
    const note = formatDeltaNote(rec);
    assert.equal(note.split('\n').length, 1);
    assert.match(note, /^Audit-Delta: PASS /);
    assert.ok(note.includes(FROM.slice(0, 12)) && note.includes(HEAD.slice(0, 12)));
    assert.match(note, /7 lines/);
    assert.match(note, /delta audit, not a full round/);
  });
  test('a non-PASS verdict never yields a record that can read as audited', () => {
    assert.throws(() => buildDeltaRecord({ parent: parent(), headSha: HEAD, headTree: 'c'.repeat(40), evaluation: ev({}, { isAncestor: false }), verdict: { verdict: 'PASS' }, sid: 's' }), /not eligible/);
    assert.throws(() => buildDeltaRecord({ parent: parent(), headSha: HEAD, headTree: 'c'.repeat(40), evaluation: evald, verdict: { verdict: 'UNMEASURED' }, sid: 's' }), /PASS/);
  });
});

describe('the allow reason is recorded', () => {
  test('an out-of-scope allowance carries its reason into the record and the note', () => {
    const e = ev({}, { files: [{ path: 'src/new.js', added: 3, deleted: 0 }] }, { allowNewFiles: 'extracted helper the fix needs' });
    const rec = buildDeltaRecord({ parent: parent(), headSha: HEAD, headTree: 'c'.repeat(40), evaluation: e, verdict: { verdict: 'PASS' }, sid: 's' });
    assert.equal(rec.allowReason, 'extracted helper the fix needs');
    assert.match(formatDeltaNote(rec), /extracted helper the fix needs/);
  });
});

describe('a one-line note', () => {
  test('an allow reason containing a line break is no reason at all', () => {
    const f = [{ path: 'src/new.js', added: 3, deleted: 0 }];
    assert.ok(codes(ev({}, { files: f }, { allowNewFiles: 'a reason long enough\nsecond line' })).includes('DELTA_OUT_OF_SCOPE'));
  });
  test('a caller-attested scope base is named in the note, on one line', () => {
    const rec = buildDeltaRecord({ parent: parent(), headSha: HEAD, headTree: 'c'.repeat(40), evaluation: ev(), verdict: { verdict: 'PASS' }, sid: 's', scope: { base: 'd'.repeat(40), source: 'caller-base' } });
    const note = formatDeltaNote(rec);
    assert.equal(note.split('\n').length, 1);
    assert.match(note, /attested by caller/);
  });
});

describe('the unaudited refusal names the shared-marker limit', () => {
  test('DELTA_PARENT_UNAUDITED says the evidence is one shared file and to run one audit at a time', () => {
    const r = evaluateDelta({ parent: null, range: range(), options: {} });
    assert.match(r.refusals[0].detail, /shared \.audit\/last-audit-run\.json/);
    assert.match(r.refusals[0].detail, /one audit at a time per working tree/);
  });
});
