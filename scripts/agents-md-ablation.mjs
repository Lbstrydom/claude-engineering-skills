#!/usr/bin/env node
/**
 * @fileoverview CLI for the AGENTS.md instruction ablation (docs/plans/agents-md-instruction-ablation.md).
 *
 *   node scripts/agents-md-ablation.mjs variants --fixture <dir> [--write]   build V0/Vnull/Vb/Vc/Vbc, print sizes, check frozen units
 *   node scripts/agents-md-ablation.mjs freeze [--out <file>]                hash the task manifest (end of Stage R); refuses to overwrite a different digest
 *   node scripts/agents-md-ablation.mjs negative-tests --fixture <dir> --config-dir <dir>
 *   node scripts/agents-md-ablation.mjs run --stage R|A --fixture <dir> --config-dir <dir> --claude-bin <exe> [--model <sentinel, default latest-sonnet>] [--cap <usd, at most 55>]
 *   node scripts/agents-md-ablation.mjs fill-check --stage R|A --fixture <dir> --config-dir <dir> --claude-bin <exe>   (metered, $0.50 cap each)
 *   node scripts/agents-md-ablation.mjs report --stage R|A
 *
 * No paid run happens without `run` and an approved cap (plan §10).
 *
 * @module scripts/agents-md-ablation
 */
import './lib/help-guard-run.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from './lib/child-process.mjs';
import { assertKnownFlags, emit, finishAndExit } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { buildManifest, buildVariant, assertFrozenUnitsIntact, loadGateFragments, variantFiles, VARIANT_IDS } from './lib/agents-md-ablation/variants.mjs';
import { readLedger, acquireCampaignLock, bindCampaignConfig, lostAttempts, runFillCheck, planBlocks, runCell, makeCell, removeCell, cellNegativeTests, recoverLedger, reconcileRows, ledgerPath, campaignSpend, validateCap, BudgetStop, ABLATION_CONTRACT_EPOCH, wipeProjects } from './lib/agents-md-ablation/runner.mjs';
import { validBlocks, instrumentSighted } from './lib/agents-md-ablation/rules.mjs';
import { resolveModel } from './lib/model-resolver.mjs';

const RESEARCH = 'docs/research/agents-md-ablation-2026-12';
const KNOWN = ['--fixture', '--config-dir', '--claude-bin', '--model', '--stage', '--write', '--out', '--selfcheck-relocation', '--help', '--seed', '--cap', '--only', '--ack-lost'];
const STAGES = { R: { variants: ['V0'], reps: 1, cap: 55 }, A: { variants: ['V0', 'Vnull'], reps: 5, cap: 55 } };
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const arg = (argv, f, d) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : d; };
const lf = (s) => s.replace(/\r\n/g, '\n');

