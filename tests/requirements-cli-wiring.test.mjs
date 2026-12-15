/**
 * Source-pinned checks for `scripts/requirements.mjs`'s CLI wiring — the
 * prose↔code seam a unit test on the pure logic cannot reach, since
 * `cmdReassessGaps` does real network I/O and file locking (Tier 2: never
 * mock the whole provider). Same technique other CLI-wiring tests in this
 * repo use.
 */
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { spawnSync } from '../scripts/lib/child-process.mjs';
import { reconcile, writeLedger, loadLedger } from '../scripts/lib/requirements/ledger.mjs';
import { cmdReassessGaps } from '../scripts/requirements.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'scripts', 'requirements.mjs'), 'utf-8');

const LEDGER_SRC = fs.readFileSync(path.join(HERE, '..', 'scripts', 'lib', 'requirements', 'ledger.mjs'), 'utf-8');

describe('reassess-gaps preserves ambiguity-driven needs-review status', () => {
  // The write step lives in ledger.mjs's `applyGapAssessments`; the command must
  // route through it, and it must keep both pins below.
  const applyBlock = LEDGER_SRC.slice(LEDGER_SRC.indexOf('export function applyGapAssessments'));

  it('the command writes through applyGapAssessments', () => {
    const block = SRC.slice(SRC.indexOf('async function cmdReassessGaps'), SRC.indexOf('function cmdIndex'));
    assert.ok(block.includes('applyGapAssessments(toReassess, assessments, overrides,'));
  });

  it('recomputes status through inferAmbiguousFromStatus, not a hardcoded false', () => {
    // The regression: `ambiguous` is never persisted, so a naive recompute
    // that hardcodes `false` silently demotes every ambiguity-driven
    // needs-review entry the moment its (unrelated) degraded gap gets
    // reassessed. Found live 2026-08-12: 7 of 14 real needs-review entries had
    // exactly this shape.
    assert.match(applyBlock, /const wasAmbiguous = [^;]*inferAmbiguousFromStatus\(req\)/,
      'the ambiguity flag must be RECOMPUTED from prior state, not assumed false');
    assert.ok(!/ambiguous:\s*false/.test(applyBlock),
      'a literal ambiguous:false here is the exact regression this pins');
  });

  it('the ambiguity inference runs on the OLD gap, before req.gap is overwritten', () => {
    const inferIdx = applyBlock.indexOf('inferAmbiguousFromStatus(req)');
    const overwriteIdx = applyBlock.indexOf('req.gap = { ...a, requirementId: req.id };');
    assert.ok(inferIdx > 0 && overwriteIdx > 0, 'both statements must exist');
    assert.ok(inferIdx < overwriteIdx,
      'inferring ambiguity AFTER overwriting req.gap would read the NEW gap, defeating the whole inference');
  });
});

describe('every command that WRITES the ledger loads its prior strictly', () => {
  // A corrupt committed ledger.json read leniently is an EMPTY prior, and the
  // write that follows overwrites the committed ledger with fresh candidates
  // alone. The CLI refuses to run outside the repo root, so it cannot be driven
  // from a scratch directory; the wiring is pinned in source and the strict
  // loader's own behaviour is unit-tested in requirements-ledger.test.mjs.
  const callLines = SRC.split('\n').filter((l) => l.includes('loadLedger({'));
  const blockOf = (from, to) => SRC.slice(SRC.indexOf(from), SRC.indexOf(to));

  it('cmdReconcile and cmdReassessGaps pass strict:true', () => {
    const reconcileBlock = blockOf('async function cmdReconcile', 'async function cmdReassessGaps');
    const reassessBlock = blockOf('async function cmdReassessGaps', 'function cmdIndex');
    for (const [name, block] of [['cmdReconcile', reconcileBlock], ['cmdReassessGaps', reassessBlock]]) {
      assert.ok(block.length > 100, `${name} must be locatable in source`);
      assert.ok(block.includes('loadLedger({ baseDir, strict: true })'), `${name} writes the ledger, so it must load its prior strictly`);
    }
  });

  it('NEGATIVE CONTROL — the read-only commands stay lenient (an unusable ledger degrades them, it must not abort)', () => {
    assert.ok(callLines.length >= 4, `expected the CLI's loadLedger call sites, found ${callLines.length}`);
    assert.ok(callLines.filter((l) => !l.includes('strict')).length >= 2, 'index and render must keep the never-throw contract');
  });
});

