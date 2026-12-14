#!/usr/bin/env node
/**
 * @fileoverview The second-crossing gate: a size ceiling raised again within 30 days of its last raise is refused
 * unless the change is a net-neutral move, or carries a verified census, a verified split, or the owner's override.
 *
 * The standard (Louis, 2026-12-05): "when we raise a cap there is a genuine credible software development engineering
 * logic that is best in class and we don't just raise to get some code done, if that happens we need to fix
 * structurally first".
 *
 * Usage:
 *   node scripts/budget-crossing-gate.mjs --base origin/main [--head HEAD] [--pr N | --text-file F] [--require-config]
 *   node scripts/budget-crossing-gate.mjs --report --base origin/main [--near-ceiling --paths a,b]
 *   node scripts/budget-crossing-gate.mjs --census <budget-id>/<key> [--head HEAD]
 *   node scripts/budget-crossing-gate.mjs --format fleet-check [--require-config]   (a .fleet.json check; JSON on stdin)
 *
 * Exit: 0 measured pass, 1 refused, 2 could not check (shallow clone, unreadable revision, invalid policy, a broken
 * adoptedElsewhere declaration, or no policy with --require-config), 3 NOT ADOPTED (no policy), 4 ADOPTED ELSEWHERE
 * (the policy names another gate that enforces the rule; nothing measured here). Only 0 is a measured pass. Policy: `.audit-loop/budget-crossings.json`, read at the destination (`--base`).
 * Reference: docs/reference/budget-second-crossing.md. Plan: docs/plans/budget-second-crossing.md.
 * @module scripts/budget-crossing-gate
 */
import './lib/help-guard-run.mjs';
import fs from 'node:fs';
import { spawnSync } from './lib/child-process.mjs';
import { assertKnownFlags, ArgvError, finishAndExit, requiredFlagValue } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { defaultRunGit } from './lib/budget-crossing/git.mjs';
import { evaluate, exitCodeFor, exitCodeForCandidates, fleetFindings, candidates, censusFor, describeAdoptedElsewhere } from './lib/budget-crossing/evaluate.mjs';

const CLI = 'budget-crossing-gate';
const GH_TIMEOUT_MS = 30000;
const FLEET_BODY_BUDGET_MS = 20000;
const FLEET_PHASES = new Set(['ready', 'land']);
/** Printed whenever no policy exists on either side: loud, never a pass worded as a measurement. */
const NOT_ADOPTED = `${CLI}: NOT ADOPTED — no .audit-loop/budget-crossings.json at the base or head, so nothing was measured. `
  + 'Adopt it, or declare the gate that enforces it (adoptedElsewhere): consumer-adoption runbook, '
  + '"Adopting the second-crossing rule for size ceilings".';
const elsewhereLine = (a) => `${CLI}: ${describeAdoptedElsewhere(a)} (verified: ${a.check})`;
const FLAGS = ['--base', '--head', '--pr', '--text-file', '--as-of', '--require-config', '--json', '--report',
  '--near-ceiling', '--paths', '--census', '--format', '--help', '-h', '--selfcheck-relocation'];

const HELP = `Usage: node scripts/budget-crossing-gate.mjs --base REF [options]

A size ceiling raised again within the window (default 30 days) of its last raise is refused unless the change is a
net-neutral move, or carries a census, a split, or the owner's line:
  Budgets-override: <key> second crossing: <reason>     (Louis's line; agents never write it)

Options:
  --base REF         destination tip (e.g. origin/main); need not be an ancestor of --head
  --head REF         the change's own head (default HEAD). In CI pass the PR head sha, never the merge commit:
                     with a base older than its first parent, main's later raises would read as this change's
  --pr N             also read PR #N's body as evidence (gh)
  --text-file F      also read F as evidence (e.g. a drafted PR body)
  --as-of ISO        evaluation date (default: later of the head and base commit dates)
  --require-config   no policy file on either side is exit 2 (an adoptedElsewhere declaration is still 4)
  --json             print the report as JSON
  --report           candidates only (no evidence judged): raised keys and their last raise
  --near-ceiling     with --report and --paths: keys at or above the near-ceiling threshold holding those paths
  --paths a,b        repo-relative paths for --near-ceiling
  --census NAME      print the measured census block for a key (fill in each purpose)
  --format fleet-check  read a /fleet check document on stdin, print {schemaVersion: 1, findings}
  --help             show this message

Exit codes (only 0 is a measured pass; 3 and 4 measured nothing and do not block):
  0 pass   1 refused   2 could not check (incl. a broken adoptedElsewhere declaration)
  3 NOT ADOPTED (no policy)   4 ADOPTED ELSEWHERE (the policy names another gate)
Under set -e, capture the code first:  s=0; node ... || s=$?; case $s in 0|3|4) ;; *) exit $s ;; esac
`;

