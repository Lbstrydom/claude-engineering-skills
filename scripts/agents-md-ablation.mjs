#!/usr/bin/env node
/**
 * @fileoverview CLI for the AGENTS.md instruction ablation (docs/plans/agents-md-instruction-ablation.md).
 *
 *   node scripts/agents-md-ablation.mjs variants --fixture <dir> [--write]   build V0/Vnull/Vb/Vc/Vbc, print sizes, check frozen units
 *   node scripts/agents-md-ablation.mjs freeze --out <file>                  hash the task manifest (end of Stage R)
 *   node scripts/agents-md-ablation.mjs negative-tests --fixture <dir> --config-dir <dir>
 *   node scripts/agents-md-ablation.mjs run --stage R|A --fixture <dir> --config-dir <dir> --claude-bin <exe> [--model claude-sonnet-5-5]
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
import { execFileSync } from 'node:child_process';
import { assertKnownFlags, emit, finishAndExit } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { buildManifest, buildVariant, assertFrozenUnitsIntact, loadGateFragments, variantFiles, VARIANT_IDS } from './lib/agents-md-ablation/variants.mjs';
import { planBlocks, runCell, makeCell, removeCell, cellNegativeTests, recoverLedger, ledgerPath, readLedger, stageSpend, BudgetStop, ABLATION_CONTRACT_EPOCH, wipeProjects } from './lib/agents-md-ablation/runner.mjs';
import { validBlocks, instrumentSighted } from './lib/agents-md-ablation/rules.mjs';

const RESEARCH = 'docs/research/agents-md-ablation-2026-12';
const KNOWN = ['--fixture', '--config-dir', '--claude-bin', '--model', '--stage', '--write', '--out', '--selfcheck-relocation', '--help', '--seed', '--cap', '--only'];
const STAGES = { R: { variants: ['V0'], reps: 1, cap: 55 }, A: { variants: ['V0', 'Vnull'], reps: 5, cap: 55 } };
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const arg = (argv, f, d) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : d; };
const lf = (s) => s.replace(/\r\n/g, '\n');

export function loadFixture(fixture) {
  const sha = execFileSync('git', ['-C', fixture, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const agentsMd = lf(fs.readFileSync(path.join(fixture, 'AGENTS.md'), 'utf8'));
  const claudeMd = lf(fs.readFileSync(path.join(fixture, 'CLAUDE.md'), 'utf8'));
  return { sha, agentsMd, claudeMd, fragments: loadGateFragments(fixture) };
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
  if (argv.includes('--selfcheck-relocation')) { process.stdout.write('{"ok":true}\n'); return 0; }
  const repo = process.cwd();
  const manifestFile = path.join(repo, RESEARCH, 'variants/manifest.json');
  const tasksFile = path.join(repo, RESEARCH, 'tasks/manifest.json');
  if (cmd === 'freeze') {
    const h = sha256(lf(fs.readFileSync(tasksFile, 'utf8')));
    fs.writeFileSync(path.join(repo, RESEARCH, 'tasks/manifest.sha256'), `${h}\n`);
    emit({ ok: true, task_manifest_sha256: h });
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
  if (cmd === 'run') {
    const stage = arg(argv, '--stage');
    const def = STAGES[stage];
    if (!def) throw new Error(`--stage must be one of ${Object.keys(STAGES).join('|')} (B/C need a new approval)`);
    const claudeBin = arg(argv, '--claude-bin');
    if (!claudeBin || !fs.existsSync(claudeBin)) throw new Error('--claude-bin <absolute path to claude.exe> is required');
    const model = arg(argv, '--model', 'claude-sonnet-5-5');
    const capUsd = Number(arg(argv, '--cap', def.cap));
    const seed = arg(argv, '--seed', 'ablation-1');
    const runsDir = path.join(repo, RESEARCH, 'runs');
    const lf2 = ledgerPath(runsDir, stage);
    recoverLedger(lf2);
    const scored = taskManifest.tasks.filter((t) => t.scored).map((t) => t.id);
    const blocks = planBlocks({ stage, variants: def.variants, tasks: scored, reps: def.reps, seed });
    const taskById = Object.fromEntries(taskManifest.tasks.map((t) => [t.id, t]));
    const expected = { T2: Number(execFileSync('git', ['-C', fixture, 'ls-tree', '--name-only', fx.sha, 'tests/'], { encoding: 'utf8' }).split('\n').filter((l) => /^tests\/[^/]+\.test\.mjs$/.test(l)).length) };
    const base = { stage, seed, sha: fx.sha, model, claudeBin, ledgerFile: lf2, runsDir, caps: { stageCapUsd: capUsd }, cellOpts, taskManifest, taskManifestSha: sha256(lf(fs.readFileSync(tasksFile, 'utf8'))), expected, transcriptDir: path.join(repo, '.audit/agents-md-ablation', stage) };
    let done = 0;
    try {
      for (const block of blocks) for (const spec of block) {
        const row = await runCell({ ...base, spec, task: taskById[spec.task], variant: vs[spec.variant] });
        done++;
        process.stderr.write(`[${stage}] ${spec.run_id} ${row.skipped ? 'skipped' : row.state}${row.grader_pass === false ? ' FAIL' : ''} spend=$${stageSpend(readLedger(lf2)).toFixed(2)}\n`);
      }
    } catch (e) {
      if (e instanceof BudgetStop) { emit({ ok: false, stopped: 'budget', message: e.message, done }); return 3; }
      throw e;
    }
    wipeProjects(configDir);
    emit({ ok: true, stage, cells: done, spend_usd: stageSpend(readLedger(lf2)), epoch: ABLATION_CONTRACT_EPOCH });
    return 0;
  }
  if (cmd === 'report') {
    const stage = arg(argv, '--stage');
    const file = path.join(repo, RESEARCH, 'runs', stage, 'runs.jsonl');
    const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const vb = validBlocks(rows);
    emit({ ok: true, stage, rows: rows.length, validBlocks: vb.blocks, sufficient: vb.sufficient, sighted: stage === 'A' ? instrumentSighted(vb.rows) : undefined });
    return 0;
  }
  throw new Error(`unknown command "${cmd}" (variants | freeze | negative-tests | run | report)`);
}

if (isInvokedAsScript(import.meta.url)) {
  main().then((code) => finishAndExit(code), async (err) => { process.stderr.write(`${err.message}\n`); await finishAndExit(1); });
}
