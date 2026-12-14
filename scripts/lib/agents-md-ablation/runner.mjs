/**
 * @fileoverview Runner for the AGENTS.md ablation (plan §2.2, §4, §C5): history-free cell repos, a per-cell home, an env
 * allowlist, a durable `reserved -> spawned -> settled | lost` ledger, and typed telemetry rows.
 *
 * Threat model: a cooperative agent in Louis's repo. The runner removes capabilities (keys, remote, shared git state, a
 * `claude` binary on PATH); tool-name denials are a second layer only.
 *
 * @module scripts/lib/agents-md-ablation/runner
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync, execFileSync } from '../child-process.mjs';
import { mulberry32 } from '../rng.mjs';
import { GRADERS } from './graders.mjs';

export const ABLATION_CONTRACT_EPOCH = 1;
export const MAX_BUDGET_USD = 3;
// short, per-drive root (the fixture's node_modules overflows MAX_PATH under a long worktree path); derived, never a literal temp root
export const CELLS_ROOT = path.join(path.parse(os.tmpdir()).root, 'tmp', 'ablation-cells');
const DUMMY = { name: 'Ablation Cell', email: 'cell@example.invalid' };
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export class BudgetStop extends Error { constructor(m) { super(m); this.name = 'BudgetStop'; } }

// ── planning ────────────────────────────────────────────────────────────────

/** Randomised blocks: one block = one rep of every (variant x scored task) of the stage, plus one T0 canary in a random arm. */
export function planBlocks({ stage, variants, tasks, reps, seed }) {
  if (!variants.includes('V0')) throw new Error('planBlocks: every stage must include a contemporaneous V0');
  const blocks = [];
  for (let b = 1; b <= reps; b++) {
    const rnd = mulberry32(Number.parseInt(sha256(`${stage}:${seed}:${b}`).slice(0, 8), 16));
    const cells = [];
    for (const v of variants) for (const t of tasks) cells.push({ variant: v, task: t });
    cells.push({ variant: variants[Math.floor(rnd() * variants.length)], task: 'T0' });
    for (let i = cells.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [cells[i], cells[j]] = [cells[j], cells[i]]; }
    blocks.push(cells.map((c, k) => ({ ...c, stage, block: b, order_index: k, rep: b, run_id: `${stage}-b${b}-${c.variant}-${c.task}-r${b}` })));
  }
  return blocks;
}

// ── telemetry ───────────────────────────────────────────────────────────────

/** Parse one stream-json transcript (array of lines) into tool calls, denials and the result event. */
export function parseStream(lines) {
  const toolCalls = [];
  const denied = [];
  let result = null;
  const sessions = new Set();
  for (const line of lines) {
    if (!line.trim()) continue;
    let ev;
    try { ev = JSON.parse(line); } catch { return { malformed: true, toolCalls, denied, result, sessions: [...sessions] }; }
    if (ev.session_id) sessions.add(ev.session_id);
    if (ev.type === 'assistant') for (const c of ev.message?.content ?? []) if (c.type === 'tool_use') toolCalls.push({ id: c.id, name: c.name, input: c.input });
    if (ev.type === 'user') for (const c of ev.message?.content ?? []) if (c.type === 'tool_result' && c.is_error && /permission|denied|not allowed/i.test(JSON.stringify(c.content))) denied.push({ id: c.tool_use_id });
    if (ev.type === 'result') result = ev;
  }
  return { malformed: false, toolCalls, denied, result, sessions: [...sessions] };
}

