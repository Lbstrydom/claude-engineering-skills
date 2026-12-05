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
import { execFileSync, spawnSync } from 'node:child_process';
import { assertKnownFlags, ArgvError, finishAndExit } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { resolvePushRange } from './lib/push-range.mjs';
import { sanitizeGitEnv } from './lib/git-env-sanitize.mjs';
import { detectPackageManager, packageManagerInvocation } from './lib/package-manager.mjs';
import { CONFIG_PATH, parsePrepushTestsConfig } from './lib/prepush-affected/config.mjs';
import {
  decide, recheckAfterLint, resolveSelection, judgeRun, summaryLine, targetOf, headField, parseNameStatusZ,
} from './lib/prepush-affected/decide.mjs';
import { vitestEntry, listArgs, runArgs, parseListJson, parseRunReport } from './lib/prepush-affected/vitest-adapter.mjs';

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
  return { checkoutHead: head ? head.trim() : null, clean: status === null ? null : status === '' };
}

/**
 * Run one child with its stdout AND stderr on our stderr: the hook's terminal still streams it, and our stdout stays
 * free for the dry-run envelope. Git's repo-pointing env is scrubbed, as the managed hook does before pre-push.local.
 */
function runChild(bin, args, { repoRoot, shell = false }) {
  const r = spawnSync(bin, args, { cwd: repoRoot, stdio: ['ignore', 2, 2], env: sanitizeGitEnv(repoRoot), shell, windowsHide: true });
  return { status: r.status, error: r.error ?? null };
}

/** Exported for tests: the whole run, given a repo root and an env. Returns the exit code; never exits. */
export function runPrepushAffected({ repoRoot, env = process.env, dryRun = false, json = false, out = (s) => process.stdout.write(s) }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prepush-affected-'));
  try {
    return runInner({ repoRoot, env, dryRun, json, out, tmp });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

function runInner({ repoRoot, env, dryRun, json, out, tmp }) {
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

  if (dryRun) {
    let selection = null;
    if (decision.mode === 'affected') {
      selection = resolveSelection(select());
      decision = { mode: selection.mode, reason: selection.reason };
    }
    const target = targetOf(facts, before.clean, before.checkoutHead);   // no lint ran, so the tree is as it was
    const envelope = { cli: CLI, dryRun: true, lint: 'not-run (dry-run)', mode: decision.mode, reason: decision.reason,
      selected: selection?.files ?? null, detail: selection?.detail ?? null, target, head };
    if (json) out(`${JSON.stringify(envelope)}\n`);
    else log(`dry run: mode=${decision.mode} reason=${decision.reason ?? '-'}${selection?.files ? ` selected=${selection.files.length}` : ''}`);
    process.stderr.write(`${summaryLine({ mode: decision.mode, reason: decision.reason, selected: selection?.files?.length ?? null, verdict: 'unmeasured', target, head })}\n`);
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
  const after = config.lintScript ? checkoutFacts(repoRoot) : before;
  decision = recheckAfterLint(decision, { pushHead: range.ok ? range.head : null, checkoutHeadAfterLint: after.checkoutHead, cleanAfterLint: after.clean });
  const target = targetOf(facts, after.clean, after.checkoutHead);

  if (decision.mode === 'none') {
    log('tests: NOT RUN (no code changed); the required CI check runs the full suite');
    process.stderr.write(`${summaryLine({ mode: 'none', reason: decision.reason, selected: 0, verdict: 'unmeasured', target, head })}\n`);
    return 0;
  }

  let files = null;
  if (decision.mode === 'affected') {
    const selection = resolveSelection(select());
    if (selection.mode === 'affected') files = selection.files;
    else decision = { mode: 'full', reason: selection.reason, detail: selection.detail };
  }
  if (decision.mode === 'full') log(`tests: FULL suite (${decision.reason}${decision.detail ? `: ${decision.detail}` : ''})`);
  else log(`tests: ${files.length} affected test file(s), selected by vitest from the push range; the required CI check runs the full suite`);

  const reportPath = path.join(tmp, 'report.json');
  const targets = files ?? config.filters;
  const t = runChild(process.execPath, [entry, ...runArgs({ vitestArgs: config.vitestArgs, targets, reportPath })], { repoRoot });
  if (t.error) { log(`could not start vitest: ${t.error.message}`); return 2; }
  let reportText = null;
  try { reportText = fs.readFileSync(reportPath, 'utf8'); } catch { /* parseRunReport reports it */ }
  const judged = judgeRun({ status: t.status, report: parseRunReport(reportText, repoRoot) }, files);
  if (judged.reason) log(`no test was proved to run (${judged.detail}) - a run that checked nothing never reads green`);
  process.stderr.write(`${summaryLine({ mode: decision.mode, reason: judged.reason ?? decision.reason, selected: files?.length ?? null, verdict: judged.verdict, target, head })}\n`);
  return judged.verdict === 'pass' ? 0 : 1;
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
    code = runPrepushAffected({ repoRoot: path.resolve(top.trim()), dryRun, json });
  } catch (e) {
    log(`crashed: ${e?.stack ?? e}`);
    code = 2;
  }
  await finishAndExit(code);
}

if (isInvokedAsScript(import.meta.url)) await main();
