#!/usr/bin/env node
/**
 * @fileoverview Single entry point orchestrating the full audit loop.
 *
 * Runs all 8 steps end-to-end: scope → audit → triage → ledger → fix → verify → final review.
 * Designed for CLI use when not running inside an AI skill orchestrator (Claude Code, Copilot).
 *
 * Usage:
 *   node scripts/audit-loop.mjs code <plan-file>                     # Audit code (default scope=diff)
 *   node scripts/audit-loop.mjs code <plan-file> --scope full        # Full repo audit
 *   node scripts/audit-loop.mjs code <plan-file> --max-rounds 3      # Limit rounds
 *   node scripts/audit-loop.mjs code <plan-file> --skip-gemini       # Skip Step 7
 *   node scripts/audit-loop.mjs code <plan-file> --exclude-paths 'scripts/**,vendor/**'
 *   node scripts/audit-loop.mjs plan <plan-file>                     # Audit plan only
 *
 * Requires: OPENAI_API_KEY. Optional: GEMINI_API_KEY, ANTHROPIC_API_KEY, SUPABASE_AUDIT_URL.
 */
import { execFileSync } from './lib/child-process.mjs';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildAuditTranscript, readRoundResult } from './lib/audit/transcript.mjs';
import { claudeAvailability } from './lib/anthropic-client.mjs';
import { archiveTranscript, formatArchiveOutcome, isArchiveFailure } from './lib/audit/transcript-archive.mjs';
import { formatCoverageSuffix, coverageMissingNote } from './lib/coverage-format.mjs';
import { COVERAGE_CONVERGENCE_REASONS } from './lib/audit/convergence.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { AUDIT_ROUND_CAPS, EXIT_CAPPED, META_T2_ROUND, parseRoundFlag, readFlagValue, validateAuditRound } from './lib/audit/round-cap.mjs';
import { ArgvError, assertKnownFlags, finishAndExit } from './lib/cli-io.mjs';
import { isInDiff } from './lib/finding-scope.mjs';
import { gatesForCount } from './lib/finding-tags.mjs';

const G = '\x1b[32m', Y = '\x1b[33m', R = '\x1b[31m', D = '\x1b[2m', B = '\x1b[1m', X = '\x1b[0m';

// ── Helpers ──────────────────────────────────────────────────────────────────

function banner(text) {
  const line = '═'.repeat(50);
  console.log(`\n${B}${line}\n  ${text}\n${line}${X}\n`);
}

function run(cmd, args, opts = {}) {
  const timeout = opts.timeout || 300000; // 5 min default
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout,
      ...opts,
    });
  } catch (err) {
    if (opts.ignoreError) return err.stdout || '';
    throw err;
  }
}

function runAudit(planFile, extraArgs = [], stderrFile = null) {
  const args = ['scripts/openai-audit.mjs', 'code', planFile, ...extraArgs];
  try {
    const result = execFileSync('node', args, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 600000, // 10 min
    });
    return { stdout: result, stderr: '', success: true };
  } catch (err) {
    // execFileSync throws on non-zero exit, but stderr is in err.stderr
    return { stdout: err.stdout || '', stderr: err.stderr || '', success: err.status === 0 };
  }
}

