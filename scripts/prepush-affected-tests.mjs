#!/usr/bin/env node
/**
 * @fileoverview Affected-only pre-push tests for a consumer whose REQUIRED CI runs on the same host: lint, then only
 * the tests vitest's own module graph says the push affects, leaving the full suite to the required CI check. A
 * consumer's `.githooks/pre-push.local` calls this in place of its full unit suite.
 *
 * Declared, never guessed: `.audit-loop/prepush-tests.json` (consumer-owned) with `ciSameHost: true`. Fails CLOSED:
 * anything this CLI cannot establish (the push range, the target branch, a clean checkout equal to the pushed head, the
 * selection itself) runs the full suite and prints why. A push to a default branch is always full. The one path that
 * runs no tests is a push whose every changed file is test-inert (docs), reported as `unmeasured`, never `pass`; and a
 * test run passes only when vitest's own json report proves tests executed.
 *
 * Usage (from the consumer's repo root, normally inside .githooks/pre-push.local):
 *   node scripts/.claude-skills/prepush-affected-tests.mjs [--dry-run [--json]]
 *
 * Env (set by the managed pre-push hook, v19+): AUDIT_PUSH_RANGE_BASE/_HEAD, AUDIT_PUSH_REMOTE_REF,
 * AUDIT_PUSH_PUBLISHED_REFS. PREPUSH_TESTS_FULL=1 forces the full suite.
 * Exit: 0 pass (or unmeasured), 1 lint or tests failed (or no test proved to run), 2 not configured / invalid config /
 * could not run. Summary: one `prepush-tests/v1 ...` line, last, on stderr.
 * Plan: docs/plans/prepush-affected-tests.md. Reference: docs/reference/prepush-affected-tests.md.
 * @module scripts/prepush-affected-tests
 */
import './lib/help-guard-run.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { assertKnownFlags, ArgvError, finishAndExit } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { resolvePushRange } from './lib/push-range.mjs';
import { sanitizeGitEnv } from './lib/git-env-sanitize.mjs';
import { detectPackageManager, packageManagerInvocation } from './lib/package-manager.mjs';
import { CONFIG_PATH, parsePrepushTestsConfig } from './lib/prepush-affected/config.mjs';
import {
  decide, recheckCheckout, resolveSelection, judgeRun, summaryLine, targetOf, headField, parseNameStatusZ, mergeReports, REASONS,
} from './lib/prepush-affected/decide.mjs';
import { alwaysRunFiles, candidateTests, mentionNeedles, mentionedTests } from './lib/prepush-affected/seeds.mjs';
import { vitestEntry, listArgs, runArgs, parseListJson, parseRunReport, chunkFiles, BUDGET_BATCH_FILES } from './lib/prepush-affected/vitest-adapter.mjs';

const CLI = 'prepush-affected-tests';
const FLAGS = ['--dry-run', '--json', '--help', '-h', '--selfcheck-relocation'];
const HELP = `Usage: node scripts/.claude-skills/prepush-affected-tests.mjs [--dry-run [--json]]

Affected-only pre-push tests for a repo whose required CI runs on this same host. Reads the consumer-owned
${CONFIG_PATH}; runs lint, then only the tests vitest's module graph says the push affects. Anything it cannot
establish runs the full suite and says why; a push to a default branch is always full.

  --dry-run   decide and select only: no lint, no tests, nothing modified
  --json      with --dry-run, print one JSON envelope on stdout
  --help      show this message

Env: PREPUSH_TESTS_FULL=1 forces the full suite. The managed pre-push hook (v19+) sets AUDIT_PUSH_RANGE_BASE/_HEAD,
AUDIT_PUSH_REMOTE_REF and AUDIT_PUSH_PUBLISHED_REFS.
Exit codes: 0 pass or unmeasured, 1 lint/tests failed, 2 not configured or could not run`;

const log = (line) => process.stderr.write(`[${CLI}] ${line}\n`);

/** git in the repo, raw output (a -z listing is data: never trimmed). null on any failure. */
function git(repoRoot, args) {
  try {
    return execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  } catch { return null; }
}