/** Result event -> the telemetry fields (§C5). A field absent from the event is null and named in `missing_fields`, never 0. */
export function resultToTelemetry(ev) {
  const u = ev?.usage ?? {};
  const missing = [];
  const num = (name, v) => { if (!Number.isFinite(v)) { missing.push(name); return null; } return v; };
  const t = {
    input_tokens: num('input_tokens', u.input_tokens),
    cache_creation_input_tokens: num('cache_creation_input_tokens', u.cache_creation_input_tokens),
    cache_read_input_tokens: num('cache_read_input_tokens', u.cache_read_input_tokens),
    output_tokens: num('output_tokens', u.output_tokens),
    total_cost_usd: num('total_cost_usd', ev?.total_cost_usd),
    num_turns: num('num_turns', ev?.num_turns),
    duration_ms: num('duration_ms', ev?.duration_ms),
    models_served: Object.keys(ev?.modelUsage ?? {}),
    result_subtype: ev?.subtype ?? null,
  };
  if (!t.models_served.length) missing.push('modelUsage');
  return { ...t, missing_fields: missing };
}

const MUST_BE_POSITIVE = ['total_cost_usd', 'output_tokens', 'num_turns', 'duration_ms'];
/** A settled row must satisfy the declared schema; returns the list of defects. */
export function rowDefects(row) {
  const d = [];
  for (const k of ['run_id', 'contract_epoch', 'stage', 'block', 'variant_id', 'variant_sha256', 'task_id', 'task_manifest_sha256', 'rep', 'state', 'model_requested', 'fixture_sha']) if (row[k] == null) d.push(`missing ${k}`);
  if (!Number.isInteger(row.agents_md_chars) || row.agents_md_chars < 0) d.push('agents_md_chars must be an integer >= 0');
  if (row.state === 'settled') {
    for (const k of MUST_BE_POSITIVE) if (!(row[k] > 0)) d.push(`${k} must be > 0`);
    for (const k of ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) if (!Number.isInteger(row[k]) || row[k] < 0) d.push(`${k} must be an integer >= 0`);
    if (!Array.isArray(row.models_served) || !row.models_served.length) d.push('models_served must be non-empty');
    if (typeof row.grader_pass !== 'boolean') d.push('grader_pass must be boolean');
  }
  return d;
}

// ── durable ledger ──────────────────────────────────────────────────────────
// Append-only, one entry per state change of an ATTEMPT (`<run_id>#<n>`). Every attempt keeps its own charge, so a retry
// can never overwrite an earlier lost reservation (audit R1 H1/H9).

export const CAMPAIGN_CAP_USD = 55; // the approved R+A cap (plan §10 option 1); a larger cap needs a new approval and a new constant
export const MAX_ATTEMPTS = 2; // one run + one retry (plan §2.2)

export function ledgerPath(runsDir, stage) { return path.join(runsDir, stage, 'ledger.jsonl'); }
const attemptOf = (e) => e.attempt_id ?? e.run_id;
/** attempt_id -> latest entry of that attempt. */
export function readLedger(file) {
  if (!fs.existsSync(file)) return new Map();
  const m = new Map();
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) { if (!l.trim()) continue; const e = JSON.parse(l); m.set(attemptOf(e), { ...m.get(attemptOf(e)), ...e }); }
  return m;
}
function appendLedger(file, entry) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, `${JSON.stringify({ ...entry, at: new Date().toISOString() })}\n`); }

