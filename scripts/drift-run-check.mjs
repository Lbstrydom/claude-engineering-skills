#!/usr/bin/env node
/**
 * @fileoverview Did `arch:drift` actually run? (docs/plans/drift-new-copies-rule.md section 2.5)
 *
 * `arch:drift` already reports UNMEASURED when it runs on a stale index; the gap is a job that never
 * starts (ai-organiser's weekly task failed on 2026-12-14 because its working folder was gone, so its own
 * failure reporting never ran). Each MEASURED `arch:drift` run writes `~/.audit-loop/drift-runs/<owner>%2F<repo>.json`
 * (scripts/lib/symbol-index/drift-run-record.mjs); this check reads those files.
 *
 * Source-repo-only: it runs from this repo's weekly maintenance, never in a consumer, and is not synced.
 *
 * Usage:
 *   node scripts/drift-run-check.mjs --repo owner/repo [--repo owner/other] [--json]
 *
 * Exit codes: 0 every repo has a measured run within 14 days; 1 a record is missing or older (the repo is named);
 * 2 a record cannot be read, or the command line is wrong (cannot verify, which wins over 1).
 * The folder is `~/.audit-loop/drift-runs`, or `AUDIT_LOOP_DRIFT_RUNS_DIR` (tests).
 *
 * @module scripts/drift-run-check
 */
import './lib/help-guard-run.mjs'; import { assertKnownFlags, ArgvError, finishAndExit } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { defaultDriftRunsDir, readDriftRun } from './lib/symbol-index/drift-run-record.mjs';

/** One missed weekly run is tolerated, two are not. */
export const MAX_AGE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const KNOWN_FLAGS = ['--repo', '--json', '--selfcheck-relocation'];

/**
 * @param {{repos: string[], dir: string, now?: Date}} a
 * @returns {{exitCode: 0|1|2, results: Array<{repo: string, verdict: 'fresh'|'stale'|'missing'|'unreadable', ageDays: number|null, detail: string}>}}
 */
export function checkDriftRuns({ repos, dir, now = new Date() }) {
  const results = repos.map((repo) => {
    const r = readDriftRun({ dir, repo });
    if (r.state === 'missing') return { repo, verdict: 'missing', ageDays: null, detail: `no measured arch:drift run recorded (${r.file})` };
    if (r.state === 'unreadable') return { repo, verdict: 'unreadable', ageDays: null, detail: `${r.file}: ${r.reason}` };
    const ageMs = now.getTime() - Date.parse(r.record.finishedAt);
    if (ageMs < -DAY_MS) return { repo, verdict: 'unreadable', ageDays: null, detail: `${r.file}: finishedAt ${r.record.finishedAt} is in the future` };
    const ageDays = Math.max(0, ageMs) / DAY_MS;
    if (ageDays > MAX_AGE_DAYS) {
      return { repo, verdict: 'stale', ageDays, detail: `last measured run finished ${r.record.finishedAt}, ${Math.floor(ageDays)} days ago (limit ${MAX_AGE_DAYS})` };
    }
    return { repo, verdict: 'fresh', ageDays, detail: `last measured run finished ${r.record.finishedAt} (${r.record.status})` };
  });
  const exitCode = results.some((x) => x.verdict === 'unreadable') ? 2 : results.some((x) => x.verdict !== 'fresh') ? 1 : 0;
  return { exitCode, results };
}

export function parseArgs(argv) {
  assertKnownFlags(argv, KNOWN_FLAGS, { cli: 'drift-run-check' });
  const out = { repos: [], json: false, selfcheck: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--selfcheck-relocation') out.selfcheck = true;
    else if (a === '--repo' || a.startsWith('--repo=')) {
      const value = a === '--repo' ? argv[++i] : a.slice('--repo='.length);
      if (!value || value.startsWith('--')) throw new ArgvError('drift-run-check: --repo requires a value such as owner/repo');
      out.repos.push(value);
    } else throw new ArgvError(`drift-run-check: unexpected argument ${a}`);
  }
  if (!out.selfcheck && out.repos.length === 0) throw new ArgvError('drift-run-check: at least one --repo owner/repo is required');
  return out;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv);
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); return finishAndExit(2); }
    throw err;
  }
  if (args.selfcheck) { console.log('OK'); return finishAndExit(0); }
  const { exitCode, results } = checkDriftRuns({ repos: args.repos, dir: defaultDriftRunsDir() });
  if (args.json) process.stdout.write(`${JSON.stringify({ exitCode, results }, null, 2)}\n`);
  else {
    for (const r of results) process.stdout.write(`drift-run-check: ${r.repo}: ${r.verdict.toUpperCase()} — ${r.detail}\n`);
  }
  return finishAndExit(exitCode);
}

if (isInvokedAsScript(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`drift-run-check: fatal: ${err.stack || err.message}\n`);
    process.exit(2);
  });
}