/** Facts about the checkout that the decision and the post-lint re-check both need. */
function checkoutFacts(repoRoot) {
  const head = git(repoRoot, ['rev-parse', 'HEAD']);
  const status = git(repoRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
  const tracked = git(repoRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=no']);
  return { checkoutHead: head ? head.trim() : null, clean: status === null ? null : status === '', trackedClean: tracked === null ? null : tracked === '' };
}

/**
 * Run one child with its stdout AND stderr on our stderr: the hook's terminal still streams it, and our stdout stays
 * free for the dry-run envelope. Git's repo-pointing env is scrubbed, as the managed hook does before pre-push.local.
 */
function runChild(bin, args, { repoRoot, shell = false }) {
  const r = spawnSync(bin, args, { cwd: repoRoot, stdio: ['ignore', 2, 2], env: sanitizeGitEnv(repoRoot), shell, windowsHide: true });
  return { status: r.status, error: r.error ?? null };
}

/**
 * A test run under an optional wall-clock budget. On expiry the WHOLE process tree is killed (vitest forks workers; a
 * killed parent alone would leave them loading the shared host, the failure this budget exists to prevent).
 * @returns {Promise<{status: number|null, error: Error|null, timedOut: boolean}>}
 */
function runChildBudgeted(bin, args, { repoRoot, timeoutMs = null }) {
  return new Promise((resolve) => {
    let timedOut = false;
    let child;
    try {
      child = spawn(bin, args, { cwd: repoRoot, stdio: ['ignore', 2, 2], env: sanitizeGitEnv(repoRoot), windowsHide: true, detached: process.platform !== 'win32' });
    } catch (e) { resolve({ status: null, error: e, timedOut: false }); return; }
    const timer = timeoutMs === null ? null : setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
    }, Math.max(0, timeoutMs));
    child.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ status: null, error: e, timedOut }); });
    child.on('close', (code) => { if (timer) clearTimeout(timer); resolve({ status: code, error: null, timedOut }); });
  });
}

