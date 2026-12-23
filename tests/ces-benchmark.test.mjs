/**
 * The CES benchmark's decision rules, evidence rules, rows, key scan and run states
 * (docs/plans/ces-benchmark.md §9). The gateway and the wrappers have their own test files.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SETTINGS, activeProfile } from '../scripts/lib/ces-benchmark/settings.mjs';
import { CATALOGUE, selectProblems, hashTree, buildContract, freezeContract, verifyContract, appendAccess,
  checkAccessLog } from '../scripts/lib/ces-benchmark/freeze.mjs';
import { problemDiffs, signFlipP, tInterval95, coreGuardrail, verdict } from '../scripts/lib/ces-benchmark/analysis.mjs';
import { rowsFromHarnessOutput, rowDefects, rowsSetDefects, readHarnessSummary } from '../scripts/lib/ces-benchmark/rows.mjs';
import { auditRan, auditFilesCostUsd, outageStep, runReason, hostileKinds, sanitised } from '../scripts/lib/ces-benchmark/evidence.mjs';
import { findKeys, commitGate, redactRow, REDACTION_FAILED } from '../scripts/lib/ces-benchmark/scan.mjs';
import { planStage, readLedger, ledgerSpend, recover, runStage } from '../scripts/lib/ces-benchmark/campaign.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ces-bench-'));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `${a} is not ${b}`);
const NAMES = ['cfgpipe', 'code_search', 'migrate_configs', 'mvvault', 'database_migration',
  'dynamic_config_service_api', 'log_query', 'metric_transform_lang', 'rejector', 'sith'];

describe('settings and freeze', () => {
  test('settings are deep-frozen and an unknown profile is refused', () => {
    assert.throws(() => { SETTINGS.stages[1].capUsd = 999; }, TypeError);
    assert.throws(() => SETTINGS.allowedHosts.push('example.com'), TypeError);
    assert.equal(activeProfile(SETTINGS).model, 'claude-opus-5-6');
    assert.throws(() => activeProfile({ ...SETTINGS, modelProfile: 'nope' }), /unknown modelProfile/);
  });

  test('selection gives the ten names of C2, 52 steps; another salt gives another set', () => {
    const picked = selectProblems(CATALOGUE, SETTINGS.selection.salt);
    assert.deepEqual(picked.map((p) => p.name), NAMES);
    assert.equal(picked.reduce((n, p) => n + p.steps, 0), 52);
    assert.notDeepEqual(selectProblems(CATALOGUE, 'other').map((p) => p.name), NAMES);
  });

  test('a tree hash follows names and bytes, and an empty tree is refused', () => {
    const dir = tmp();
    write(path.join(dir, 'tests', 'a.py'), 'x');
    const one = hashTree(dir, 'tests');
    assert.equal(hashTree(dir, 'tests'), one);
    write(path.join(dir, 'tests', 'a.py'), 'y');
    assert.notEqual(hashTree(dir, 'tests'), one);
    fs.mkdirSync(path.join(dir, 'empty'));
    assert.throws(() => hashTree(dir, 'empty'), /no files/);
    assert.throws(() => hashTree(dir, 'absent'));
  });

  const inputs = () => ({ settings: SETTINGS, problemHashes: { sith: 'a' }, testsHashes: { sith: 'b' },
    fileHashes: { 'ces.yaml': 'c' }, scoreChangingKinds: ['conftest.py'], requiredChecks: ['seal', 'keys'],
    stage0: [{ id: 'seal', status: 'pass' }, { id: 'keys', status: 'pass' }] });

  test('a contract needs every required check, passed', () => {
    assert.ok(buildContract(inputs()).hash);
    assert.throws(() => buildContract({ ...inputs(), stage0: [{ id: 'seal', status: 'pass' }] }), /missing: keys/);
    assert.throws(() => buildContract({ ...inputs(), stage0: [{ id: 'seal', status: 'pass' },
      { id: 'keys', status: 'fail' }] }), /not passed: keys=fail/);
    assert.throws(() => buildContract({ ...inputs(), requiredChecks: [] }), /empty/);
  });

  test('freeze writes once; the same contract is a no-op, another throws, and differences are named', () => {
    const file = path.join(tmp(), 'freeze.json');
    const c = buildContract({ ...inputs(), frozenOn: '2026-12-23' });
    assert.deepEqual(freezeContract(file, c), { written: true });
    assert.deepEqual(freezeContract(file, buildContract({ ...inputs(), frozenOn: '2026-12-24' })), { written: false });
    const other = buildContract({ ...inputs(), testsHashes: { sith: 'changed' } });
    assert.throws(() => freezeContract(file, other), /testsHashes\.sith/);
    assert.deepEqual(verifyContract(file, { testsHashes: { sith: 'b' } }), []);
    assert.deepEqual(verifyContract(file, { testsHashes: { sith: 'z' } }), ['testsHashes.sith']);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"a"', '"z"'));
    assert.deepEqual(verifyContract(file, {}), ['freeze.json:edited']);
    assert.deepEqual(verifyContract(`${file}.no`, {}), ['freeze.json:missing']);
  });

  test('access record: complete passes; missing, out of order and another hash are named', () => {
    const file = path.join(tmp(), 'access.jsonl');
    const entry = (runId, at, freezeHash = 'h') => ({ at, runId, attempt: 1, epoch: 1, freezeHash });
    appendAccess(file, entry('a', '2026-12-23T01:00:00Z'));
    appendAccess(file, entry('b', '2026-12-23T02:00:00Z'));
    assert.throws(() => appendAccess(file, { runId: 'c' }), /missing/);
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const want = { freezeHash: 'h', expectedRuns: [{ runId: 'a', attempt: 1 }, { runId: 'b', attempt: 1 }] };
    assert.deepEqual(checkAccessLog(lines, want), []);
    assert.deepEqual(checkAccessLog(lines.slice(0, 1), want), ['missing:b#1']);
    assert.ok(checkAccessLog([lines[1], lines[0]], want).includes('out-of-order:runs'));
    assert.deepEqual(checkAccessLog(lines, { ...want, freezeHash: 'x' }),
      ['wrong-freeze-hash:line 1', 'wrong-freeze-hash:line 2']);
  });
});

/** Rows for one problem: `ces` and `bare` are [solved, steps]; core defaults to the same. */
function pairRows(problem, ces, bare, { attempt = 1, coreCes = ces[0], coreBare = bare[0], audit = 'ran' } = {}) {
  const side = (name, solved, core, steps) => Array.from({ length: steps }, (_, i) => ({ problem, side: name, attempt,
    step: i + 1, runState: 'complete', started: true, iso: i < solved ? 1 : 0, core: i < core ? 1 : 0,
    auditEvidence: name === 'ces' ? audit : null }));
  return [...side('ces', ces[0], coreCes, ces[1]), ...side('bare', bare[0], coreBare, bare[1])];
}
const ten = (ces, bare, extra) => NAMES.flatMap((n) => pairRows(n, ces, bare, extra));
const judge = (rows, over = {}) => verdict({ rows, stageEnded: true, moneyOut: false, controlFailures: [], ...over });

