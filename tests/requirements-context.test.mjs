/**
 * Tests for scripts/lib/requirements/context.mjs — getRequirementsContext.
 * Plan: docs/plans/requirements-layer.md — Plan-Phase B (AC9, §9 context).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reconcile, writeLedger } from '../scripts/lib/requirements/ledger.mjs';
import { getRequirementsContext, selectRubric, rubricMeta } from '../scripts/lib/requirements/context.mjs';
import { estimateTokens } from '../scripts/lib/repo-context.mjs';

/** A RequirementCandidate governing `file`, with a content-unique id. */
function cand(over = {}) {
  const file = over.file || 'src/a.mjs';
  const assertion = over.assertion || 'The value is always validated before use.';
  return {
    id: over.id || `REQ-correctness-${(over.hash || 'aaaaaaaa')}`,
    assertion,
    kind: over.kind || 'correctness',
    checkable: true,
    provenance: [{ file, anchor: 'fn' }],
    appliesTo: over.appliesTo || [],
    evidence: { code: [], tests: [] },
    seenInRuns: over.seenInRuns ?? 2,
    confidence: over.confidence || 'high',
  };
}
const gap = (id, g = 'none', conflictsWith = []) => ({ requirementId: id, gap: g, conflictsWith, rationale: 't' });

/** Build a temp baseDir with a reconciled ledger written to .requirements/. */
function withLedger({ candidates, coveredFiles, gapAssessments = [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-ctx-'));
  const ledger = reconcile({ candidates, coveredFiles, gapAssessments });
  writeLedger(ledger, { baseDir: dir });
  return dir;
}

describe('getRequirementsContext — ledger presence', () => {
  it('ledger absent → empty block, degraded:true', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-ctx-'));
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir });
    assert.equal(r.block, '');
    assert.equal(r.degraded, true);
    assert.equal(r.indexCount, 0);
  });

  it('emits the derived index for every requirement', () => {
    const dir = withLedger({
      candidates: [cand({ hash: 'aaaaaaaa' }), cand({ hash: 'bbbbbbbb', file: 'src/b.mjs', assertion: 'A second invariant.' })],
      coveredFiles: ['src/a.mjs', 'src/b.mjs'],
      gapAssessments: [gap('REQ-correctness-aaaaaaaa'), gap('REQ-correctness-bbbbbbbb')],
    });
    const r = getRequirementsContext({ targetPaths: [], baseDir: dir });
    assert.equal(r.indexCount, 2);
    assert.equal(r.degraded, false);
    assert.match(r.block, /<requirements_rubric>/);
  });
});

describe('getRequirementsContext — in-scope computation (audit H3)', () => {
  it('a direct provenance.file match puts the requirement in the enforced rubric', () => {
    const dir = withLedger({
      candidates: [cand({ hash: 'aaaaaaaa' })],
      coveredFiles: ['src/a.mjs'],
      gapAssessments: [gap('REQ-correctness-aaaaaaaa')],
    });
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir });
    assert.equal(r.inScopeCount, 1);
    assert.match(r.block, /In-scope invariants \(enforce\)/);
    assert.match(r.block, /validated before use/);
  });

  it('a non-matching target leaves the requirement in the index only', () => {
    const dir = withLedger({
      candidates: [cand({ hash: 'aaaaaaaa' })],
      coveredFiles: ['src/a.mjs'],
      gapAssessments: [gap('REQ-correctness-aaaaaaaa')],
    });
    const r = getRequirementsContext({ targetPaths: ['src/unrelated.mjs'], baseDir: dir });
    assert.equal(r.inScopeCount, 0);
    assert.match(r.block, /\(none directly in scope\)/);
  });

  it('forward-transitive: a target importing a governed file is in-scope (audit G3)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-ctx-'));
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'governed.mjs'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(dir, 'src', 'consumer.mjs'), "import { x } from './governed.mjs';\n");
    const ledger = reconcile({
      candidates: [cand({ hash: 'aaaaaaaa', file: 'src/governed.mjs' })],
      coveredFiles: ['src/governed.mjs'],
      gapAssessments: [gap('REQ-correctness-aaaaaaaa')],
    });
    writeLedger(ledger, { baseDir: dir });
    const r = getRequirementsContext({ targetPaths: ['src/consumer.mjs'], baseDir: dir });
    assert.equal(r.inScopeCount, 1, 'requirement reached transitively via import');
  });
});