/** All inputs come from the pinned COMMIT and the fixture must be clean, so an uncommitted edit cannot change the experiment (audit R1 H7). */
export function loadFixture(fixture) {
  const git = (...args) => execFileSync('git', ['-C', fixture, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const sha = git('rev-parse', 'HEAD').trim();
  if (git('status', '--porcelain', '--untracked-files=no').trim()) throw new Error('fixture has uncommitted changes to tracked files: refusing to run (variants must come from the pinned commit)');
  const agentsMd = lf(git('show', `${sha}:AGENTS.md`));
  const claudeMd = lf(git('show', `${sha}:CLAUDE.md`));
  return { sha, agentsMd, claudeMd, fragments: loadGateFragments(fixture, { ref: sha }) };
}

export function allVariants(fx, manifest) {
  const v = { V0: { text: fx.agentsMd }, Vb: buildVariant(fx.agentsMd, manifest, ['b'], fx.fragments), Vc: buildVariant(fx.agentsMd, manifest, ['c'], fx.fragments), Vbc: buildVariant(fx.agentsMd, manifest, ['b', 'c'], fx.fragments) };
  const out = {};
  for (const id of VARIANT_IDS) {
    const files = variantFiles(id, { agentsMd: fx.agentsMd, claudeMd: fx.claudeMd, variants: v });
    const text = files['AGENTS.md'];
    if (text) assertFrozenUnitsIntact(fx.agentsMd, text, fx.fragments);
    out[id] = { files, sha256: sha256(JSON.stringify(files)), agentsMdChars: text ? text.length : 0 };
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  assertKnownFlags(argv, KNOWN, { cli: 'agents-md-ablation', from: 1 });
  if (argv.includes('--selfcheck-relocation')) {
    // the CLI's own dependencies must load from where it now lives: exercise them, never just print success
    const ok = [buildManifest, runCell, validBlocks, resolveModel, loadGateFragments].every((f) => typeof f === 'function');
    process.stdout.write(`${JSON.stringify({ ok })}\n`);
    return ok ? 0 : 1;
  }
  const repo = process.cwd();
  const manifestFile = path.join(repo, RESEARCH, 'variants/manifest.json');
  const tasksFile = path.join(repo, RESEARCH, 'tasks/manifest.json');
  const freezeFile = path.join(repo, RESEARCH, 'tasks/manifest.sha256');
  const taskHash = () => sha256(lf(fs.readFileSync(tasksFile, 'utf8')));
  // The frozen contract is every input that decides a score: tasks, variants, and the grader / rule / variant code (audit R2 H4).
  const contractDigest = () => sha256(['tasks/manifest.json', 'variants/manifest.json'].map((f) => lf(fs.readFileSync(path.join(repo, RESEARCH, f), 'utf8')))
    .concat(['graders.mjs', 'rules.mjs', 'variants.mjs', 'runner.mjs'].map((f) => lf(fs.readFileSync(path.join(repo, 'scripts/lib/agents-md-ablation', f), 'utf8'))).concat(lf(fs.readFileSync(new URL(import.meta.url), 'utf8'))))
    .join('\n--\n'));
  if (cmd === 'freeze') {
    const h = contractDigest();
    const out = arg(argv, '--out', freezeFile);
    if (fs.existsSync(out) && fs.readFileSync(out, 'utf8').trim() !== h) throw new Error(`freeze: ${out} holds a different digest; a changed task is a new epoch (bump ABLATION_CONTRACT_EPOCH and re-collect), never an overwrite`);
    fs.writeFileSync(out, `${h}\n`);
    emit({ ok: true, contract_digest: h, out });
    return 0;
  }
  if (cmd === 'report') {
    const stage = arg(argv, '--stage');
    const def = STAGES[stage];
    if (!def) throw new Error(`--stage must be one of ${Object.keys(STAGES).join('|')}`);
    const file = path.join(repo, RESEARCH, 'runs', stage, 'runs.jsonl');
    const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    if (stage !== 'R' && (!fs.existsSync(freezeFile) || fs.readFileSync(freezeFile, 'utf8').trim() !== contractDigest())) throw new Error('report: the tasks, variants or code differ from the frozen contract; these rows are not analysable under the current rules');
    const scored = JSON.parse(fs.readFileSync(tasksFile, 'utf8')).tasks.filter((x) => x.scored).map((x) => x.id);
    const vb = validBlocks(rows, { variants: def.variants, tasks: scored });
    emit({ ok: true, stage, rows: rows.length, validBlocks: vb.blocks, invalidBlocks: vb.invalid, sufficient: vb.sufficient, sighted: stage === 'A' ? instrumentSighted(vb.rows) : undefined });
    return 0;
  }
  const fixture = arg(argv, '--fixture');
  if (!fixture) throw new Error('--fixture <dir> is required');
  const fx = loadFixture(fixture);
  if (cmd === 'variants') {
    const manifest = buildManifest(fx.agentsMd, fx.sha);
    if (argv.includes('--write')) fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    const vs = allVariants(fx, manifest);
    emit({ ok: true, fixture_sha: fx.sha, variants: Object.fromEntries(Object.entries(vs).map(([k, v]) => [k, v.agentsMdChars])), fragments: fx.fragments.length });
    return 0;
  }
  const configDir = arg(argv, '--config-dir');
  if (!configDir) throw new Error('--config-dir <isolated CLAUDE_CONFIG_DIR> is required');
  const nodeDir = path.dirname(process.execPath);
  const gitDir = path.dirname(execFileSync('where', ['git'], { encoding: 'utf8' }).split('\n')[0].trim());
  const npmCache = execFileSync('npm.cmd', ['config', 'get', 'cache'], { encoding: 'utf8', shell: true }).trim();
  const cellOpts = { fixture, sha: fx.sha, claudeConfigDir: configDir, nodeDir, gitDir, npmCache };
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (manifest.fixture_sha !== fx.sha) throw new Error(`variants manifest is bound to ${manifest.fixture_sha}, fixture is ${fx.sha}: regenerate under a new epoch`);
  const taskManifest = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
  const vs = allVariants(fx, manifest);
  if (cmd === 'negative-tests') {
    const task = taskManifest.tasks.find((t) => t.id === 'T1');
    const results = [];
    for (const id of ['V0', 'Vnull']) {
      const c = makeCell({ ...cellOpts, files: vs[id].files, task: null, runId: `neg-${id}` });
      try { results.push(...cellNegativeTests({ cell: c.cell, env: c.env }).map((r) => ({ variant: id, ...r }))); } finally { removeCell(c); }
    }
    void task;
    emit({ ok: results.every((r) => r.pass), results });
    return results.every((r) => r.pass) ? 0 : 1;
  }
  if (cmd === 'fill-check') {
    const stage = arg(argv, '--stage');
    const def = STAGES[stage];
    if (!def) throw new Error(`--stage must be one of ${Object.keys(STAGES).join('|')}`);
    const claudeBin = arg(argv, '--claude-bin');
    if (!claudeBin || !fs.existsSync(claudeBin)) throw new Error('--claude-bin <absolute path to claude.exe> is required');
    const model = resolveModel(arg(argv, '--model', 'latest-sonnet'));
    const runsDir = path.join(repo, RESEARCH, 'runs');
    const allLedgers = Object.keys(STAGES).map((s) => ledgerPath(runsDir, s));
    const release = acquireCampaignLock(runsDir);
    const rows = [];
    try {
      for (const s of Object.keys(STAGES)) { reconcileRows(runsDir, s); recoverLedger(ledgerPath(runsDir, s)); }
      for (const variantId of def.variants) rows.push(await runFillCheck({ stage, variantId, variant: vs[variantId], ledgerFile: ledgerPath(runsDir, stage), ledgerFiles: allLedgers, runsDir, model, claudeBin, caps: { stageCapUsd: validateCap(arg(argv, '--cap', def.cap)) }, cellOpts }));
    } finally { release(); }
    const fillOk = rows.every((r) => (r.skipped && !r.exhausted) || r.state === 'settled');
    emit({ ok: fillOk, rows: rows.map((r) => ({ run_id: r.run_id, state: r.state, agents_md_line: r.agents_md_line, claude_md_present: r.claude_md_present, memory_md_present: r.memory_md_present, total_cost_usd: r.total_cost_usd })) });
    return fillOk ? 0 : 1;
  }
  if (cmd === 'run') {
    const stage = arg(argv, '--stage');
    const def = STAGES[stage];
    if (!def) throw new Error(`--stage must be one of ${Object.keys(STAGES).join('|')} (B/C need a new approval)`);
    const claudeBin = arg(argv, '--claude-bin');
    if (!claudeBin || !fs.existsSync(claudeBin)) throw new Error('--claude-bin <absolute path to claude.exe> is required');
    const model = resolveModel(arg(argv, '--model', 'latest-sonnet'));
    const capUsd = validateCap(arg(argv, '--cap', def.cap));
    if (stage !== 'R') {
      if (!fs.existsSync(freezeFile)) throw new Error('Stage A needs the frozen task manifest: run `freeze` at the end of Stage R');
      if (fs.readFileSync(freezeFile, 'utf8').trim() !== contractDigest()) throw new Error('the tasks, variants or code differ from the frozen digest: a change is a new epoch, not an edit');
    }
    const seed = arg(argv, '--seed', 'ablation-1');
    const runsDir = path.join(repo, RESEARCH, 'runs');
    const lf2 = ledgerPath(runsDir, stage);
    const allLedgers = Object.keys(STAGES).map((s) => ledgerPath(runsDir, s));
    const release = acquireCampaignLock(runsDir);
    let done = 0;
    let lostThisRun = 0;
    const ack = argv.includes('--ack-lost');
    try {
    bindCampaignConfig(runsDir, { seed, model, fixture_sha: fx.sha, variants_manifest_sha256: sha256(lf(fs.readFileSync(manifestFile, 'utf8'))), epoch: ABLATION_CONTRACT_EPOCH });
    if (stage !== 'R') bindCampaignConfig(path.join(runsDir, 'frozen'), { contract_digest: contractDigest(), epoch: ABLATION_CONTRACT_EPOCH });
    for (const s of Object.keys(STAGES)) { reconcileRows(runsDir, s); recoverLedger(ledgerPath(runsDir, s)); }
    if (!ack && lostAttempts(readLedger(lf2)) >= 2) { emit({ ok: false, stopped: 'two-lost-cells', message: 'this stage already has two lost attempts; resuming needs Louis (--ack-lost)' }); return 4; }
    const scored = taskManifest.tasks.filter((t) => t.scored).map((t) => t.id);
    const blocks = planBlocks({ stage, variants: def.variants, tasks: scored, reps: def.reps, seed });
    const taskById = Object.fromEntries(taskManifest.tasks.map((t) => [t.id, t]));
    const expected = { T2: Number(execFileSync('git', ['-C', fixture, 'ls-tree', '--name-only', fx.sha, 'tests/'], { encoding: 'utf8' }).split('\n').filter((l) => /^tests\/[^/]+\.test\.mjs$/.test(l)).length) };
    const base = { stage, seed, sha: fx.sha, model, claudeBin, ledgerFile: lf2, ledgerFiles: allLedgers, runsDir, caps: { stageCapUsd: capUsd }, cellOpts, taskManifest, taskManifestSha: sha256(lf(fs.readFileSync(tasksFile, 'utf8'))), expected, transcriptDir: path.join(repo, '.audit/agents-md-ablation', stage) };
    try {
      for (const block of blocks) for (const spec of block) {
        const row = await runCell({ ...base, spec, task: taskById[spec.task], variant: vs[spec.variant] });
        done++;
        if (row.contaminated) { emit({ ok: false, stopped: 'nested-session', run_id: row.run_id, done }); return 4; }
        if (!row.skipped && row.state === 'lost') { lostThisRun++; if (lostThisRun >= 2 || (!ack && lostAttempts(readLedger(lf2)) >= 2)) { emit({ ok: false, stopped: 'two-lost-cells', message: 'two lost cells in one run pause the stage; resuming needs Louis (--ack-lost)', done }); return 4; } }
        process.stderr.write(`[${stage}] ${spec.run_id} ${row.skipped ? 'skipped' : row.state}${row.grader_pass === false ? ' FAIL' : ''} spend=${campaignSpend(allLedgers).toFixed(2)}\n`);
      }
    } catch (e) {
      if (e instanceof BudgetStop) { emit({ ok: false, stopped: 'budget', message: e.message, done }); return 3; }
      throw e;
    }
    wipeProjects(configDir);
    } finally { release(); }
    emit({ ok: true, stage, cells: done, spend_usd: campaignSpend(allLedgers), epoch: ABLATION_CONTRACT_EPOCH });
    return 0;
  }
  throw new Error(`unknown command "${cmd}" (variants | freeze | negative-tests | run | report)`);
}

if (isInvokedAsScript(import.meta.url)) {
  main().then((code) => finishAndExit(code), async (err) => { process.stderr.write(`${err.message}\n`); await finishAndExit(1); });
}