function parseResults(outFile) {
  try {
    const raw = fs.readFileSync(outFile, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function countFindings(results) {
  if (!results) return { high: 0, medium: 0, low: 0, total: 0, failed: true };
  // 8a: pre-existing findings (outside the change) are reported, not counted - they cannot hold a round open.
  const findings = (results.findings || [])
    // Mechanical scope outranks the model's tags (finding-tags.mjs gatesForCount): a model can never excuse an in-diff finding.
    .filter((f) => gatesForCount(f, { inDiff: isInDiff(f) }).gates);
  const high = findings.filter(f => f.severity === 'HIGH').length;
  const medium = findings.filter(f => f.severity === 'MEDIUM').length;
  const low = findings.filter(f => f.severity === 'LOW').length;
  // An INCOMPLETE verdict means the round did not measure the code — its
  // H:0 M:0 L:0 is the ABSENCE of a measurement, not a clean result, and
  // `isConverged` below reads exactly those three numbers and nothing else.
  // A consumer hit this for real (2026-09-04): every pass in a round failed
  // with 429s under provider load, the round printed `H:0 M:0 L:0`, and
  // nothing between here and "Converged" could tell that apart from a clean
  // audit. Folding it into the EXISTING `failed` flag rather than adding a
  // second guard keeps ONE predicate for "this round is not evidence".
  const failed = results.verdict === 'INCOMPLETE';
  // The round's own coverage verdict, carried so the banner can say what was NOT audited. It never changes
  // `failed`: a coverage gate `fail` already makes the verdict INCOMPLETE upstream (finding-assembly).
  const coverage = results._coverage ?? null;
  // The round's own convergence verdict withheld for a COVERAGE reason (changed lines unread, or a changed file of an
  // unrecognised type nobody read): the counts are clean but the change was not. Without this `isConverged` read H/M only.
  const coverageBlocked = results._convergence?.converged === false && COVERAGE_CONVERGENCE_REASONS.has(results._convergence.reason);
  return { high, medium, low, total: findings.length, failed, coverage, coverageBlocked };
}

/**
 * The lines the CONVERGED banner adds below its counts: why this round is NOT a full audit of the change (changed
 * source unaudited, or a mechanical wave skipped/errored — both worded by `formatCoverageSuffix`), or that no ledger
 * exists at all. `[]` for a fully covered round whose waves all produced a review. Pure, so the banner is testable.
 *
 * @param {object|null|undefined} coverage the round's `_coverage`
 * @returns {string[]}
 */
function convergedBannerNotes(coverage) {
  const covSuffix = formatCoverageSuffix(coverage);
  if (covSuffix) return [`NOT a full audit of the change — ${covSuffix}`];
  if (!coverage) return [coverageMissingNote];
  return [];
}

function isConverged(counts) {
  // A failed/crashed audit round must never look converged
  if (counts.failed) return false;
  if (counts.coverageBlocked) return false;
  return counts.high === 0 && counts.medium <= 2;
}

/**
 * Detect HIGH count plateau across consecutive rounds.
 * Returns true when two consecutive rounds show <30% HIGH decrease.
 * Fix #1: Hard plateau threshold — stops ambiguity in the skill prose.
 * @param {Array<{counts: object}>} roundResults
 * @returns {{ plateau: boolean, consecutiveFlat: number }}
 */
function detectPlateau(roundResults) {
  if (roundResults.length < 2) return { plateau: false, consecutiveFlat: 0 };

  let consecutiveFlat = 0;
  for (let i = 1; i < roundResults.length; i++) {
    const prev = roundResults[i - 1].counts.high;
    const curr = roundResults[i].counts.high;
    // <30% decrease = plateau round
    const decrease = prev > 0 ? (prev - curr) / prev : 0;
    if (decrease < 0.3) {
      consecutiveFlat++;
    } else {
      consecutiveFlat = 0;
    }
  }
  return { plateau: consecutiveFlat >= 2, consecutiveFlat };
}

// ── Arg Parsing ──────────────────────────────────────────────────────────────

/**
 * Read the meta block from .audit/session-ledger.json.
 * Returns {} if file missing, unreadable, or has no meta block.
 * @param {string} ledgerFile - Absolute path to session ledger
 * @returns {{ runsSinceDebtReview?: number, lastDebtReviewAt?: string, totalRuns?: number }}
 */
function readLedgerMeta(ledgerFile) {
  try {
    if (!fs.existsSync(ledgerFile)) return {};
    const raw = JSON.parse(fs.readFileSync(ledgerFile, 'utf-8'));
    return raw.meta || {};
  } catch {
    return {};
  }
}

function parseArgs(argv) {
  const args = {
    mode: argv[0],         // 'code' or 'plan'
    planFile: argv[1],
    maxRounds: 4,          // replaced in main() by the strict, mode-aware parse (parseRoundFlag)
    pastCap: null,
    skipGemini: false,
    scope: null,           // null = use openai-audit default (diff)
    base: null,
    excludePaths: null,
    files: null,
    passes: null,
    noTools: false,
    strictLint: false,
    dryRun: false,
    debtReview: false,
    predictiveSkip: false,
  };

  for (let i = 2; i < argv.length; i++) {
    switch (argv[i]) {
      case '--max-rounds': i++; break;   // parsed strictly in main() by parseRoundFlag
      case '--past-cap': args.pastCap = argv[++i] ?? ''; break;
      case '--no-meta-review': args.noMetaReview = true; break;
      // A reason is never another flag: `--meta-override --no-meta-review` must not swallow the opt-out.
      case '--meta-override': { const next = argv[i + 1]; args.metaOverride = next !== undefined && !next.startsWith('--') ? argv[++i] : ''; break; }
      case '--skip-gemini': args.skipGemini = true; break;
      case '--scope': args.scope = argv[++i]; break;
      case '--base': args.base = argv[++i]; break;
      case '--exclude-paths': args.excludePaths = argv[++i]; break;
      case '--files': args.files = argv[++i]; break;
      case '--passes': args.passes = argv[++i]; break;
      case '--no-tools': args.noTools = true; break;
      case '--strict-lint': args.strictLint = true; break;
      case '--dry-run': args.dryRun = true; break;
      case '--debt-review': args.debtReview = true; break;
      case '--predictive-skip': args.predictiveSkip = true; break;
    }
  }

  return args;
}

// ── Main ─────────────────────────────────────────────────────────────────────

// Every flag parseArgs accepts. An unknown flag is refused rather than dropped: this CLI carries safety flags
// (--past-cap, --meta-override, --no-meta-review), and a typo of one would otherwise run the real round.
const KNOWN_FLAGS = [
  '--max-rounds', '--past-cap', '--no-meta-review', '--meta-override', '--skip-gemini', '--scope', '--base',
  '--exclude-paths', '--files', '--passes', '--no-tools', '--strict-lint', '--dry-run', '--debt-review',
  '--predictive-skip',
];

async function main() {
  const rawArgs = process.argv.slice(2);
  try {
    assertKnownFlags(rawArgs, KNOWN_FLAGS, { cli: 'audit-loop', from: 2 });
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); await finishAndExit(2); return; }
    throw err;
  }
  const args = parseArgs(rawArgs);

  if (!args.mode || !args.planFile) {
    console.error('Usage: node scripts/audit-loop.mjs <code|plan> <plan-file> [options]');
    console.error('');
    console.error('Options:');
    console.error('  --max-rounds <n>        Max audit rounds (default: min(4, soft cap): plan 3, code 4; soft cap plan 3 / code 6, absolute 5 / 8)');
    console.error('  --past-cap "<reason>"    Required with --max-rounds above the soft cap; recorded on the run');
    console.error('  --skip-gemini           Skip Step 7 (Gemini final review)');
    console.error('  --scope <diff|plan|full> Audit scope (default: diff)');
    console.error('  --base <ref>            Git base ref for diff (default: HEAD~1)');
    console.error('  --exclude-paths <globs> Comma-separated glob patterns to exclude');
    console.error('  --files <list>          Comma-separated explicit file list');
    console.error('  --passes <list>         Comma-separated pass names');
    console.error('  --no-tools              Skip static analysis pre-pass');
    console.error('  --strict-lint           Count tool findings in verdict');
    process.exit(1);
  }

  if (!fs.existsSync(args.planFile)) {
    console.error(`${R}Plan file not found:${X} ${args.planFile}`);
    process.exit(1);
  }

  // Round cap: --max-rounds is strict (no parseInt coercion), defaults per mode, and anything above the soft cap needs
  // --past-cap — refused at STARTUP, not mid-loop. A child round that exits CAPPED stops the loop (see the run below).
  const capsForMode = AUDIT_ROUND_CAPS[args.mode];
  const maxRoundsRes = parseRoundFlag(rawArgs, '--max-rounds', Math.min(4, capsForMode?.soft ?? 4));
  if (!maxRoundsRes.ok) { console.error(`${R}${maxRoundsRes.error}${X}`); process.exit(1); }
  args.maxRounds = maxRoundsRes.value;
  const startCap = validateAuditRound({ mode: args.mode, round: args.maxRounds, pastCapReason: readFlagValue(rawArgs, '--past-cap').present ? (args.pastCap ?? '') : null });
  if (!startCap.ok) { console.error(`${R}[${startCap.code}]${X} --max-rounds ${args.maxRounds}: ${startCap.error}`); process.exit(startCap.exitCode); }

  // Step 0 — Pre-flight checks
  banner(`AUDIT LOOP — ${args.mode.toUpperCase()} — Pre-flight`);

  // Check deps
  try {
    execFileSync('node', ['scripts/check-deps.mjs'], { stdio: 'inherit', timeout: 30000 });
  } catch {
    console.error(`${R}Pre-flight checks failed${X}. Fix issues above and retry.`);
    process.exit(1);
  }

  // Ensure .audit/ directory exists for ledger persistence
  // Transcripts whose durable mirror failed. Collected during the run and
  // reported as a non-zero exit at the very end — see the write site below.
  const nonDurableTranscripts = [];
  const auditDir = path.resolve('.audit');
  if (!fs.existsSync(auditDir)) {
    fs.mkdirSync(auditDir, { recursive: true });
  }

  const sid = `audit-${Date.now()}`;
  const outDir = path.resolve('.audit');
  const ledgerFile = path.resolve(outDir, 'session-ledger.json');

  banner(`AUDIT LOOP — ${args.mode.toUpperCase()} — Starting\n  Plan: ${args.planFile} | Max ${args.maxRounds} rounds | SID: ${sid}`);

  // Plan audit mode — simpler loop
  if (args.mode === 'plan') {
    const outFile = path.join(outDir, `${sid}-plan-result.json`);
    const auditArgs = ['--out', outFile];
    if (args.scope) auditArgs.push('--scope', args.scope);

    // Plan audits: run openai-audit.mjs plan (not code)
    const planArgs = ['scripts/openai-audit.mjs', 'plan', args.planFile, ...auditArgs];
    try {
      execFileSync('node', planArgs, { stdio: 'inherit', timeout: 300000 });
    } catch (err) {
      console.error(`${R}Plan audit failed${X}: ${err.message?.slice(0, 200)}`);
      process.exit(1);
    }

    console.log(`\n${G}Plan audit complete${X}. Results: ${outFile}`);
    // Skip Gemini for plan audits (it's designed for code transcripts)
    return;
  }

  // Code audit mode — full multi-round loop
  let round = 1;
  let changedFiles = [];
  let stableCount = 0;
  let priorHashes = new Set();
  const roundResults = [];

  // Run-unification (WS1 Phase 1d): the orchestrator mints ONE run_id and
  // threads it to every round's openai-audit invocation. recordRunStart reuses
  // the row on rounds 2+ (idempotent reuse-probe), so all rounds of one audit
  // share a single audit_runs row instead of inserting one per invocation.
  // Cloud-off → the id is simply unused (recordRunStart no-ops). A purely local
  // uuid needs no cloud. (docs/plans/determinism-follow-ups.md §1.2/§1.3b)
  const auditRunId = randomUUID();

  while (round <= args.maxRounds) {
    const outFile = path.join(outDir, `${sid}-r${round}-result.json`);
    const stderrFile = path.join(outDir, `${sid}-r${round}-stderr.log`);

    // Build audit args — thread the unified run_id every round (Phase 1d)
    // `--session-id` is the loop's own `sid` (the `--out` filename stem), NOT `results._sid` (a per-process debt
    // run id): the store keys the rounds of one audit on it, and a flag that disagrees with the path is refused.
    const auditArgs = ['--out', outFile, '--round', String(round), '--run-id', auditRunId, '--session-id', sid];
    if (round >= 2) {
      auditArgs.push('--ledger', ledgerFile);


      // Generate diff
      const diffFile = path.join(outDir, `${sid}-diff.patch`);
      try {
        const baseRef = args.base || 'HEAD~1';
        const diff = run('git', ['diff', baseRef], { ignoreError: true });
        fs.writeFileSync(diffFile, diff || '');
        auditArgs.push('--diff', diffFile);
      } catch { /* no diff available */ }

      if (changedFiles.length > 0) {
        auditArgs.push('--changed', changedFiles.join(','));
      }
    }
    if (args.scope) auditArgs.push('--scope', args.scope);
    if (args.base) auditArgs.push('--base', args.base);
    if (args.excludePaths) auditArgs.push('--exclude-paths', args.excludePaths);
    if (args.files) auditArgs.push('--files', args.files);
    if (args.passes) auditArgs.push('--passes', args.passes);
    if (args.noTools) auditArgs.push('--no-tools');
    if (args.strictLint) auditArgs.push('--strict-lint');
    if (args.pastCap && capsForMode && round > capsForMode.soft) auditArgs.push('--past-cap', args.pastCap);
    if (args.noMetaReview) auditArgs.push('--no-meta-review');
    // --meta-override answers ONE honoured early stop (code round 4), so it is forwarded only to that round.
    if (args.metaOverride != null && round === META_T2_ROUND) auditArgs.push('--meta-override', args.metaOverride);

    // Step 2 — Run audit
    banner(`ROUND ${round} — GPT-5.4 Audit`);
    const fullAuditArgs = ['scripts/openai-audit.mjs', 'code', args.planFile, ...auditArgs];
    // Display only, but faithful: an argument with spaces or shell metacharacters (a free-text --meta-override / --past-cap
    // reason) is single-quoted, so the printed command is the argument list that actually runs.
    const shown = fullAuditArgs.map((a) => (/^[\w./:,=@%+-]+$/.test(a) ? a : `'${String(a).replace(/'/g, "'\\''")}'`));
    process.stderr.write(`${D}$ node ${shown.join(' ')}${X}\n`);

    try {
      execFileSync('node', fullAuditArgs, { stdio: 'inherit', timeout: 600000 });
    } catch (err) {
      // A cap stop is a human call, never a retry: stop the whole loop and carry the code out.
      if (err?.status === EXIT_CAPPED) {
        console.error(`
${R}Round ${round} stopped at the round cap${X} — read the structural-or-stop card above. Not retrying.`);
        await finishAndExit(EXIT_CAPPED);
      }
      console.error(`${Y}Round ${round} audit exited with errors${X} — checking results...`);
    }

    const results = parseResults(outFile);
    if (!results) {
      console.error(`${R}No results from round ${round}${X}`);
      break;
    }

    const counts = countFindings(results);
    roundResults.push({ round, counts, file: outFile });

    // Capture SID from R1 for R2+ session manifest lookup

    // Show results card
    banner(`ROUND ${round} RESULTS — ${results.verdict || 'UNKNOWN'}\n  H:${counts.high} M:${counts.medium} L:${counts.low} | Total: ${counts.total}`);

    if (counts.failed) {
      const failedList = results._failed_passes || [];
      const total = results._passes_total;
      const denom = Number.isFinite(total) ? `${failedList.length} of ${total}` : `${failedList.length}`;
      console.log(`  ${R}Round ${round} did not measure the change${X} — ${denom} pass(es) failed. `
        + 'The counts above are not evidence; this round cannot converge.');
      if (failedList.length > 0) console.log(`  ${D}${failedList.join('; ').slice(0, 300)}${X}`);
    }

    // Track finding stability via _hash
    const currentHashes = new Set((results.findings || []).map(f => f._hash).filter(Boolean));
    const newFindings = [...currentHashes].filter(h => !priorHashes.has(h));
    const resolved = [...priorHashes].filter(h => !currentHashes.has(h));

    if (round > 1) {
      console.log(`  New: ${newFindings.length} | Resolved: ${resolved.length} | Recurring: ${currentHashes.size - newFindings.length}`);
    }

    // Check convergence — skip stableCount increment when suppression was unavailable
    // (round can't be declared converged if we didn't have a valid ledger to suppress against)
    const suppressionUnavailable = results._executionMeta?.suppressionUnavailable === true;

    // A DEGRADED ledger is not the same failure as an absent one: suppression
    // still ran, just against a truncated ruling set. It does not gate
    // convergence (one permanently-malformed legacy entry would then block
    // every future round), but it must not read as a clean round either.
    const ledgerInvalidEntries = results._executionMeta?.ledgerInvalidEntryCount ?? 0;
    if (ledgerInvalidEntries > 0) {
      console.log(`  ${Y}Ledger degraded${X}: ${ledgerInvalidEntries} malformed entr${ledgerInvalidEntries === 1 ? 'y was' : 'ies were'} dropped — R${round} suppression ran on partial input.`);
    }

    if (isConverged(counts) && !suppressionUnavailable) {
      if (newFindings.length === 0 || round === 1) {
        stableCount++;
      } else {
        stableCount = 0; // New architectural findings reset stability
      }

      if (stableCount >= 1 || round >= args.maxRounds) {
        console.log(`\n${G}Converged${X} after ${round} round(s). H:${counts.high} M:${counts.medium}`);
        // A converged run that left changed source unaudited, or a wave that did not run, must not read as a full audit.
        for (const note of convergedBannerNotes(counts.coverage)) console.log(`${Y}  ${note}${X}`);
        // No `r2SkipReason` stamp here (removed 2026-09-07). Why the run stopped
        // is already recorded — durably and per-round — by
        // `durableWrite('audit.convergenceState')` in lib/audit/run-persistence.mjs,
        // whose `round_converged_after` / `rigor_pressure_round` / `rounds` are read
        // by the dashboard run viewer, the `AI-Gate` trailer verifier and the
        // `convergence_predict` outcome detector. That stamp asked the same question
        // with strictly less information, had zero readers, and had never once landed
        // (0 of 1,791 audit_runs rows across both stores, measured 2026-09-07).
        break;
      }
    }

    priorHashes = currentHashes;

    // Step 3 — Triage: show findings for human review
    console.log(`\nFindings requiring attention:`);
    for (const f of (results.findings || []).filter(f => f.severity === 'HIGH' || f.severity === 'MEDIUM')) {
      console.log(`  [${f.id}] ${f.severity} — ${f.category}: ${f.detail?.slice(0, 100)}`);
    }

    // In non-interactive mode, we can't do triage/fix — report and stop
    console.log(`\n${Y}Non-interactive mode${X}: Round ${round} complete.`);
    console.log(`Results written to: ${outFile}`);
    console.log(`Ledger: ${ledgerFile}`);

    if (round >= args.maxRounds) {
      console.log(`\n${Y}Max rounds (${args.maxRounds}) reached${X}`);
      break;
    }

    // Fix #1 + #5: Plateau detection — early stop when HIGH count stops decreasing.
    // Applies to code audits too (not just plan audits). Soft cap at round 3+.
    if (round >= 3) {
      const { plateau, consecutiveFlat } = detectPlateau(roundResults);
      if (plateau) {
        console.log(`\n${Y}PLATEAU_STOP${X} — HIGH count flat for ${consecutiveFlat} consecutive rounds.`);
        console.log(`${D}Override with --max-rounds ${round + 2} to continue.${X}`);
        break;
      }
    }

    round++;
  }

  // Step 8 — Debt Review (automatic when thresholds crossed or forced)
  try {
    const debtLedgerPath = path.resolve('.audit', 'tech-debt.json');
    const { readDebtLedger, debtLedgerExists } = await import('./lib/debt-ledger.mjs');
    // Either storage form (single file or per-entry directory) counts.
    if (debtLedgerExists(debtLedgerPath)) {
      const { findRecurringEntries, buildLocalClusters, findBudgetViolations } = await import('./lib/debt-review-helpers.mjs');

      const ledger = readDebtLedger({ ledgerPath: debtLedgerPath });
      const entries = ledger.entries || [];

      // Read session ledger meta for run counter
      const ledgerMeta = readLedgerMeta(ledgerFile);
      const forceDebtReview = args.debtReview || (ledgerMeta?.runsSinceDebtReview ?? 0) >= 10;

      if (entries.length >= 5 || forceDebtReview) {
        // Check thresholds: recurring items or file-level accumulation
        const recurring = findRecurringEntries(entries, 5);
        const clusters = buildLocalClusters(entries);
        const violations = findBudgetViolations(entries, ledger.budgets || {});

        const shouldReview = forceDebtReview || recurring.length >= 2 || clusters.length >= 2 || violations.length > 0;

        if (shouldReview) {
          const forceNote = forceDebtReview ? ' [FORCED]' : '';
          banner(`STEP 8 — Debt Review${forceNote}\n  Entries: ${entries.length} | Recurring (5+): ${recurring.length} | Clusters: ${clusters.length} | Budget violations: ${violations.length}`);

          // Try LLM review, fall back to local
          const debtOutFile = path.join(outDir, `${sid}-debt-review.md`);
          try {
            execFileSync('node', ['scripts/debt-review.mjs', '--out', debtOutFile, '--write-plan-doc', '--sort-by-age'], {
              stdio: 'inherit', timeout: 120000
            });
            console.log(`  Debt review: ${debtOutFile}`);
          } catch {
            // Fall back to local-only clustering
            try {
              execFileSync('node', ['scripts/debt-review.mjs', '--local-only', '--out', debtOutFile, '--sort-by-age'], {
                stdio: 'inherit', timeout: 30000
              });
              console.log(`  Debt review (local): ${debtOutFile}`);
            } catch (err2) {
              console.error(`  ${Y}Debt review failed${X}: ${err2.message?.slice(0, 100)}`);
            }
          }

          // Show top refactor candidates inline
          if (clusters.length > 0) {
            console.log(`\n  Top clusters:`);
            for (const c of clusters.slice(0, 3)) {
              console.log(`    [${c.kind}] ${c.title} — ${c.entries.length} entries`);
            }
          }
          if (recurring.length > 0) {
            console.log(`\n  Recurring items (appeared in 5+ audits):`);
            for (const r of recurring.slice(0, 5)) {
              console.log(`    ${r.topicId} — ${r.category?.slice(0, 60)} (${r.distinctRunCount ?? r.occurrences} runs)`);
            }
          }
        } else {
          process.stderr.write(`  [debt] ${entries.length} entries, no thresholds crossed — skipping review\n`);
        }
      }
    }
  } catch (err) {
    process.stderr.write(`  [debt-review] ${err.message?.slice(0, 100)} — non-blocking\n`);
  }

  // Step 7 — Gemini Final Review (MANDATORY unless skipped)
  if (!args.skipGemini) {
    const hasGemini = !!process.env.GEMINI_API_KEY;
    // ROUTE, not key: on an Azure work profile Claude is reachable through the
    // tenant's own endpoint with no ANTHROPIC_API_KEY set, and gating the
    // MANDATORY final review on the public var skipped it outright there.
    // `'sdk'`: the Claude final-review transport passes `system` AND `tools`,
    // so `final-review/providers.mjs` pins `backend:'sdk'` on both its routes.
    // The ambient gate said `true` on a keyless cli install, so the MANDATORY
    // review was attempted and failed on a missing ANTHROPIC_API_KEY instead of
    // reporting honestly that no reviewer route existed.
    // `claudeAvailability`, not the bare oracle: `isClaudeAvailableFor` THROWS
    // on an Azure profile whose endpoint is set but whose credential is missing
    // (pinned in tests/anthropic-pin-on-azure.test.mjs). This is an OPTIONAL
    // capability inside no try block, so on such an install the broken tenant
    // took the whole command down. Degrades with the reason named — never a
    // silent false, which would report a misconfigured route as an absent one.
    const claudeRoute = claudeAvailability('sdk');
    if (claudeRoute.error) process.stderr.write(`  [final-review] Claude route unusable: ${claudeRoute.error}\n`);
    const hasClaude = claudeRoute.available;

    if (hasGemini || hasClaude) {
      banner('STEP 7 — Final Review (Gemini/Claude Opus)');

      // Build transcript from all rounds — AFTER fixes are on disk so Gemini
      // reads current code state (not pre-fix). Shared with the skill-driven
      // CLI (`scripts/build-audit-transcript.mjs`) so both paths emit the same
      // artifact; a second assembler drifts from the reviewer's contract.
      const transcriptFile = path.join(outDir, `${sid}-transcript.json`);
      const roundData = roundResults.map(r => {
        // A dropped round makes the transcript LOOK complete while hiding a
        // round's findings from the final reviewer — never drop it silently.
        try { return readRoundResult(r.file); } catch (err) {
          process.stderr.write(`${Y}  [transcript] WARN: round ${r.round ?? '?'} excluded — ${err.message}${X}\n`);
          return null;
        }
      }).filter(Boolean);

      // Collect changed files from git (what was fixed since audit started)
      let changedSinceStart = [];
      try {
        const { execFileSync: efs } = await import('./lib/child-process.mjs');
        changedSinceStart = efs('git', ['diff', '--name-only', 'HEAD~1'], {
          encoding: 'utf-8', timeout: 5000
        }).trim().split('\n').filter(Boolean);
      } catch { /* git not available or no changes */ }

      const transcript = buildAuditTranscript({
        rounds: roundData,
        auditMode: 'code',
        changedFiles: changedSinceStart,
      });
      fs.writeFileSync(transcriptFile, JSON.stringify(transcript, null, 2));
      // Mirror into the MAIN checkout's durable archive. `.audit/` is
      // gitignored, so in a linked worktree this file dies with the worktree —
      // and transcripts are the campaigns' only replayable input (plan:
      // docs/plans/audit-transcript-durability.md).
      //
      // DEFERRED, not swallowed: the failure is remembered and reported as a
      // non-zero exit AFTER the run finishes, rather than aborting here. The
      // transcript two lines below is the final gate's input, so throwing now
      // would destroy N rounds of paid work to protect one file that is still
      // on disk — while a warning alone would let automation read the run as
      // clean. Finishing the run AND failing the process is the only option
      // that gives up neither.
      const transcriptArchive = archiveTranscript(transcriptFile);
      process.stderr.write(`${formatArchiveOutcome(transcriptFile, transcriptArchive)}\n`);
      if (transcriptArchive.volatile && isArchiveFailure(transcriptArchive)) {
        nonDurableTranscripts.push(transcriptFile);
      }

      const geminiOutFile = path.join(outDir, `${sid}-gemini-result.json`);
      const provider = hasGemini ? 'gemini' : 'anthropic';
      const geminiArgs = [
        'scripts/gemini-review.mjs', 'review',
        args.planFile, transcriptFile,
        '--out', geminiOutFile,
        '--provider', provider,
        // `--run-id` is what ARMS the final reviewer's cloud write: without it
        // `runShadowAndPersist` returns early and silently, so gemini_verdict,
        // final_review_model and the shadow token/latency telemetry are all
        // simply never recorded. This orchestrator already passes the same id
        // to the GPT audit above (auditRunId is the audit_runs.id), so omitting
        // it here left the run row half-written for every automated audit.
        '--run-id', auditRunId,
      ];

      try {
        execFileSync('node', geminiArgs, { stdio: 'inherit', timeout: 300000 });
        const geminiResult = parseResults(geminiOutFile);
        if (geminiResult) {
          banner(`FINAL REVIEW — ${geminiResult.verdict || 'UNKNOWN'} (gate: ${geminiResult.gateDisposition || 'n/a'})\n  ${geminiResult._gate?.label ?? `Provider: ${provider}`}${geminiResult._gate?.independenceNote ? ` — ${geminiResult._gate.independenceNote}` : ''}\n  New findings: ${(geminiResult.new_findings || []).length}\n  Wrongly dismissed: ${(geminiResult.wrongly_dismissed || []).length}`);
        }
      } catch (err) {
        console.error(`${Y}Final review failed${X}: ${err.message?.slice(0, 200)}`);
        console.error('This is non-blocking — audit results are still valid.');
      }
    } else {
      console.log(`\n${Y}Step 7 skipped${X}: no GEMINI_API_KEY or ANTHROPIC_API_KEY`);
    }
  }

  // Step 8.5 — Meta-assessment (every N runs)
  try {
    const { shouldRunAssessment } = await import('./meta-assess.mjs');
    const { shouldRun, runsSinceLastAssessment } = shouldRunAssessment();
    if (shouldRun) {
      banner('META-ASSESSMENT — Loop Performance Review');
      const assessOutFile = path.join(outDir, `${sid}-meta-assessment.md`);
      try {
        execFileSync('node', ['scripts/meta-assess.mjs', '--force', '--out', assessOutFile], {
          stdio: 'inherit', timeout: 120000
        });
        console.log(`  Assessment: ${assessOutFile}`);
      } catch (err) {
        console.error(`  ${Y}Meta-assessment failed${X}: ${err.message?.slice(0, 100)}`);
      }
    } else {
      process.stderr.write(`  [meta-assess] Not due (${runsSinceLastAssessment} runs since last)\n`);
    }
  } catch (err) {
    process.stderr.write(`  [meta-assess] ${err.message?.slice(0, 80)} — non-blocking\n`);
  }

  // Summary
  banner('AUDIT LOOP COMPLETE');
  console.log(`  Rounds: ${roundResults.length}`);
  for (const r of roundResults) {
    console.log(`  R${r.round}: H:${r.counts.high} M:${r.counts.medium} L:${r.counts.low} → ${r.file}`);
  }
  console.log(`  Ledger: ${ledgerFile}`);
  console.log(`  Artifacts: ${outDir}/${sid}-*`);

  // The deferred archive failure, collected at the transcript write above. The
  // run is complete and every artifact is on disk — but a transcript that lives
  // only in a removable worktree is not durable, and a green exit would tell
  // automation otherwise.
  if (nonDurableTranscripts.length > 0) {
    console.error(
      `\n  ${R}NOT DURABLE${X}: ${nonDurableTranscripts.length} transcript(s) could not be mirrored to`
      + ' the main checkout and will be LOST when this worktree is removed:',
    );
    for (const t of nonDurableTranscripts) console.error(`    ${t}`);
    console.error('  Fix the archive path and re-run `npm run audit:transcripts:harvest`.');
    process.exitCode = 1;
  }
}

// Test seam + CLI entry guard, same idiom as extract.mjs / gemini-review.mjs.
// `countFindings` and `isConverged` decide whether a round counts as evidence,
// and until this guard existed importing this module to test that decision
// would have started a real audit loop.
export { countFindings, isConverged, convergedBannerNotes };

if (isInvokedAsScript(import.meta.url)) {
  main().catch(err => {
    console.error(`${R}Audit loop failed${X}: ${err.message}`);
    process.exit(1);
  });
}