describe('getRequirementsContext — status gating + coverage', () => {
  it('a needs-review requirement never enters the enforced rubric (audit G1)', () => {
    const dir = withLedger({
      candidates: [cand({ hash: 'aaaaaaaa' })],
      coveredFiles: ['src/a.mjs'],
      gapAssessments: [gap('REQ-correctness-aaaaaaaa', 'contradictory', ['REQ-correctness-bbbbbbbb'])],
    });
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir });
    assert.equal(r.inScopeCount, 0, 'needs-review is not enforced');
    assert.match(r.block, /needs-review/, 'but still visible in the index');
  });

  it('reports uncoveredTargets for files outside coveredFiles (audit R2-H2)', () => {
    const dir = withLedger({
      candidates: [cand({ hash: 'aaaaaaaa' })],
      coveredFiles: ['src/a.mjs'],
      gapAssessments: [gap('REQ-correctness-aaaaaaaa')],
    });
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs', 'src/new.mjs'], baseDir: dir });
    assert.deepEqual(r.uncoveredTargets, ['src/new.mjs']);
    assert.match(r.block, /not yet extracted/);
  });
});

describe('getRequirementsContext — budget degradation (audit L1)', () => {
  it('under budget pressure the index collapses but in-scope full text survives', () => {
    const candidates = [cand({ hash: 'aaaaaaaa' })];
    const gaps = [gap('REQ-correctness-aaaaaaaa')];
    // 12 out-of-scope requirements to bloat the index.
    for (let i = 0; i < 12; i++) {
      const h = String(i).padStart(8, '0');
      candidates.push(cand({ hash: h, file: `src/extra${i}.mjs`, assertion: `Extra invariant number ${i} that is reasonably long to consume tokens.` }));
      gaps.push(gap(`REQ-correctness-${h}`));
    }
    const covered = candidates.map((c) => c.provenance[0].file);
    const dir = withLedger({ candidates, coveredFiles: covered, gapAssessments: gaps });
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir, maxTokens: 120 });
    assert.match(r.block, /validated before use/, 'in-scope full text is never dropped first');
    assert.match(r.block, /summarised — budget/, 'the index collapsed to per-kind summary');
    assert.ok(r.tokensEst <= 120, 'block respects the budget exactly (no truncation slack since selectRubric)');
  });
});

describe('getPlanRequirementsRubric — plan-content scope derivation (2026-07-13)', () => {
  it('a plan referencing a governed, existing file surfaces that invariant in-scope', async () => {
    const { getPlanRequirementsRubric } = await import('../scripts/lib/requirements/context.mjs');
    // Reference a file that really exists at repo root (extractPlanPaths only
    // returns existing paths in `found`), governed by the fixture ledger.
    const governedFile = 'scripts/lib/requirements/context.mjs';
    const dir = withLedger({
      candidates: [cand({ hash: 'cafecafe', file: governedFile, assertion: 'Context blocks degrade gracefully when the ledger is absent.' })],
      coveredFiles: [governedFile],
      gapAssessments: [gap('REQ-correctness-cafecafe')],
    });
    const plan = `# Some plan\n\nWe will modify \`${governedFile}\` to add a helper.\n`;
    // allowInfraFiles mirrors --allow-infra-scope: the referenced file is one
    // of the audit tool's own lib modules, which extractPlanPaths excludes by
    // default (correct for consumer plans) — this also exercises the flag
    // passthrough from the plan-audit CLI.
    const r = await getPlanRequirementsRubric(plan, { baseDir: dir, allowInfraFiles: true });
    assert.equal(r.degraded, false);
    assert.equal(r.inScopeCount, 1);
    assert.match(r.block, /degrade gracefully/);
  });

  it('ledger absent → degraded empty block, never throws', async () => {
    const { getPlanRequirementsRubric } = await import('../scripts/lib/requirements/context.mjs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-ctx-'));
    const r = await getPlanRequirementsRubric('# plan referencing `src/nothing.mjs`', { baseDir: dir });
    assert.equal(r.block, '');
    assert.equal(r.degraded, true);
  });
});

/** A ledger-shaped active rule for the pure selector. */
function rule(id, file, over = {}) {
  return {
    id, kind: over.kind || 'correctness', status: over.status || 'active', checkable: over.checkable ?? true,
    assertion: over.assertion || `Rule ${id} holds.`, appliesTo: over.appliesTo || [], provenance: [{ file, anchor: 'f' }, ...(over.more || []).map((f) => ({ file: f, anchor: 'f' }))],
  };
}
const sel = (rules, o = {}) => selectRubric({ rules, targets: o.targets || ['src/changed.mjs'], importedByTargets: o.imported || new Set(), budgetTokens: o.budget ?? 100000, fixed: o.fixed || '' });
const ids = (r) => r.shown.map((s) => s.id);

