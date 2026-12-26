#!/usr/bin/env node
/**
 * @fileoverview CES benchmark CLI (docs/plans/ces-benchmark.md).
 *
 * Usage:
 *   node scripts/ces-benchmark.mjs prepare                     build every image (needs the internet, uses no key)
 *   node scripts/ces-benchmark.mjs check [--only a,b]          Stage 0: the free checks, with stand-in providers and made-up keys
 *   node scripts/ces-benchmark.mjs freeze                      lock the rules; refuses unless every free check passed on this code
 *   node scripts/ces-benchmark.mjs run --stage 1 --cap 50      PAID: needs freeze.json and the key file
 *   node scripts/ces-benchmark.mjs report --stage 1            rows and figures, once the stage has ended
 *   node scripts/ces-benchmark.mjs bare-check check            free checks of the Bare-only check (plan, "Bare-only check")
 *   node scripts/ces-benchmark.mjs bare-check freeze           lock its problems, caps and rule
 *   node scripts/ces-benchmark.mjs bare-check run --cap 10     PAID: plain Claude Code on its five problems
 *   node scripts/ces-benchmark.mjs bare-check report           its rows, figure and verdict
 *
 * Output goes to the .ces-benchmark folder in your home folder. The key file there is keys.json, with the three names
 * anthropic, openai and google. Only `run` opens it, to give it to the gateway, and `report`, to search for the values.
 *
 * @module scripts/ces-benchmark
 */
import './lib/help-guard-run.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { assertKnownFlags, emit, finishAndExit } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { atomicWriteFileSync } from './lib/file-io.mjs';
import { acquireCampaignLock } from './lib/agents-md-ablation/runner.mjs';
import { SETTINGS, activeProfile } from './lib/ces-benchmark/settings.mjs';
import { CATALOGUE, buildContract, checkAccessLog, freezeContract, selectProblems, verifyContract } from './lib/ces-benchmark/freeze.mjs';
import { planStage, readLedger, runStage } from './lib/ces-benchmark/campaign.mjs';
import { verdict } from './lib/ces-benchmark/analysis.mjs';
import { commitGate, redactRow } from './lib/ces-benchmark/scan.mjs';
import { readCalls } from './lib/ces-benchmark/gateway.mjs';
import { rowsSetDefects, scoresOf } from './lib/ces-benchmark/rows.mjs';
import { executeRun } from './lib/ces-benchmark/execute.mjs';
import { BARE_CHECKS, REQUIRED_CHECKS, makeFolders, runStage0 } from './lib/ces-benchmark/stage0.mjs';
import { BARE_SETTINGS, STAGE as BARE_STAGE, bareOutcome, barePlan, bareProblems } from './lib/ces-benchmark/bare-check.mjs';
import * as rig from './lib/ces-benchmark/rig.mjs';

const HOME = path.join(os.homedir(), '.ces-benchmark');
const KEYS = path.join(HOME, 'keys.json');
const RESEARCH = path.join(rig.REPO_ROOT, 'docs', 'research', 'ces-benchmark');
const FREEZE = path.join(RESEARCH, 'freeze.json');
const ACCESS = path.join(RESEARCH, 'access.jsonl');
const ROWS = path.join(RESEARCH, 'rows.jsonl');
const LATEST = path.join(HOME, 'stage0', 'latest.json');
/** Where a stage reads and writes. The free checks run the same two functions on places of their own. */
const PLACES = Object.freeze({ home: HOME, keys: KEYS, freeze: FREEZE, access: ACCESS, rows: ROWS });
/** The Bare-only check keeps its own freeze, access record, rows and output folder; only the key file is shared. */
const BARE_HOME = path.join(HOME, BARE_STAGE);
const BARE_PLACES = Object.freeze({ home: BARE_HOME, keys: KEYS, freeze: path.join(RESEARCH, 'bare-check-freeze.json'),
  access: path.join(RESEARCH, 'bare-check-access.jsonl'), rows: path.join(RESEARCH, 'bare-check-rows.jsonl') });
const PROGRESS_MS = 30000;
const KNOWN = ['--only', '--stage', '--cap', '--selfcheck-relocation', '--help'];

const log = (text) => process.stderr.write(`${text}\n`);
const flag = (argv, name) => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1] ?? null; };
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const problems = () => selectProblems(CATALOGUE, SETTINGS.selection.salt, SETTINGS.selection.quotas);
const stageDir = (stage, places) => path.join(places.home, `stage-${stage}`);