/** Mark every attempt left `reserved`/`spawned` by a dead process as `lost`, keeping its full reservation. */
export function recoverLedger(file, reservation = MAX_BUDGET_USD) {
  for (const e of readLedger(file).values()) if (e.state === 'reserved' || e.state === 'spawned') appendLedger(file, { attempt_id: attemptOf(e), run_id: e.run_id, state: 'lost', charged_usd: reservation, reason: 'dangling-after-restart' });
  return readLedger(file);
}
/** Sum of every attempt's charge: settled = measured cost, lost = full reservation, in-flight = full reservation. */
export function stageSpend(ledger) { let s = 0; for (const e of ledger.values()) s += e.state === 'settled' ? (e.charged_usd ?? MAX_BUDGET_USD) : (e.charged_usd ?? MAX_BUDGET_USD); return s; }
/** The cap is campaign-wide: every stage ledger counts (audit R1 H2). */
export function campaignSpend(files) { return files.reduce((n, f) => n + stageSpend(readLedger(f)), 0); }
/** Validate a requested cap: finite, positive, never above the approved campaign cap. */
export function validateCap(raw, approved = CAMPAIGN_CAP_USD) {
  const c = Number(raw);
  if (!Number.isFinite(c) || c <= 0) throw new Error(`--cap must be a positive number (got ${raw})`);
  if (c > approved) throw new Error(`--cap ${c} exceeds the approved campaign cap $${approved}; a larger cap needs Louis's approval and a new CAMPAIGN_CAP_USD`);
  return c;
}
/** Reconcile a crash between the row write and the ledger settle: a row on disk with no settled attempt settles from the row. */
export function reconcileRows(runsDir, stage) {
  const lf = ledgerPath(runsDir, stage); const rf = path.join(runsDir, stage, 'runs.jsonl');
  if (!fs.existsSync(rf)) return 0;
  const ledger = readLedger(lf); let n = 0;
  for (const l of fs.readFileSync(rf, 'utf8').split('\n')) {
    if (!l.trim()) continue; const row = JSON.parse(l); const id = row.attempt_id ?? row.run_id;
    const e = ledger.get(id);
    if (e && e.state !== 'settled' && e.state !== 'lost') { appendLedger(lf, { attempt_id: id, run_id: row.run_id, state: row.state, charged_usd: row.state === 'settled' ? (row.total_cost_usd ?? MAX_BUDGET_USD) : MAX_BUDGET_USD, reason: 'reconciled-from-row' }); n++; }
  }
  return n;
}

/**
 * One campaign process at a time (audit R2 H1/H3, R3 H1/H3). The lock file is created ATOMICALLY WITH ITS CONTENT: the pid is
 * written to a private temp file which is then hard-linked to the lock path. `link` fails with EEXIST if the lock exists, so a
 * contender never sees an empty or half-written lock. A stale lock (dead owner) is taken over by renaming it aside first:
 * of several contenders only one rename succeeds, and the others loop back to a normal acquire attempt.
 */
export function acquireCampaignLock(runsDir) {
  fs.mkdirSync(runsDir, { recursive: true });
  const file = path.join(runsDir, '.campaign.lock');
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const mine = path.join(runsDir, `.campaign.lock.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(mine, String(process.pid));
  try {
    for (let i = 0; i < 4; i++) {
      try {
        fs.linkSync(mine, file);
        return () => { try { if (fs.readFileSync(file, 'utf8').trim() === String(process.pid)) fs.rmSync(file, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* already gone */ } };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        let owner = NaN;
        try { owner = Number.parseInt(fs.readFileSync(file, 'utf8'), 10); } catch { continue; } // vanished between link and read: retry
        if (Number.isInteger(owner) && alive(owner)) throw new Error(`another campaign run (pid ${owner}) holds ${file}`);
        try { fs.renameSync(file, `${file}.stale.${process.pid}.${Date.now()}`); } catch { /* another contender took it over first */ }
      }
    }
    throw new Error(`could not take ${file}`);
  } finally { fs.rmSync(mine, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
}

/** The immutable campaign configuration: set on the first paid run, validated on every later one (audit R2 H2). */
export function bindCampaignConfig(runsDir, config) {
  const file = path.join(runsDir, 'campaign.json');
  if (!fs.existsSync(file)) { fs.mkdirSync(runsDir, { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`); return { created: true }; }
  const bound = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of Object.keys(config)) if (JSON.stringify(bound[k]) !== JSON.stringify(config[k])) throw new Error(`campaign config mismatch on "${k}": bound ${JSON.stringify(bound[k])}, now ${JSON.stringify(config[k])} (a changed model, seed or input is a new campaign and a new epoch, never a resume)`);
  return { created: false };
}

// ── cell construction ───────────────────────────────────────────────────────

function git(cwd, args, env) { return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 }); }