describe('selectRubric — rank, rotation and order (plan §2.1)', () => {
  it('ranks exact, then glob, then imported, whatever the input order', () => {
    const r = sel([
      rule('R-imported', 'src/dep.mjs'),
      rule('R-glob', 'x/y.mjs', { appliesTo: ['src/*.mjs'] }),
      rule('R-exact', 'src/changed.mjs'),
    ], { imported: new Set(['src/dep.mjs']) });
    assert.deepEqual(ids(r), ['R-exact', 'R-glob', 'R-imported']);
    assert.deepEqual(r.shown.map((s) => s.rank), [0, 1, 2]);
  });

  it('a rule matching by both exact name and glob takes the better rank; non-active rules are ignored', () => {
    const r = sel([rule('R1', 'src/changed.mjs', { appliesTo: ['src/*.mjs'] }), rule('R2', 'src/changed.mjs', { status: 'needs-review' })]);
    assert.deepEqual(r.shown.map((s) => [s.id, s.rank]), [['R1', 0]]);
    assert.equal(r.inScope, 1);
  });

  it('rotation: file A with three rules and file B with one yields A1, B1, A2, A3', () => {
    const rules = [
      rule('a1', 'src/changed.mjs'), rule('a2', 'src/changed.mjs'), rule('a3', 'src/changed.mjs'),
      rule('b1', 'src/other.mjs', { appliesTo: ['src/other.mjs'] }),
    ];
    const r = selectRubric({ rules, targets: ['src/changed.mjs', 'src/other.mjs'], importedByTargets: new Set(), budgetTokens: 1e5 });
    assert.deepEqual(ids(r), ['a1', 'b1', 'a2', 'a3']);
  });

  it('inside a file: checkable first, then security before correctness before persistence, then id', () => {
    const f = 'src/changed.mjs';
    const r = sel([
      rule('z-persist', f, { kind: 'persistence' }),
      rule('b-corr', f, { kind: 'correctness' }),
      rule('a-corr', f, { kind: 'correctness' }),
      rule('m-sec', f, { kind: 'security' }),
      rule('q-unchecked-sec', f, { kind: 'security', checkable: false }),
    ]);
    assert.deepEqual(ids(r), ['m-sec', 'a-corr', 'b-corr', 'z-persist', 'q-unchecked-sec']);
  });
});