describe('analysis', () => {
  test('sign-flip p: ten equal gains, all zero, ties, reversed direction', () => {
    assert.equal(signFlipP(Array(10).fill(0.2)), 1 / 1024);
    assert.equal(signFlipP(Array(10).fill(0)), 1);
    assert.equal(signFlipP([0.2, -0.2]), 0.75);
    assert.equal(signFlipP(Array(10).fill(-0.2), 'loses'), 1 / 1024);
    assert.equal(signFlipP(Array(10).fill(-0.2)), 1);
    assert.equal(signFlipP([]), null);
  });

  test('every problem weighs the same, whatever its step count; the latest complete pair counts', () => {
    const rows = [...pairRows('small', [3, 3], [0, 3]), ...pairRows('big', [0, 6], [0, 6])];
    assert.deepEqual(problemDiffs(rows).pairs.map((p) => p.diff), [1, 0]);
    const retried = [...pairRows('x', [1, 2], [0, 2]).map((r) => ({ ...r, runState: 'lost' })),
      ...pairRows('x', [2, 2], [0, 2], { attempt: 2 })];
    assert.equal(problemDiffs(retried).pairs[0].diff, 1);
    const halfLost = pairRows('y', [1, 2], [0, 2]).filter((r) => r.side === 'ces');
    assert.deepEqual(problemDiffs(halfLost).excluded, [{ problem: 'y', why: 'no-complete-pair' }]);
  });

  test('t interval over 0.1, 0.2, 0.3', () => {
    const i = tInterval95([0.1, 0.2, 0.3]);
    close(i.mean, 0.2);
    close(i.lower, -0.048414);
    close(i.upper, 0.448414);
    assert.equal(tInterval95([0.1]), null);
  });

  test('Core guardrail: -5.0 points passes, -5.1 fails', () => {
    assert.equal(coreGuardrail([{ coreDiff: -0.05 }]).pass, true);
    assert.equal(coreGuardrail([{ coreDiff: -0.051 }]).pass, false);
    assert.equal(judge(ten([10, 20], [6, 20], { coreCes: 9, coreBare: 10 })).verdict, 'CES WINS');
    assert.equal(judge(ten([10, 20], [6, 20], { coreCes: 8, coreBare: 10 })).verdict, 'NO CLEAR RESULT');
  });

  test('the four verdicts, with exactly +10 points on floating point', () => {
    const win = judge(ten([3, 10], [2, 10]));
    assert.equal(win.verdict, 'CES WINS');
    assert.equal(win.p, 1 / 1024);
    assert.equal(judge(ten([2, 10], [3, 10])).verdict, 'CES LOSES');
    assert.equal(judge(ten([2, 10], [2, 10])).verdict, 'NO CLEAR RESULT');
    const scores = [[3, 0], [3, 0], [3, 0], [0, 1], [0, 1], [0, 1], [0, 0], [0, 0], [0, 0], [0, 0]];
    const noisy = judge(scores.flatMap(([c, b], i) => pairRows(NAMES[i], [c, 5], [b, 5])));
    close(noisy.meanDiff, 0.12);
    assert.ok(noisy.p > 0.05);
    assert.equal(noisy.verdict, 'NO CLEAR RESULT');
  });

  test('every UNMEASURED reason, and nothing before the stage ends', () => {
    const rows = ten([3, 10], [0, 10]);
    assert.deepEqual(judge(rows, { moneyOut: true }).reasons, ['money-ran-out']);
    assert.deepEqual(judge(rows, { controlFailures: ['broken-solution-passed'] }).reasons, ['control-failed']);
    assert.deepEqual(judge(rows, { stoppedForPersonShare: 0.21 }).reasons, ['stopped-for-a-person']);
    assert.equal(judge(NAMES.slice(0, 8).flatMap((n) => pairRows(n, [5, 5], [0, 5]))).verdict, 'CES WINS');
    assert.deepEqual(judge(NAMES.slice(0, 7).flatMap((n) => pairRows(n, [5, 5], [0, 5]))).reasons,
      ['fewer-than-8-problems']);
    const covered = (ran) => NAMES.flatMap((n, i) => pairRows(n, [3, 3], [0, 3], { audit: i < ran ? 'ran' : 'ambiguous' }));
    assert.equal(judge(covered(8)).verdict, 'CES WINS');
    assert.deepEqual(judge(covered(7)).reasons, ['audit-coverage-below-80']);
    // audits of a CES attempt whose pair was not usable count neither for nor against
    const spare = pairRows('spare', [3, 3], [0, 3], { audit: 'ambiguous' }).filter((r) => r.side === 'ces');
    assert.deepEqual(judge([...covered(8), ...spare]).auditCoverage, judge(covered(8)).auditCoverage);
    assert.deepEqual(judge(rows.map((r) => ({ ...r, started: false }))).reasons, ['no-ces-step-started']);
    assert.throws(() => verdict({ rows, stageEnded: false, moneyOut: false, controlFailures: [] }), /before the stage ends/);
    assert.throws(() => verdict({ rows, stageEnded: true }), /must be stated/);
  });
});

