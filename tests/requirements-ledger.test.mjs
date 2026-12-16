/**
 * Tests for scripts/lib/requirements/ledger.mjs
 * Plan: docs/plans/requirements-layer.md — Plan-Phase A.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RequirementsLedgerSchema } from '../scripts/lib/requirements/schema.mjs';
import { loadLedger, writeLedger, reconcile, deriveIndex, statusFor, inferAmbiguousFromStatus, applyGapAssessments, dropGoneFiles } from '../scripts/lib/requirements/ledger.mjs';
import { OverridesSchema } from '../scripts/lib/requirements/schema.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function cand(over = {}) {
  return {
    id: 'REQ-correctness-aaaaaaaa', assertion: 'The reconcile step is idempotent.',
    kind: 'correctness', checkable: true,
    provenance: [{ file: 'scripts/lib/requirements/ledger.mjs', anchor: 'reconcile' }],
    appliesTo: [], evidence: { code: [], tests: [] }, seenInRuns: 2, confidence: 'high', ...over,
  };
}
const gap = (id, g = 'none') => ({ requirementId: id, gap: g, conflictsWith: [], rationale: 't' });
const COVERED = ['scripts/lib/requirements/ledger.mjs'];

describe('reconcile — status lifecycle', () => {
  it('a seenInRuns:2, gap-none candidate → active', () => {
    const l = reconcile({ candidates: [cand()], coveredFiles: COVERED, gapAssessments: [gap('REQ-correctness-aaaaaaaa')] });
    assert.equal(l.requirements[0].status, 'active');
  });
  it('a contradictory gap → needs-review (audit H4)', () => {
    const l = reconcile({ candidates: [cand()], coveredFiles: COVERED, gapAssessments: [gap('REQ-correctness-aaaaaaaa', 'contradictory')] });
    assert.equal(l.requirements[0].status, 'needs-review');
  });
  it('an observed-but-unintended gap → needs-review, kept out of the rubric (audit G1)', () => {
    const l = reconcile({ candidates: [cand()], coveredFiles: COVERED, gapAssessments: [gap('REQ-correctness-aaaaaaaa', 'observed-but-unintended')] });
    assert.equal(l.requirements[0].status, 'needs-review');
  });
  it('a seenInRuns:1 candidate → inferred-only', () => {
    const l = reconcile({ candidates: [cand({ seenInRuns: 1, confidence: 'low' })], coveredFiles: COVERED, gapAssessments: [] });
    assert.equal(l.requirements[0].status, 'inferred-only');
  });
  it('an override accept forces active even for seenInRuns:1', () => {
    const l = reconcile({
      candidates: [cand({ seenInRuns: 1, confidence: 'low' })], coveredFiles: COVERED,
      gapAssessments: [], overrides: { 'REQ-correctness-aaaaaaaa': { decision: 'accept' } },
    });
    assert.equal(l.requirements[0].status, 'active');
  });
  it('an override reject drops the requirement', () => {
    const l = reconcile({
      candidates: [cand()], coveredFiles: COVERED, gapAssessments: [],
      overrides: { 'REQ-correctness-aaaaaaaa': { decision: 'reject' } },
    });
    assert.equal(l.requirements.length, 0);
  });
});

describe('reconcile — idempotency + identity', () => {
  it('reconcile is idempotent — re-run yields identical requirements', () => {
    const args = { candidates: [cand()], coveredFiles: COVERED, gapAssessments: [gap('REQ-correctness-aaaaaaaa')] };
    const first = reconcile(args);
    const second = reconcile({ ...args, priorLedger: first });
    assert.deepEqual(second.requirements, first.requirements);
  });
  it('an override-edited assertion is applied but the frozen id is kept (audit R2-M1)', () => {
    const l = reconcile({
      candidates: [cand()], coveredFiles: COVERED, gapAssessments: [],
      overrides: { 'REQ-correctness-aaaaaaaa': { assertion: 'A human-reworded assertion of the same invariant.' } },
    });
    assert.equal(l.requirements[0].id, 'REQ-correctness-aaaaaaaa');
    assert.match(l.requirements[0].assertion, /human-reworded/);
  });
  it('seenInRuns is a high-water mark — a degraded 1-run re-run does not downgrade (audit G2)', () => {
    const prior = reconcile({ candidates: [cand({ seenInRuns: 2 })], coveredFiles: COVERED, gapAssessments: [] });
    const degraded = reconcile({
      candidates: [cand({ seenInRuns: 1, confidence: 'low' })], coveredFiles: COVERED,
      gapAssessments: [], priorLedger: prior,
    });
    assert.equal(degraded.requirements[0].seenInRuns, 2);
    assert.equal(degraded.requirements[0].status, 'active', 'not downgraded to inferred-only');
  });
});

describe('reconcile — scoped partial merge (audit G1)', () => {
  it('a prior requirement outside the new coveredFiles is retained untouched', () => {
    const priorReq = { ...cand({ id: 'REQ-safety-bbbbbbbb', assertion: 'An invariant about another file.' }),
      provenance: [{ file: 'scripts/other.mjs', anchor: 'x' }], status: 'active', gap: null };
    const prior = { requirements: [priorReq], coveredFiles: ['scripts/other.mjs'], identityAliases: {} };
    const l = reconcile({ candidates: [cand()], coveredFiles: COVERED, gapAssessments: [], priorLedger: prior });
    assert.ok(l.requirements.find((r) => r.id === 'REQ-safety-bbbbbbbb'), 'b-file requirement retained');
    assert.ok(l.requirements.find((r) => r.id === 'REQ-correctness-aaaaaaaa'), 'new requirement added');
    assert.deepEqual(l.coveredFiles, ['scripts/lib/requirements/ledger.mjs', 'scripts/other.mjs']);
  });
});

describe('reconcile — the real committed overrides.json is applied (regression)', () => {
  // The committed .requirements/overrides.json shipped for weeks as a
  // {$comment, overrides:{...}} wrapper OverridesSchema has never accepted
  // (`node scripts/requirements.mjs reconcile` threw on it every time), so
  // its one entry — a correction to REQ-persistence-7bc1224d — never actually
  // reached ledger.json. This drives the real file through the real
  // OverridesSchema and reconcile(), not a hand-rolled override object, so a
  // future re-drift back to an unparseable shape fails here instead of
  // silently no-op'ing reconcile again.
  it('parses and, applied over a matching candidate, replaces its assertion', () => {
    const overridesPath = path.join(REPO_ROOT, '.requirements/overrides.json');
    if (!fs.existsSync(overridesPath)) return; // absent is a valid state (README)
    const overrides = OverridesSchema.parse(JSON.parse(fs.readFileSync(overridesPath, 'utf-8')));
    const [id] = Object.keys(overrides);
    if (!id) return; // nothing to exercise
    const l = reconcile({
      candidates: [cand({ id, assertion: 'The stale, pre-override extracted text.' })],
      coveredFiles: COVERED, gapAssessments: [], overrides,
    });
    const req = l.requirements.find((r) => r.id === id);
    assert.ok(req, `${id} present in the reconciled ledger`);
    if (overrides[id].assertion) assert.equal(req.assertion, overrides[id].assertion.slice(0, 200));
  });
});

describe('loadLedger / writeLedger / deriveIndex', () => {
  it('round-trips through an atomic write', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-ledger-'));
    const l = reconcile({ candidates: [cand()], coveredFiles: COVERED, gapAssessments: [], commitSha: 'abc' });
    writeLedger(l, { baseDir: dir });
    const loaded = loadLedger({ baseDir: dir });
    assert.equal(loaded.requirements.length, 1);
    assert.equal(loaded.commitSha, 'abc');
  });
  it('loadLedger returns an empty ledger when absent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-ledger-'));
    assert.deepEqual(loadLedger({ baseDir: dir }).requirements, []);
  });
  it('deriveIndex projects id/assertion/kind/status only', () => {
    const l = reconcile({ candidates: [cand()], coveredFiles: COVERED, gapAssessments: [] });
    const idx = deriveIndex(l);
    assert.deepEqual(Object.keys(idx[0]).sort(), ['assertion', 'id', 'kind', 'status']);
  });
});

describe('statusFor — exported for reassess-gaps to reuse, not re-derive', () => {
  // Newly exported (2026-08-12) so a standalone gap-reassessment pass can
  // recompute status through the SAME precedence `reconcile` uses. These pin
  // that precedence directly, independent of the full reconcile() pipeline.
  const req = (over = {}) => ({ seenInRuns: 2, ...over });

  it('an override accept wins over everything, even a contradictory gap', () => {
    assert.equal(statusFor({
      req: req(), override: { decision: 'accept' },
      gap: { gap: 'contradictory' }, ambiguous: true,
    }), 'active');
  });

  it('ambiguous identity forces needs-review, even with a clean gap', () => {
    assert.equal(statusFor({ req: req(), gap: { gap: 'none' }, ambiguous: true }), 'needs-review');
  });

  it('contradictory or observed-but-unintended forces needs-review', () => {
    assert.equal(statusFor({ req: req(), gap: { gap: 'contradictory' }, ambiguous: false }), 'needs-review');
    assert.equal(statusFor({ req: req(), gap: { gap: 'observed-but-unintended' }, ambiguous: false }), 'needs-review');
  });

  it('"untested" does NOT force needs-review — a real invariant with no linked test still activates', () => {
    // Documented precedence, not an oversight: `untested` is advisory-visible
    // in the map but does not gate status the way the other two gap classes
    // do.
    assert.equal(statusFor({ req: req(), gap: { gap: 'untested' }, ambiguous: false }), 'active');
  });

  it('seenInRuns < 2 is inferred-only, once gap/ambiguous/override are all clear', () => {
    assert.equal(statusFor({ req: req({ seenInRuns: 1 }), gap: { gap: 'none' }, ambiguous: false }), 'inferred-only');
  });

  it('a clean gap seen twice is active', () => {
    assert.equal(statusFor({ req: req(), gap: { gap: 'none' }, ambiguous: false }), 'active');
  });

  it('a MISSING gap (never assessed) behaves like a clean one for status purposes', () => {
    // statusFor only demotes on an EXPLICIT contradictory/observed-but-unintended
    // verdict — `gap: null` (never assessed) must not itself demote a
    // requirement, or every degraded-placeholder entry would read as
    // needs-review, masking the real signal with noise.
    assert.equal(statusFor({ req: req(), gap: null, ambiguous: false }), 'active');
  });
});

describe('inferAmbiguousFromStatus — reconstructing a dropped signal', () => {
  // `ambiguous` is never persisted — only its effect (status) survives past
  // the reconcile() call that computed it. This is the inference a standalone
  // gap-reassessment pass needs to avoid silently demoting an
  // ambiguity-driven needs-review entry the moment its UNRELATED gap gets
  // reassessed. Found live: 7 of 14 real needs-review entries had this exact
  // shape (gap:'none', a degraded-placeholder rationale).
  it('needs-review + a non-severity gap ⇒ must have been ambiguity', () => {
    assert.equal(inferAmbiguousFromStatus({ status: 'needs-review', gap: { gap: 'none' } }), true);
    assert.equal(inferAmbiguousFromStatus({ status: 'needs-review', gap: null }), true);
    assert.equal(inferAmbiguousFromStatus({ status: 'needs-review', gap: { gap: 'untested' } }), true);
  });

  it('needs-review + a SEVERITY gap ⇒ the gap explains it, not ambiguity', () => {
    assert.equal(inferAmbiguousFromStatus({ status: 'needs-review', gap: { gap: 'contradictory' } }), false);
    assert.equal(inferAmbiguousFromStatus({ status: 'needs-review', gap: { gap: 'observed-but-unintended' } }), false);
  });

  it('any other status is never ambiguity-driven', () => {
    assert.equal(inferAmbiguousFromStatus({ status: 'active', gap: { gap: 'none' } }), false);
    assert.equal(inferAmbiguousFromStatus({ status: 'inferred-only', gap: null }), false);
  });

  it('END-TO-END: an entry survives a gap reassessment without losing its needs-review status', () => {
    // The regression this whole function exists to prevent, driven through
    // the ACTUAL statusFor call a reassessment performs — not just the
    // inference helper in isolation.
    const req = { status: 'needs-review', gap: { gap: 'none', rationale: 'not assessed' }, seenInRuns: 2 };
    const wasAmbiguous = inferAmbiguousFromStatus(req);
    // Simulate the reassessment landing a genuinely CLEAN verdict.
    req.gap = { gap: 'none', rationale: 'A sound, intentional invariant.' };
    req.status = statusFor({ req, gap: req.gap, override: undefined, ambiguous: wasAmbiguous });
    assert.equal(req.status, 'needs-review',
      'a hardcoded ambiguous:false here would have demoted this entry — the exact bug this test pins');
  });
});

describe('reconcile — overrides reach RETAINED requirements too', () => {
  // Overrides were applied only to freshly extracted candidates. A requirement
  // carried over from the prior ledger (outside this run's coveredFiles) kept
  // its stale text forever, so the committed REQ-persistence-7bc1224d
  // correction never reached ledger.json and /audit-code kept raising findings
  // against the stale assertion (queue burn-down, 2026-10-02).
  const retainedPrior = () => ({
    requirements: [{ ...cand({ id: 'REQ-safety-bbbbbbbb', assertion: 'Stale extracted text.', seenInRuns: 1 }),
      provenance: [{ file: 'scripts/other.mjs', anchor: 'x' }], status: 'inferred-only', gap: null }],
    coveredFiles: ['scripts/other.mjs'], identityAliases: {},
  });

  it('an override assertion replaces a retained requirement\'s text, keeping its id', () => {
    const l = reconcile({ candidates: [], coveredFiles: [], priorLedger: retainedPrior(),
      overrides: { 'REQ-safety-bbbbbbbb': { assertion: 'The corrected invariant.' } } });
    const req = l.requirements.find((r) => r.id === 'REQ-safety-bbbbbbbb');
    assert.equal(req.assertion, 'The corrected invariant.');
  });

  it('an override accept/reject applies to a retained requirement', () => {
    const accepted = reconcile({ candidates: [], coveredFiles: [], priorLedger: retainedPrior(),
      overrides: { 'REQ-safety-bbbbbbbb': { decision: 'accept' } } });
    assert.equal(accepted.requirements[0].status, 'active');
    const rejected = reconcile({ candidates: [], coveredFiles: [], priorLedger: retainedPrior(),
      overrides: { 'REQ-safety-bbbbbbbb': { decision: 'reject' } } });
    assert.equal(rejected.requirements.length, 0);
  });

  it('a rule accepted or reworded by hand survives a read of its file that does not produce it, and is named', () => {
    const prior = { ...retainedPrior(), requirements: [...retainedPrior().requirements, { ...cand({ id: 'REQ-safety-cccccccc', assertion: 'Nobody touched this one.' }), provenance: [{ file: 'scripts/other.mjs', anchor: 'y' }], status: 'active', gap: null }] };
    const run = (overrides) => { const report = { warnings: [], folds: [], kept: [] }; return { l: reconcile({ candidates: [], coveredFiles: ['scripts/other.mjs'], priorLedger: prior, overrides, report }), report }; };
    for (const o of [{ decision: 'accept' }, { assertion: 'The corrected invariant.' }]) {
      const { l, report } = run({ 'REQ-safety-bbbbbbbb': o });
      assert.deepEqual(l.requirements.map((r) => r.id), ['REQ-safety-bbbbbbbb'], 'the untouched rule is dropped, the hand-held one stays');
      if (o.assertion) assert.equal(l.requirements[0].assertion, o.assertion);
      if (o.decision) assert.equal(l.requirements[0].status, 'active');
      assert.deepEqual(report.kept, ['REQ-safety-bbbbbbbb']);
      assert.match(report.warnings.join('\n'), /REQ-safety-bbbbbbbb .*kept/);
    }
    assert.equal(run({}).l.requirements.length, 0, 'CONTROL: without an override the read decides');
    const rejected = run({ 'REQ-safety-bbbbbbbb': { decision: 'reject', assertion: 'x' } });
    assert.equal(rejected.l.requirements.length, 0);
    assert.deepEqual(rejected.report.kept, []);
  });

  it('the COMMITTED ledger.json already reflects every committed override', () => {
    const dir = path.join(REPO_ROOT, '.requirements');
    if (!fs.existsSync(path.join(dir, 'overrides.json'))) return; // absent is a valid state (README)
    const overrides = OverridesSchema.parse(JSON.parse(fs.readFileSync(path.join(dir, 'overrides.json'), 'utf-8')));
    const ledger = loadLedger({ baseDir: REPO_ROOT });
    for (const [id, o] of Object.entries(overrides)) {
      const req = ledger.requirements.find((r) => r.id === id) ?? ledger.requirements.find((r) => r.id === ledger.identityAliases?.[id]);
      if (o.decision === 'reject') { assert.equal(req, undefined, `${id} is rejected but still in ledger.json`); continue; }
      assert.ok(req, `${id}: overrides.json corrects a rule ledger.json no longer has — restore the rule, or remove the entry if its file is gone`);
      if (o.assertion) assert.equal(req.assertion, o.assertion.slice(0, 200), `${id}: ledger.json carries the stale assertion`);
      if (o.decision === 'accept') assert.equal(req.status, 'active', `${id}: accepted but not active`);
    }
  });
});

describe('loadLedger({strict}) — only an ABSENT ledger is an empty prior', () => {
  const withDir = (fn) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-strict-'));
    try { fs.mkdirSync(path.join(dir, '.requirements')); return fn(dir); }
    finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  };
  const ledgerFile = (dir) => path.join(dir, '.requirements', 'ledger.json');

  it('the READ contract is unchanged: a truncated ledger still degrades to empty, never throws', () => withDir((dir) => {
    fs.writeFileSync(ledgerFile(dir), '{"requirements":[');
    assert.deepEqual(loadLedger({ baseDir: dir }).requirements, []);
  }));

  it('strict: an unparseable, schema-invalid or unreadable ledger throws', () => withDir((dir) => {
    fs.writeFileSync(ledgerFile(dir), '{"requirements":[');
    assert.throws(() => loadLedger({ baseDir: dir, strict: true }), /exists but cannot be loaded/);
    fs.writeFileSync(ledgerFile(dir), '{"requirements":"not-an-array"}');
    assert.throws(() => loadLedger({ baseDir: dir, strict: true }), /schema validation failed/);
    fs.rmSync(ledgerFile(dir), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    fs.mkdirSync(ledgerFile(dir)); // a directory where the file should be: EISDIR, not ENOENT
    assert.throws(() => loadLedger({ baseDir: dir, strict: true }), /exists but cannot be loaded/);
  }));

  it('NEGATIVE CONTROL — strict on an ABSENT ledger is an empty prior, and on a valid one returns it', () => withDir((dir) => {
    assert.deepEqual(loadLedger({ baseDir: dir, strict: true }).requirements, []);
    const written = reconcile({ candidates: [cand()], coveredFiles: COVERED, gapAssessments: [gap('REQ-correctness-aaaaaaaa')] });
    writeLedger(written, { baseDir: dir });
    assert.equal(loadLedger({ baseDir: dir, strict: true }).requirements.length, 1);
  }));
});

it('a clipped row is not checkable, and a complete override restores it, in scope or retained', () => {
  const clipped = cand({ assertion: 'The writer rejects a stale lease unless…', checkable: false, checkableIfWhole: true });
  const args = { candidates: [clipped], coveredFiles: COVERED, gapAssessments: [] };
  const first = reconcile(args);
  assert.equal(first.requirements[0].checkable, false);
  const overrides = { [clipped.id]: { decision: 'accept', assertion: 'The writer rejects a stale lease unless forced.' } };
  const fixed = reconcile({ ...args, overrides }).requirements[0];
  assert.deepEqual([fixed.checkable, 'checkableIfWhole' in fixed], [true, false]);
  const retained = reconcile({ candidates: [], coveredFiles: [], gapAssessments: [], priorLedger: first, overrides });
  assert.equal(retained.requirements[0].checkable, true);
});

describe('applyGapAssessments — only the named targets are written', () => {
  const entry = (id, gapKind) => ({
    id, assertion: id, kind: 'safety', status: 'needs-review', evidence: { code: ['x.mjs'], tests: [] },
    seenInRuns: 2, confidence: 'high',
    gap: { requirementId: id, gap: gapKind, conflictsWith: gapKind === 'contradictory' ? ['P'] : [], rationale: 'old' },
  });
  const fresh = (id) => ({ requirementId: id, gap: 'none', conflictsWith: [], rationale: 'new verdict' });

  it('updates the target and recomputes its status; a peer outside targets is byte-identical', () => {
    const target = entry('T', 'contradictory'); const peer = entry('P', 'contradictory');
    const peerBefore = JSON.stringify(peer);
    applyGapAssessments([target], [fresh('T'), fresh('P')], {});
    assert.equal(target.gap.rationale, 'new verdict');
    assert.notEqual(target.status, 'needs-review', 'status follows the new, clean verdict');
    assert.equal(JSON.stringify(peer), peerBefore);
  });

  it('conservativeAmbiguity: clearing a contradictory gap does NOT promote an entry that may also be ambiguous', () => {
    const t = entry('T', 'contradictory');
    applyGapAssessments([t], [fresh('T')], {}, { conservativeAmbiguity: true });
    assert.equal(t.status, 'needs-review');
    assert.equal(t.gap.rationale, 'new verdict', 'the corrected verdict is still recorded');
  });

  it('NEGATIVE CONTROL — without it (the default) the same entry is promoted, so the option is what holds it back', () => {
    const t = entry('T', 'contradictory');
    applyGapAssessments([t], [fresh('T')], {});
    assert.equal(t.status, 'active');
  });

  it('assumeUnambiguous wins over the status inference, so it promotes a previously HELD entry (clean gap, needs-review)', () => {
    const held = { ...entry('T', 'none'), status: 'needs-review' };
    applyGapAssessments([held], [fresh('T')], {}, { conservativeAmbiguity: true });
    assert.equal(held.status, 'needs-review', 'without confirmation it stays held');
    applyGapAssessments([held], [fresh('T')], {}, { conservativeAmbiguity: true, assumeUnambiguous: true });
    assert.equal(held.status, 'active');
  });

  it('conservativeAmbiguity leaves an entry that was NOT in review for a gap unchanged in behaviour', () => {
    const t = { ...entry('T', 'none'), status: 'active' };
    applyGapAssessments([t], [fresh('T')], {}, { conservativeAmbiguity: true });
    assert.equal(t.status, 'active');
  });

  it('throws when a target has no assessment', () => {
    assert.throws(() => applyGapAssessments([entry('T', 'none')], [fresh('Q')], {}), /no assessment for T/);
  });
});

// ── Rewords: two priors that are one rule collapse into one id (plan: requirements-matching §2.2) ──
describe('reconcile — rewords fold duplicate priors', () => {
  const F = 'scripts/lib/requirements/ledger.mjs';
  const A = 'REQ-correctness-aaaaaaaa'; const B = 'REQ-correctness-bbbbbbbb'; const C = 'REQ-correctness-cccccccc'; const D = 'REQ-correctness-dddddddd';
  const entry = (id, text, over = {}) => ({ ...cand({ id, assertion: text, seenInRuns: 1, confidence: 'low' }), status: 'inferred-only', gap: null, ...over });
  const priorOf = (...reqs) => ({ requirements: reqs, coveredFiles: [F], identityAliases: {} });
  const reword = (candidateId, ...ps) => ({ candidateId, priors: ps.map((p) => ({ id: p.id, assertion: p.assertion })) });
  const get = (l, id) => l.requirements.find((r) => r.id === id);

  it('folds two priors into the preferred one (active, then needs-review, then lowest id) and aliases the rest', () => {
    const a = entry(A, 'Prior copy alpha of the rule.', { status: 'needs-review' });
    const b = entry(B, 'Prior copy bravo of the rule.', { status: 'active', seenInRuns: 2, confidence: 'high' });
    const l = reconcile({
      candidates: [cand({ id: C, assertion: 'A third wording of the rule.', seenInRuns: 1, confidence: 'low' })], coveredFiles: [F],
      priorLedger: priorOf(a, b), rewords: [reword(C, a, b)],
    });
    assert.deepEqual(l.requirements.map((r) => r.id), [B], 'one entry left, the active one');
    assert.equal(l.identityAliases[A], B);
    assert.equal(l.identityAliases[C], B, 'the new wording is an alias too');
  });

  it('adds no seenInRuns: two once-seen copies stay once seen (high-water mark, not a sum)', () => {
    const a = entry(A, 'Prior copy alpha of the rule.'); const b = entry(B, 'Prior copy bravo of the rule.');
    const l = reconcile({
      candidates: [cand({ id: C, assertion: 'A third wording of the rule.', seenInRuns: 1, confidence: 'low' })], coveredFiles: [F],
      priorLedger: priorOf(a, b), rewords: [reword(C, a, b)],
    });
    assert.equal(l.requirements[0].seenInRuns, 1);
    assert.equal(l.requirements[0].status, 'inferred-only');
  });

  it('an entry that already matches by id is the survivor, and the other priors fold into it', () => {
    const a = entry(A, 'The exact match entry text.'); const b = entry(B, 'A duplicate wording of that rule.');
    const report = { warnings: [], folds: [] };
    const l = reconcile({
      candidates: [cand({ id: A, assertion: 'The exact match entry text.' })], coveredFiles: [F],
      priorLedger: priorOf(a, b), rewords: [reword(A, b)], report,
    });
    assert.deepEqual(l.requirements.map((r) => r.id), [A]);
    assert.equal(l.identityAliases[B], A);
    assert.equal(report.folds[0].folded[0].assertion, 'A duplicate wording of that rule.', 'the fold report carries both texts');
    assert.equal(report.folds[0].keptAssertion, 'The exact match entry text.');
  });

  it('repoints an existing alias that pointed at a folded id', () => {
    const a = entry(A, 'Prior copy alpha of the rule.'); const b = entry(B, 'Prior copy bravo of the rule.', { status: 'active', seenInRuns: 2 });
    const prior = { ...priorOf(a, b), identityAliases: { [D]: A } };
    const l = reconcile({ candidates: [cand({ id: C, assertion: 'A third wording of the rule.' })], coveredFiles: [F], priorLedger: prior, rewords: [reword(C, a, b)] });
    assert.equal(l.identityAliases[D], B);
  });

  it('an override keyed by the FROZEN id applies when the rule is reworded', () => {
    const a = entry(A, 'Prior copy alpha of the rule.');
    const l = reconcile({
      candidates: [cand({ id: C, assertion: 'A reworded copy of the rule.', seenInRuns: 1, confidence: 'low' })], coveredFiles: [F],
      priorLedger: priorOf(a), rewords: [reword(C, a)], overrides: { [A]: { decision: 'accept' } },
    });
    assert.equal(get(l, A).status, 'active');
  });

  it('an override keyed by a FOLDED id still applies, on the first refresh and on every later one', () => {
    const a = entry(A, 'Prior copy alpha of the rule.'); const b = entry(B, 'Prior copy bravo of the rule.', { status: 'active', seenInRuns: 2 });
    const overrides = { [A]: { assertion: 'The human-edited wording of the rule.' } };
    const first = reconcile({ candidates: [cand({ id: C, assertion: 'A third wording of the rule.' })], coveredFiles: [F], priorLedger: priorOf(a, b), rewords: [reword(C, a, b)], overrides });
    assert.equal(first.requirements.length, 1);
    assert.equal(first.requirements[0].assertion, 'The human-edited wording of the rule.');
    const second = reconcile({ candidates: [cand({ id: C, assertion: 'A third wording of the rule.' })], coveredFiles: [F], priorLedger: first, overrides });
    assert.equal(second.requirements[0].id, B);
    assert.equal(second.requirements[0].assertion, 'The human-edited wording of the rule.');
    const third = reconcile({ candidates: [cand({ id: C, assertion: 'A third wording of the rule.' })], coveredFiles: [F], priorLedger: second, overrides });
    assert.equal(third.requirements[0].assertion, 'The human-edited wording of the rule.');
  });

  it('applies a folded-id override to a RETAINED entry too', () => {
    const r = entry(B, 'An entry outside the covered files.', { provenance: [{ file: 'scripts/other.mjs', anchor: 'x' }] });
    const prior = { requirements: [r], coveredFiles: ['scripts/other.mjs'], identityAliases: { [A]: B } };
    const l = reconcile({ candidates: [cand({ id: C })], coveredFiles: [F], priorLedger: prior, overrides: { [A]: { decision: 'accept' } } });
    assert.equal(get(l, B).status, 'active');
  });

  it('conflicting overrides on one resolved id throw and name the ids', () => {
    const a = entry(A, 'Prior copy alpha of the rule.'); const b = entry(B, 'Prior copy bravo of the rule.', { status: 'active', seenInRuns: 2 });
    const args = { candidates: [cand({ id: C, assertion: 'A third wording of the rule.' })], coveredFiles: [F], priorLedger: priorOf(a, b), rewords: [reword(C, a, b)] };
    assert.throws(() => reconcile({ ...args, overrides: { [A]: { decision: 'reject' }, [B]: { decision: 'accept' } } }), new RegExp(`${A}, ${B}|${B}, ${A}`));
    assert.throws(() => reconcile({ ...args, overrides: { [A]: { assertion: 'One edited wording here.' }, [B]: { assertion: 'Another edited wording.' } } }), /conflicting overrides/);
    // Agreeing or complementary keys merge.
    const merged = reconcile({ ...args, overrides: { [A]: { decision: 'accept' }, [B]: { assertion: 'The merged edited wording.' } } });
    assert.equal(merged.requirements[0].status, 'active');
    assert.equal(merged.requirements[0].assertion, 'The merged edited wording.');
  });

  it('a prior that is gone, or whose text changed since pairing, is ignored with a warning and the candidate takes today\'s path', () => {
    const a = entry(A, 'The text now in the ledger.');
    const report = { warnings: [], folds: [] };
    const l = reconcile({
      candidates: [cand({ id: C, assertion: 'A brand new rule altogether.' })], coveredFiles: [F], priorLedger: priorOf(a),
      rewords: [{ candidateId: C, priors: [{ id: A, assertion: 'The text that was paired.' }, { id: D, assertion: 'Never existed here.' }] }], report,
    });
    assert.equal(report.warnings.length, 2);
    assert.equal(report.folds.length, 0);
    assert.deepEqual(l.requirements.map((r) => r.id), [C], 'the unmatched prior leaves, as on any refresh');
  });

  it('two candidates claiming one prior: the first keeps it, the other is needs-review', () => {
    const a = entry(A, 'Prior copy alpha of the rule.');
    const c1 = cand({ id: C, assertion: 'First claimant wording here.', seenInRuns: 2, confidence: 'high' });
    const c2 = cand({ id: D, assertion: 'Second claimant wording there.', seenInRuns: 2, confidence: 'high' });
    const l = reconcile({ candidates: [c1, c2], coveredFiles: [F], priorLedger: priorOf(a), rewords: [reword(C, a), reword(D, a)] });
    assert.equal(get(l, A).status, 'active');
    assert.equal(get(l, D).status, 'needs-review');
  });

  it('WITHOUT rewords behaviour is today\'s: a reworded candidate with no overlap gets a new id', () => {
    const a = entry(A, 'Prior copy alpha of the rule.');
    const l = reconcile({ candidates: [cand({ id: C, assertion: 'Something completely different in words.' })], coveredFiles: [F], priorLedger: priorOf(a) });
    assert.deepEqual(l.requirements.map((r) => r.id), [C]);
  });
});

describe('reconcile — two candidates reaching one prior', () => {
  const F = 'scripts/lib/requirements/ledger.mjs';
  const P = 'REQ-correctness-aaaaaaaa'; const Q = 'REQ-correctness-bbbbbbbb';
  const prior = { requirements: [{ ...cand({ id: P, assertion: 'The prior entry text here.' }), status: 'active', gap: null }], coveredFiles: [F], identityAliases: { [Q]: P } };
  const byId = cand({ id: P, assertion: 'The prior entry text here.' });
  const byAlias = cand({ id: Q, assertion: 'A reworded version of that text.' });

  for (const [name, order] of [['id first', [byId, byAlias]], ['alias first', [byAlias, byId]]]) {
    it(`never makes two entries with one id, and the candidate whose own id it is wins (${name})`, () => {
      const report = { warnings: [], folds: [] };
      const l = reconcile({ candidates: order, coveredFiles: [F], priorLedger: prior, report });
      const ids = l.requirements.map((r) => r.id);
      assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids}`);
      assert.deepEqual(ids.sort(), [P, Q]);
      assert.equal(l.requirements.find((r) => r.id === P).assertion, 'The prior entry text here.');
      assert.equal(l.requirements.find((r) => r.id === Q).status, 'needs-review');
      assert.equal(l.identityAliases[Q], undefined, 'its alias entry is removed');
      assert.equal(report.warnings.length, 1);
    });
  }

  it('two candidates reaching one prior by alias: the first wins', () => {
    const R = 'REQ-correctness-cccccccc';
    const p2 = { ...prior, identityAliases: { [Q]: P, [R]: P } };
    const l = reconcile({ candidates: [cand({ id: Q, assertion: 'First aliased wording here.' }), cand({ id: R, assertion: 'Second aliased wording.' })], coveredFiles: [F], priorLedger: p2 });
    const ids = l.requirements.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.includes(P) && ids.includes(R));
  });
});

describe('reconcile — word-overlap reword is skipped in judged files', () => {
  const F = 'scripts/lib/requirements/ledger.mjs';
  const OLD = 'REQ-correctness-aaaaaaaa'; const NEW = 'REQ-correctness-cccccccc';
  const prior = { requirements: [{ ...cand({ id: OLD, assertion: 'The retry loop in the worker stops after 5 attempts.' }), status: 'active', gap: null }], coveredFiles: [F], identityAliases: {} };
  const c = cand({ id: NEW, assertion: 'The retry loop in the worker stops after 3 attempts.' });

  it('without judgedFiles the near-duplicate takes the old id, as today; with the file judged it does not', () => {
    assert.deepEqual(reconcile({ candidates: [c], coveredFiles: [F], priorLedger: prior }).requirements.map((r) => r.id), [OLD]);
    assert.deepEqual(reconcile({ candidates: [c], coveredFiles: [F], priorLedger: prior, judgedFiles: [F] }).requirements.map((r) => r.id), [NEW]);
    assert.deepEqual(reconcile({ candidates: [c], coveredFiles: [F], priorLedger: prior, judgedFiles: ['other.mjs'] }).requirements.map((r) => r.id), [OLD]);
  });
});

// ── per-file content hashes (plan: docs/plans/rules-in-audits.md §2.2, Phase 1) ─────────────────────────────────
const H = (c) => c.repeat(64);
const candIn = (id, files, over = {}) => cand({
  id, assertion: `The ${id} rule holds for every input.`, provenance: files.map((file) => ({ file, anchor: 'fn' })), ...over,
});

describe('reconcile — fileHashes', () => {
  it('records the hashes of the files it covered', () => {
    const l = reconcile({ candidates: [candIn('REQ-correctness-aaaaaaaa', ['a.mjs'])], coveredFiles: ['a.mjs'], fileHashes: { 'a.mjs': H('a') } });
    assert.deepEqual(l.fileHashes, { 'a.mjs': H('a') });
  });

  it('merges the new hashes over the prior ones and keeps the hash of a file this run did not cover', () => {
    const prior = reconcile({ candidates: [candIn('REQ-correctness-aaaaaaaa', ['a.mjs']), candIn('REQ-correctness-bbbbbbbb', ['b.mjs'])], coveredFiles: ['a.mjs', 'b.mjs'], fileHashes: { 'a.mjs': H('1'), 'b.mjs': H('2') } });
    const next = reconcile({ candidates: [candIn('REQ-correctness-aaaaaaaa', ['a.mjs'])], coveredFiles: ['a.mjs'], fileHashes: { 'a.mjs': H('3') }, priorLedger: prior });
    assert.deepEqual(next.fileHashes, { 'a.mjs': H('3'), 'b.mjs': H('2') });
  });

  it('a covered file without a hash (an old candidates file) loses its prior hash, and a hash for an uncovered file is ignored', () => {
    const prior = reconcile({ candidates: [candIn('REQ-correctness-aaaaaaaa', ['a.mjs'])], coveredFiles: ['a.mjs'], fileHashes: { 'a.mjs': H('1') } });
    const next = reconcile({ candidates: [candIn('REQ-correctness-aaaaaaaa', ['a.mjs'])], coveredFiles: ['a.mjs'], priorLedger: prior, fileHashes: { 'z.mjs': H('9') } });
    assert.deepEqual(next.fileHashes, {});
  });

  it('survives a write and a load, and an old ledger without the field still loads', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-hash-'));
    try {
      writeLedger(reconcile({ candidates: [candIn('REQ-correctness-aaaaaaaa', ['a.mjs'])], coveredFiles: ['a.mjs'], fileHashes: { 'a.mjs': H('a') } }), { baseDir: dir });
      assert.deepEqual(loadLedger({ baseDir: dir, strict: true }).fileHashes, { 'a.mjs': H('a') });
      const old = JSON.parse(fs.readFileSync(path.join(dir, '.requirements/ledger.json'), 'utf-8'));
      delete old.fileHashes;
      fs.writeFileSync(path.join(dir, '.requirements/ledger.json'), JSON.stringify(old));
      assert.equal(loadLedger({ baseDir: dir, strict: true }).fileHashes, undefined);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });

  it('a hash that is not 64 hex characters is refused at the write', () => {
    const l = reconcile({ candidates: [candIn('REQ-correctness-aaaaaaaa', ['a.mjs'])], coveredFiles: ['a.mjs'], fileHashes: { 'a.mjs': 'abc' } });
    assert.throws(() => writeLedger(l, { baseDir: os.tmpdir() }), /schema validation/);
  });

  it('ONE HASH PER FILE IS ENOUGH — a rule naming A and B is never left beside the new hash of A, with or without a matching candidate', () => {
    const files = ['a.mjs', 'b.mjs'];
    const prior = reconcile({ candidates: [candIn('REQ-correctness-aaaaaaaa', files)], coveredFiles: files, fileHashes: { 'a.mjs': H('1'), 'b.mjs': H('2') } });
    const oldText = prior.requirements[0].assertion;
    // refreshed A with a candidate that matches the rule (its text changed)
    const matched = reconcile({ candidates: [candIn('REQ-correctness-aaaaaaaa', ['a.mjs'], { assertion: 'The reworded rule now states the new behaviour.' })], coveredFiles: ['a.mjs'], fileHashes: { 'a.mjs': H('3') }, priorLedger: prior });
    assert.ok(matched.requirements.every((r) => r.assertion !== oldText), 'the old text is replaced, not kept beside the new hash');
    // refreshed A with no candidate at all: the rule is dropped, not kept
    const none = reconcile({ candidates: [candIn('REQ-correctness-cccccccc', ['a.mjs'])], coveredFiles: ['a.mjs'], fileHashes: { 'a.mjs': H('3') }, priorLedger: prior });
    assert.ok(none.requirements.every((r) => r.assertion !== oldText));
    assert.equal(none.fileHashes['a.mjs'], H('3'));
  });
});

describe('dropGoneFiles', () => {
  const ledgerOf = () => reconcile({
    candidates: [
      candIn('REQ-correctness-aaaaaaaa', ['gone.mjs']),
      candIn('REQ-correctness-bbbbbbbb', ['gone.mjs', 'live.mjs']),
      candIn('REQ-correctness-cccccccc', ['live.mjs']),
      candIn('REQ-correctness-dddddddd', ['other.mjs']),
    ],
    coveredFiles: ['gone.mjs', 'live.mjs', 'other.mjs'], fileHashes: { 'gone.mjs': H('1'), 'live.mjs': H('2'), 'other.mjs': H('3') },
    priorLedger: { requirements: [], coveredFiles: [], identityAliases: { 'REQ-correctness-eeeeeeee': 'REQ-correctness-aaaaaaaa', 'REQ-correctness-ffffffff': 'REQ-correctness-cccccccc' } },
  });

  it('a kept rule never points at a removed one: the dangling conflict goes, and a contradiction with no side left is no contradiction', () => {
    const base = ledgerOf();
    const withGap = (conflicts, status) => ({
      ...base,
      requirements: base.requirements.map((r) => (r.id === 'REQ-correctness-dddddddd'
        ? { ...r, status, gap: { requirementId: r.id, gap: 'contradictory', conflictsWith: conflicts, rationale: 'x' } } : r)),
    });
    const only = dropGoneFiles(withGap(['REQ-correctness-aaaaaaaa'], 'needs-review'), ['gone.mjs']);
    const d = only.ledger.requirements.find((r) => r.id === 'REQ-correctness-dddddddd');
    assert.equal(d.gap, null, 'the contradiction is gone (null: the schema has no optional gap)');
    assert.ok(RequirementsLedgerSchema.safeParse(only.ledger).success, 'the repaired ledger is schema-valid');
    assert.equal(d.status, 'active', 'its status is worked out again without it');
    assert.deepEqual(only.repaired, ['REQ-correctness-dddddddd']);
    const some = dropGoneFiles(withGap(['REQ-correctness-aaaaaaaa', 'REQ-correctness-cccccccc'], 'needs-review'), ['gone.mjs']);
    const d2 = some.ledger.requirements.find((r) => r.id === 'REQ-correctness-dddddddd');
    assert.deepEqual(d2.gap.conflictsWith, ['REQ-correctness-cccccccc']);
    assert.equal(d2.status, 'needs-review');
  });

  it('removes a rule whose files are all gone, trims a rule with a live file, and leaves the rest', () => {
    const before = ledgerOf();
    const snapshot = JSON.stringify(before);
    const { ledger, removed, trimmed } = dropGoneFiles(before, ['gone.mjs']);
    assert.equal(JSON.stringify(before), snapshot, 'the input is not mutated');
    assert.deepEqual(removed, ['REQ-correctness-aaaaaaaa']);
    assert.deepEqual(trimmed, ['REQ-correctness-bbbbbbbb']);
    assert.deepEqual(ledger.requirements.map((r) => r.id), ['REQ-correctness-bbbbbbbb', 'REQ-correctness-cccccccc', 'REQ-correctness-dddddddd']);
    assert.deepEqual(ledger.requirements[0].provenance.map((p) => p.file), ['live.mjs']);
  });

  it('the gone file leaves coveredFiles and fileHashes; the hash of a trimmed rule\'s remaining file is removed so it is read again', () => {
    const { ledger, readAgain } = dropGoneFiles(ledgerOf(), ['gone.mjs']);
    assert.deepEqual(ledger.coveredFiles, ['live.mjs', 'other.mjs']);
    assert.deepEqual(ledger.fileHashes, { 'other.mjs': H('3') });
    assert.deepEqual(readAgain, ['live.mjs']);
  });

  it('an alias that pointed at a removed rule is dropped; one that points at a live rule stays', () => {
    const { ledger } = dropGoneFiles(ledgerOf(), ['gone.mjs']);
    assert.deepEqual(ledger.identityAliases, { 'REQ-correctness-ffffffff': 'REQ-correctness-cccccccc' });
  });

  it('with no gone files the ledger is returned unchanged', () => {
    const l = ledgerOf();
    const r = dropGoneFiles(l, []);
    assert.deepEqual(r.ledger, l);
    assert.deepEqual([r.removed, r.trimmed, r.readAgain], [[], [], []]);
  });
});