describe('selectRubric — budget, omitted report, rendering', () => {
  const many = () => Array.from({ length: 30 }, (_, i) => rule(`R-${String(i).padStart(2, '0')}`, `src/${'deep/'.repeat(i % 5)}file${i % 7}.mjs`, {
    appliesTo: ['src/changed.mjs'], assertion: `Invariant ${i} says something fairly long about behaviour number ${i} of the module.`,
  }));
  const fixed = '<requirements_rubric>\nintro\n\n## In-scope invariants (enforce):\n</requirements_rubric>';

  it('never exceeds the budget at any budget, tiny ones included, and accounts for every rule', () => {
    const rules = many();
    for (let budget = 0; budget <= 700; budget += 3) {
      const r = sel(rules, { budget, fixed });
      const total = estimateTokens(fixed + r.section + r.omittedText);
      if (estimateTokens(fixed) <= budget) assert.ok(total <= budget, `budget ${budget}: used ${total}`);
      assert.equal(r.shown.length + r.omitted.length, 30);
      assert.equal(r.inScope, 30);
      if (r.omitted.length && r.omittedText) assert.ok(r.omittedText.startsWith(`${r.omitted.length} in-scope rule(s) not shown (budget)`), r.omittedText);
    }
  });

  it('a very long file name cannot push the omitted line over the budget', () => {
    const long = `src/${'very-long-directory-name/'.repeat(12)}f.mjs`;
    const rules = Array.from({ length: 12 }, (_, i) => rule(`L-${i}`, `${long.replace('f.mjs', `f${i}.mjs`)}`, { appliesTo: ['src/changed.mjs'] }));
    for (let budget = 40; budget <= 500; budget += 7) {
      const r = sel(rules, { budget, fixed });
      assert.ok(estimateTokens(fixed + r.section + r.omittedText) <= Math.max(budget, estimateTokens(fixed)), `budget ${budget}`);
      for (const f of r.omittedText.match(/\S{121,}/g) || []) assert.fail(`unclipped path: ${f}`);
    }
  });

  it('omitted counts are exact: the five biggest files named, the rest counted', () => {
    const rules = [];
    for (let f = 0; f < 7; f++) for (let k = 0; k <= f; k++) rules.push(rule(`F${f}-${k}`, `src/f${f}.mjs`, { appliesTo: ['src/changed.mjs'], assertion: 'x'.repeat(60) }));
    const r = sel(rules, { budget: estimateTokens(fixed) + 11, fixed });
    assert.equal(r.shown.length, 0);
    assert.equal(r.omitted.length, 28);
    // Nothing fits, so the line degrades to the total alone.
    assert.equal(r.omittedText, '28 in-scope rule(s) not shown (budget)\n');
    const some = sel(rules, { budget: estimateTokens(fixed) + 320, fixed });
    const left = some.omitted.length;
    assert.ok(left > 0 && some.shown.length > 0);
    assert.match(some.omittedText, new RegExp(`^${left} in-scope rule\\(s\\) not shown \\(budget\\): `));
    const named = [...some.omittedText.matchAll(/(src\/f\d\.mjs) x(\d+)/g)];
    assert.ok(named.length <= 5);
    const per = {};
    for (const o of some.omitted) per[o.file] = (per[o.file] || 0) + 1;
    for (const [, f, n] of named) assert.equal(Number(n), per[f]);
    const files = Object.keys(per).length;
    if (files > 5) assert.match(some.omittedText, new RegExp(`and ${files - 5} more file\\(s\\)`));
  });

  it('shows whole rules only: every shown line holds its full assertion, in the block too', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-ctx-'));
    const candidates = []; const gaps = [];
    for (let i = 0; i < 25; i++) {
      const h = String(i).padStart(8, '0');
      candidates.push(cand({ hash: h, file: 'src/a.mjs', assertion: `Full sentence number ${i} that must never be cut in the middle, ending exactly here ${i}.` }));
      gaps.push(gap(`REQ-correctness-${h}`));
    }
    writeLedger(reconcile({ candidates, coveredFiles: ['src/a.mjs'], gapAssessments: gaps }), { baseDir: dir });
    const r = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir, maxTokens: 400 });
    assert.ok(r.omitted.length > 0 && r.shownCount > 0);
    assert.equal(r.shownCount + r.omitted.length, r.inScopeCount);
    const shownTexts = [...r.block.matchAll(/ending exactly here (\d+)\./g)];
    assert.equal(shownTexts.length, r.shownCount);
    assert.equal([...r.block.matchAll(/Full sentence number/g)].length, r.shownCount);
    assert.ok(!r.block.includes('[truncated]'));
    assert.ok(r.tokensEst <= 400);
  });

  it('every changed file a rule governs is named on its line; unchanged paths stop at three then +N', () => {
    const changed = ['src/c1.mjs', 'src/c2.mjs', 'src/c3.mjs', 'src/c4.mjs', 'src/c5.mjs'];
    const r = selectRubric({
      rules: [rule('WIDE', 'src/c1.mjs', { appliesTo: ['lib/u1.mjs', 'lib/u2.mjs', 'lib/u3.mjs', 'lib/u4.mjs', 'lib/u5.mjs'], more: changed.slice(1) })],
      targets: changed, importedByTargets: new Set(), budgetTokens: 1e5,
    });
    const line = r.shown[0].line;
    for (const c of changed.slice(1)) assert.ok(line.includes(c), `${c} named`);
    assert.match(line, /lib\/u1\.mjs, lib\/u2\.mjs, lib\/u3\.mjs, \+2\)$/);
    assert.ok(!line.includes('lib/u4.mjs'));
  });
});