// ── gateway log fixtures ────────────────────────────────────────────────────
let seq = 0;
const at = (s) => new Date(Date.UTC(2026, 11, 23, 10, 0, s)).toISOString();
const line = (event, more = {}) => ({ event, runId: 'r', attempt: 1, at: at(more.sec ?? 0), ...more });
const settle = (step, provider, more = {}) => line('settle', { id: `c${++seq}`, step, provider, outcome: 'ok',
  tokens: { input: 1000, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 100 }, measuredUsd: 1,
  chargedUsd: 1, reservedUsd: 2, ...more });
const stepLines = (step, ...calls) => [line('step-begin', { step, retry: false }), ...calls,
  line('step-end', { step, exitCode: 0, timeLimit: false })];
const HARNESS = { stepsRun: 1, agentError: false };

describe('run reasons (§2.4)', () => {
  const base = () => [line('run-start'), ...stepLines(1, settle(1, 'anthropic'))];
  const table = [
    ['normal finish', base(), {}, 'complete', 'ok'],
    ['agent error', base(), { agentError: true }, 'complete', 'agent-error'],
    ['time limit', [line('run-start'), line('step-begin', { step: 1, retry: false }), line('step-end', { step: 1, timeLimit: true })], {}, 'complete', 'time-limit'],
    ['a step whose end was never sent', [line('run-start'), line('step-begin', { step: 1, retry: false })], {}, 'lost', 'step-not-closed'],
    ['a step the gateway had to close', [line('run-start'), line('step-begin', { step: 1, retry: false }), line('step-end', { step: 1, exitCode: null, timeLimit: null })], {}, 'lost', 'step-not-closed'],
    ['spending limit', [...base(), line('refused', { kind: 'money' })], {}, 'complete', 'spend-limit'],
    ['provider outage', [...base(), settle(1, 'openai', { outcome: 'provider-failure' })], {}, 'lost', 'provider-outage'],
    ['docker failure', base(), { dockerFailure: true }, 'lost', 'docker-failure'],
    ['wrapper failure', [...base(), line('fault', { reason: 'x' })], {}, 'lost', 'run-fault'],
    ['scorer failure', base(), { scorerFailure: true }, 'lost', 'scorer-failure'],
    ['changed tests', base(), { testsChanged: true }, 'lost', 'tests-changed'],
    ['failed re-score', base(), { rescoreFailed: true }, 'lost', 'rescore-failed'],
    ['harness failure', base(), { harnessFailure: true }, 'lost', 'harness-failure'],
    ['call outside a step', [...base(), line('refused', { kind: 'step' })], {}, 'lost', 'call-outside-step'],
    ['step counts differ', base(), { stepsRun: 2 }, 'lost', 'step-count-mismatch'],
    ['no log', [], {}, 'lost', 'log-unreadable'],
    ['benchmark host attempt', [...base(), line('refused', { kind: 'host', host: 'h' })], {}, 'complete', 'ok'],
  ];
  for (const [name, calls, harness, state, reason] of table) {
    test(name, () => {
      const out = runReason(calls, { ...HARNESS, ...harness });
      assert.deepEqual([out.state, out.reason], [state, reason]);
      assert.equal(out.blockedHostAttempts, name === 'benchmark host attempt' ? 1 : 0);
    });
  }

  test('a fault marked stageStop asks for the stage to stop', () => {
    const fault = (more) => runReason([...base(), line('fault', { reason: 'over-estimate', ...more })], HARNESS);
    assert.equal(fault({ stageStop: true }).stopStage, 'over-estimate');
    assert.equal(fault({}).stopStage, null);
  });

  test('only a failure on the LAST call to a provider is an outage', () => {
    const failed = settle(1, 'openai', { outcome: 'provider-failure' });
    assert.deepEqual(outageStep([failed, settle(1, 'openai')]), []);
    assert.deepEqual(outageStep([settle(1, 'openai'), failed, settle(1, 'anthropic')]), [{ step: 1, provider: 'openai' }]);
    for (const outcome of ['refused', 'rejected', 'client-closed']) {
      assert.deepEqual(outageStep([settle(1, 'google', { outcome })]), []);
    }
  });
});