/** The PR body via gh, or null with the reason on stderr (a missing body only removes evidence). */
export function readPrBody(ref, cwd, timeoutMs = GH_TIMEOUT_MS) {
  const r = spawnSync('gh', ['pr', 'view', String(ref), '--json', 'body', '-q', '.body'], { cwd, encoding: 'utf8', windowsHide: true, timeout: Math.max(1, timeoutMs) });
  if (r.status === 0) return r.stdout;
  process.stderr.write(`${CLI}: could not read PR ${ref} body (${(r.stderr || r.error?.message || '').trim().split('\n')[0]}); judging on commit messages only\n`);
  return null;
}

function printReport(report) {
  const lines = [];
  if (report.global) lines.push(`${CLI}: UNMEASURED — ${report.global.reason}`);
  if (report.policy === 'none') lines.push(NOT_ADOPTED);
  if (report.policy === 'elsewhere' && !report.global) lines.push(elsewhereLine(report.adoptedElsewhere));
  if (report.policy === 'adopting') lines.push(`${CLI}: adopting — the policy is new in this change and judged from the head`);
  for (const r of report.results) {
    const ceiling = r.from === null || r.from === undefined ? `new at ${r.to}` : `${r.from} -> ${r.to}`;
    lines.push(`  ${r.verdict.toUpperCase().padEnd(10)} ${r.name} (${ceiling}): ${r.reason}`);
    if (r.overrideLine) lines.push(`             DECLARED OVERRIDE (works on trust; Louis's line): ${r.overrideLine}`);
  }
  if (!report.global && report.policy !== 'none' && report.policy !== 'elsewhere' && !report.results.length) lines.push(`${CLI}: clean — no ceiling raised`);
  else if (report.asOf && report.results.length) lines.push(`  (evaluated as of ${report.asOf})`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

async function fleetCheck(repo, requireConfig) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('not a JSON object');
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ schemaVersion: 1, findings: [{ level: 'block', message: `budget second crossing: unreadable fleet document (${e.message})` }] })}\n`);
    return 0;
  }
  const run = defaultRunGit(repo);
  // A document this check cannot read as a ready or land request is unmeasured and blocks: an unknown phase, or a
  // missing or empty target list, would otherwise print zero findings, which fleet reads as a pass.
  const list = doc.phase === 'land' ? doc.trainSources : doc.sessions;
  const findings = [];
  if (!FLEET_PHASES.has(doc.phase)) findings.push({ level: 'block', message: `budget second crossing: unmeasured — fleet phase ${JSON.stringify(doc.phase)} is not ready or land` });
  else if (!Array.isArray(list) || list.length === 0) findings.push({ level: 'block', message: `budget second crossing: unmeasured — the fleet document has no ${doc.phase === 'land' ? 'trainSources' : 'sessions'}` });
  else if (list.some((s) => s === null || typeof s !== 'object' || typeof s.oid !== 'string' || !s.oid)) findings.push({ level: 'block', message: 'budget second crossing: unmeasured — a fleet target has no oid' });
  if (!doc.baseOid) findings.push({ level: 'block', message: 'budget second crossing: unmeasured — the fleet document has no baseOid' });
  const targets = findings.length ? [] : list.map((s) => (doc.phase === 'land'
    ? { head: s.oid, pr: s.prNumber ?? null, label: s.id ?? s.oid }
    : { head: s.oid, pr: s.branch ?? null, label: s.id ?? s.branch }));
  // One budget for every PR-body read: past it, the remaining targets are judged on commit messages alone, which can
  // only remove evidence (turn a pass into a refusal), never add it.
  const bodiesUntil = Date.now() + FLEET_BODY_BUDGET_MS;
  for (const t of targets) {
    const prBody = t.pr && Date.now() < bodiesUntil ? readPrBody(t.pr, repo, Math.min(GH_TIMEOUT_MS, bodiesUntil - Date.now())) ?? '' : '';
    const rep = evaluate({ run, base: doc.baseOid, head: t.head, prBody });
    for (const f of fleetFindings(rep, { requireConfig }).findings) findings.push({ ...f, message: `${t.label}: ${f.message}` });
  }
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, findings })}\n`);
  return 0;
}