describe('getRequirementsContext — index and result record', () => {
  const ledgerOf = (n, assertionLen = 20) => {
    const candidates = []; const gaps = [];
    for (let i = 0; i < n; i++) {
      const h = String(i).padStart(8, '0');
      candidates.push(cand({ hash: h, file: i < n - 1 ? 'src/a.mjs' : 'src/far.mjs', assertion: `Rule ${i} ${'w'.repeat(assertionLen)}.` }));
      gaps.push(gap(`REQ-correctness-${h}`));
    }
    return withLedger({ candidates, coveredFiles: ['src/a.mjs', 'src/far.mjs'], gapAssessments: gaps });
  };

  it('the index of other rules is left out entirely once any in-scope rule is omitted', () => {
    const dir = ledgerOf(30, 80);
    const tight = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir, maxTokens: 500 });
    assert.ok(tight.omitted.length > 0);
    assert.doesNotMatch(tight.block, /## Other/);
    assert.match(tight.block, /in-scope rule\(s\) not shown \(budget\)/);
    const roomy = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir, maxTokens: 6000 });
    assert.equal(roomy.omitted.length, 0);
    assert.match(roomy.block, /## Other active\/known invariants \(index\)/);
    assert.equal(roomy.inScopeCount, 29, 'inScopeCount keeps meaning: all in-scope active rules');
    assert.equal(tight.inScopeCount, 29);
  });

  it('the block never passes maxTokens, whatever the budget', () => {
    const dir = ledgerOf(20, 60);
    for (let max = 0; max <= 900; max += 25) {
      const r = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir, maxTokens: max });
      assert.ok(r.tokensEst <= max, `max ${max}: ${r.tokensEst}`);
    }
  });

  it('rubricMeta turns the omitted array into the count the result JSON records', () => {
    const dir = ledgerOf(30, 80);
    const rq = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir, maxTokens: 500 });
    assert.deepEqual(rubricMeta(rq), { inScope: 29, shown: rq.shownCount, omitted: rq.omitted.length });
    assert.ok(Array.isArray(rq.omitted) && rq.omitted[0].rank === 0 && rq.omitted[0].file);
  });

  it('a plan audit rubric yields the same record (plan route reads rubricMeta)', async () => {
    const { getPlanRequirementsRubric } = await import('../scripts/lib/requirements/context.mjs');
    const file = 'scripts/lib/requirements/context.mjs';
    const dir = withLedger({ candidates: [cand({ hash: 'cafecafe', file })], coveredFiles: [file], gapAssessments: [gap('REQ-correctness-cafecafe')] });
    const rq = await getPlanRequirementsRubric(`Edit \`${file}\`.`, { baseDir: dir, allowInfraFiles: true });
    assert.deepEqual(rubricMeta(rq), { inScope: 1, shown: 1, omitted: 0 });
  });
});

describe('finalizeRun — _requirementsRubric reaches the round JSON', () => {
  it('is carried from ctx when present and absent otherwise', async () => {
    process.env.LEARNING_DISABLE = '1';
    process.env.AUDIT_DB_URL = '';
    const { finalizeRun } = await import('../scripts/lib/audit/run-finalization.mjs');
    const { minimalFinalizationData } = await import('./helpers/multi-pass-audit-fixtures.mjs');
    const out = () => ({ written: 0, spilled: 0, lost: 0, skipped: 0, byWriter: {} });
    const meta = { inScope: 40, shown: 31, omitted: 9 };
    const withMeta = await finalizeRun(minimalFinalizationData({ ctx: { requirementsRubric: meta } }), out());
    assert.deepEqual(withMeta.mergedResult._requirementsRubric, meta);
    const without = await finalizeRun(minimalFinalizationData(), out());
    assert.equal(without.mergedResult._requirementsRubric, undefined);
  });
});

describe('a rule with a broad pattern', () => {
  it('names the pattern, not every changed file it matches', () => {
    const targets = Array.from({ length: 30 }, (_, i) => `scripts/lib/f${i}.mjs`);
    const rule = {
      id: 'REQ-safety-00000001', kind: 'safety', status: 'active', assertion: 'Every module must obey.', checkable: true,
      appliesTo: ['scripts/lib/*.mjs'], provenance: [{ file: 'scripts/lib/f3.mjs', anchor: 'x' }],
    };
    const { shown } = selectRubric({ rules: [rule], targets, importedByTargets: new Set(), budgetTokens: 2000 });
    assert.equal(shown[0].file, 'scripts/lib/f3.mjs');
    assert.match(shown[0].line, /\(also: scripts\/lib\/\*\.mjs\)$/);
  });
});

describe('a block never looks complete when rules were omitted', () => {
  it('scanning budgets: omitted rules mean a notice in the block, or no block at all', () => {
    const candidates = Array.from({ length: 12 }, (_, i) => cand({ hash: `a000000${i.toString(16)}`, assertion: `Invariant number ${i} holds for every call.` }));
    const dir = withLedger({ candidates, coveredFiles: ['src/a.mjs'], gapAssessments: candidates.map((c) => gap(c.id)) });
    let emptiedWithOmitted = 0;
    for (let maxTokens = 130; maxTokens >= 20 && !emptiedWithOmitted; maxTokens -= 1) {
      const r = getRequirementsContext({ targetPaths: ['src/a.mjs'], baseDir: dir, maxTokens });
      if (!r.omitted.length) continue;
      if (r.block === '') { emptiedWithOmitted += 1; assert.deepEqual([r.shownCount, r.omitted.length], [0, r.inScopeCount], 'nothing sent, so every rule is reported omitted'); }
      else assert.match(r.block, /\d+ in-scope rule\(s\) not shown/, `budget ${maxTokens}`);
    }
    assert.ok(emptiedWithOmitted > 0, 'the scan must reach a budget where not even the short count fits');
  });
});