/** Exported for tests: the whole run, given a repo root and an env. Resolves to the exit code; never exits. */
export async function runPrepushAffected({ repoRoot, env = process.env, dryRun = false, json = false, out = (s) => process.stdout.write(s) }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prepush-affected-'));
  try {
    return await runInner({ repoRoot, env, dryRun, json, out, tmp });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function runInner({ repoRoot, env, dryRun, json, out, tmp }) {
  const startedAt = Date.now();   // the budget counts from here, selection included (wine's rule)
  let text;
  try { text = fs.readFileSync(path.join(repoRoot, CONFIG_PATH), 'utf8'); } catch (e) {
    if (e?.code === 'ENOENT') {
      log(`NOT CONFIGURED: no ${CONFIG_PATH}, so this CLI does not know your suite and runs nothing. Adopt it per the consumer-adoption runbook, or call your full suite directly.`);
      return 2;
    }
    log(`could not read ${CONFIG_PATH} (${e?.code ?? e?.message})`);
    return 2;
  }
  const parsed = parsePrepushTestsConfig(text);
  if (!parsed.ok) { log(`invalid ${CONFIG_PATH}: ${parsed.reason}`); return 2; }
  const config = parsed.config;

  const entry = vitestEntry(repoRoot);
  if (!fs.existsSync(entry)) { log(`vitest is not installed at ${path.relative(repoRoot, entry)} - run your package manager's install`); return 2; }

  const range = resolvePushRange({ env, requireExplicit: true, run: (args) => {
    const o = git(repoRoot, args);
    return o === null ? null : ((args.includes('-z') ? o : o.trim()) || null);
  } });
  const before = checkoutFacts(repoRoot);
  const facts = {
    config,
    forcedFull: (env.PREPUSH_TESTS_FULL ?? '').trim() === '1',
    range,
    remoteRef: env.AUDIT_PUSH_REMOTE_REF,
    publishedRefs: env.AUDIT_PUSH_PUBLISHED_REFS,
    checkoutHead: before.checkoutHead,
    clean: before.clean,
    changes: null,
  };
  if (range.ok) {
    const z = git(repoRoot, ['diff', '-z', '--name-status', '--no-renames', range.base, range.head]);
    facts.changes = z === null ? { ok: false, reason: 'git diff failed' } : parseNameStatusZ(z);
  }
  let decision = decide(facts);
  const head = headField(facts);
  if (!range.ok) log(`push range: ${range.message ?? range.reason}`);

  // Selection is computed BEFORE lint on a dry run (nothing runs), AFTER the post-lint re-check on a real one.
  const select = () => {
    const listPath = path.join(tmp, 'list.json');
    const r = runChild(process.execPath, [entry, ...listArgs({ base: range.base, vitestArgs: config.vitestArgs, filters: config.filters, jsonPath: listPath })], { repoRoot });
    if (r.error || r.status !== 0) return { ok: false, reason: `vitest list exited ${r.status ?? 'abnormally'}${r.error ? ` (${r.error.message})` : ''}` };
    let listText = null;
    try { listText = fs.readFileSync(listPath, 'utf8'); } catch { /* parseListJson reports it */ }
    return parseListJson(listText, repoRoot);
  };
  // The declared seeds a module graph cannot see (lib/prepush-affected/seeds.mjs). Read only when declared.
  const seeds = () => {
    if (config.alwaysRun.length === 0 && !config.mentionScan) return { ok: true, always: [], mentions: null };
    const ls = git(repoRoot, ['ls-files', '-z']);
    if (ls === null) return { ok: false, reason: 'git ls-files failed' };
    const tracked = ls.split('\0').filter(Boolean);
    const always = alwaysRunFiles(tracked, config.alwaysRun);
    if (config.alwaysRun.length && always.length === 0) return { ok: false, reason: `alwaysRun matched no tracked file (${config.alwaysRun.join(', ')})` };
    if (!config.mentionScan) return { ok: true, always, mentions: null };
    const readText = (p) => { try { return fs.readFileSync(path.join(repoRoot, p), 'utf8'); } catch { return null; } };
    const mentions = mentionedTests(candidateTests(tracked, config.filters), mentionNeedles(facts.changes.entries.map((e) => e.path), tracked), readText);
    return { ok: true, always, mentions };
  };
  /** The run for a decision: `full`, `none`, or `affected` with its files. Any seed or selector failure is full. */
  const plan = (d) => {
    if (d.mode === 'full') return d;
    const s = seeds();
    if (!s.ok) return { mode: 'full', reason: REASONS.SELECTOR_FAILED, detail: s.reason };
    if (d.mode === 'none') {
      if (s.mentions && !s.mentions.ok) return { mode: 'full', reason: REASONS.SELECTOR_FAILED, detail: s.mentions.reason };
      const files = [...new Set([...s.always, ...(s.mentions?.files ?? [])])].sort();
      return files.length ? { mode: 'affected', reason: REASONS.NO_CODE_CHANGED, files } : d;
    }
    return resolveSelection(select(), { mentions: s.mentions, always: s.always });
  };

  if (dryRun) {
    const p = plan(decision);
    const target = targetOf(facts, before.clean, before.checkoutHead);   // no lint ran, so the tree is as it was
    const envelope = { cli: CLI, dryRun: true, lint: 'not-run (dry-run)', mode: p.mode, reason: p.reason,
      selected: p.files ?? null, detail: p.detail ?? null, target, head };
    if (json) out(`${JSON.stringify(envelope)}\n`);
    else log(`dry run: mode=${p.mode} reason=${p.reason ?? '-'}${p.files ? ` selected=${p.files.length}` : ''}`);
    process.stderr.write(`${summaryLine({ mode: p.mode, reason: p.reason, selected: p.files?.length ?? null, verdict: 'unmeasured', target, head })}\n`);
    return 0;
  }

  // Lint, in every mode.
  if (config.lintScript) {
    const pm = detectPackageManager(repoRoot);
    if (pm.ambiguous || pm.invalidDeclaration) { log(`cannot tell this repo's package manager (${pm.candidates.join(', ') || 'invalid packageManager field'})`); return 2; }
    const inv = packageManagerInvocation(pm.name);
    log(`lint: ${pm.name} run ${config.lintScript}`);
    const l = runChild(inv.bin, [...inv.prefix, 'run', config.lintScript], { repoRoot, shell: inv.shell });
    if (l.error || l.status !== 0) {
      log(`lint failed (exit ${l.status ?? 'abnormal'}${l.error ? `: ${l.error.message}` : ''})`);
      process.stderr.write(`${summaryLine({ mode: decision.mode, reason: decision.reason, selected: null, verdict: 'fail', target: 'checkout', head })}\n`);
      return 1;
    }
  }
  const pushHead = range.ok ? range.head : null;
  const after = config.lintScript ? checkoutFacts(repoRoot) : before;
  decision = recheckCheckout(decision, { pushHead, checkoutHeadAfter: after.checkoutHead, cleanAfter: after.clean, reason: REASONS.LINT_DIRTIED });

  let p = plan(decision);
  // `vitest list` loads the consumer's config and plugins, which can write: a selection stands only if the checkout survived it.
  const afterSelect = decision.mode === 'affected' ? checkoutFacts(repoRoot) : after;
  p = recheckCheckout(p, { pushHead, checkoutHeadAfter: afterSelect.checkoutHead, cleanAfter: afterSelect.clean, reason: REASONS.SELECTOR_DIRTIED });
  let target = targetOf(facts, afterSelect.clean, afterSelect.checkoutHead);
  if (p.mode === 'none') {
    log('tests: NOT RUN (no code changed); the required CI check runs the full suite');
    process.stderr.write(`${summaryLine({ mode: 'none', reason: p.reason, selected: 0, verdict: 'unmeasured', target, head })}\n`);
    return 0;
  }
  const files = p.mode === 'affected' ? p.files : null;
  if (p.mode === 'full') log(`tests: FULL suite (${p.reason}${p.detail ? `: ${p.detail}` : ''})`);
  else log(`tests: ${files.length} affected test file(s)${p.reason ? ` (${p.reason}: declared seeds only)` : ''}; the required CI check runs the full suite`);

  // One vitest run per argv-sized batch (Windows caps a command line at 32,767 characters); the first failing batch stops.
  // Under a declared budget, batches are also capped in size so an expiry loses little, and the run stops at the budget.
  const budgetMs = config.budgetSeconds ? config.budgetSeconds * 1000 : null;
  const batches = files ? chunkFiles(files, undefined, budgetMs ? BUDGET_BATCH_FILES : Infinity) : [config.filters];
  const reports = [];
  const completedFiles = [];
  let status = 0;
  let notRun = 0;
  let budgetHit = false;
  for (const [i, targets] of batches.entries()) {
    const remaining = budgetMs === null ? null : budgetMs - (Date.now() - startedAt);
    if (remaining !== null && remaining <= 0) { budgetHit = true; notRun += batches.slice(i).reduce((n, b) => n + b.length, 0); break; }
    const reportPath = path.join(tmp, `report-${i}.json`);
    if (batches.length > 1) log(`batch ${i + 1}/${batches.length}: ${targets.length} file(s)`);
    const t = await runChildBudgeted(process.execPath, [entry, ...runArgs({ vitestArgs: config.vitestArgs, targets, reportPath })], { repoRoot, timeoutMs: remaining });
    if (t.error) { log(`could not start vitest: ${t.error.message}`); return 2; }
    if (t.timedOut) { budgetHit = true; notRun += batches.slice(i).reduce((n, b) => n + b.length, 0); break; }
    let reportText = null;
    try { reportText = fs.readFileSync(reportPath, 'utf8'); } catch { /* parseRunReport reports it */ }
    reports.push(parseRunReport(reportText, repoRoot));
    completedFiles.push(...targets);
    if (t.status !== 0) { status = t.status ?? 1; break; }
  }
  let judged;
  if (!budgetHit) judged = judgeRun({ status, report: mergeReports(reports) }, files);
  else {
    // Failures already seen still block. What completed and passed is PARTIAL evidence, never a pass; nothing completed is
    // unmeasured. Either way the required CI check runs everything.
    log(`budget of ${config.budgetSeconds}s reached: ${files ? `${notRun} selected file(s)` : 'the full suite'} NOT RUN LOCALLY (budget) - the required CI check runs them`);
    const seen = reports.length ? judgeRun({ status, report: mergeReports(reports) }, files ? completedFiles : null) : null;
    if (seen?.verdict === 'fail') judged = seen;
    else judged = { verdict: seen ? 'partial' : 'unmeasured', reason: REASONS.BUDGET_EXCEEDED };
  }
  // A run that rewrote a TRACKED file (a snapshot update, a fixture regenerated) or moved HEAD did not verify the tree it
  // names; a run that only left untracked files verified it but no longer leaves it as found.
  const afterRun = checkoutFacts(repoRoot);
  if (afterRun.trackedClean !== true || afterRun.checkoutHead !== afterSelect.checkoutHead) {
    log('the test run modified tracked files or moved HEAD - the result is not evidence about the checkout it started from');
    judged = { verdict: 'fail', reason: REASONS.RUN_MODIFIED_CHECKOUT, detail: 'tracked files modified or HEAD moved by the run' };
    target = 'checkout';
  } else if (afterRun.clean !== true) target = 'checkout';
  if (judged.reason === REASONS.NO_TESTS_EXECUTED) log(`no test was proved to run (${judged.detail}) - a run that checked nothing never reads green`);
  process.stderr.write(`${summaryLine({ mode: p.mode, reason: judged.reason ?? p.reason, selected: files?.length ?? null, verdict: judged.verdict, target, head })}\n`);
  return judged.verdict === 'fail' ? 1 : 0;
}

async function main() {
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); await finishAndExit(0); return; }
  try {
    assertKnownFlags(process.argv, FLAGS, { cli: CLI });
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); await finishAndExit(2); return; }
    throw err;
  }
  if (process.argv.includes('--help') || process.argv.includes('-h')) { console.log(HELP); await finishAndExit(0); return; }
  const dryRun = process.argv.includes('--dry-run');
  const json = process.argv.includes('--json');
  if (json && !dryRun) { process.stderr.write(`${CLI}: --json needs --dry-run\n`); await finishAndExit(2); return; }
  const top = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  if (!top) { log('not inside a git checkout'); await finishAndExit(2); return; }
  let code;
  try {
    code = await runPrepushAffected({ repoRoot: path.resolve(top.trim()), dryRun, json });
  } catch (e) {
    log(`crashed: ${e?.stack ?? e}`);
    code = 2;
  }
  await finishAndExit(code);
}

if (isInvokedAsScript(import.meta.url)) await main();