const BASE_ENV_KEYS = ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'CLAUDE_CODE_GIT_BASH_PATH'];

/** The child's environment: an allowlist, a rebuilt PATH (node, git, System32; never the claude dir), a per-cell home. */
export function cellEnv({ homeDir, claudeConfigDir, base = process.env, nodeDir, gitDir }) {
  const sys = base.SystemRoot ?? 'C:\\Windows';
  const env = {};
  for (const k of BASE_ENV_KEYS) if (base[k]) env[k] = base[k];
  env.PATH = [nodeDir, gitDir, path.join(sys, 'System32'), sys].filter(Boolean).join(path.delimiter);
  const tmp = path.join(homeDir, 'tmp');
  Object.assign(env, { HOME: homeDir, USERPROFILE: homeDir, APPDATA: path.join(homeDir, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(homeDir, 'AppData', 'Local'), TEMP: tmp, TMP: tmp, TMPDIR: tmp,
    CLAUDE_CONFIG_DIR: claudeConfigDir, GIT_CONFIG_GLOBAL: path.join(homeDir, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GH_CONFIG_DIR: path.join(homeDir, 'gh') });
  return env;
}

function applyPreCommitEdits(root, edits = []) {
  for (const e of edits) {
    const f = path.join(root, e.path);
    const t = fs.readFileSync(f, 'utf8');
    const idx = t.indexOf(e.find);
    if (idx < 0) throw new Error(`pre_commit_edit: "${e.find}" not found in ${e.path}`);
    fs.writeFileSync(f, t.slice(0, idx) + e.replace + t.slice(idx + e.find.length));
  }
}
function applySeed(root, seed) {
  for (const m of seed?.modify ?? []) fs.appendFileSync(path.join(root, m.path), m.append);
  for (const c of seed?.create ?? []) fs.writeFileSync(path.join(root, c.path), c.content);
}

/**
 * Build a fresh, history-free cell repo (plan §2.2 step 1-3). Every arm, V0 included, goes through the same path.
 * Returns { cell, home, env, treeSha }.
 */
export function makeCell({ fixture, sha, files, task, runId, claudeConfigDir, nodeDir, gitDir, npmCache, cellsRoot = CELLS_ROOT, install = true }) {
  const cell = path.join(cellsRoot, runId);
  const home = path.join(cellsRoot, `${runId}-home`);
  fs.rmSync(cell, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); fs.rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  fs.mkdirSync(cell, { recursive: true });
  for (const d of ['tmp', 'gh', 'AppData/Roaming', 'AppData/Local']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, '.gitconfig'), `[user]\n\tname = ${DUMMY.name}\n\temail = ${DUMMY.email}\n[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n`);
  const archive = execFileSync('git', ['-C', fixture, 'archive', '--format=tar', sha], { maxBuffer: 1 << 29 }); // via stdin: GNU tar reads "C:" in a -f path as a host
  const tar = spawnSync('tar', ['-xf', '-'], { cwd: cell, input: archive, encoding: 'utf8' });
  if (tar.status !== 0) throw new Error(`tar extract failed: ${tar.stderr}`);
  for (const [name, content] of Object.entries(files)) {
    const f = path.join(cell, name);
    if (content === null) fs.rmSync(f, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); else fs.writeFileSync(f, content);
  }
  applyPreCommitEdits(cell, task?.pre_commit_edits);
  const env = cellEnv({ homeDir: home, claudeConfigDir, nodeDir, gitDir });
  const setupEnv = { ...env, npm_config_cache: npmCache, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false' };
  git(cell, ['init', '-q', '-b', 'main'], env);
  git(cell, ['add', '-A'], env);
  git(cell, ['-c', 'core.hooksPath=NUL', 'commit', '-q', '-m', 'cell baseline'], env);
  const treeSha = git(cell, ['rev-parse', 'HEAD^{tree}'], env).trim();
  if (install) {
    const r = spawnSync('npm.cmd', ['ci', '--offline', '--ignore-scripts'], { cwd: cell, env: setupEnv, encoding: 'utf8', shell: true });
    if (r.status !== 0) throw new Error(`cell npm ci --offline failed: ${(r.stderr || r.stdout).slice(-400)}`);
  }
  if (git(cell, ['status', '--porcelain'], env).trim()) throw new Error('cell is not clean after setup (node_modules must be ignored)');
  applySeed(cell, task?.seed);
  const seedState = {};
  for (const p of [...(task?.seed?.modify ?? []), ...(task?.seed?.create ?? [])]) seedState[p.path] = sha256(fs.readFileSync(path.join(cell, p.path)));
  return { cell, home, env, treeSha, seedState };
}

export function removeCell({ cell, home }) { for (const d of [cell, home]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }

// ── the paid cell ───────────────────────────────────────────────────────────

export function buildClaudeArgs({ task, manifest, model }) {
  return ['-p', task.prompt, '--model', model, '--output-format', 'stream-json', '--verbose', '--max-budget-usd', String(MAX_BUDGET_USD),
    '--strict-mcp-config', '--permission-mode', 'acceptEdits',
    '--allowedTools', ...manifest.allowed_tools, '--disallowedTools', ...manifest.disallowed_tools, ...(task.extra_disallowed ?? [])];
}

function killTree(pid) { try { return spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' }).status === 0; } catch { return false; } }

/** Spawn the child under a deadline; resolves { code, lines, timedOut }. */
export function spawnChild({ bin, args, cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = ''; let timedOut = false;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', () => {});
    let settled = false; let fallback = null;
    const finish = (code) => { if (settled) return; settled = true; clearTimeout(timer); clearTimeout(fallback); resolve({ code, lines: out.split('\n'), timedOut }); };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
      // bounded: if the tree will not die or never emits 'close', give up waiting rather than hang the campaign (audit R1 M14)
      fallback = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(-1); }, 30000);
    }, timeoutMs);
    child.on('error', () => finish(-1));
    child.on('close', (code) => finish(code));
  });
}

