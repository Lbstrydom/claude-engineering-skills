/**
 * @fileoverview Tier 2 tests for scripts/lib/audit/duplication-pass.mjs —
 * relocated from legacy-production-audit.mjs
 * (docs/plans/legacy-production-audit-decomposition.md Phase 3).
 *
 * `runDuplicationPass`'s bouncer-usage accounting is already pinned by
 * tests/audit-wave-usage-accounting.test.mjs, and its detector-report
 * composition by tests/duplication-pipeline.test.mjs — both exercise the
 * relocated function via a direct import, not duplicated here. This file
 * covers the `unavailable` short-circuit: no auditBaseCommit and no test
 * injection seam means there is nothing to compare against.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { fakePair } from './helpers/lookalike-pairs.mjs';

const { runDuplicationPass } = await import('../scripts/lib/audit/duplication-pass.mjs');

describe('runDuplicationPass — unavailable short-circuit', () => {
  it('reports SKIPPED (unavailable) when no auditBaseCommit and no test seam are supplied', async () => {
    const out = await runDuplicationPass({
      openai: null, ctx: {}, passPrompt: (o) => o, changedFiles: [], auditBaseCommit: null,
      focusBlock: '', planContent: null, historyBlock: '', ledgerFile: null, impactSet: null, isR2Plus: false,
    });
    assert.equal(out.result.findings.length, 0);
    assert.match(out.result.summary, /SKIPPED \(unavailable/);
    assert.equal(out.callCount, 0, 'no bouncer call when the detector never ran');
  });
});

describe('runDuplicationPass — the display limit and the dropped list', () => {
  const REPO_FILE = 'package.json'; // a real, non-sensitive file: the review's path gate resolves it
  const pairsOf = (specs) => specs.map(([id, pairClass, overlap, identical = false]) =>
    fakePair({ id, pairClass, overlap, identical, a: { path: REPO_FILE, name: `a-${id}` }, b: { path: REPO_FILE, name: `b-${id}` } }));
  const run = (pairs, decide) => runDuplicationPass({
    openai: { _decide: decide }, ctx: { __runDuplicationAnalysis: async () => ({ state: 'findings', deterministicFindings: [], pairs, coverage: null }) },
    passPrompt: (o) => o, changedFiles: ['scripts/lib/rng.mjs'], auditBaseCommit: 'HEAD',
    focusBlock: '', planContent: null, historyBlock: '', ledgerFile: null, impactSet: null, isR2Plus: false,
  });

  it('12 matches: 10 shown in class order, 2 cut and said so, and a cut alone leaves the wave completed', async (t) => {
    // The reviewer is stubbed at the seam the pass owns: safeCallGPT is exercised in the pipeline test; here only the
    // limit and the result fields are under test, so identical pairs (never sent) make the whole input deterministic.
    const specs = [
      ...Array.from({ length: 5 }, (_, i) => [`p${i}`, 'production', 1, true]),
      ...Array.from({ length: 4 }, (_, i) => [`h${i}`, 'test-helper', 1, true]),
      ...Array.from({ length: 3 }, (_, i) => [`t${i}`, 'test-copies-production', 1, true]),
    ];
    const out = await run(pairsOf(specs));
    assert.equal(out.callCount, 0, 'identical pairs are never sent');
    assert.equal(out.result.findings.length, 10, 'one finding per probe name; ten shown');
    assert.match(out.result.summary, /2 further match\(es\) cut at 10, listed in the result JSON/);
    assert.equal(out._cut.length, 2);
    assert.deepEqual(out._cut.map((c) => c.class), ['test-helper', 'test-helper']);
    assert.equal(out._wave.state, 'completed', 'a cut alone does not make the wave unmeasured');
    // control: ten matches show all ten and say nothing about a cut
    const ten = await run(pairsOf(specs.slice(0, 10)));
    assert.equal(ten._cut.length, 0);
    assert.doesNotMatch(ten.result.summary, /cut at/);
  });

  it('pairs the secret check held back are counted, never named, and the wave is unmeasured', async () => {
    const leak = fakePair({ id: 'dup-leak', a: { path: 'package.json', name: 'secretFn', excerpt: 'const k = "AKIAABCDEFGHIJKLMNOP";' }, b: { path: 'package.json', name: 'other' } });
    const out = await run([leak]);
    assert.equal(out.callCount, 0);
    assert.equal(out._wave.state, 'unmeasured');
    assert.match(out._wave.reason, /1 pair\(s\) held back by the secret check, not reviewed/);
    assert.match(out.result.summary, /1 pair\(s\) held back by the secret check, not reviewed/);
    assert.ok(!JSON.stringify(out).includes('secretFn') && !JSON.stringify(out).includes('AKIA'), 'no path, name or code in the result');
    // control: the same pair without the secret leaves the wave completed
    const clean = await run([fakePair({ id: 'dup-ok', identical: true, overlap: 1, a: { path: 'package.json' }, b: { path: 'package.json' } })]);
    assert.equal(clean._wave.state, 'completed');
    assert.doesNotMatch(clean.result.summary, /held back/);
  });
});

describe('runDuplicationPass — eligibility and error text', () => {
  const base = (ctx, changedFiles) => ({ openai: null, ctx, passPrompt: (o) => o, changedFiles, auditBaseCommit: 'HEAD', focusBlock: '', planContent: null, historyBlock: '', ledgerFile: null, impactSet: null, isR2Plus: false });
  const clean = async () => ({ state: 'clean', deterministicFindings: [], pairs: [], coverage: null });

  it('a change holding only drift-exempt files reads as ineligible, not clean', async () => {
    const out = await runDuplicationPass(base({ __runDuplicationAnalysis: clean }, ['scripts/lib/agents-md-ablation/x.mjs']));
    assert.equal(out._wave.state, 'ineligible');
    assert.doesNotMatch(out.result.summary, /Duplication: clean/);
    // control: an ordinary JS file with the same clean report prints the clean line
    const ok = await runDuplicationPass(base({ __runDuplicationAnalysis: clean }, ['scripts/lib/rng.mjs']));
    assert.match(ok.result.summary, /Duplication: clean/);
  });

  it('an unexpected error is written to stderr with secrets redacted', async () => {
    const key = `${'AKIA'}${'ABCDEFGHIJKLMNOP'}`;
    const orig = process.stderr.write.bind(process.stderr);
    let text = '';
    process.stderr.write = (c) => { text += String(c); return true; };
    let out;
    try { out = await runDuplicationPass(base({ __runDuplicationAnalysis: async () => { throw new Error(`boom ${key}`); } }, ['scripts/lib/rng.mjs'])); } finally { process.stderr.write = orig; }
    assert.equal(out._wave.state, 'errored');
    assert.match(text, /unexpected Error/, 'vacuous-pass guard');
    assert.ok(!text.includes(key));
  });
});

describe('runDuplicationPass — the repo skip list in the output (docs/plans/duplication-skip-paths.md §9 items 5–8)', () => {
  const base = (ctx, changedFiles = ['scripts/lib/rng.mjs']) => ({ openai: null, ctx, passPrompt: (o) => o, changedFiles, auditBaseCommit: 'HEAD', focusBlock: '', planContent: null, historyBlock: '', ledgerFile: null, impactSet: null, isR2Plus: false });
  const REASON = 'Translation string tables: no functions to compare.';
  const cov = (over = {}) => ({
    gaps: 0, excluded: 0, omitted: { probes: 0, pairs: 0, strongMatches: 0 }, unmeasured: false,
    skipped: 0, skipRules: [], skipProblems: [], staleChecked: true, skipScope: 'repo',
    skipConfig: { path: '.audit-loop/duplication-skip.json', sha256: 'a'.repeat(64), gitState: 'committed' }, ...over,
  });
  const names = (n, dir = 'src/i18n') => Array.from({ length: n }, (_, i) => `${dir}/f${i}.ts`);
  const runWith = async (coverage) => {
    const orig = process.stderr.write.bind(process.stderr);
    let text = '';
    process.stderr.write = (c) => { text += String(c); return true; };
    let out;
    try { out = await runDuplicationPass(base({ __runDuplicationAnalysis: async () => ({ state: 'clean', deterministicFindings: [], pairs: [], coverage }) })); } finally { process.stderr.write = orig; }
    return { out, text };
  };

  it('two rules, 7 matched files: 5 names then "… and 2 more", the summary count equals skipped, the JSON holds all 7', async () => {
    const seven = names(7);
    const { out, text } = await runWith(cov({
      skipped: 7,
      skipRules: [{ path: 'src/i18n/*.ts', reason: REASON, files: seven }, { path: 'src/i18n/f1.ts', reason: REASON, files: [seven[1], seven[0]] }],
    }));
    assert.match(out.result.summary, /Duplication: clean/);
    assert.match(out.result.summary, /\(7 files skipped by \.audit-loop\/duplication-skip\.json\)/);
    const ruleA = text.split('\n').find((l) => l.includes('skip rule "src/i18n/*.ts"'));
    assert.ok(ruleA, 'a line for rule A');
    assert.match(ruleA, /7 file\(s\) — "src\/i18n\/f0\.ts", "src\/i18n\/f1\.ts", "src\/i18n\/f2\.ts", "src\/i18n\/f3\.ts", "src\/i18n\/f4\.ts"… and 2 more \(full list in the result JSON\)/);
    assert.ok(!ruleA.includes('f5.ts'), 'the sixth name is not printed');
    const ruleB = text.split('\n').find((l) => l.includes('skip rule "src/i18n/f1.ts"'));
    assert.match(ruleB, /2 file\(s\)/);
    assert.doesNotMatch(ruleB, /more/);
    assert.equal(out._skip.skipRules[0].files.length, 7);
    assert.equal(out._skip.skipped, 7);
    assert.equal(out._skip.skipScope, 'repo');
  });

  it('control: a run with no skip says nothing about skips', async () => {
    const { out, text } = await runWith(cov());
    assert.doesNotMatch(out.result.summary, /skipped by/);
    assert.doesNotMatch(text, /skip rule|skip list/);
  });

  it('scope: a changed-files-only or degraded run says what the count covers', async () => {
    const rules = [{ path: 'src/i18n/*.ts', reason: REASON, files: names(1) }];
    const a = await runWith(cov({ skipped: 1, skipRules: rules, skipScope: 'changed-files', staleChecked: false }));
    assert.match(a.text, /skip rule "src\/i18n\/\*\.ts": 1 file\(s\) — "src\/i18n\/f0\.ts" \(changed files only\)/);
    assert.match(a.out.result.summary, /1 file skipped by \.audit-loop\/duplication-skip\.json; changed files only/);
    const b = await runWith(cov({ skipped: 1, skipRules: rules, skipScope: 'repo-degraded', staleChecked: false }));
    assert.match(b.text, /\(walk degraded\)/);
  });

  it('each loader problem prints "Duplication: skip list — <problem>"; none fails the wave', async () => {
    const { out, text } = await runWith(cov({ skipProblems: ['entry 0: "path" must be a string', 'entry 2: no literal segment'] }));
    assert.match(text, /Duplication: skip list — entry 0: "path" must be a string/);
    assert.match(text, /Duplication: skip list — entry 2: no literal segment/);
    assert.equal(out._wave.state, 'completed');
  });

  it('a rule that matched no file prints the stale line only when staleChecked', async () => {
    const rules = [{ path: 'nowhere/*.ts', reason: REASON, files: [] }];
    const checked = await runWith(cov({ skipRules: rules, staleChecked: true }));
    assert.match(checked.text, /skip rule "nowhere\/\*\.ts" matched no source file/);
    const notChecked = await runWith(cov({ skipRules: rules, staleChecked: false, skipScope: 'changed-files' }));
    assert.doesNotMatch(notChecked.text, /matched no source file/);
  });

  it('provenance: each git state prints its own line, none for committed and absent', async () => {
    const line = async (gitState) => (await runWith(cov({ skipConfig: { path: '.audit-loop/duplication-skip.json', sha256: 'a'.repeat(64), gitState } }))).text;
    assert.match(await line('differs-from-HEAD'), /skip list differs from the last commit: these rules are not committed yet/);
    assert.match(await line('not-in-HEAD'), /skip list is not in the last commit: these rules are not committed yet/);
    assert.match(await line('unknown'), /skip list commit state could not be checked/);
    assert.doesNotMatch(await line('committed'), /skip list/);
    assert.doesNotMatch(await line('absent'), /skip list/);
  });

  it('rendering: a hostile file name is escaped on ONE stderr line and raw in the JSON', async () => {
    const evil = 'src/a\nFORGED LINE\u001b[31m\u0085\u2028\u202eb.ts';
    const { out, text } = await runWith(cov({ skipped: 1, skipRules: [{ path: 'src/*', reason: REASON, files: [evil] }] }));
    const ruleLines = text.split('\n').filter((l) => l.includes('skip rule'));
    assert.equal(ruleLines.length, 1);
    assert.ok(!text.includes('FORGED LINE\u001b'), 'no raw ESC');
    assert.ok(!/[\u001b\u0085\u2028\u202e]/.test(text), 'no raw control or formatting character');
    assert.ok(!text.split('\n').some((l) => l.startsWith('FORGED LINE')), 'the name cannot start a line of its own');
    assert.match(ruleLines[0], /\\u000aFORGED LINE\\u001b/);
    assert.equal(out._skip.skipRules[0].files[0], evil, 'JSON keeps the raw value');
  });
});