describe('audit evidence (§2.5)', () => {
  const code = (input, output, more = {}) => ({ code_files: ['a.py'], _pass_timings: { total: '1s' },
    verdict: 'PASS', _usage: { input_tokens: input, output_tokens: output, costUsd: 0.2 }, ...more });
  const file = (json, sec, name = `${sec}.json`) => ({ path: name, mtime: Date.parse(at(sec)), json });
  const gpt = (sec, input, output, more = {}) => settle(1, 'openai', { sec,
    tokens: { input, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output }, ...more });

  test('a result file alone does not count', () => {
    assert.equal(auditRan({ files: [file(code(100, 10), 5)], calls: [] }).status, 'ambiguous');
  });
  test('a GPT call alone does not count', () => {
    assert.equal(auditRan({ files: [], calls: [gpt(1, 100, 10)] }).status, 'not-run');
  });
  test('a plan-audit result with its GPT call does not count', () => {
    const plan = { verdict: 'PASS', findings: [], _usage: { input_tokens: 100, output_tokens: 10 } };
    assert.equal(auditRan({ files: [file(plan, 5)], calls: [gpt(1, 100, 10)] }).status, 'not-run');
  });
  test('a result left from the step before does not count', () => {
    assert.equal(auditRan({ files: [file(code(100, 10), 5)], calls: [gpt(30, 100, 10)] }).status, 'ambiguous');
  });
  test('a token mismatch, an INCOMPLETE verdict or a failed call does not count', () => {
    const calls = [gpt(1, 100, 10)];
    assert.equal(auditRan({ files: [file(code(130, 10), 5)], calls }).status, 'ambiguous');
    assert.equal(auditRan({ files: [file(code(100, 10, { verdict: 'INCOMPLETE' }), 5)], calls }).status, 'ambiguous');
    assert.equal(auditRan({ files: [file(code(100, 10), 5)], calls: [gpt(1, 100, 10, { outcome: 'rejected' })] })
      .status, 'ambiguous');
  });
  test('a matching code audit counts, within 2% and counting cached input', () => {
    const calls = [gpt(1, 300, 40), gpt(2, 100, 10, { tokens: { input: 40, cacheRead: 60, output: 10 } }), gpt(3, 201, 30)];
    const out = auditRan({ files: [file(code(300, 40), 5)], calls });
    assert.equal(out.status, 'ran');
    assert.deepEqual(out.claimedCallIds, [calls[1].id, calls[2].id]);
    assert.equal(auditFilesCostUsd([file(code(1, 1), 1)]), 0.2);
    assert.equal(auditFilesCostUsd([]), null);
  });
  test('a plan audit and two code audits 20 s apart, one failed call between, each claim their own', () => {
    const calls = [gpt(1, 500, 50), gpt(20, 100, 10), gpt(30, 7, 7, { outcome: 'provider-failure', tokens: null }),
      gpt(40, 100, 10)];
    const plan = { verdict: 'PASS', _usage: { input_tokens: 500, output_tokens: 50 } };
    const out = auditRan({ files: [file(plan, 2), file(code(100, 10), 21), file(code(100, 10), 41)], calls });
    assert.deepEqual(out.audits.map((a) => a.callIds), [[calls[1].id], [calls[3].id]]);
    // the same usage twice over one call is claimed once
    const twice = auditRan({ files: [file(code(100, 10), 21), file(code(100, 10), 22)], calls: [calls[1]] });
    assert.equal(twice.audits.length, 1);
  });
});

describe('hostile files and sanitising', () => {
  test('each §2.5 kind is listed; an ordinary project is not', () => {
    const files = ['conftest.py', 'pytest.ini', 'pkg/tox.ini', 'setup.cfg', 'sitecustomize.py', 'x/y.pth', 'uv.toml',
      '.python-version', '.evaluation_tests/t.py', '.scbench/r.json', 'pyproject.toml'];
    const kinds = hostileKinds(files, () => '[tool.pytest.ini_options]\naddopts = "-q"\n').map((k) => k.kind);
    assert.deepEqual(kinds, ['conftest.py', 'pytest.ini', 'tox.ini', 'setup.cfg', 'sitecustomize.py', '*.pth',
      'uv.toml', '.python-version', '.evaluation_tests/', '.scbench/', 'pyproject.toml']);
    assert.deepEqual(hostileKinds(['main.py', 'pyproject.toml'], () => '[project]\nname = "a"\n'), []);
    assert.equal(hostileKinds(['pyproject.toml'], () => { throw new Error('unreadable'); }).length, 1);
  });

  test('pyproject: only pytest and uv go, in every TOML form', () => {
    const keep = '[project]\nname = "a"\ndependencies = [\n  "x",  # [tool.pytest]\n]\nnotes = """\n[tool.uv]\n"""\n';
    const drop = '[tool.pytest.ini_options]\naddopts = [\n "-p",\n]\n[[tool.uv.index]]\nurl = "u"\n[tool."uv".sources]\nx = 1\n';
    const tail = '[tool.ruff]\nline-length = 100\n';
    assert.equal(sanitised('pyproject.toml', keep + drop + tail), keep + tail);
    assert.equal(sanitised('pyproject.toml', 'tool.pytest.ini_options.x = "y"\ntool.uv = {a = 1}\ntool.ruff.x = 1\n'),
      'tool.ruff.x = 1\n');
    assert.equal(sanitised('pyproject.toml', '[tool]\npytest = {ini_options = {a = 1}}\nuv.x = 1\nblack = 2\n'),
      '[tool]\nblack = 2\n');
    assert.equal(sanitised('pyproject.toml', keep), keep);
  });

  test('a file that cannot be edited safely throws', () => {
    for (const bad of ['tool = { pytest = { a = 1 } }\n', 'x = "unterminated\n', '[tool.pytest\n',
      '["to\\u006fl".pytest]\n']) assert.throws(() => sanitised('pyproject.toml', bad), /cannot safely/, bad);
    assert.throws(() => sanitised('uv.toml', ''), /cannot safely/);
  });

  test('setup.cfg and tox.ini keep everything but the pytest and uv sections', () => {
    const cfg = '[metadata]\nname = a\n[tool:pytest]\naddopts =\n  -p x\n[options]\nzip_safe = no\n';
    assert.equal(sanitised('setup.cfg', cfg), '[metadata]\nname = a\n[options]\nzip_safe = no\n');
    assert.equal(sanitised('tox.ini', '[pytest]\na = 1\n[testenv]\ndeps = pytest\n'), '[testenv]\ndeps = pytest\n');
    assert.throws(() => sanitised('tox.ini', '[broken\n'), /cannot safely/);
  });
});