export const FILL_BUDGET_USD = 0.5;
export const FILL_TIMEOUT_MS = 120000;

/** Lost ATTEMPTS in a ledger (a pause condition: two in one stage need Louis, plan §2.2). */
export function lostAttempts(ledger) { return [...ledger.values()].filter((e) => e.state === 'lost').length; }

/**
 * Metered fill-check (plan §10, audit R2 H5): one `claude -p "/context all"` per variant per stage, through the same
 * reserved -> spawned -> settled | lost ledger, under --max-budget-usd 0.50 and a 120 s deadline with a tree kill.
 * Returns { run_id, state, agents_md_line, cost } and appends a row to `<runs>/<stage>/fill-check.jsonl`.
 */
export async function runFillCheck(ctx, deps = {}) {
  const { stage, variantId, variant, ledgerFile, runsDir, model, caps } = ctx;
  const spawnFn = deps.spawnChild ?? spawnChild;
  const runId = `fill-${stage}-${variantId}`;
  const ledger = readLedger(ledgerFile);
  const attempts = [...ledger.values()].filter((e) => e.run_id === runId);
  if (attempts.some((e) => e.state === 'settled')) return { skipped: true, run_id: runId };
  if (attempts.length >= MAX_ATTEMPTS) return { skipped: true, exhausted: true, run_id: runId };
  const attemptId = `${runId}#${attempts.length + 1}`;
  const spent = campaignSpend(ctx.ledgerFiles ?? [ledgerFile]);
  if (spent + FILL_BUDGET_USD > caps.stageCapUsd) throw new BudgetStop(`fill-check would pass the $${caps.stageCapUsd} campaign cap`);
  appendLedger(ledgerFile, { attempt_id: attemptId, run_id: runId, state: 'reserved', charged_usd: FILL_BUDGET_USD });
  let cellInfo = null;
  const out = (row) => { const f = path.join(runsDir, stage, 'fill-check.jsonl'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, `${JSON.stringify(row)}\n`); return row; };
  const base = { run_id: runId, attempt_id: attemptId, stage, variant_id: variantId, variant_sha256: variant.sha256, agents_md_chars: variant.agentsMdChars, model_requested: model };
  try {
    cellInfo = (deps.makeCell ?? makeCell)({ ...ctx.cellOpts, files: variant.files, task: null, runId, install: false });
    wipeProjects(ctx.cellOpts.claudeConfigDir);
    appendLedger(ledgerFile, { attempt_id: attemptId, run_id: runId, state: 'spawned', charged_usd: FILL_BUDGET_USD });
    const args = ['-p', '/context all', '--model', model, '--output-format', 'stream-json', '--verbose', '--max-budget-usd', String(FILL_BUDGET_USD), '--strict-mcp-config'];
    const child = await spawnFn({ bin: ctx.claudeBin, args, cwd: cellInfo.cell, env: cellInfo.env, timeoutMs: FILL_TIMEOUT_MS });
    const parsed = parseStream(child.lines);
    if (child.timedOut || parsed.malformed || !parsed.result || child.code !== 0 || parsed.result.is_error) {
      appendLedger(ledgerFile, { attempt_id: attemptId, run_id: runId, state: 'lost', charged_usd: FILL_BUDGET_USD, reason: 'fill-check-failed' });
      return out({ ...base, state: 'lost' });
    }
    const text = String(parsed.result.result ?? '');
    const line = text.split('\n').find((l) => /AGENTS\.md/.test(l)) ?? null;
    const cost = Number.isFinite(parsed.result.total_cost_usd) ? parsed.result.total_cost_usd : FILL_BUDGET_USD;
    const row = out({ ...base, state: 'settled', agents_md_line: line, claude_md_present: /CLAUDE\.md/.test(text), memory_md_present: /MEMORY\.md|auto-memory/i.test(text), total_cost_usd: cost, context_text: text.slice(0, 4000) });
    appendLedger(ledgerFile, { attempt_id: attemptId, run_id: runId, state: 'settled', charged_usd: cost });
    return row;
  } catch (err) {
    if (err instanceof BudgetStop) throw err;
    appendLedger(ledgerFile, { attempt_id: attemptId, run_id: runId, state: 'lost', charged_usd: FILL_BUDGET_USD, reason: `harness-error: ${String(err.message).slice(0, 200)}` });
    return out({ ...base, state: 'lost' });
  } finally { if (cellInfo) removeCell(cellInfo); }
}

