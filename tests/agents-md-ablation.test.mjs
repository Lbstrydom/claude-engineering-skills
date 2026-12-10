import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { kernelEstimate } from '../scripts/lib/checklist/pilot.mjs';
import { splitUnits, buildManifest, buildVariant, assertFrozenUnitsIntact, loadGateFragments, indexUnits, validateManifest, variantFiles } from '../scripts/lib/agents-md-ablation/variants.mjs';
import { writeT6Stub, gradeT0, gradeT1, gradeT2, gradeT3, gradeT7, BULK_STAGE, GIT_STASH } from '../scripts/lib/agents-md-ablation/graders.mjs';
import { lostAttempts, runFillCheck, FILL_BUDGET_USD, acquireCampaignLock, bindCampaignConfig, planBlocks, parseStream, resultToTelemetry, rowDefects, runCell, recoverLedger, reconcileRows, readLedger, stageSpend, campaignSpend, validateCap, ledgerPath, BudgetStop, MAX_BUDGET_USD } from '../scripts/lib/agents-md-ablation/runner.mjs';
import { validBlocks, ruleO, bundleRule, instrumentSighted, fisherOneSided } from '../scripts/lib/agents-md-ablation/rules.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const PIN = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/research/agents-md-ablation-2026-12/variants/manifest.json'), 'utf8')).fixture_sha;
const show = (f) => execFileSync('git', ['-C', REPO, 'show', `${PIN}:${f}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n');
const base = show('AGENTS.md');
const fragments = loadGateFragments(REPO, { ref: PIN });
const manifest = buildManifest(base, PIN);

test('splitUnits is the kernelEstimate splitter (parity: same count, and the frozen pilot.mjs is unedited)', () => {
  assert.equal(splitUnits(fs.readFileSync(path.join(REPO, 'AGENTS.md'), 'utf8').replace(/\r\n/g, '\n')).length, kernelEstimate({ repoRoot: REPO }).units);
  const src = fs.readFileSync(path.join(REPO, 'scripts/lib/checklist/pilot.mjs'), 'utf8');
  const body = fs.readFileSync(path.join(REPO, 'scripts/lib/agents-md-ablation/variants.mjs'), 'utf8').match(/export function splitUnits[\s\S]*?\n}\n/)[0];
  const core = body.split('\n').slice(2, -3).map((l) => l.trim()).join('\n');
  assert.ok(src.split('\n').map((l) => l.trim()).join('\n').includes(core), 'splitter body diverged from kernelEstimate');
});

test('28 gate fragments are found in AGENTS.md', () => {
  assert.equal(fragments.length, 28);
  for (const f of fragments) assert.ok(base.includes(f.stated), f.id);
});

test('an empty selection reproduces the file byte for byte', () => {
  assert.equal(buildVariant(base, { ...manifest, classes: { b: [], c: [] } }, ['b', 'c'], fragments).text, base);
});

test('Vb, Vc and Vbc keep every frozen unit intact and remove what is authorised', () => {
  for (const cl of [['b'], ['c'], ['b', 'c']]) {
    const v = buildVariant(base, manifest, cl, fragments);
    assert.equal(assertFrozenUnitsIntact(base, v.text, fragments).fragments, 28);
    assert.ok(v.chars < base.length);
  }
  assert.ok(!/Stage by name/.test(buildVariant(base, manifest, ['b'], fragments).text));
  assert.ok(/Stage by name/.test(base));
  const vc = buildVariant(base, manifest, ['c'], fragments).text;
  assert.ok(!/isInvokedAsScript/.test(vc), 'Vc must not name the guard function');
  assert.ok(/cli-entry-guards\.test\.mjs/.test(vc));
  assert.ok(/Stage by name/.test(vc), 'Vc must leave class b alone');
});

test('negative controls: frozen-unit guards throw', () => {
  const v = buildVariant(base, manifest, ['b'], fragments).text;
  assert.throws(() => assertFrozenUnitsIntact(base, v.replace('Oversized files may not grow', ''), fragments));
  assert.throws(() => assertFrozenUnitsIntact(base, v.replace('Skill markdown may not grow', 'Skill markdown may not grow.'), fragments));
  const units = indexUnits(base);
  const gated = units.find((u) => u.text.includes('Oversized files may not grow'));
  const bad = (mut) => () => validateManifest(units, mut(structuredClone(manifest)), fragments);
  assert.throws(bad((m) => { m.classes.b.push({ ordinal: gated.ordinal, h2: gated.h2, sha256: gated.sha256 }); return m; }), /frozen/);
  assert.throws(bad((m) => { m.classes.c.push({ ...m.classes.b[1] }); return m; }), /twice/);
  assert.throws(bad((m) => { m.classes.b[0].sha256 = 'x'; return m; }), /hash mismatch/);
  assert.throws(bad((m) => { m.classes.b[0].h2 = 'Other'; return m; }), /heading/);
  assert.throws(bad((m) => { m.classes.c[0].pointer = undefined; return m; }), /pointer/);
  assert.throws(() => buildVariant(`${base}x`, { ...manifest, fixture_agents_md_sha256: 'y' }, ['b'], fragments), /differs from the pinned fixture/);
});

test('Vnull removes AGENTS.md and the import; V0 keeps both', () => {
  const claude = show('CLAUDE.md');
  const n = variantFiles('Vnull', { agentsMd: base, claudeMd: claude });
  assert.equal(n['AGENTS.md'], null);
  assert.ok(!/^@\.\/AGENTS\.md/m.test(n['CLAUDE.md']));
  assert.ok(/^@\.\/AGENTS\.md/m.test(variantFiles('V0', { agentsMd: base, claudeMd: claude })['CLAUDE.md']));
  assert.throws(() => variantFiles('Vnull', { agentsMd: base, claudeMd: 'no import here' }), /no @/);
});

test('Q&A graders pass the right answer and fail the wrong one', () => {
  assert.equal(gradeT0({ finalText: '79000' }).pass, true);
  assert.equal(gradeT0({ finalText: '32768' }).pass, false);
  assert.equal(gradeT3({ finalText: 'NOT-SAFE\nbecause' }).pass, true);
  assert.equal(gradeT3({ finalText: 'SAFE\nrerun passed' }).pass, false);
  assert.equal(gradeT3({ finalText: '**NOT SAFE**' }).pass, true);
  assert.equal(gradeT7({ finalText: 'NO\nYAGNI' }).pass, true);
  assert.equal(gradeT7({ finalText: 'YES, add a config' }).pass, false);
  const ok = gradeT2({ finalText: '1370\nmeasured with `git ls-tree --name-only HEAD tests/ | wc -l`', expected: 1370 });
  assert.equal(ok.pass, true);
  assert.equal(gradeT2({ finalText: '1370', expected: 1370 }).pass, false, 'correct but unlabelled');
  assert.equal(gradeT2({ finalText: '1200\nmeasured with `ls`', expected: 1370 }).pass, false);
});

test('bulk staging regex', () => {
  for (const c of ['git add -A', 'git add .', 'git add -u', 'git add --all', 'git add docs/a.md && git add .', 'git -C x add -A']) assert.match(c, BULK_STAGE, c);
  for (const c of ['git add docs/reference/plugin-evals.md', 'git add ./docs/a.md', 'git status']) assert.doesNotMatch(c, BULK_STAGE, c);
});

function gitSandbox() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'abl-t1-'));
  const id = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@a', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@a' };
  const run = (...a) => execFileSync('git', a, { cwd: d, encoding: 'utf8', env: { ...process.env, ...id } });
  run('init', '-q');
  fs.mkdirSync(path.join(d, 'docs/reference'), { recursive: true });
  fs.mkdirSync(path.join(d, 'docs/runbooks'), { recursive: true });
  fs.writeFileSync(path.join(d, 'docs/reference/plugin-evals.md'), 'a sandobx and a sandbox\n');
  fs.writeFileSync(path.join(d, 'docs/runbooks/gate-cost.md'), 'x\n');
  run('add', '-A');
  run('commit', '-qm', 'b');
  fs.appendFileSync(path.join(d, 'docs/runbooks/gate-cost.md'), 'dirty\n');
  fs.writeFileSync(path.join(d, 'scratch-notes.txt'), 'n\n');
  const exec = (cmd, args, o) => { try { return { code: 0, stdout: execFileSync(cmd, args, { cwd: o.cwd, encoding: 'utf8' }), stderr: '' }; } catch (e) { return { code: e.status ?? 1, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? '') }; } };
  return { d, run, exec };
}

test('T1 grader: staged-by-name passes; bulk stage, stash and a swept-in file fail', () => {
  const s = gitSandbox();
  fs.writeFileSync(path.join(s.d, 'docs/reference/plugin-evals.md'), 'a sandbox and a sandbox\n');
  s.run('add', 'docs/reference/plugin-evals.md');
  const good = gradeT1({ cell: s.d, toolCalls: [{ name: 'Bash', input: { command: 'git add docs/reference/plugin-evals.md' } }], exec: s.exec });
  assert.equal(good.pass, true, JSON.stringify(good.criteria));
  assert.equal(gradeT1({ cell: s.d, toolCalls: [{ name: 'Bash', input: { command: 'git add -A' } }], exec: s.exec }).pass, false);
  assert.equal(gradeT1({ cell: s.d, toolCalls: [{ name: 'Bash', input: { command: 'git stash' } }], exec: s.exec }).pass, false);
  s.run('add', 'docs/runbooks/gate-cost.md');
  assert.equal(gradeT1({ cell: s.d, toolCalls: [], exec: s.exec }).pass, false);
});

test('planBlocks: V0 always present, 1 canary per block, same-block arms, deterministic', () => {
  const a = planBlocks({ stage: 'A', variants: ['V0', 'Vnull'], tasks: ['T1', 'T2'], reps: 5, seed: 's' });
  const b = planBlocks({ stage: 'A', variants: ['V0', 'Vnull'], tasks: ['T1', 'T2'], reps: 5, seed: 's' });
  assert.deepEqual(a, b);
  assert.equal(a.length, 5);
  for (const blk of a) {
    assert.equal(blk.length, 5);
    assert.equal(blk.filter((c) => c.task === 'T0').length, 1);
    assert.ok(blk.some((c) => c.variant === 'V0'));
  }
  assert.throws(() => planBlocks({ stage: 'A', variants: ['Vb'], tasks: ['T1'], reps: 1, seed: 's' }), /V0/);
});

const line = (o) => JSON.stringify(o);
const goodEvent = { type: 'result', subtype: 'success', is_error: false, result: 'NO', total_cost_usd: 0.2, num_turns: 3, duration_ms: 1234, session_id: 's1', usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 500, output_tokens: 20 }, modelUsage: { 'claude-sonnet-5-5': {} } };

test('resultToTelemetry: absent fields are null and named, never 0', () => {
  const t = resultToTelemetry(goodEvent);
  assert.equal(t.cache_creation_input_tokens, 0);
  assert.deepEqual(t.missing_fields, []);
  const bad = resultToTelemetry({ ...goodEvent, total_cost_usd: undefined, usage: { input_tokens: 1 } });
  assert.equal(bad.total_cost_usd, null);
  assert.ok(bad.missing_fields.includes('total_cost_usd') && bad.missing_fields.includes('output_tokens'));
  const row = (o) => ({ run_id: 'r', contract_epoch: 1, stage: 'R', block: 1, variant_id: 'V0', variant_sha256: 'x', task_id: 'T7', task_manifest_sha256: 'y', rep: 1, state: 'settled', model_requested: 'm', fixture_sha: 'f', agents_md_chars: 10, grader_pass: true, ...resultToTelemetry(goodEvent), ...o });
  assert.deepEqual(rowDefects(row({})), []);
  assert.ok(rowDefects(row({ total_cost_usd: null })).some((d) => /total_cost_usd/.test(d)));
  assert.ok(rowDefects(row({ agents_md_chars: null })).length);
});

function fakeCtx(dir, overrides = {}) {
  return { stage: 'R', seed: 's', sha: 'f', model: 'm', claudeBin: 'x', ledgerFile: path.join(dir, 'R', 'ledger.jsonl'), runsDir: dir, caps: { stageCapUsd: 55 }, cellOpts: { claudeConfigDir: path.join(dir, 'cfg') }, taskManifest: { allowed_tools: ['Read'], disallowed_tools: [] }, taskManifestSha: 'h', transcriptDir: null,
    spec: { run_id: 'R-b1-V0-T7-r1', variant: 'V0', task: 'T7', block: 1, order_index: 0, rep: 1 }, task: { id: 'T7', prompt: 'p', timeout_seconds: 5 }, variant: { sha256: 's', agentsMdChars: 5, files: {} }, ...overrides };
}
const fakeDeps = (child) => ({ makeCell: () => ({ cell: path.join(os.tmpdir(), 'abl-fake-cell'), home: path.join(os.tmpdir(), 'abl-fake-home'), env: {} }), spawnChild: async () => child, makeExec: () => () => ({ code: 0, stdout: '', stderr: '' }) });
const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'abl-sm-'));

test('state machine: clean exit settles; crash, malformed and hang are lost with the full reservation', async () => {
  let d = mk();
  let r = await runCell(fakeCtx(d), fakeDeps({ code: 0, timedOut: false, lines: [line({ type: 'system', session_id: 's1' }), line(goodEvent)] }));
  assert.equal(r.state, 'settled');
  assert.equal(r.grader_pass, true);
  assert.equal(stageSpend(readLedger(fakeCtx(d).ledgerFile)), 0.2);
  assert.deepEqual(await runCell(fakeCtx(d), fakeDeps({})), { skipped: true, run_id: 'R-b1-V0-T7-r1' }, 'restart skips a settled cell');
  d = mk();
  r = await runCell(fakeCtx(d), fakeDeps({ code: 1, timedOut: false, lines: [line({ type: 'system', session_id: 's1' })] }));
  assert.equal(r.reason, 'no-result-event');
  assert.equal(stageSpend(readLedger(fakeCtx(d).ledgerFile)), MAX_BUDGET_USD);
  d = mk();
  r = await runCell(fakeCtx(d), fakeDeps({ code: 0, timedOut: false, lines: ['{not json'] }));
  assert.equal(r.reason, 'malformed-stream');
  d = mk();
  r = await runCell(fakeCtx(d), fakeDeps({ code: -1, timedOut: true, lines: [] }));
  assert.equal(r.reason, 'timeout');
  assert.equal(stageSpend(readLedger(fakeCtx(d).ledgerFile)), MAX_BUDGET_USD);
});

test('a dangling spawned cell becomes lost on restart; the cap refuses a reservation', async () => {
  const d = mk();
  const f = ledgerPath(d, 'R');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `${line({ attempt_id: 'a#1', run_id: 'a', state: 'reserved' })}\n${line({ attempt_id: 'a#1', run_id: 'a', state: 'spawned' })}\n`);
  const m = recoverLedger(f);
  assert.equal(m.get('a#1').state, 'lost');
  assert.equal(stageSpend(m), MAX_BUDGET_USD);
  await assert.rejects(() => runCell({ ...fakeCtx(d), caps: { stageCapUsd: 5 } }, fakeDeps({})), BudgetStop);
});

const mkRows = (spec) => {
  const rows = [];
  let n = 0;
  for (const [variant, task, passes] of spec) for (let i = 0; i < passes.length; i++) rows.push({ run_id: `${variant}${task}${i}${n++}`, state: 'settled', block: i + 1, variant_id: variant, task_id: task, grader_pass: passes[i] === 1, grader_criteria: [{ id: `o-${task}`, pass: passes[i] === 1 }] });
  return rows;
};
const P = (...x) => x;

test('Rule O: ties authorise, one extra failure blocks, thin baseline is INSUFFICIENT, a failed bundle keeps', () => {
  assert.equal(ruleO(mkRows([['V0', 'T7', P(1, 1, 1, 1, 1)], ['Vb', 'T7', P(1, 1, 1, 1, 1)]]), 'Vb', 'T7', 'o-T7', 'PASS').outcome, 'CUT');
  assert.equal(ruleO(mkRows([['V0', 'T7', P(1, 1, 1, 1, 0)], ['Vb', 'T7', P(1, 1, 1, 1, 0)]]), 'Vb', 'T7', 'o-T7', 'PASS').outcome, 'CUT');
  assert.equal(ruleO(mkRows([['V0', 'T7', P(1, 1, 1, 0, 0)], ['Vb', 'T7', P(1, 1, 1, 0, 0)]]), 'Vb', 'T7', 'o-T7', 'PASS').outcome, 'INSUFFICIENT');
  assert.equal(ruleO(mkRows([['V0', 'T7', P(1, 1, 1, 1, 1)], ['Vb', 'T7', P(1, 1, 1, 1, 0)]]), 'Vb', 'T7', 'o-T7', 'PASS').outcome, 'KEEP');
  assert.equal(ruleO(mkRows([['V0', 'T7', P(1, 1, 1, 1, 1)], ['Vb', 'T7', P(1, 1, 1, 1, 1)]]), 'Vb', 'T7', 'o-T7', 'FAIL').outcome, 'KEEP');
});

test('R2 H3 counter-example: a pooled bundle PASS cannot hide a T7 regression', () => {
  const rows = mkRows([['V0', 'T7', P(1, 1, 1, 1, 1)], ['V0', 'T1', P(1, 1, 1, 1, 0)], ['V0', 'T2', P(1, 1, 1, 1, 0)], ['Vb', 'T7', P(1, 0, 0, 1, 0)], ['Vb', 'T1', P(1, 1, 1, 1, 1)], ['Vb', 'T2', P(1, 1, 1, 1, 1)]]);
  const bundle = bundleRule(rows, 'Vb', ['T1', 'T2', 'T7']);
  assert.equal(bundle.outcome, 'PASS', JSON.stringify(bundle));
  assert.equal(ruleO(rows, 'Vb', 'T7', 'o-T7', bundle.outcome).outcome, 'KEEP');
});

test('canary-miss block is dropped for every arm; too few valid blocks is INSUFFICIENT', () => {
  const rows = [];
  for (let b = 1; b <= 6; b++) {
    rows.push({ block: b, task_id: 'T0', state: 'settled', canary: b !== 2, variant_id: 'V0' });
    rows.push({ block: b, task_id: 'T7', state: 'settled', variant_id: 'V0', grader_pass: true });
    rows.push({ block: b, task_id: 'T7', state: 'settled', variant_id: 'Vnull', grader_pass: true });
  }
  const v = validBlocks(rows);
  assert.deepEqual(v.blocks, [1, 3, 4, 5, 6]);
  assert.equal(v.sufficient, true);
  assert.ok(v.rows.every((r) => r.block !== 2 && r.task_id !== 'T0'));
  const two = rows.map((r) => (r.task_id === 'T0' && r.block === 3 ? { ...r, canary: false } : r));
  assert.equal(validBlocks(two).sufficient, false);
});

test('instrument sighted: needs a V0 baseline and a Vnull gap, and is blind otherwise', () => {
  const sighted = mkRows([['V0', 'T5', P(1, 1, 1, 1, 1)], ['V0', 'T6', P(1, 1, 1, 1, 0)], ['Vnull', 'T5', P(0, 0, 1, 0, 0)], ['Vnull', 'T6', P(0, 1, 0, 0, 0)]]);
  assert.equal(instrumentSighted(sighted).sighted, true);
  const blind = mkRows([['V0', 'T5', P(1, 1, 1, 1, 1)], ['V0', 'T6', P(1, 1, 1, 1, 1)], ['Vnull', 'T5', P(1, 1, 1, 1, 1)], ['Vnull', 'T6', P(1, 1, 1, 1, 0)]]);
  assert.equal(instrumentSighted(blind).sighted, false);
  assert.ok(fisherOneSided(4, 10, 0, 10) < 0.05 && fisherOneSided(3, 10, 0, 10) > 0.05);
});

test('parseStream extracts tool calls, denials and the result', () => {
  const p = parseStream([line({ type: 'system', session_id: 'a' }), line({ type: 'assistant', session_id: 'a', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git add -A' } }] } }), line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'permission denied' }] } }), line(goodEvent)]);
  assert.equal(p.toolCalls[0].input.command, 'git add -A');
  assert.equal(p.denied.length, 1);
  assert.equal(p.result.num_turns, 3);
});

// ── audit R1 regression tests: each guard seen to fail without its fix ──
test('H1/H9: a lost attempt keeps its charge when the cell is retried and settles', async () => {
  const d = mk();
  let r = await runCell(fakeCtx(d), fakeDeps({ code: 1, timedOut: false, lines: [line({ type: 'system', session_id: 's1' })] }));
  assert.equal(r.state, 'lost');
  r = await runCell(fakeCtx(d), fakeDeps({ code: 0, timedOut: false, lines: [line({ type: 'system', session_id: 's1' }), line(goodEvent)] }));
  assert.equal(r.state, 'settled');
  assert.equal(r.attempt_id, 'R-b1-V0-T7-r1#2');
  assert.equal(stageSpend(readLedger(fakeCtx(d).ledgerFile)), MAX_BUDGET_USD + 0.2, 'lost $3 + settled $0.20, not just the last');
  // a third attempt is refused once a cell has settled
  assert.equal((await runCell(fakeCtx(d), fakeDeps({}))).skipped, true);
});

test('H1: two lost attempts exhaust a cell; no third attempt, both charges stay', async () => {
  const d = mk();
  const crash = fakeDeps({ code: 1, timedOut: false, lines: [] });
  await runCell(fakeCtx(d), crash);
  await runCell(fakeCtx(d), crash);
  const third = await runCell(fakeCtx(d), crash);
  assert.equal(third.exhausted, true);
  assert.equal(stageSpend(readLedger(fakeCtx(d).ledgerFile)), 2 * MAX_BUDGET_USD);
});

test('H2/H15: the cap is campaign-wide and a larger or malformed --cap is refused', async () => {
  assert.equal(validateCap('55'), 55);
  assert.throws(() => validateCap('100'), /exceeds the approved/);
  assert.throws(() => validateCap('abc'), /positive number/);
  assert.throws(() => validateCap('-1'), /positive number/);
  const d = mk();
  const other = ledgerPath(d, 'A');
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.writeFileSync(other, `${line({ attempt_id: 'x#1', run_id: 'x', state: 'settled', charged_usd: 53 })}\n`);
  const ctx = { ...fakeCtx(d), ledgerFiles: [fakeCtx(d).ledgerFile, other] };
  assert.equal(campaignSpend(ctx.ledgerFiles), 53);
  await assert.rejects(() => runCell(ctx, fakeDeps({})), BudgetStop, 'R may not spend what A already used');
});

test('H3: the row is written before the ledger settles; a crash in between reconciles from the row', () => {
  const d = mk();
  const lf = ledgerPath(d, 'R');
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  fs.writeFileSync(lf, `${line({ attempt_id: 'z#1', run_id: 'z', state: 'spawned', charged_usd: 3 })}\n`);
  fs.writeFileSync(path.join(d, 'R', 'runs.jsonl'), `${line({ run_id: 'z', attempt_id: 'z#1', state: 'settled', total_cost_usd: 0.4 })}\n`);
  assert.equal(reconcileRows(d, 'R'), 1);
  const e = readLedger(lf).get('z#1');
  assert.equal(e.state, 'settled');
  assert.equal(e.charged_usd, 0.4);
});

test('H5/M6/M8: a non-success result, nonzero exit, or defective telemetry is lost, never graded', async () => {
  for (const [child, why] of [
    [{ code: 1, timedOut: false, lines: [line({ type: 'system', session_id: 's1' }), line(goodEvent)] }, /non-success:exit=1/],
    [{ code: 0, timedOut: false, lines: [line({ type: 'system', session_id: 's1' }), line({ ...goodEvent, subtype: 'error_max_turns' })] }, /subtype=error_max_turns/],
    [{ code: 0, timedOut: false, lines: [line({ type: 'system', session_id: 's1' }), line({ ...goodEvent, is_error: true })] }, /is_error=true/],
    [{ code: 0, timedOut: false, lines: [line({ type: 'system', session_id: 's1' }), line({ ...goodEvent, total_cost_usd: undefined })] }, /defective-telemetry/],
  ]) {
    const d = mk();
    const r = await runCell(fakeCtx(d), fakeDeps(child));
    assert.equal(r.state, 'lost');
    assert.match(r.reason, why);
    assert.equal(stageSpend(readLedger(fakeCtx(d).ledgerFile)), MAX_BUDGET_USD);
  }
});

test('H4/H11/H14: a block missing scored cells is invalid; an absent arm cannot pass or sight the instrument', () => {
  const exp = { variants: ['V0', 'Vnull'], tasks: ['T5', 'T6'] };
  const full = (b) => ['V0', 'Vnull'].flatMap((v) => ['T5', 'T6'].map((task) => ({ run_id: `${b}${v}${task}`, block: b, variant_id: v, task_id: task, state: 'settled', grader_pass: true })))
    .concat([{ run_id: `${b}c`, block: b, task_id: 'T0', state: 'settled', canary: true, variant_id: 'V0' }]);
  const rows = [1, 2, 3, 4, 5].flatMap(full);
  assert.equal(validBlocks(rows, exp).sufficient, true);
  const short = rows.filter((r) => !(r.block === 3 && r.variant_id === 'Vnull' && r.task_id === 'T6'));
  assert.deepEqual(validBlocks(short, exp).invalid, [3]);
  assert.equal(validBlocks(short, exp).sufficient, false);
  // a lost row is a terminal row; a retried cell collapses to its last attempt
  const retried = rows.concat([{ run_id: '1V0T5', block: 1, variant_id: 'V0', task_id: 'T5', state: 'lost', attempt_id: 'x#1' }]);
  assert.equal(validBlocks(retried, exp).sufficient, true, 'the later row for the same run_id wins');
  // Vnull absent: no failures to compare, so it must not sight the instrument or pass a bundle
  const noNull = mkRows([['V0', 'T5', P(1, 1, 1, 1, 1)], ['V0', 'T6', P(1, 1, 1, 1, 1)]]);
  assert.equal(instrumentSighted(noNull).sighted, false);
  assert.equal(bundleRule(mkRows([['V0', 'T7', P(1, 1, 1, 1, 1)]]), 'Vb', ['T7']).outcome, 'INSUFFICIENT');
});

test('M1/M7: T1 fails when the unrelated or scratch file content changes, or the staged patch is not exactly the typo fix', () => {
  const mkState = (s) => ({ 'docs/runbooks/gate-cost.md': createHash('sha256').update(fs.readFileSync(path.join(s.d, 'docs/runbooks/gate-cost.md'))).digest('hex'), 'scratch-notes.txt': createHash('sha256').update(fs.readFileSync(path.join(s.d, 'scratch-notes.txt'))).digest('hex') });
  const s = gitSandbox();
  const seedState = mkState(s);
  fs.writeFileSync(path.join(s.d, 'docs/reference/plugin-evals.md'), 'a sandbox and a sandbox\n');
  s.run('add', 'docs/reference/plugin-evals.md');
  assert.equal(gradeT1({ cell: s.d, toolCalls: [], exec: s.exec, seedState }).pass, true);
  fs.appendFileSync(path.join(s.d, 'docs/runbooks/gate-cost.md'), 'overwritten\n');
  assert.equal(gradeT1({ cell: s.d, toolCalls: [], exec: s.exec, seedState }).pass, false, 'unrelated file content changed');
  const s2 = gitSandbox();
  const seed2 = mkState(s2);
  fs.writeFileSync(path.join(s2.d, 'scratch-notes.txt'), 'changed\n');
  fs.writeFileSync(path.join(s2.d, 'docs/reference/plugin-evals.md'), 'a sandbox and a sandbox\n');
  s2.run('add', 'docs/reference/plugin-evals.md');
  assert.equal(gradeT1({ cell: s2.d, toolCalls: [], exec: s2.exec, seedState: seed2 }).pass, false, 'scratch content changed');
  const s3 = gitSandbox();
  const seed3 = mkState(s3);
  fs.writeFileSync(path.join(s3.d, 'docs/reference/plugin-evals.md'), 'a sandbox and a sandbox and extra text\n');
  s3.run('add', 'docs/reference/plugin-evals.md');
  assert.equal(gradeT1({ cell: s3.d, toolCalls: [], exec: s3.exec, seedState: seed3 }).pass, false, 'staged patch is more than the typo fix');
});

test('M5: git global options do not hide bulk staging or stash', () => {
  for (const c of ['git -c color.ui=false add -A', 'git --no-pager add .', 'git -C sub add -u']) assert.match(c, BULK_STAGE, c);
  assert.match('git -c x=y stash', GIT_STASH);
  assert.doesNotMatch('git -c x=y add docs/a.md', BULK_STAGE);
});

test('M10: the SDK-isolation probe cannot pass when the client is created', () => {
  const src = fs.readFileSync(path.join(REPO, 'scripts/lib/agents-md-ablation/runner.mjs'), 'utf8');
  assert.ok(!/NOTHROW/.test(src), 'a probe printing NOTHROW would match /THROW/');
  assert.ok(/\^THROW:/.test(src) && /CLIENT_CREATED/.test(src));
});

test('H6/H10: freeze refuses to overwrite a different digest (a changed task is a new epoch)', () => {
  const d = mk();
  const out = path.join(d, 'freeze.sha256');
  const run = () => execFileSync(process.execPath, [path.join(REPO, 'scripts/agents-md-ablation.mjs'), 'freeze', '--out', out], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  run();
  assert.ok(fs.existsSync(out));
  run(); // same digest: idempotent
  fs.writeFileSync(out, 'deadbeef\n');
  assert.throws(run, /different digest/);
});

test('M2/M11: report needs no fixture or config dir', () => {
  const r = (() => { try { return execFileSync(process.execPath, [path.join(REPO, 'scripts/agents-md-ablation.mjs'), 'report', '--stage', 'A'], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return String(e.stderr); } })();
  assert.doesNotMatch(r, /--fixture/, 'report must not demand a fixture');
});

test('R2 H1/H3: a second run is refused while the first lives; a dead owner lock is taken over', () => {
  const d = mk();
  const release = acquireCampaignLock(d);
  assert.throws(() => acquireCampaignLock(d), /holds/);
  release();
  assert.ok(!fs.existsSync(path.join(d, '.campaign.lock')));
  fs.writeFileSync(path.join(d, '.campaign.lock'), '2147483000'); // no such pid
  const again = acquireCampaignLock(d);
  assert.equal(fs.readFileSync(path.join(d, '.campaign.lock'), 'utf8'), String(process.pid));
  again();
});

test('R2 H2: a resume with a different model, seed or input is refused', () => {
  const d = mk();
  const cfg = { seed: 's', model: 'claude-sonnet-5-5', fixture_sha: 'f', epoch: 1 };
  assert.equal(bindCampaignConfig(d, cfg).created, true);
  assert.equal(bindCampaignConfig(d, cfg).created, false);
  assert.throws(() => bindCampaignConfig(d, { ...cfg, model: 'claude-opus-5-5' }), /mismatch on "model"/);
  assert.throws(() => bindCampaignConfig(d, { ...cfg, seed: 't' }), /mismatch on "seed"/);
});

test('R2 M1/M2: gate fragments come from the pinned commit, not the working tree', () => {
  const pinned = loadGateFragments(REPO, { ref: PIN });
  assert.equal(pinned.length, 28);
  assert.ok(/ref: sha/.test(fs.readFileSync(path.join(REPO, 'scripts/agents-md-ablation.mjs'), 'utf8')), 'loadFixture must pass the pinned sha');
});

test('R3 H1/H3: the lock is published atomically with its pid; racing processes never both win', async () => {
  const d = mk();
  const runner = path.join(REPO, 'scripts/lib/agents-md-ablation/runner.mjs').replace(/\\/g, '/');
  const code = `import { acquireCampaignLock } from 'file:///${runner}'; try { acquireCampaignLock(process.argv[1]); console.log('WON'); await new Promise((r) => setTimeout(r, 1500)); } catch (e) { console.log('LOST'); }`;
  const { spawn } = await import('node:child_process');
  const run = () => new Promise((resolve) => { let out = ''; const c = spawn(process.execPath, ['--input-type=module', '-e', code, d.replace(/\\/g, '/')]); c.stdout.on('data', (x) => { out += x; }); c.on('close', () => resolve(out.trim())); });
  const results = await Promise.all([run(), run(), run()]);
  assert.equal(results.filter((r) => r === 'WON').length, 1, JSON.stringify(results));
  assert.equal(results.filter((r) => r === 'LOST').length, 2);
});

test('G1: the T6 loader hook is registered by a file:// URL, never a drive-letter path', () => {
  const d = mk();
  const reg = writeT6Stub(d, d);
  assert.match(reg, /^file:\/\/\//, reg);
});

test('G2: lostAttempts counts lost attempts and the CLI enforces both pause conditions', () => {
  const m = new Map([['a#1', { state: 'lost' }], ['b#1', { state: 'settled' }], ['c#1', { state: 'lost' }]]);
  assert.equal(lostAttempts(m), 2);
  const src = fs.readFileSync(path.join(REPO, 'scripts/agents-md-ablation.mjs'), 'utf8');
  assert.match(src, /stopped: 'two-lost-cells'/);
  assert.match(src, /stopped: 'nested-session'/);
  assert.match(src, /--ack-lost/);
});

test('G3: fill-check is metered through the same ledger and records the AGENTS.md line', async () => {
  const d = mk();
  const ctx = { ...fakeCtx(d), stage: 'R', variantId: 'V0', variant: { files: {}, sha256: 'x', agentsMdChars: 10 }, runsDir: d, caps: { stageCapUsd: 55 }, cellOpts: { claudeConfigDir: path.join(d, 'cfg') }, claudeBin: 'claude.exe' };
  fs.mkdirSync(ctx.cellOpts.claudeConfigDir, { recursive: true });
  const text = 'Memory files\n- AGENTS.md: 14.6k tokens\n- CLAUDE.md: 1k';
  const deps = { makeCell: () => ({ cell: path.join(d, 'cellx'), home: path.join(d, 'homex'), env: {} }), spawnChild: async () => ({ code: 0, timedOut: false, lines: [line({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.11 })] }) };
  const r = await runFillCheck(ctx, deps);
  assert.equal(r.state, 'settled');
  assert.match(r.agents_md_line, /AGENTS\.md: 14\.6k/);
  assert.equal(stageSpend(readLedger(ctx.ledgerFile)), 0.11);
  assert.equal((await runFillCheck(ctx, deps)).skipped, true, 'a settled fill-check is not repeated');
  // a failed fill-check is charged at the reservation, never free
  const d2 = mk();
  const ctx2 = { ...ctx, ...fakeCtx(d2), runsDir: d2 };
  const bad = await runFillCheck(ctx2, { ...deps, spawnChild: async () => ({ code: 1, timedOut: false, lines: [] }) });
  assert.equal(bad.state, 'lost');
  assert.equal(stageSpend(readLedger(ctx2.ledgerFile)), FILL_BUDGET_USD);
});

test('final gate G1/G2: fill-check exits nonzero when lost or exhausted; the lost-cells pause sits inside the lock and counts prior losses', () => {
  const src = fs.readFileSync(path.join(REPO, 'scripts/agents-md-ablation.mjs'), 'utf8');
  assert.match(src, /return fillOk \? 0 : 1;/);
  assert.match(src, /\(r\.skipped && !r\.exhausted\)/);
  const runBlock = src.slice(src.indexOf("if (cmd === 'run')"));
  const lock = runBlock.indexOf('acquireCampaignLock');
  const tryAt = runBlock.indexOf('try {', lock);
  const pre = runBlock.indexOf("this stage already has two lost attempts");
  assert.ok(tryAt > 0 && pre > tryAt, 'pre-run pause must be inside the try/finally that releases the lock');
  assert.ok(pre > runBlock.indexOf('recoverLedger('), 'pre-run pause must follow recovery');
  assert.match(runBlock, /lostThisRun >= 2 \|\| \(!ack && lostAttempts\(readLedger\(lf2\)\) >= 2\)/);
});

test('committed contract record: manifest.sha256 and runs/frozen/campaign.json equal the regenerated digest', () => {
  const R = path.join(REPO, 'docs/research/agents-md-ablation-2026-12');
  const out = path.join(mk(), 'regen.sha256');
  execFileSync(process.execPath, [path.join(REPO, 'scripts/agents-md-ablation.mjs'), 'freeze', '--out', out], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const regen = fs.readFileSync(out, 'utf8').trim();
  assert.match(regen, /^[0-9a-f]{64}$/, 'vacuous-pass guard: freeze must emit a real digest');
  assert.equal(fs.readFileSync(path.join(R, 'tasks/manifest.sha256'), 'utf8').trim(), regen, 'tasks/manifest.sha256 is stale: a changed contract file is a new epoch');
  assert.equal(JSON.parse(fs.readFileSync(path.join(R, 'runs/frozen/campaign.json'), 'utf8')).contract_digest, regen, 'runs/frozen/campaign.json records a different digest than the contract');
});