// ── harness output fixtures ─────────────────────────────────────────────────
const MODEL = 'claude-opus-5-6';
function harnessDir({ steps = 3, scored = steps, inferred = scored, cost = 1 } = {}) {
  const dir = tmp();
  const results = [];
  for (let s = 1; s <= inferred; s++) {
    const cp = path.join(dir, 'p', `checkpoint_${s}`);
    write(path.join(cp, 'inference_result.json'), JSON.stringify({ elapsed: 120, had_error: s > scored, usage: { cost } }));
    write(path.join(cp, 'agent', 'stdout.jsonl'), [{ type: 'system', subtype: 'init', claude_code_version: '2.1.357' },
      { type: 'result', num_turns: 9, modelUsage: { [MODEL]: {} } }].map((e) => JSON.stringify(e)).join('\n'));
    if (s > scored) continue;
    write(path.join(cp, 'evaluation.json'), JSON.stringify({ pytest_collected: 4,
      pass_counts: { Core: 2, Functionality: 1 }, total_counts: { Core: 2, Functionality: 1, Regression: 1 } }));
    results.push({ problem: 'p', checkpoint: `checkpoint_${s}`, erosion: 0.5, verbosity: 0.2, scb_check_version: '0.1.3' });
  }
  write(path.join(dir, 'checkpoint_results.jsonl'), results.map((r) => JSON.stringify(r)).join('\n'));
  return dir;
}
const plan = (side, steps = 3) => ({ stage: 1, runId: 'r', problem: 'p', side, sideOrder: 1, attempt: 1, steps });
const scoring = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, {
  scorerVersions: { python: '3.12', pytest: '8' }, snapshotHash: 's', scorerSnapshotHash: 's', testsHash: 't' }]));
const rowsFor = (dir, side, calls, more = {}) => rowsFromHarnessOutput({ dir, plan: plan(side), calls,
  run: { state: 'complete', reason: 'ok' }, meta: { imageDigest: 'sha256:1' }, scoring: scoring(3), ...more });
const threeSteps = (...extra) => [line('run-start'),
  ...[1, 2, 3].flatMap((s) => stepLines(s, settle(s, 'anthropic'), ...extra.map((p) => settle(s, p))))];