async function main() {
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); await finishAndExit(0); return; }
  try {
    assertKnownFlags(process.argv, FLAGS, { cli: CLI });
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); await finishAndExit(2); return; }
    throw err;
  }
  const argv = process.argv;
  let bad = null;
  const val = (flag) => { try { return requiredFlagValue(argv, flag, CLI); } catch (e) { bad ??= e.message; return null; } };
  for (const f of ['--base', '--head', '--pr', '--text-file', '--as-of', '--paths', '--census', '--format']) val(f);
  if (bad) { process.stderr.write(`${bad}
`); await finishAndExit(2); return; }
  if (argv.includes('--help') || argv.includes('-h')) { process.stderr.write(HELP); await finishAndExit(0); return; }
  // The repository is the one the command runs in (git reads full trees from any subdirectory), so the same file
  // judges this repo, a consumer, or a /fleet train worktree, wherever it was synced to.
  const repo = process.cwd();
  const requireConfig = argv.includes('--require-config');
  const json = argv.includes('--json');
  const format = val('--format');
  if (format !== null && format !== 'fleet-check') { process.stderr.write(`${CLI}: --format takes fleet-check\n`); await finishAndExit(2); return; }
  if (format === 'fleet-check') { await finishAndExit(await fleetCheck(repo, requireConfig)); return; }

  const run = defaultRunGit(repo);
  const head = val('--head') ?? 'HEAD';
  const census = val('--census');
  if (census !== null) {
    const c = censusFor({ run, head, name: census });
    if (!c.ok) { process.stderr.write(`${CLI}: ${c.reason}\n`); await finishAndExit(2); return; }
    process.stdout.write(`${c.text}\n`);
    await finishAndExit(0); return;
  }
  const base = val('--base');
  if (!base) { process.stderr.write(`${CLI}: --base REF is required (the destination tip, e.g. origin/main)\n`); await finishAndExit(2); return; }

  if (argv.includes('--report')) {
    const paths = (val('--paths') ?? '').split(',').map((p) => p.trim()).filter(Boolean);
    const c = candidates({ run, base, head, paths: argv.includes('--near-ceiling') ? paths : [] });
    if (json) process.stdout.write(`${JSON.stringify(c, null, 2)}\n`);
    else if (!c.ok) process.stdout.write(`${CLI}: unmeasured — ${c.reason}\n`);
    else if (c.policy === 'none') process.stdout.write(`${NOT_ADOPTED}\n`);
    else if (c.policy === 'elsewhere') process.stdout.write(`${elsewhereLine(c.adoptedElsewhere)}\n`);
    else {
      for (const r of c.raised) process.stdout.write(`  RAISED ${r.name} ${r.from ?? 'new'} -> ${r.to}; last raise ${r.lastRaise ?? 'never'}${r.secondCrossing ? ' — SECOND CROSSING: needs a census, a split, or Louis\'s override' : ''}\n`);
      for (const n of c.nearCeiling) process.stdout.write(`  NEAR CEILING ${n.name}: ${n.size}/${n.ceiling} (${n.pct}%), last raise ${n.lastRaise ?? 'never'} — put new single-purpose code in a feature folder, not here\n`);
      if (!c.raised.length && !c.nearCeiling.length) process.stdout.write(`${CLI}: no raise and nothing near its ceiling\n`);
    }
    // Advisory, but never silent about measuring nothing: the same codes as a judged run (2 / 3 / 4), never 0.
    await finishAndExit(exitCodeForCandidates(c, { requireConfig })); return;
  }

  let prBody = '';
  const pr = val('--pr');
  if (pr !== null) prBody += readPrBody(pr, repo) ?? '';
  const textFile = val('--text-file');
  if (textFile !== null) {
    try { prBody += `\n${fs.readFileSync(textFile, 'utf8')}`; } catch (e) {
      process.stderr.write(`${CLI}: cannot read --text-file ${textFile} (${e.code ?? e.message})\n`); await finishAndExit(2); return;
    }
  }
  const asOf = val('--as-of');
  if (asOf !== null && Number.isNaN(Date.parse(asOf))) { process.stderr.write(`${CLI}: --as-of takes an ISO date
`); await finishAndExit(2); return; }
  const report = evaluate({ run, base, head, prBody, asOf });
  if (json) process.stdout.write(`${JSON.stringify({ ...report, exitCode: exitCodeFor(report, { requireConfig }) }, null, 2)}\n`);
  else printReport(report);
  await finishAndExit(exitCodeFor(report, { requireConfig }));
}

if (isInvokedAsScript(import.meta.url)) {
  // A crash is "could not check" (2), never 1: node's default exit for an uncaught error would read as a refusal.
  try { await main(); } catch (e) {
    process.stderr.write(`${CLI}: could not check — ${e?.stack ?? e}
`);
    await finishAndExit(2);
  }
}