/**
 * Run the real CLI in a DISPOSABLE directory holding its own valid ledger, so the
 * developer's checkout, ledger and lock are never touched or contended for.
 * Returns the spawn result plus whether the fixture ledger is byte-identical.
 */
function runCli(args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-cli-'));
  try {
    fs.mkdirSync(path.join(dir, '.requirements'), { recursive: true });
    writeLedger(reconcile({
      candidates: [{
        id: 'REQ-correctness-aaaaaaaa', assertion: 'The fixture requirement holds for every input.', kind: 'correctness', checkable: true,
        provenance: [{ file: 'scripts/lib/requirements/ledger.mjs', anchor: 'reconcile' }],
        appliesTo: [], evidence: { code: [], tests: [] }, seenInRuns: 2, confidence: 'high',
      }],
      coveredFiles: ['scripts/lib/requirements/ledger.mjs'],
      gapAssessments: [{ requirementId: 'REQ-correctness-aaaaaaaa', gap: 'none', conflictsWith: [], rationale: 'genuine' }],
    }), { baseDir: dir });
    const before = fs.readFileSync(path.join(dir, '.requirements', 'ledger.json'));
    const r = spawnSync(process.execPath, [path.join(HERE, '..', 'scripts', 'requirements.mjs'), 'reassess-gaps', ...args],
      { cwd: dir, encoding: 'utf-8', env: { ...process.env, AUDIT_ALLOW_FOREIGN_CWD: '1', OPENAI_API_KEY: '', AZURE_OPENAI_ENDPOINT: '' } });
    return { ...r, ledgerUnchanged: before.equals(fs.readFileSync(path.join(dir, '.requirements', 'ledger.json'))) };
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
}

describe('reassess-gaps --ids (forced re-check of named requirements)', () => {
  const blockOf = (from, to) => SRC.slice(SRC.indexOf(from), SRC.indexOf(to));
  const reassessBlock = blockOf('async function cmdReassessGaps', 'function cmdIndex');

  it('--ids is a known flag, or assertKnownFlags rejects it', () => {
    const flags = SRC.slice(SRC.indexOf('const KNOWN_FLAGS'), SRC.indexOf('function gitSha'));
    assert.ok(flags.includes("'--ids'"));
  });

  it('is documented in the help text', () => {
    assert.match(SRC.slice(SRC.indexOf('const HELP'), SRC.indexOf('const KNOWN_FLAGS')), /reassess-gaps[^\n]*--ids/);
  });

  it('routes --ids through forcedGapReassessment and still writes only outside --dry-run', () => {
    assert.ok(reassessBlock.includes('forcedGapReassessment('), 'the command goes through the tested seam');
    assert.match(reassessBlock, /if \(!dryRun\) writeLedger/);
  });

  it('BEHAVIOUR — --with without --ids is refused before any paid call', () => {
    const r = runCli(['--with', 'REQ-x']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--with only applies together with --ids/);
  });

  it('BEHAVIOUR — a value-less --ids or --with is refused before any paid call', () => {
    for (const args of [['--ids'], ['--ids', 'REQ-x', '--with'], ['--ids', ' , ']]) {
      const r = runCli(args);
      assert.notEqual(r.status, 0, args.join(' '));
      assert.match(r.stderr, /needs a value/, args.join(' '));
    }
  });

  it('BEHAVIOUR — --dry-run=true is refused, never ignored (it would write the ledger)', () => {
    const r = runCli(['--dry-run=true']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /with a space/);
    assert.ok(r.ledgerUnchanged);
  });

  it('BEHAVIOUR — the inline form --ids=X is refused, never read as "no --ids" (which would run the paid default path)', () => {
    const r = runCli(['--ids=REQ-x']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /with a space/);
    assert.ok(r.ledgerUnchanged);
  });

  it('BEHAVIOUR — an unknown id exits non-zero before any paid call (no key is set, so a call would fail differently)', () => {
    const r = runCli(['--ids', 'REQ-does-not-exist']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /unknown requirement id/);
  });
});

describe('cmdReassessGaps --ids — executed against a temporary ledger with an injected classifier', () => {
  const cand = (id) => ({
    id, assertion: `The ${id} step holds.`, kind: 'correctness', checkable: true,
    provenance: [{ file: 'scripts/lib/requirements/ledger.mjs', anchor: 'reconcile' }],
    appliesTo: [], evidence: { code: [], tests: [] }, seenInRuns: 2, confidence: 'high',
  });
  const gapOf = (id, g, conflictsWith = []) => ({ requirementId: id, gap: g, conflictsWith, rationale: 'genuine verdict' });
  const made = [];
  after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  function tempBase() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'req-reassess-'));
    made.push(dir);
    fs.mkdirSync(path.join(dir, '.requirements'), { recursive: true });
    const l = reconcile({
      candidates: [cand('REQ-correctness-aaaaaaaa'), cand('REQ-correctness-bbbbbbbb'), cand('REQ-correctness-cccccccc')],
      coveredFiles: ['scripts/lib/requirements/ledger.mjs'],
      gapAssessments: [
        gapOf('REQ-correctness-aaaaaaaa', 'contradictory', ['REQ-correctness-bbbbbbbb']),
        gapOf('REQ-correctness-bbbbbbbb', 'contradictory', ['REQ-correctness-aaaaaaaa']),
        gapOf('REQ-correctness-cccccccc', 'none'),
      ],
    });
    writeLedger(l, { baseDir: dir });
    return dir;
  }
  const A = 'REQ-correctness-aaaaaaaa'; const B = 'REQ-correctness-bbbbbbbb'; const C = 'REQ-correctness-cccccccc';
  const fresh = (c) => c.map((x) => ({ requirementId: x.id, gap: 'none', conflictsWith: [], rationale: 'fresh verdict' }));
  const bytes = (dir) => fs.readFileSync(path.join(dir, '.requirements', 'ledger.json'));

  it('a real run updates ONLY the named target, sends target+peer in one call, and leaves peer and bystander untouched', async () => {
    const dir = tempBase(); const calls = [];
    const before = loadLedger({ baseDir: dir });
    await cmdReassessGaps(['--ids', A], dir, { classify: async (c) => { calls.push(c.map((x) => x.id)); return fresh(c); } });
    assert.deepEqual(calls, [[A, B]]);
    const after = loadLedger({ baseDir: dir });
    const get = (l, id) => l.requirements.find((r) => r.id === id);
    assert.equal(get(after, A).gap.rationale, 'fresh verdict');
    assert.equal(get(after, A).status, 'needs-review', 'ambiguity cannot be ruled out, so the status is held');
    assert.deepEqual(get(after, B), get(before, B), 'the context peer is never written');
    assert.deepEqual(get(after, C), get(before, C), 'a bystander is never written');
  });

  it('by default a forced re-check keeps needs-review (ambiguity cannot be ruled out); --assume-unambiguous promotes', async () => {
    const dir = tempBase();
    await cmdReassessGaps(['--ids', A], dir, { classify: async (c) => fresh(c) });
    assert.equal(loadLedger({ baseDir: dir }).requirements.find((r) => r.id === A).status, 'needs-review');
    const dir2 = tempBase();
    await cmdReassessGaps(['--ids', A, '--assume-unambiguous'], dir2, { classify: async (c) => fresh(c) });
    assert.equal(loadLedger({ baseDir: dir2 }).requirements.find((r) => r.id === A).status, 'active');
  });

  it('SEQUENCE — a held run, then --assume-unambiguous on the same ledger, promotes', async () => {
    const dir = tempBase();
    await cmdReassessGaps(['--ids', A], dir, { classify: async (c) => fresh(c) });
    assert.equal(loadLedger({ baseDir: dir }).requirements.find((r) => r.id === A).status, 'needs-review');
    await cmdReassessGaps(['--ids', A, '--assume-unambiguous'], dir, { classify: async (c) => fresh(c) });
    assert.equal(loadLedger({ baseDir: dir }).requirements.find((r) => r.id === A).status, 'active');
  });

  it('--dry-run classifies but leaves the ledger byte-identical', async () => {
    const dir = tempBase(); const before = bytes(dir); let called = 0;
    await cmdReassessGaps(['--ids', A, '--dry-run'], dir, { classify: async (c) => { called++; return fresh(c); } });
    assert.equal(called, 1);
    assert.ok(before.equals(bytes(dir)));
  });

  it('a placeholder verdict for the target aborts and leaves the ledger byte-identical', async () => {
    const dir = tempBase(); const before = bytes(dir);
    const realExit = process.exit; let code = null;
    process.exit = (c) => { code = c; throw new Error('exit'); };
    try {
      await cmdReassessGaps(['--ids', A], dir, { classify: async (c) => c.map((x) => ({ requirementId: x.id, gap: 'none', conflictsWith: [], rationale: 'not assessed' })) })
        .catch(() => {});
    } finally { process.exit = realExit; }
    assert.equal(code, 1);
    assert.ok(before.equals(bytes(dir)));
  });
});