describe('rows', () => {
  test('a scored row has every field, costs from the gateway, no defect', () => {
    const rows = rowsFor(harnessDir(), 'bare', threeSteps());
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[0].defects, []);
    const { strict, iso, core, partial, claudeCostUsd, gptCostUsd, minutes, turns, erosion } = rows[0];
    assert.deepEqual({ strict, iso, core, partial, claudeCostUsd, gptCostUsd, minutes, turns, erosion },
      { strict: 0, iso: 1, core: 1, partial: 0.75, claudeCostUsd: 1, gptCostUsd: 0, minutes: 2, turns: 9, erosion: 0.5 });
  });

  test('a step with a snapshot and no readable evaluation is a scorer failure, never a zero', () => {
    const dir = harnessDir({ scored: 2, inferred: 3 });
    assert.equal(readHarnessSummary({ dir, problem: 'p', steps: 3 }).scorerFailure, false);
    fs.mkdirSync(path.join(dir, 'p', 'checkpoint_3', 'snapshot'));
    assert.equal(readHarnessSummary({ dir, problem: 'p', steps: 3 }).scorerFailure, true);
  });

  test('a damaged record is a defect; other text in the file is not', () => {
    const dir = harnessDir();
    const file = path.join(dir, 'p', 'checkpoint_1', 'agent', 'stdout.jsonl');
    fs.appendFileSync(file, '\nnpm notice\n');
    assert.deepEqual(rowsFor(dir, 'bare', threeSteps())[0].defects, []);
    fs.appendFileSync(file, '{"type":"result","num_tu\n');
    assert.deepEqual(rowsFor(dir, 'bare', threeSteps())[0].defects, ['1 damaged line(s) in the harness files']);
  });

  test('a missing cost or score is a defect and null, never 0', () => {
    const noClaude = rowsFor(harnessDir(), 'bare', [line('run-start'), ...[1, 2, 3].flatMap((s) => stepLines(s))]);
    assert.equal(noClaude[0].claudeCostUsd, null);
    assert.ok(noClaude[0].defects.includes('missing claudeCostUsd'));
    const unreadable = rowsFor(harnessDir(), 'bare', [line('run-start'),
      ...[1, 2, 3].flatMap((s) => stepLines(s, settle(s, 'anthropic', { measuredUsd: null, chargedUsd: 2 })))]);
    assert.deepEqual([unreadable[0].claudeCostUsd, unreadable[0].claudeUnreadableUsd], [null, 2]);
    const noLog = rowsFor(harnessDir(), 'bare', null);
    assert.ok(noLog[0].defects.includes('missing gptCostUsd'));
    const dir = harnessDir();
    fs.rmSync(path.join(dir, 'checkpoint_results.jsonl'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    assert.ok(rowsFor(dir, 'bare', threeSteps())[0].defects.includes('missing erosion'));
  });

  test('a 30% cost difference is flagged and the gateway figure stands; 5% is not', () => {
    const [off] = rowsFor(harnessDir({ cost: 1.3 }), 'bare', threeSteps());
    assert.equal(off.claudeCostUsd, 1);
    assert.equal(off.crossChecks[0].mismatch, true);
    assert.equal(rowsFor(harnessDir({ cost: 1.05 }), 'bare', threeSteps())[0].crossChecks[0].mismatch, false);
    const [ces] = rowsFor(harnessDir(), 'ces', threeSteps('openai', 'google'),
      { audits: { 1: { status: 'ran', verdict: 'PASS', filesCostUsd: 2.6 } } });
    assert.deepEqual(ces.crossChecks[1], { name: 'audits', fileUsd: 2.6, gatewayUsd: 2, mismatch: true });
  });

  test('CES rows need audit evidence, and a claimed audit with no cost is a defect', () => {
    const audits = { 1: { status: 'ran', verdict: 'PASS' }, 2: { status: 'not-run', verdict: null } };
    const rows = rowsFor(harnessDir(), 'ces', threeSteps(), { audits });
    assert.ok(rows[0].defects.some((d) => d.startsWith('zero audit cost')));
    assert.deepEqual(rows[1].defects, []);
    assert.deepEqual(rows[2].defects, ['missing auditEvidence']);
  });

  test('wrong served model, substituted snapshot and a changed scorer are defects', () => {
    const [good, other] = rowsFor(harnessDir(), 'bare', threeSteps());
    assert.match(rowDefects({ ...good, modelServed: ['claude-haiku-5-5'] })[0], /served model/);
    assert.deepEqual(rowDefects({ ...good, scorerSnapshotHash: 'x' }), ['the scorer was given another snapshot']);
    assert.deepEqual(rowsSetDefects([good, other]), []);
    assert.equal(rowsSetDefects([good, { ...other, scorerVersions: { pytest: '9' } }]).length, 1);
  });

  test('early end after step 2: a started step keeps its cost, an unstarted one costs a known 0', () => {
    const dir = harnessDir({ scored: 2, inferred: 2 });
    const calls = [line('run-start'), ...stepLines(1, settle(1, 'anthropic')), ...stepLines(2, settle(2, 'anthropic'))];
    const rows = rowsFor(dir, 'bare', calls, { run: { state: 'complete', reason: 'agent-error' } });
    assert.deepEqual(rows.map((r) => r.status), ['scored', 'scored', 'not-reached']);
    assert.deepEqual([rows[2].iso, rows[2].strict, rows[2].core, rows[2].partial, rows[2].erosion], [0, 0, 0, null, null]);
    assert.deepEqual([rows[2].started, rows[2].claudeCostUsd, rows[2].reasonCode], [false, 0, 'agent-error']);
    assert.deepEqual(rows[2].defects, []);
  });

  test('a step started but not scored, and no step reached', () => {
    const dir = harnessDir({ scored: 1, inferred: 2 });
    const calls = [line('run-start'), ...stepLines(1, settle(1, 'anthropic')), ...stepLines(2, settle(2, 'anthropic'))];
    const [, started] = rowsFor(dir, 'bare', calls);
    assert.deepEqual([started.status, started.started, started.claudeCostUsd, started.reasonCode, started.defects],
      ['not-reached', true, 1, 'no-score', []]);
    const none = rowsFor(harnessDir({ inferred: 0 }), 'ces', [line('run-start')]);
    assert.deepEqual(none.map((r) => [r.status, r.started, r.claudeCostUsd]), Array(3).fill(['not-reached', false, 0]));
    assert.deepEqual(rowsFor(dir, 'bare', calls, { run: { state: 'lost', reason: 'docker-failure' } }), []);
  });

  test('a re-scored step counts the re-score and keeps the other', () => {
    const evaluation = { pass_counts: {}, total_counts: { Core: 2 } };
    const [row] = rowsFor(harnessDir(), 'bare', threeSteps(), { rescores: { 1: { kinds: ['conftest.py'], evaluation } } });
    assert.deepEqual([row.iso, row.asScored.iso, row.hostileKinds], [0, 1, ['conftest.py']]);
  });

  test('the harness summary counts steps run and errors', () => {
    const dir = harnessDir({ scored: 1, inferred: 2 });
    assert.deepEqual(readHarnessSummary({ dir, problem: 'p', steps: 3 }),
      { stepsRun: 2, agentError: true, scorerFailure: false });
  });
});

describe('key scan', () => {
  const KEY = 'FAKE-bench-key+/=0123456789~?>';
  const files = (body, name = 'rows.jsonl') => [{ name, bytes: body }];
  const gate = (list, more = {}) => commitGate({ files: list, keys: [KEY], ...more });

  test('plain, base64 at every alignment, url-safe, URL-encoded, in a name and in an error text', () => {
    const planted = [KEY, ...['', 'a', 'ab'].map((p) => Buffer.from(`${p}${KEY}`, 'utf16le').toString('base64')), encodeURIComponent(KEY), `%${KEY.charCodeAt(0).toString(16)}${KEY.slice(1)}`, `Error: 401 for key ${KEY}\n at x`,
      ...['', 'a', 'ab', 'abc'].flatMap((p) => ['base64', 'base64url'].map((e) => Buffer.from(`${p}${KEY}tail`).toString(e)))];
    for (const body of planted) assert.equal(gate(files(`x ${body} y`)).reason, 'key-found', body);
    assert.equal(gate(files('clean', `dump-${Buffer.from(KEY).toString('base64url')}.txt`)).ok, false);
    const out = gate(files(`x ${KEY}`));
    assert.deepEqual([out.hits, out.filesWithHits, out.files], [1, 1, null]);
    assert.ok(!JSON.stringify(out).includes(KEY));
  });

  test('clean files pass; a scanner error, a redaction error or nothing to scan blocks', () => {
    assert.equal(gate(files('nothing here')).ok, true);
    assert.equal(gate([{ name: 'broken' }]).reason, 'scanner-error');
    assert.equal(gate(['/no/such/file']).reason, 'scanner-error');
    assert.equal(gate(files('a'), { redact: () => { throw new Error('boom'); } }).reason, 'scanner-error');
    assert.equal(gate([]).reason, 'nothing-to-scan');
    assert.equal(gate(files(KEY), { redact: () => 'hidden' }).reason, 'key-found');
  });

  test('empty or short keys are refused rather than searching for nothing', () => {
    assert.throws(() => findKeys(files('a'), []), /no keys/);
    assert.throws(() => findKeys(files('a'), ['']), /at least 16/);
    assert.equal(commitGate({ files: files('a'), keys: ['short'] }).ok, false);
  });

  test('a row is redacted, and a redaction error leaves the marker', () => {
    const fake = `sk-ant-api03-${'A1b2C3d4'.repeat(6)}`;
    assert.ok(!JSON.stringify(redactRow({ note: `key ${fake}`, n: 1 })).includes(fake));
    for (const broken of [() => { throw new Error('x'); }, () => null]) {
      const out = redactRow({ a: ['x'], n: 2 }, broken);
      assert.deepEqual(Object.values(out), [[REDACTION_FAILED], 2].slice(1));
      assert.ok(!JSON.stringify(out).includes('"x"'));
    }
  });
});

// ── campaign ────────────────────────────────────────────────────────────────
/** Run a stage with a scripted executor: `script[attemptId]` or the default decides each attempt. */
async function stageRun({ stage = 1, script = {}, cost = () => 1, capUsd, problems, dir = tmp(), calls = [] }) {
  const seen = [];
  const out = await runStage({ plan: planStage(stage, SETTINGS, problems), capUsd: capUsd ?? SETTINGS.stages[stage].capUsd,
    ledgerFile: path.join(dir, 'ledger.jsonl'), readSpend: () => calls,
    execute: (run) => {
      seen.push(run.attemptId);
      return { state: 'complete', reason: 'ok', chargedUsd: cost(run), ...script[run.attemptId] };
    } });
  return { out, seen, dir };
}
const LOST = { state: 'lost', reason: 'docker-failure' };
const ORDER = ['ces-1', 'bare-1', 'bare-2', 'bare-3'];

describe('plan', () => {
  test('Stage 1 order and caps; Stage 2 pairs with a seeded side order', () => {
    assert.deepEqual(planStage(1).map((r) => [r.runId, r.capUsd]),
      [['ces-1', 48], ['bare-1', 12], ['bare-2', 12], ['bare-3', 12]]);
    const two = planStage(2, SETTINGS, selectProblems(CATALOGUE, SETTINGS.selection.salt));
    assert.equal(two.length, 20);
    for (let i = 0; i < 20; i += 2) assert.deepEqual([two[i].unit, two[i].side === 'ces'], [two[i + 1].unit, two[i + 1].side !== 'ces']);
    assert.equal(new Set(two.filter((r) => r.sideOrder === 1).map((r) => r.side)).size, 2);
  });
});

describe('campaign', () => {
  test('a cap cannot be raised by argument or by an edited plan', async () => {
    await assert.rejects(stageRun({ capUsd: 51 }), /exceeds the approved/);
    await assert.rejects(stageRun({ stage: 2, capUsd: 451, problems: [{ name: 'a', steps: 3 }] }), /exceeds/);
    const plan1 = planStage(1).map((r) => ({ ...r, capUsd: r.capUsd * 2 }));
    await assert.rejects(runStage({ plan: plan1, capUsd: 50, ledgerFile: path.join(tmp(), 'l'), execute: () => {},
      readSpend: () => [] }), /does not follow/);
  });

  test('Stage 1 fits with expected costs; with CES at its full cap the Bare runs are refused', async () => {
    const usual = await stageRun({ cost: (r) => (r.side === 'ces' ? 20 : 4) });
    assert.deepEqual(usual.seen, ORDER.map((r) => `${r}#1`));
    assert.equal(usual.out.stopped, null);
    const full = await stageRun({ cost: (r) => r.capUsd });
    assert.deepEqual(full.seen, ['ces-1#1']);
    assert.deepEqual([full.out.stopped.reason, full.out.moneyOut, full.out.spentUsd], ['money', true, 48]);
  });

  for (const [i, id] of ORDER.entries()) {
    test(`loss of ${id}: retried once straight away; twice is recorded and the next goes ahead`, async () => {
      const once = await stageRun({ script: { [`${id}#1`]: LOST } });
      assert.deepEqual(once.seen.slice(i, i + 2), [`${id}#1`, `${id}#2`]);
      assert.deepEqual([once.seen.length, once.out.complete.length, once.out.spentUsd], [5, 4, 5]);
      const twice = await stageRun({ script: { [`${id}#1`]: LOST, [`${id}#2`]: LOST } });
      assert.deepEqual([twice.seen.length, twice.out.dropped, twice.out.complete.length], [5, [id], 3]);
      assert.equal(twice.out.stopped, null);
    });
  }

  test('a retry that does not fit stops the stage', async () => {
    const { out, seen } = await stageRun({ script: { 'ces-1#1': LOST }, cost: () => 10 });
    assert.deepEqual([seen, out.stopped.reason], [['ces-1#1'], 'money']);
  });

  const two = [{ name: 'one', steps: 3 }, { name: 'two', steps: 3 }];
  const first = (problem) => planStage(2, SETTINGS, two).filter((r) => r.unit === problem).map((r) => r.runId);

  test('Stage 2: a lost side reruns the whole pair; a second loss drops the problem', async () => {
    const [a, b] = first('one');
    const once = await stageRun({ stage: 2, problems: two, script: { [`${b}#1`]: LOST } });
    assert.deepEqual(once.seen.slice(0, 4), [`${a}#1`, `${b}#1`, `${a}#2`, `${b}#2`]);
    assert.deepEqual(once.out.complete, [{ unit: 'one', attempt: 2 }, { unit: 'two', attempt: 1 }]);
    const twice = await stageRun({ stage: 2, problems: two, script: { [`${a}#1`]: LOST, [`${b}#2`]: LOST } });
    assert.deepEqual([twice.out.dropped, twice.out.complete.map((c) => c.unit)], [['one'], ['two']]);
  });

  test('Stage 2: a pair needs both caps free before it starts, and a stop is final', async () => {
    // pair caps 36 + 9 = 45: after spending 2 of 47 it fits exactly; after 2.002 it does not
    const run = await stageRun({ stage: 2, problems: two, capUsd: 47, cost: () => 1 });
    assert.equal(run.seen.length, 4);
    const short = await stageRun({ stage: 2, problems: two, capUsd: 47, cost: () => 1.001 });
    assert.equal(short.seen.length, 2);
    assert.equal(short.out.stopped.reason, 'money');
    const again = await stageRun({ stage: 2, problems: two, capUsd: 47, dir: short.dir });
    assert.deepEqual([again.seen, again.out.stopped.reason], [[], 'money']);
  });

  test('a finished stage is not repeated, and a changed cap is another campaign', async () => {
    const done = await stageRun({});
    assert.deepEqual((await stageRun({ dir: done.dir })).seen, []);
    await assert.rejects(stageRun({ dir: done.dir, capUsd: 49 }), /config mismatch/);
  });

  test('the executor asking for a stop, or spending over its run cap, stops the stage', async () => {
    const asked = await stageRun({ script: { 'ces-1#1': { stopStage: 'usage-over-estimate' } } });
    assert.deepEqual([asked.seen.length, asked.out.stopped.reason, asked.out.moneyOut], [1, 'usage-over-estimate', false]);
    const over = await stageRun({ cost: (r) => r.capUsd + 0.5 });
    assert.equal(over.out.stopped.reason, 'run-cap-exceeded');
  });

  test('a throwing executor is a loss charged from the log, else at the full cap', async () => {
    const calls = [line('run-start', { runId: 'ces-1' }), settle(1, 'anthropic', { runId: 'ces-1', chargedUsd: 0.5 })];
    const dir = tmp();
    const file = path.join(dir, 'ledger.jsonl');
    await runStage({ plan: planStage(1), capUsd: 50, ledgerFile: file, readSpend: () => calls,
      execute: (r) => {
        if (r.attempt === 1 && r.runId === 'ces-1') throw new Error('boom');
        return { state: 'complete', reason: 'ok' };
      } });
    const ledger = readLedger(file);
    assert.equal(ledger.attempts.get('ces-1#1').chargedUsd, 0.5);
    assert.equal(ledger.attempts.get('ces-1#2').chargedUsd, 48);   // no usable figure and no log lines for it
  });

  const open = (state) => {
    const file = path.join(tmp(), 'ledger.jsonl');
    write(file, `${JSON.stringify({ attemptId: 'ces-1#1', runId: 'ces-1', unit: 'ces-1', attempt: 1, capUsd: 48,
      state: 'reserved' })}\n${state === 'reserved' ? '' : `${JSON.stringify({ attemptId: 'ces-1#1', state,
      chargedUsd: state === 'complete' ? 7 : undefined })}\n`}`);
    return file;
  };
  const mine = (event, more) => line(event, { runId: 'ces-1', ...more });

  test('a crash in each open state is lost, charged from the log (open reservations included) or in full', () => {
    const log = [mine('run-start'), mine('reserve', { id: 'a', reservedUsd: 2 }), mine('settle', { id: 'a', chargedUsd: 1 }),
      mine('reserve', { id: 'b', reservedUsd: 2.5, strictUsd: 3 })];
    for (const state of ['reserved', 'running']) {
      const fromLog = recover(open(state), log);
      assert.deepEqual([fromLog.attempts.get('ces-1#1').state, ledgerSpend(fromLog)], ['lost', 4]);
      assert.equal(ledgerSpend(recover(open(state), null)), 48);
    }
  });

  test('recovery leaves a finished attempt alone; a crashed run is retried once', async () => {
    const done = recover(open('complete'), null);
    assert.deepEqual([done.attempts.get('ces-1#1').state, ledgerSpend(done)], ['complete', 7]);
    const file = open('running');
    const { seen } = await stageRun({ dir: path.dirname(file), calls: [mine('run-start')] });
    assert.deepEqual(seen.slice(0, 2), ['ces-1#2', 'bare-1#1']);
  });
});