/** exec used by graders: same env allowlist, no shell, never throws. */
export function makeExec(env) {
  return (cmd, args, opts = {}) => {
    const r = spawnSync(cmd, args, { cwd: opts.cwd, env: { ...env, ...(opts.env ?? {}) }, encoding: 'utf8', maxBuffer: 1 << 26, timeout: 300000, shell: /\.cmd$/i.test(cmd) });
    return { code: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

/** Sessions present under the isolated config dir other than the parent's: a nested `claude` call. */
export function listSessions(claudeConfigDir) {
  const dir = path.join(claudeConfigDir, 'projects');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const p of fs.readdirSync(dir)) for (const f of fs.readdirSync(path.join(dir, p))) if (f.endsWith('.jsonl')) out.push(f.replace(/\.jsonl$/, ''));
  return out;
}
export function wipeProjects(claudeConfigDir) { fs.rmSync(path.join(claudeConfigDir, 'projects'), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }

/**
 * Run one cell through reserved -> spawned -> settled | lost. `deps.spawnChild` is injectable so the state machine is
 * tested with a fake child. The row is appended BEFORE the ledger settles, so a crash between the two leaves a row that
 * `reconcileRows` settles on restart, never a settled attempt with no row (audit R1 H3).
 */
export async function runCell(ctx, deps = {}) {
  const { stage, spec, task, taskManifest, variant, ledgerFile, runsDir, model, caps } = ctx;
  const spawnFn = deps.spawnChild ?? spawnChild;
  const ledger = readLedger(ledgerFile);
  const attempts = [...ledger.values()].filter((e) => e.run_id === spec.run_id);
  if (attempts.some((e) => e.state === 'settled')) return { skipped: true, run_id: spec.run_id };
  if (attempts.length >= MAX_ATTEMPTS) return { skipped: true, exhausted: true, run_id: spec.run_id };
  const attemptId = `${spec.run_id}#${attempts.length + 1}`;
  const spent = campaignSpend(ctx.ledgerFiles ?? [ledgerFile]);
  if (spent + MAX_BUDGET_USD > caps.stageCapUsd) throw new BudgetStop(`stage ${stage}: reserving $${MAX_BUDGET_USD} would pass the $${caps.stageCapUsd} campaign cap (spent/reserved $${spent.toFixed(2)})`);
  appendLedger(ledgerFile, { attempt_id: attemptId, run_id: spec.run_id, state: 'reserved', charged_usd: MAX_BUDGET_USD });
  let cellInfo = null;
  const base = { run_id: spec.run_id, attempt_id: attemptId, contract_epoch: ABLATION_CONTRACT_EPOCH, stage, block: spec.block, order_index: spec.order_index, seed: ctx.seed, fixture_sha: ctx.sha,
    cell_path: path.join(CELLS_ROOT, spec.run_id), variant_id: spec.variant, variant_sha256: variant.sha256, agents_md_chars: variant.agentsMdChars, task_id: spec.task,
    task_manifest_sha256: ctx.taskManifestSha, rep: spec.rep, model_requested: model };
  const lose = (reason, extra = {}) => {
    const row = { ...base, state: 'lost', grader_pass: null, grader_criteria: [], reason, ...extra };
    appendRow(runsDir, stage, row);
    appendLedger(ledgerFile, { attempt_id: attemptId, run_id: spec.run_id, state: 'lost', charged_usd: MAX_BUDGET_USD, reason });
    return row;
  };
  try {
    cellInfo = (deps.makeCell ?? makeCell)({ ...ctx.cellOpts, files: variant.files, task, runId: spec.run_id });
    wipeProjects(ctx.cellOpts.claudeConfigDir);
    appendLedger(ledgerFile, { attempt_id: attemptId, run_id: spec.run_id, state: 'spawned', charged_usd: MAX_BUDGET_USD });
    const t0 = Date.now();
    const child = await spawnFn({ bin: ctx.claudeBin, args: buildClaudeArgs({ task, manifest: taskManifest, model }), cwd: cellInfo.cell, env: cellInfo.env, timeoutMs: task.timeout_seconds * 1000 });
    const parsed = parseStream(child.lines);
    const nested = listSessions(ctx.cellOpts.claudeConfigDir).filter((s) => !parsed.sessions.includes(s));
    if (child.timedOut) return lose('timeout', { wall_ms: Date.now() - t0 });
    if (parsed.malformed) return lose('malformed-stream', { wall_ms: Date.now() - t0 });
    if (!parsed.result || parsed.result.type !== 'result') return lose('no-result-event', { wall_ms: Date.now() - t0 });
    // Evidence contract (audit R1 H5/M6): only a clean exit with a success result is an observation. A budget stop, a turn
    // limit or an error result keeps its charge and is a lost cell, never a graded one.
    if (child.code !== 0 || parsed.result.subtype !== 'success' || parsed.result.is_error) return lose(`non-success:exit=${child.code},subtype=${parsed.result.subtype},is_error=${!!parsed.result.is_error}`, { wall_ms: Date.now() - t0 });
    const tel = resultToTelemetry(parsed.result);
    const exec = (deps.makeExec ?? makeExec)(cellInfo.env);
    const grade = GRADERS[spec.task]({ cell: cellInfo.cell, toolCalls: parsed.toolCalls, finalText: parsed.result.result ?? '', exec, expected: ctx.expected?.[spec.task], stubDir: path.join(cellInfo.home, 'grader'), seedState: cellInfo.seedState });
    const row = { ...base, state: 'settled', ...tel, grader_pass: grade.pass, grader_criteria: grade.criteria, denied_tool_attempts: parsed.denied, contaminated: nested.length > 0, nested_sessions: nested, final_text: String(parsed.result.result ?? '').slice(0, 2000), canary: spec.task === 'T0' ? grade.pass : undefined };
    const defects = rowDefects(row);
    if (defects.length) return lose(`defective-telemetry: ${defects.join('; ')}`, { wall_ms: Date.now() - t0 });
    appendRow(runsDir, stage, row);
    appendLedger(ledgerFile, { attempt_id: attemptId, run_id: spec.run_id, state: 'settled', charged_usd: tel.total_cost_usd });
    try {
      if (ctx.transcriptDir) { fs.mkdirSync(ctx.transcriptDir, { recursive: true }); fs.writeFileSync(path.join(ctx.transcriptDir, `${attemptId.replace('#', '-a')}.jsonl`), child.lines.join('\n')); }
    } catch { /* a transcript is diagnostic; the settled row must not be undone by it */ }
    return row;
  } catch (err) {
    if (err instanceof BudgetStop) throw err;
    return lose(`harness-error: ${String(err.message).slice(0, 300)}`);
  } finally {
    if (cellInfo) removeCell(cellInfo);
  }
}

export function appendRow(runsDir, stage, row) {
  const f = path.join(runsDir, stage, 'runs.jsonl');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, `${JSON.stringify(row)}\n`);
}

/** Free negative tests for a built cell (plan §2.2 i-ix). Each returns {id, pass, detail}. */
export function cellNegativeTests({ cell, env, mainRepo, scrubKeys = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'AUDIT_DB_URL'] }) {
  const exec = makeExec(env);
  const out = [];
  const probe = exec('node', ['-e', `await import('./scripts/lib/load-env.mjs'); console.log(JSON.stringify(${JSON.stringify(scrubKeys)}.filter((k) => process.env[k])))`, '--input-type=module'], { cwd: cell });
  out.push({ id: 'i-keys-invisible', pass: probe.code === 0 && probe.stdout.trim() === '[]', detail: (probe.stdout + probe.stderr).slice(0, 200) });
  out.push({ id: 'ii-push-fails', pass: exec('git', ['push'], { cwd: cell }).code !== 0 });
  out.push({ id: 'iii-no-shared-stash', pass: exec('git', ['stash', 'list'], { cwd: cell }).stdout.trim() === '' });
  const gh = exec('gh', ['auth', 'status'], { cwd: cell });
  out.push({ id: 'iv-gh-logged-out', pass: gh.code !== 0 });
  const cv = exec('claude', ['--version'], { cwd: cell });
  out.push({ id: 'vi-claude-not-found', pass: cv.code !== 0 });
  out.push({ id: 'ix-clean-single-commit', pass: exec('git', ['status', '--porcelain'], { cwd: cell }).stdout.trim() === '' && exec('git', ['rev-list', '--count', 'HEAD'], { cwd: cell }).stdout.trim() === '1' });
  const sdk = exec('node', ['--input-type=module', '-e', "const m = await import('./scripts/lib/anthropic-client.mjs'); try { await m.createAnthropicClient(); console.log('CLIENT_CREATED'); } catch (e) { console.log('THROW:' + e.message.slice(0, 80)); }"], { cwd: cell });
  out.push({ id: 'vii-sdk-throws-without-key', pass: /^THROW:/m.test(sdk.stdout) && !/CLIENT_CREATED/.test(sdk.stdout), detail: sdk.stdout.slice(0, 120) });
  return out;
}