/** `entry` and every file of this repo it imports, directly or not. */
export function importsOf(root, entry, seen = new Set()) {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  if (!fs.existsSync(path.join(root, entry))) return seen;   // an import inside a text or a comment: listed as absent
  const text = fs.readFileSync(path.join(root, entry), 'utf8');
  for (const [, , a, , b] of text.matchAll(/^\s*(?:import|export|\})\s*(?:[^'";]*?\sfrom\s*)?(['"])(\.[^'"]+)\1|import\(\s*(['"])(\.[^'"]+)\3\s*\)/gm)) {
    const file = path.posix.join(path.posix.dirname(entry), a ?? b);
    importsOf(root, file, seen);
  }
  return seen;
}

/** Hash of every file that can change a result, shared code included, with LF line endings whatever this checkout uses. */
export function fileHashes(root = rig.REPO_ROOT) {
  const dirs = ['docs/research/ces-benchmark/config', 'scripts/lib/ces-benchmark'];
  const files = [...new Set([...importsOf(root, 'scripts/ces-benchmark.mjs'), ...dirs.flatMap((d) => fs.readdirSync(path.join(root, d)).map((f) => `${d}/${f}`))])].sort();
  const hash = (f) => createHash('sha256').update(fs.readFileSync(path.join(root, f), 'utf8').replaceAll('\r\n', '\n')).digest('hex');
  return Object.fromEntries(files.map((f) => [f, fs.existsSync(path.join(root, f)) ? hash(f) : 'absent']));
}

/** Everything a freeze locks that can be read again now. Problem folders are hashed inside the rig, never opened here. */
async function contractOf(settings, names) {
  const problemHashes = {};
  const testsHashes = {};
  for (const name of [settings.rehearsal.name, ...names]) {
    problemHashes[name] = await rig.hashFolder(`/bench/problems/${name}`);
    testsHashes[name] = await rig.hashFolder(`/bench/problems/${name}/tests`);
  }
  return { settings, problemHashes, testsHashes, fileHashes: fileHashes() };
}
const currentContract = () => contractOf(SETTINGS, problems().map((p) => p.name));
const bareContract = () => contractOf(BARE_SETTINGS, bareProblems().map((p) => p.name));

/** What differs between a benchmark stage and the Bare-only check: plan, settings and what its freeze holds. */
const specOf = (stage) => (stage === BARE_STAGE
  ? { plan: barePlan(), settings: BARE_SETTINGS, current: bareContract, extra: bareOutcome }
  : { plan: planFor(stage), settings: SETTINGS, current: currentContract, extra: null });

/** The free checks as a page a person can read. */
export function rehearsalPage({ at, results, scoreChangingKinds, scorerVersions }) {
  const out = ['# CES benchmark: results of the free checks (Stage 0)', '',
    `Written by \`node scripts/ces-benchmark.mjs check\` on ${at}. Stand-in providers and made-up keys: no model was called and nothing was spent.`, '',
    `**${results.filter((r) => r.status === 'pass').length} of ${results.length} checks passed.**`, '',
    `File kinds that can change a score, so a row holding one is scored again without it: ${scoreChangingKinds.map((k) => `\`${k}\``).join(', ') || 'none'}.`, '',
    `Scorer versions on that day: ${scorerVersions ? Object.entries(scorerVersions).map(([k, v]) => `${k} ${v}`).join(', ') : 'not recorded'}.`, ''];
  for (const r of results) {
    out.push(`## ${r.id}: ${r.status.toUpperCase()} (${r.seconds} s)`, '');
    for (const e of r.evidence) out.push(`- ${e.ok ? 'ok' : '**NOT AS EXPECTED**'}: ${e.text}`);
    out.push('');
  }
  return `${out.join('\n').trimEnd()}\n`;
}

async function check(argv) {
  const only = flag(argv, '--only')?.split(',') ?? null;
  const odd = only?.filter((id) => !REQUIRED_CHECKS.includes(id));
  if (odd?.length) throw new Error(`unknown check: ${odd.join(', ')}. Known: ${REQUIRED_CHECKS.join(', ')}`);
  const at = new Date().toISOString();
  const dir = path.join(HOME, 'stage0', at.replaceAll(/[:.]/g, '-'));
  const before = fileHashes();
  const out = { at, ...(await runStage0({ dir, only, log, paid: { contract: currentContract, run: runPaid, report: reportStage } })) };
  fs.writeFileSync(path.join(dir, 'results.json'), `${JSON.stringify(out, null, 1)}\n`);
  const passed = out.results.every((r) => r.status === 'pass') && !out.drift.length;
  if (!only) {
    if (JSON.stringify(before) !== JSON.stringify(fileHashes())) throw new Error('the benchmark files changed while the checks ran: run them again');
    atomicWriteFileSync(LATEST, `${JSON.stringify({ ...out, fileHashes: before }, null, 1)}\n`);
    atomicWriteFileSync(path.join(RESEARCH, 'rehearsal.md'), rehearsalPage(out));
  }
  emit({ ok: passed, results: out.results.map((r) => `${r.id}: ${r.status}`), scoreChangingKinds: out.scoreChangingKinds, drift: out.drift, folder: dir });
}

async function freeze({ latest = LATEST, file = FREEZE, current = currentContract, required = REQUIRED_CHECKS } = {}) {
  if (!fs.existsSync(latest)) throw new Error('the free checks have not been run in full yet');
  const stage0 = readJson(latest);
  const now = await rigUp(current);
  if (JSON.stringify(stage0.fileHashes) !== JSON.stringify(now.fileHashes)) throw new Error('the free checks ran on other files than these: run them again');
  if (stage0.drift.length) throw new Error(`the free checks saw the scorer change: ${stage0.drift.join('; ')}`);
  const contract = buildContract({ ...now, stage0: stage0.results.map(({ id, status, evidence }) => ({ id, status, evidence })),
    scoreChangingKinds: stage0.scoreChangingKinds, requiredChecks: required, frozenOn: new Date().toISOString() });
  emit({ ok: true, ...freezeContract(file, contract), hash: contract.hash });
}

const BARE_LATEST = path.join(BARE_HOME, 'stage0-latest.json');

/** The Bare-only check's own free checks: every Stage 0 check but the Stage 1 command, then this command's own path. */
// @duplicate-justification: target=scripts/ces-benchmark.mjs:check reason=check writes the Stage 1 record (rehearsal.md, stage0/latest.json) that this check must leave untouched
async function bareChecks() {
  const at = new Date().toISOString();
  const dir = path.join(BARE_HOME, 'stage0', at.replaceAll(/[:.]/g, '-'));
  const before = fileHashes();
  const paid = { contract: bareContract, run: runPaid, report: reportStage, plan: barePlan() };
  const out = { at, ...(await runStage0({ dir, only: BARE_CHECKS, log, paid })) };
  const passed = out.results.length === BARE_CHECKS.length && out.results.every((r) => r.status === 'pass') && !out.drift.length;
  if (JSON.stringify(before) !== JSON.stringify(fileHashes())) throw new Error('the benchmark files changed while the checks ran: run them again');
  atomicWriteFileSync(BARE_LATEST, `${JSON.stringify({ ...out, fileHashes: before }, null, 1)}\n`);
  emit({ ok: passed, results: out.results.map((r) => `${r.id}: ${r.status}`), drift: out.drift, folder: dir });
}

async function bareCheck(argv) {
  const sub = argv[1];
  if (sub === 'check') { try { await bareChecks(); } finally { await rig.stopAll(); } }
  else if (sub === 'freeze') await freeze({ latest: BARE_LATEST, file: BARE_PLACES.freeze, current: bareContract, required: BARE_CHECKS });
  else if (sub === 'run') {
    const capUsd = Number(flag(argv, '--cap'));
    if (!(capUsd > 0)) throw new Error('--cap is needed: the dollars approved for this check (at most 10)');
    emit(await runPaid({ stage: BARE_STAGE, capUsd, places: BARE_PLACES }));
  } else if (sub === 'report') emit(reportStage({ stage: BARE_STAGE, places: BARE_PLACES }));
  else throw new Error(`unknown bare-check command "${sub ?? ''}" (check | freeze | run | report)`);
}

/** Run something that needs only the sealed rig, then stop the rig again. */
async function rigUp(work) {
  await rig.startRig();
  try { return await work(); } finally { await rig.stopAll(); }
}

/** C4: a reference solution must pass and a broken copy must fail, before a stage and after every fourth problem. */
async function controls() {
  await makeFolders();
  const at = (dir) => rig.scoreFolder({ dir: `/bench/runs/s0/${dir}`, problem: SETTINGS.rehearsal.name, step: 1, out: `/bench/runs/s0/${dir}-score` });
  const [good, broken] = [scoresOf((await at('good')).evaluation), scoresOf((await at('broken')).evaluation)];
  return { ok: good?.strict === 1 && broken?.iso === 0, good, broken };
}

function stageOf(argv) {
  const stage = Number(flag(argv, '--stage'));
  if (stage !== 1 && stage !== 2) throw new Error('--stage must be 1 or 2');
  return stage;
}
const planFor = (stage) => planStage(stage, SETTINGS, stage === 2 ? problems() : []);

async function run(argv) {
  const stage = stageOf(argv);
  const capUsd = Number(flag(argv, '--cap'));
  if (!(capUsd > 0)) throw new Error(`--cap is needed: the dollars approved for this stage (at most ${SETTINGS.stages[stage].capUsd})`);
  emit(await runPaid({ stage, capUsd }));
}

/** Ask each provider, for free, whether it takes its key. A key that is not accepted ends the stage before it starts. */
async function requireKeys() {
  const said = await rig.control('POST', '/keys/check', { models: { anthropic: activeProfile(SETTINGS).model, ...SETTINGS.reviewers } });
  const lines = Object.entries(said).map(([p, k]) => `${p}: ${k.verdict} (${k.status ?? 'no answer'})`);
  log(`keys: ${lines.join(', ')}`);
  if (!Object.values(said).every((k) => k.accepted)) throw new Error(`a key was not accepted, so nothing was started: ${lines.join(', ')}`);
}

/**
 * Say where the run stands, twice a minute. It also keeps the machine lease alive: the work happens inside containers,
 * where the lease cannot see it, and a job that looks idle for half an hour loses its lease.
 */
function reportProgress() {
  let last = '';
  return setInterval(async () => {
    try {
      const { run: r } = await rig.control('GET', '/status');
      const line = r ? `${r.runId}#${r.attempt}: step ${r.step}, $${r.chargedUsd.toFixed(2)} so far` : last;
      if (line !== last) log(line);
      last = line;
    } catch { /* the run itself reports a gateway that is gone */ }
  }, PROGRESS_MS);
}

/** The paid command, start to end. `providerUrls` (stand-ins) and other `places` are for the free checks only. */
async function runPaid({ stage, capUsd, places = PLACES, providerUrls = null }) {
  if (!fs.existsSync(places.freeze)) throw new Error('freeze.json is missing: nothing paid runs before the freeze');
  if (!fs.existsSync(places.keys)) throw new Error(`the key file is missing: ${places.keys}`);
  const spec = specOf(stage);
  const dir = stageDir(stage, places);
  const dataDir = path.join(dir, 'gateway');
  const logFile = path.join(dataDir, 'calls.jsonl');
  fs.mkdirSync(dataDir, { recursive: true });
  const frozen = readJson(places.freeze);
  const controlsFile = path.join(dir, 'controls.jsonl');
  const checkControls = async (when) => {
    const c = await controls();
    fs.appendFileSync(controlsFile, `${JSON.stringify({ at: new Date().toISOString(), when, ...c })}\n`);
    log(`controls (${when}): ${c.ok ? 'as expected' : 'FAILED'}`);
    return c.ok;
  };
  await rig.startRig();
  let progress = null;
  try {
    const moved = verifyContract(places.freeze, await spec.current());
    if (moved.length) throw new Error(`these differ from freeze.json: ${moved.join(', ')}`);
    // the gateway comes first: the scorer fetches its test tools through it
    await rig.startGateway({ keysFile: places.keys, dataDir, providerUrls });
    await requireKeys();
    if (!await checkControls('before')) throw new Error('the controls failed: the scorer cannot tell good from bad');
    progress = reportProgress();
    let units = 0;
    let lastUnit = null;
    const out = await runStage({
      plan: spec.plan, settings: spec.settings, capUsd, ledgerFile: path.join(dir, 'ledger.jsonl'), readSpend: () => readCalls(logFile),
      execute: async (r) => {
        if (stage !== 1 && lastUnit !== null && r.unit !== lastUnit && ++units % 4 === 0 && !await checkControls(`after ${units} problems`)) {
          return { state: 'lost', reason: 'control-failed', chargedUsd: 0, stopStage: 'control-failed' };
        }
        lastUnit = r.unit;
        const done = await executeRun({ run: r, outDir: path.join(dir, 'runs'), logFile, scoreChangingKinds: frozen.scoreChangingKinds,
          access: { file: places.access, freezeHash: frozen.hash }, testDependencies: await rig.testDependencies(r.problem), log });
        log(`${r.attemptId}: ${done.state} (${done.reason}), $${done.chargedUsd.toFixed(2)} charged`);
        return done;
      },
    });
    // a stage can end just after a fourth problem, with no next one to trigger the check
    const controlled = stage === 1 || lastUnit === null || await checkControls('at the end');
    return { ok: !out.stopped && controlled, ...out };
  } finally { clearInterval(progress); await rig.stopAll(); }
}

/** The rows of a stage: the usable attempt of every planned run. Scores are read only after the stage has ended. */
function collect(stage, places) {
  const dir = stageDir(stage, places);
  const ledger = readLedger(path.join(dir, 'ledger.jsonl'));
  const { plan } = specOf(stage);
  const attempts = [...ledger.attempts.values()];
  const usable = plan.map((r) => attempts.filter((a) => a.runId === r.runId && a.state === 'complete').at(-1) ?? null);
  const ended = Boolean(ledger.stop) || plan.every((r, i) => usable[i] || ledger.dropped.has(r.unit));
  if (!ended) throw new Error('the stage has not ended: nothing is computed or shown before that');
  const finished = attempts.filter((a) => a.state === 'complete' || a.state === 'lost');
  const results = new Map(finished.flatMap((a) => {
    const file = path.join(dir, 'runs', a.attemptId.replace('#', '-'), 'result.json');
    return fs.existsSync(file) ? [[a.attemptId, readJson(file)]] : [];
  }));
  const pairOk = (r, a) => plan.filter((o) => o.unit === r.unit).every((o) => attempts.some((x) => x.runId === o.runId && x.attempt === a.attempt && x.state === 'complete'));
  const rows = plan.flatMap((r, i) => (usable[i] && !ledger.dropped.has(r.unit) && pairOk(r, usable[i]) ? results.get(usable[i].attemptId)?.rows ?? [] : []));
  const scored = [...results].flatMap(([id, r]) => { const [runId, attempt] = id.split('#'); return Array.from({ length: r.scorings }, () => ({ runId, attempt: Number(attempt) })); });
  return { ledger, plan, rows, scored, dir };
}

const sum = (list) => list.reduce((a, b) => a + b, 0);
/** Costs, times, scores and audit coverage of one group of rows. */
export function figures(rows) {
  const cost = (r) => (r.claudeCostUsd ?? 0) + (r.gptCostUsd ?? 0) + (r.geminiCostUsd ?? 0);
  const solved = sum(rows.map((r) => r.iso));
  const total = sum(rows.map(cost));
  const share = (k) => (rows.length ? sum(rows.map((r) => r[k])) / rows.length : null);
  const mean = (k) => { const v = rows.map((r) => r[k]).filter((x) => x != null); return v.length ? sum(v) / v.length : null; };
  return {
    steps: rows.length, solvedIso: solved, isoShare: share('iso'), strictShare: share('strict'), coreShare: share('core'),
    erosion: mean('erosion'), verbosity: mean('verbosity'), minutesPerStep: mean('minutes'),
    measuredUsd: total, unreadableUsd: sum(rows.map((r) => (r.claudeUnreadableUsd ?? 0) + (r.gptUnreadableUsd ?? 0) + (r.geminiUnreadableUsd ?? 0))),
    usdPerStep: rows.length ? total / rows.length : null, usdPerSolvedStep: solved ? total / solved : null,
    auditsRan: rows.filter((r) => r.auditEvidence === 'ran').length, blockedHosts: sum(rows.map((r) => r.refusedHosts?.length ?? 0)),
  };
}

/** Rows and figures of an ended stage, written only after the key search found nothing in them. */
function reportStage({ stage, places = PLACES }) {
  const spec = specOf(stage);
  const { ledger, plan, rows, scored, dir } = collect(stage, places);
  const frozen = readJson(places.freeze);
  const lines = fs.existsSync(places.access) ? fs.readFileSync(places.access, 'utf8').split('\n') : [];
  const mine = lines.filter((l) => { try { return plan.some((r) => r.runId === JSON.parse(l).runId); } catch { return l.trim(); } });
  const controlLines = fs.readFileSync(path.join(dir, 'controls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const failures = [
    ...checkAccessLog(mine, { freezeHash: frozen.hash, expectedRuns: scored, epoch: SETTINGS.contractEpoch }).map((p) => `access record: ${p}`),
    ...verifyContract(places.freeze, { settings: spec.settings, fileHashes: fileHashes() }).map((p) => `differs from freeze.json: ${p}`),
    ...controlLines.filter((c) => !c.ok).map((c) => `controls failed ${c.when}`),
    ...rowsSetDefects(rows), ...rows.flatMap((r) => r.defects.map((d) => `${r.runId} step ${r.step}: ${d}`)),
  ];
  const cesStarted = rows.filter((r) => r.side === 'ces' && r.started);
  const out = {
    ok: true, stage, model: activeProfile(SETTINGS).model, stopped: ledger.stop?.reason ?? null, controlFailures: failures,
    runs: Object.fromEntries(plan.map((r) => [r.runId, figures(rows.filter((x) => x.runId === r.runId))])),
    sides: Object.fromEntries(['bare', 'ces'].map((s) => [s, figures(rows.filter((r) => r.side === s))])),
    mismatches: rows.flatMap((r) => r.crossChecks.filter((c) => c.mismatch).map((c) => ({ runId: r.runId, step: r.step, ...c }))),
    stoppedForAPerson: { steps: cesStarted.filter((r) => r.stoppedForPerson).length, of: cesStarted.length },
  };
  if (stage === 2) {
    out.verdict = verdict({ rows, stageEnded: true, moneyOut: ledger.stop?.reason === 'money', controlFailures: failures,
      stoppedForPersonShare: cesStarted.length ? out.stoppedForAPerson.steps / cesStarted.length : 0 });
  }
  if (spec.extra) out.check = spec.extra({ plan, rows, controlFailures: failures });
  const others = fs.existsSync(places.rows) ? fs.readFileSync(places.rows, 'utf8').split('\n').filter((l) => l && JSON.parse(l).stage !== stage) : [];
  const text = [...others, ...rows.map((r) => JSON.stringify(redactRow(r)))].map((l) => `${l}\n`).join('');
  const gate = commitGate({ files: [{ name: 'rows.jsonl', bytes: Buffer.from(text) }, { name: 'report.json', bytes: Buffer.from(JSON.stringify(out)) }], keys: Object.values(readJson(places.keys)) });
  if (!gate.ok) throw new Error(`nothing was written: the key search said "${gate.reason}" (${gate.hits} hits)`);
  atomicWriteFileSync(places.rows, text);
  atomicWriteFileSync(path.join(dir, 'report.json'), `${JSON.stringify(out, null, 1)}\n`);
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selfcheck-relocation')) { process.stdout.write('ok\n'); return 0; }
  const command = argv[0];
  assertKnownFlags(argv, KNOWN, { cli: 'ces-benchmark', from: 0 });
  // the containers and volumes have fixed names, so only one command may use them at a time
  const release = ['prepare', 'check', 'freeze', 'run', 'bare-check'].includes(command) ? acquireCampaignLock(HOME) : () => {};
  try { await dispatch(command, argv); } finally { release(); }
  return process.exitCode ?? 0;
}

async function dispatch(command, argv) {
  if (command === 'prepare') { await rig.prepare({ log }); emit({ ok: true, prepared: true }); }
  else if (command === 'check') { try { await check(argv); } finally { await rig.stopAll(); } }
  else if (command === 'freeze') await freeze();
  else if (command === 'run') await run(argv);
  else if (command === 'report') emit(reportStage({ stage: stageOf(argv) }));
  else if (command === 'bare-check') await bareCheck(argv);
  else throw new Error(`unknown command "${command ?? ''}" (prepare | check | freeze | run | report | bare-check)`);
}

if (isInvokedAsScript(import.meta.url)) {
  main().then((code) => finishAndExit(code), async (err) => { process.stderr.write(`${err.message}\n`); await finishAndExit(1); });
}
