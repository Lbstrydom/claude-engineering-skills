#!/usr/bin/env node
/**
 * @fileoverview Deterministic /ux-lock runner (Determinism follow-ups WS2).
 *
 * `/ux-lock` AUTHORS a Playwright spec (creative — the model writes selectors
 * from the DOM contract / acceptance criteria). This CLI makes the RECORDING
 * deterministic: it executes the authored spec(s) and persists the run rows in
 * ONE call, replacing three model-remembered steps (run `npx playwright test`,
 * hand-parse the JSON, call the record-* CLIs) that left
 * `regression_spec_runs` / `plan_verification_*` empty or wrong when missed.
 *
 * Subcommands:
 *   spec   — run authored regression spec(s), record one regression_spec_runs
 *            row per spec_path (lock mode).
 *   verify — run a verify spec, map each test back to its criterion via the
 *            criterion_hash annotation, record plan_verification_run + items.
 *
 * Graceful: cloud off → run + print pass/fail, skip recording with a hint;
 * Playwright missing → exit 5; malformed/empty report on a non-zero exit →
 * hard-fail (exit 3, never a silent empty result).
 *
 * @module scripts/ux-lock-run
 */
import './lib/load-env.mjs';
import fs from 'node:fs';
import path from 'node:path';

import {
  runPlaywrightJson, flattenReport, statusToPassed, normalizeSpecPath,
  resolveRepoRoot, exitCodeForStatus, RUN_STATUS, RUN_CONTEXTS, mapCriteriaToItems,
} from './lib/playwright-runner.mjs';
import { parseAcceptanceCriteria } from './lib/plan-criteria-parser.mjs';
import { playwrightInstallHint } from './lib/package-manager.mjs';
import { emit, assertKnownFlags, ArgvError, finishAndExit } from './lib/cli-io.mjs';
import {
  initLearningStore, isCloudEnabled, resolveRepoForStoreResult,
  recordRegressionSpec, recordRegressionSpecRun,
  recordPlanVerificationRun, recordPlanVerificationItems,
} from './learning-store.mjs';
import {
  scanSpecClosure, resolveTestRoot, readAliasMapFromTsconfig, readPlaywrightTestDirs,
} from './lib/ux-lock/selector-policy.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';

const [subcommand, ...rest] = process.argv.slice(2);

/**
 * Every flag any subcommand of this CLI reads.
 *
 * Added 2026-08-12 (cross-skill-cli-integrity, shadow final review). This CLI
 * hand-rolled `opt`/`flag` with NO name validation, so a typo was silently
 * dropped — and the flags it drops are not cosmetic: a mistyped
 * `--strict-selector` (singular) left `scanSelectorPolicy` in warn mode, so the
 * run reported success with unjustified selector violations instead of exiting
 * 6. That is precisely the `--dry-runn` failure `assertKnownFlags` was written
 * for in cross-skill.mjs, one file over, in a command that had just been given
 * an honest `recorded` field — a truthful result computed from a silently
 * wrong request.
 */
const KNOWN_FLAGS = [
  '--alias', '--commit', '--no-register', '--plan', '--plan-id', '--run-context',
  '--source-kind', '--spec', '--specs', '--strict-selectors', '--test-root', '--url',
  '--selfcheck-relocation', '--help',
];

/**
 * The value for a single validated flag occurrence at index `i` in `argv`, or
 * `null`. Pure and exported for direct testing — `opt()` itself closes over
 * module-scope `rest` and calls `fail()` (which exits the process), so the
 * value-selection logic that actually varies is isolated here.
 *
 * A flag-shaped next token is not this flag's value (final-review-credit-queue
 * fp 174b3e43) — `--test-root --strict-selectors` must not silently bind
 * `--strict-selectors` as the test-root path, matching cli-io.mjs's `argOption`.
 */
export function valueAfterFlagAt(argv, i) {
  if (i === undefined) return null;
  const next = argv[i + 1];
  return next !== undefined && !next.startsWith('--') ? next : null;
}

/**
 * Read a scalar (single-value) option. `rest.indexOf` alone silently selects
 * the FIRST occurrence and never enforces cardinality — `--commit old --commit
 * new` used to resolve to `old` with no diagnostic (finding f38a0a34), which is
 * exactly the "accepted-then-ignored" shape this file's `assertKnownFlags`
 * guard was written to close for flag NAMES; this closes it for flag COUNT.
 * `--alias`, the one flag meant to repeat, goes through `optAll` instead and is
 * unaffected.
 */
function opt(name) {
  const flagName = `--${name}`;
  const indices = [];
  rest.forEach((a, i) => { if (a === flagName) indices.push(i); });
  if (indices.length > 1) {
    fail('BAD_INPUT', `--${name} was supplied ${indices.length} times — the effective value would depend on argument order. Pass it exactly once.`);
  }
  return valueAfterFlagAt(rest, indices[0]);
}
export function valuesAfterFlag(argv, flagName) {
  const out = [];
  argv.forEach((a, i) => {
    const v = a === flagName ? valueAfterFlagAt(argv, i) : null;
    if (v != null) out.push(v);
  });
  return out;
}
function optAll(name) {
  return valuesAfterFlag(rest, `--${name}`);
}
function flag(name) {
  return rest.includes(`--${name}`);
}

/** Thrown, not exited: a synchronous exit drops whatever a piped stdout has not flushed. The dispatch catch drains. */
class CliExit extends Error {
  constructor(exitCode) { super('cli exit'); this.exitCode = exitCode; }
}

function fail(code, message, exitCode = 2) {
  emit({ ok: false, error: { code, message } });
  throw new CliExit(exitCode);
}

/** Resolve the cloud repo row id, or null when cloud is off / unresolved. */
/**
 * Resolve the repo scope for recording, REPORTING an outage rather than hiding
 * one behind a null.
 *
 * `resolveRepoForStore` returns null for cloud-off, genuinely-unresolved AND a
 * thrown DB error alike, and this command's contract reads a null `repoId` as
 * "recording is intentionally unavailable". So a broken store looked exactly
 * like a deliberately-disabled one: the Playwright specs ran, their results were
 * never written, and the envelope said so in the same words it uses for a
 * correctly unconfigured machine.
 *
 * Logging to stderr and still returning a bare null was NOT enough — the audit
 * was right about that. The distinction has to reach the RESULT the caller
 * emits, or the consumer still cannot tell the two apart.
 *
 * @returns {Promise<{repoId: string|null, identityFailed: boolean, error: string|null}>}
 */
async function resolveRepoScopeForRun() {
  const ref = await resolveRepoForStoreResult({}).catch(
    (err) => ({ kind: 'error', error: err?.message ?? String(err) }),
  );
  if (ref.kind === 'error') {
    process.stderr.write(
      `  [ux-lock-run] repo identity lookup FAILED (${ref.error}) — this is a store outage, `
      + 'not an unconfigured store; spec runs will NOT be recorded for this invocation\n',
    );
    return { repoId: null, identityFailed: true, error: ref.error };
  }
  return {
    repoId: ref.kind === 'resolved' ? ref.repoRowId : null,
    identityFailed: false,
    error: null,
  };
}

// ── selector-policy lint (plan: docs/plans/ux-lock-selector-policy.md) ──────

/**
 * Scan spec files (plus their local-helper import closure) for selector-policy
 * violations. Fail-closed on unreadable files / unresolvable closure imports.
 * Warn by default; `--strict-selectors` exits 6 on unjustified violations.
 *
 * Returns { counts: Map<absPath, number>, total, scannedFiles }.
 * The tracker map is keyed by the SPEC file — closure violations attribute to
 * the importing spec (per-spec-row attribution, Gemini-R3-G1).
 */
function scanSelectorPolicy(specFiles, {
  repoRoot, strict, phase,
  // Explicit inputs (audit R3-M7): callers pass CLI state in rather than the
  // helper reaching into ambient opt()/optAll() — keeps the scan wrapper pure
  // over its arguments.
  testRootFlag = opt('test-root'),
  aliasArgs = optAll('alias'),
}) {
  const aliasMap = buildAliasMap(repoRoot, aliasArgs);
  const configTestDirs = readPlaywrightTestDirs(repoRoot);
  const counts = new Map();
  let total = 0;
  let justifiedTotal = 0;
  const allViolations = [];
  const allStale = [];
  const allAliases = [];
  const failures = [];
  let scannedFiles = 0;

  for (const specFile of specFiles) {
    const abs = path.resolve(repoRoot, specFile);
    const testRoot = resolveTestRoot(abs, { flag: testRootFlag, configTestDirs, repoRoot });
    const r = scanSpecClosure(abs, { testRoot, aliasMap });
    scannedFiles += r.files.length;
    counts.set(abs, r.violations.length);
    total += r.violations.length;
    justifiedTotal += r.justifiedCount;
    allViolations.push(...r.violations);
    allStale.push(...r.staleMarkers);
    allAliases.push(...r.unresolvedAliases);
    failures.push(...r.failures);
  }

  // Fail-closed: an unreadable spec or unresolvable closure import means the
  // scan did NOT cover what Playwright will execute — never report clean.
  if (failures.length > 0) {
    for (const f of failures) process.stderr.write(`  [selector-policy] FAIL-CLOSED (${f.reason}): ${f.file}\n`);
    fail('SELECTOR_SCAN_INCOMPLETE', `selector-policy scan could not cover ${failures.length} file(s) — see stderr`, 2);
  }
  if (scannedFiles === 0) {
    fail('SELECTOR_SCAN_EMPTY', 'selector-policy scan resolved zero files — refusing to report "0 violations" for scanning nothing', 2);
  }

  if (allViolations.length || allStale.length || allAliases.length) {
    process.stderr.write(`  ── SELECTOR POLICY (${phase}) ─ ${allViolations.length} unjustified violation(s), ${justifiedTotal} justified, ${allStale.length} stale marker(s) ──\n`);
    for (const v of allViolations) {
      process.stderr.write(`  [selector-policy] ${v.class} ${path.relative(repoRoot, v.file)}:${v.line}  ${v.snippet}\n`);
    }
    for (const s of allStale) {
      process.stderr.write(`  [selector-policy] stale-marker ${path.relative(repoRoot, s.file)}:${s.line} — ${s.reason}\n`);
    }
    for (const a of allAliases) {
      process.stderr.write(`  [selector-policy] unresolved-alias-import ${path.relative(repoRoot, a.file)}:${a.line} '${a.specifier}' — pass --alias ${a.specifier.split('/')[0]}/=<dir> to resolve (not counted)\n`);
    }
    process.stderr.write('  [selector-policy] ladder: getByRole > getByLabel/Placeholder > getByText > getByTestId > justified CSS (// selector-policy: structural — <reason>)\n');
  }

  if (strict && total > 0) {
    fail('SELECTOR_POLICY_STRICT', `${total} unjustified selector-policy violation(s) with --strict-selectors`, 6);
  }
  // Strict = "prove the spec clean": an UNRESOLVED alias might be an app import
  // the scan couldn't see, so strict mode refuses it (configure --alias or
  // tsconfig paths). Warn mode keeps the non-counting warning — fail-closed
  // there would break legitimate alias suites (plan Gemini-R1-G2 + audit R1-H6).
  if (strict && allAliases.length > 0) {
    fail('SELECTOR_POLICY_UNRESOLVED_ALIAS', `${allAliases.length} unresolved alias import(s) under --strict-selectors — configure --alias prefix=dir (or tsconfig paths) so the scan can prove them clean`, 6);
  }
  return { counts, total, scannedFiles };
}

function buildAliasMap(repoRoot, aliasArgs = optAll('alias')) {
  const map = readAliasMapFromTsconfig(repoRoot) || {};
  for (const kv of aliasArgs) {
    const eq = kv.indexOf('=');
    if (eq <= 0) { process.stderr.write(`  [selector-policy] ignoring malformed --alias '${kv}' (want prefix=dir)\n`); continue; }
    map[kv.slice(0, eq)] = path.resolve(repoRoot, kv.slice(eq + 1));
  }
  return Object.keys(map).length ? map : null;
}

// ── spec subcommand (lock mode) ─────────────────────────────────────────────

async function cmdSpec() {
  const specArg = opt('spec');
  const specsArg = opt('specs');
  const commit = opt('commit');
  const url = opt('url');
  // Must satisfy the regression_spec_runs run_context CHECK constraint —
  // an invalid value silently dropped the row ('ux-lock' was never allowed).
  // RUN_CONTEXTS is the shared constant mirroring that DB CHECK.
  const runContext = opt('run-context') || 'manual';
  if (!RUN_CONTEXTS.includes(runContext)) {
    process.stderr.write(`  [ux-lock-run] invalid --run-context '${runContext}' — allowed: ${RUN_CONTEXTS.join(', ')}\n`);
    await finishAndExit(2);
    return;
  }
  const sourceKind = opt('source-kind') || 'manual';
  const noRegister = flag('no-register');

  const specPaths = [specArg, specsArg].filter(Boolean);
  if (specPaths.length === 0) {
    return fail('BAD_INPUT', '--spec <path> (or --specs <glob>) is required');
  }
  const repoRoot = resolveRepoRoot();
  const strictSelectors = flag('strict-selectors');

  // Selector-policy pre-run scan on exact --spec paths (a --specs GLOB is
  // expanded by Playwright, so glob-matched files are reconciled POST-run from
  // the report's executed set — scanner coverage ≡ executed set either way).
  // Under --strict-selectors a pre-run violation blocks before Playwright runs.
  // Strict + glob is REFUSED (audit R2-M4 ruling): strict's contract is "no
  // spec executes before enforcement", and the runner cannot pre-resolve
  // Playwright's glob semantics faithfully — so it fails closed as unverified
  // rather than letting a prohibited spec run first. Warn mode keeps the
  // post-run reconcile as coverage telemetry.
  if (strictSelectors && specsArg) {
    return fail('SELECTOR_STRICT_GLOB_UNRESOLVED',
      '--strict-selectors cannot pre-verify a --specs glob (Playwright owns its expansion) — pass explicit --spec path(s) under strict mode, or drop --strict-selectors for warn-mode telemetry', 2);
  }
  let policy = { counts: new Map(), total: 0 };
  if (specArg) {
    policy = scanSelectorPolicy([specArg], { repoRoot, strict: strictSelectors, phase: 'pre-run' });
  }
  const result = runPlaywrightJson({ specPaths, baseUrl: url, cwd: repoRoot });

  if (result.status === RUN_STATUS.PLAYWRIGHT_MISSING) {
    emit({ ok: false, status: result.status, error: { code: 'PLAYWRIGHT_MISSING', message: `Playwright not installed — run: ${playwrightInstallHint()}` } });
    await finishAndExit(exitCodeForStatus(result.status));
    return;
  }
  if (result.status !== RUN_STATUS.OK) {
    emit({ ok: false, status: result.status, error: { code: 'RUN_FAILED', message: result.error } });
    await finishAndExit(exitCodeForStatus(result.status));
    return;
  }

  // Group test results by repo-relative spec_path (plan §2.3 R2-M4).
  const tests = flattenReport(result.report);
  const bySpec = new Map();
  const orphans = [];
  // Filter the report to EXACT --spec paths only. A --specs GLOB is expanded by
  // Playwright, so the glob STRING must never enter `requested` (it matches no
  // concrete report file → every test dropped as an orphan, audit H4/H6). When
  // a glob is present — even ALONGSIDE an exact --spec (Gemini edge) — we skip
  // the exact filter entirely: the report is already scoped to what Playwright
  // ran, so accept every file and group by its real spec_path. `requested`
  // empty ⇒ no filter.
  const requested = specsArg
    ? new Set()
    : new Set([specArg].filter(Boolean).map(p => normalizeSpecPath(p, repoRoot)));
  // Report file paths are relative to the report's rootDir (Playwright emits
  // testDir-relative paths — bare basenames for a nested testDir), NOT the
  // repo root; resolving against repoRoot orphaned every test on such repos.
  const reportRootDir = result.report?.config?.rootDir || repoRoot;
  for (const t of tests) {
    const sp = normalizeSpecPath(path.resolve(reportRootDir, t.file), repoRoot);
    if (requested.size > 0 && !requested.has(sp)) { orphans.push(sp); continue; }
    if (!bySpec.has(sp)) bySpec.set(sp, []);
    bySpec.get(sp).push(t);
  }
  // A requested spec that produced no test results still gets a row (it ran).
  for (const sp of requested) if (!bySpec.has(sp)) bySpec.set(sp, []);

  // Post-run selector-policy reconcile: scan any EXECUTED spec file the
  // pre-run pass didn't cover (the --specs glob case). This keeps scanner
  // coverage ≡ executed set by construction; under --strict-selectors a
  // glob-discovered violation still fails the call (exit 6) after recording.
  const unscanned = [...bySpec.keys()]
    .map(sp => path.resolve(repoRoot, sp))
    .filter(abs => !policy.counts.has(abs));
  if (unscanned.length > 0) {
    const post = scanSelectorPolicy(unscanned, { repoRoot, strict: false, phase: 'post-run' });
    for (const [k, v] of post.counts) policy.counts.set(k, v);
    policy.total += post.total;
  }
  if (bySpec.size === 0 && policy.counts.size === 0) {
    return fail('SELECTOR_SCAN_EMPTY', 'no spec files were executed or scanned — refusing to report a clean run for nothing', 2);
  }

  await initLearningStore().catch(() => {});
  const cloud = await isCloudEnabled();
  const scope = cloud ? await resolveRepoScopeForRun() : { repoId: null, identityFailed: false, error: null };
  const repoId = scope.repoId;

  const specSummaries = [];
  let specRunPersistFailures = 0;
  let specRegisterFailures = 0;
  for (const [specPath, specTests] of bySpec) {
    const passed = specTests.length > 0 && specTests.every(t => statusToPassed(t.status).passed);
    const durationMs = specTests.reduce((s, t) => s + (t.durationMs || 0), 0);
    const summary = { specPath, tests: specTests.length, passed, durationMs };
    specSummaries.push(summary);

    if (!cloud) continue;
    // Auto-register safety (plan §2.3 R2-M3): recordRegressionSpec upserts by
    // (repo_id, spec_path) and REQUIRES sourceKind + description — supply both
    // or the register call no-ops. --no-register skips registration entirely.
    let specId = null;
    if (!noRegister) {
      // Discriminated since §2b F2: a failed registration is REPORTED, not read
      // as "no spec". Previously a DB outage and `--no-register` produced the
      // same `specId === null`, so the run row was silently skipped too and the
      // summary said nothing had needed recording.
      const specRes = await recordRegressionSpec(repoId, {
        sourceKind,
        specPath,
        description: `Regression spec ${path.basename(specPath)}`,
        commitSha: commit,
        assertionCount: specTests.length,
      });
      specId = specRes.ok ? specRes.specId : null;
      if (!specRes.ok) {
        specRegisterFailures += 1;
        process.stderr.write(`  [ux-lock-run] regression spec NOT registered (${specRes.reason}): ${specRes.message}\n`);
      }
    }
    if (specId) {
      const runRes = await recordRegressionSpecRun(specId, {
        commitSha: commit, passed, durationMs, runContext,
        // Per-spec attribution (this spec + its helper closure) — NEVER the
        // run-global total, which would inflate an N-spec suite ×N in the DB.
        selectorPolicyViolations: policy.counts.get(path.resolve(repoRoot, specPath)) ?? null,
      });
      // The writer reports its own outcome as of 2026-08-12; count what actually
      // failed so the `recorded` field below can stop being an alias for
      // "the store was configured".
      if (runRes && runRes.ok === false) specRunPersistFailures += 1;
    }
  }
  if (orphans.length) {
    process.stderr.write(`  [ux-lock-run] ${orphans.length} orphan test file(s) not in requested specs (spec-authoring smell): ${[...new Set(orphans)].join(', ')}\n`);
  }

  const allPassed = specSummaries.every(s => s.passed);
  emit({
    ok: true, mode: 'spec', cloud, runContext,
    specs: specSummaries, orphans: [...new Set(orphans)],
    selectorPolicyViolations: policy.total,
    // `recorded` used to be a bare alias for `cloud` — i.e. "a store is
    // CONFIGURED", asserted as "the runs were RECORDED". Every swallowed write
    // error, and every repo-identity outage, still reported `recorded: true`.
    // It now means what it says.
    recorded: cloud && !scope.identityFailed && specRunPersistFailures === 0 && specRegisterFailures === 0,
    specRunPersistFailures,
    // A spec whose REGISTRATION failed also skips its run row, so the two
    // counters answer different questions and folding them would hide the
    // first behind a zero in the second.
    specRegisterFailures,
    // A store OUTAGE and an unconfigured machine both leave `repoId` null and
    // skip recording; only this field separates them for the consumer.
    repoIdentityFailed: scope.identityFailed,
    hint: !cloud
      ? 'AUDIT_DB_URL unset — ran specs, skipped recording'
      : (scope.identityFailed
        ? `repo identity lookup FAILED (${scope.error}) — the store is configured but unreachable, so NOTHING was recorded; this is an outage, not disabled recording`
        : (specRegisterFailures > 0
          ? `${specRegisterFailures} regression spec(s) failed to REGISTER — their run rows were skipped too; see [learning] lines on stderr`
          : specRunPersistFailures > 0
            ? `${specRunPersistFailures} spec-run row(s) failed to persist — see [learning] lines on stderr`
            : undefined)),
  });
  if (strictSelectors && policy.total > 0) {
    // Glob-discovered (post-run) violations under --strict-selectors: the run
    // + recording happened, but the call still fails loudly.
    process.exit(6);
  }
  process.exit(exitCodeForStatus(RUN_STATUS.OK, { testsPassed: allPassed }));
}

// ── verify subcommand ───────────────────────────────────────────────────────

async function cmdVerify() {
  const planPath = opt('plan');
  const specArg = opt('spec');
  const commit = opt('commit');
  const url = opt('url');
  if (!planPath || !specArg) {
    return fail('BAD_INPUT', '--plan <plan.md> and --spec <verify-spec> are required');
  }
  let planMd;
  try { planMd = fs.readFileSync(path.resolve(planPath), 'utf8'); }
  catch (e) { return fail('BAD_INPUT', `cannot read --plan (${planPath}): ${e.message}`); }

  const { criteria } = parseAcceptanceCriteria(planMd);
  if (!criteria || criteria.length === 0) {
    return fail('NO_CRITERIA', `no acceptance criteria parsed from ${planPath} (is there a Section 9/10?)`);
  }

  const repoRoot = resolveRepoRoot();
  // Selector-policy scan (verify mode) — same ladder + lint as lock mode.
  // Pre-run + strict blocks before Playwright runs; verify's exit-0 report
  // contract is unchanged for criteria failures.
  const policy = scanSelectorPolicy([specArg], {
    repoRoot, strict: flag('strict-selectors'), phase: 'pre-run',
  });
  const result = runPlaywrightJson({ specPaths: [specArg], baseUrl: url, cwd: repoRoot });
  if (result.status === RUN_STATUS.PLAYWRIGHT_MISSING) {
    emit({ ok: false, status: result.status, error: { code: 'PLAYWRIGHT_MISSING', message: `Playwright not installed — run: ${playwrightInstallHint()}` } });
    await finishAndExit(exitCodeForStatus(result.status));
    return;
  }
  if (result.status !== RUN_STATUS.OK) {
    emit({ ok: false, status: result.status, error: { code: 'RUN_FAILED', message: result.error } });
    await finishAndExit(exitCodeForStatus(result.status));
    return;
  }

  // Resolve every EXPECTED criterion + collect orphan tests (plan §2.3 coverage
  // algorithm — extracted to a pure, unit-tested function).
  const tests = flattenReport(result.report);
  const { items, orphanTests } = mapCriteriaToItems(criteria, tests);
  if (orphanTests.length) {
    process.stderr.write(`  [ux-lock-run] ${orphanTests.length} test(s) had no matching expected criterion (not recorded as items): ${orphanTests.slice(0, 5).join('; ')}\n`);
  }

  await initLearningStore().catch(() => {});
  const cloud = await isCloudEnabled();
  const { envelope, exitCode } = await persistAndReportVerify({
    items, orphanTests, policyTotal: policy.total, cloud,
    // The plan id is resolved by the caller (plans table); pass via --plan-id when known.
    planId: opt('plan-id'), commit, url,
  });
  emit(envelope);
  // VERIFY is a REPORT, not a blocker — it exits 0 even when criteria fail (the
  // established /ux-lock verify contract). Non-zero is reserved for "could not
  // run" (PLAYWRIGHT_MISSING → 5, RUN_FAILED → 3, handled above) and for "ran,
  // but the report was NOT recorded" (VERIFY_PERSIST_FAILED_EXIT → 4).
  await finishAndExit(exitCode);
}

/**
 * Exit code for a verify run whose spec RAN and whose report was printed, but
 * whose persistence failed. Distinct from 3 (could not run), 5 (Playwright
 * missing) and 6 (strict selectors), so a caller can tell "the app failed its
 * criteria" (0 — a report) from "nothing durable was written" (4).
 */
export const VERIFY_PERSIST_FAILED_EXIT = 4;

/**
 * The ok/exit decision for verify's recording step. PURE.
 *
 * Upstream 512cf1c9: the items write failed on every multi-criterion run, its
 * result was discarded, and the command emitted `ok: true` + exit 0 — four
 * consecutive consumer runs looked successful while the per-criterion
 * time-series received nothing. An envelope reporting failure beside a 0 exit
 * is read as success by every caller checking `$?`, so a failed write is
 * `ok: false` AND non-zero. The two DOCUMENTED skips (cloud off, no
 * `--plan-id`) stay `ok: true` — they decline to record, they do not fail to.
 *
 * @param {{cloud: boolean, planId: string|null, runRes?: object|null, itemsRes?: object|null}} a
 * @returns {{ok: boolean, exitCode: number, persistFailed?: 'run'|'items', reason?: string, message?: string|null}}
 */
export function verifyPersistOutcome({ cloud, planId, runRes = null, itemsRes = null }) {
  if (!cloud || !planId) return { ok: true, exitCode: 0 };
  if (!runRes?.ok) {
    return {
      ok: false, exitCode: VERIFY_PERSIST_FAILED_EXIT, persistFailed: 'run',
      reason: runRes?.reason ?? 'write-failed', message: runRes?.message ?? null,
    };
  }
  if (!itemsRes?.ok) {
    return {
      ok: false, exitCode: VERIFY_PERSIST_FAILED_EXIT, persistFailed: 'items',
      reason: itemsRes?.reason ?? 'write-failed', message: itemsRes?.message ?? null,
    };
  }
  return { ok: true, exitCode: 0 };
}

/**
 * The post-run half of `verify`: record the run + its criterion items, and
 * build the complete JSON envelope and exit code. Extracted from `cmdVerify` so
 * the WIRING is testable — the defect was a discarded writer result, which a
 * test of the decision alone cannot see. The writers are injected (defaulting
 * to the real store writers); there is no production-only switch.
 *
 * @param {object} a
 * @param {Array<object>} a.items  criterion items from `mapCriteriaToItems`
 * @param {string[]} a.orphanTests
 * @param {number} a.policyTotal  selector-policy violation count
 * @param {boolean} a.cloud
 * @param {string|null} a.planId
 * @param {string|null} a.commit
 * @param {string|null} a.url
 * @param {{recordPlanVerificationRun: Function, recordPlanVerificationItems: Function}} [a.writers]
 * @returns {Promise<{envelope: object, exitCode: number}>}
 */
export async function persistAndReportVerify({
  items, orphanTests = [], policyTotal = 0, cloud, planId = null, commit = null, url = null,
  writers = { recordPlanVerificationRun, recordPlanVerificationItems },
}) {
  const passedCount = items.filter(i => i.passed).length;
  const failedCount = items.filter(i => !i.passed && i.errorMessage !== 'skipped').length;
  const skippedCount = items.filter(i => i.errorMessage === 'skipped').length;
  const durationMs = items.reduce((s, i) => s + (i.durationMs || 0), 0);
  // Three-way verdict beside pass/fail: a failure to run is not a broken criterion.
  const verdicts = { fixed: 0, still_broken: 0, inconclusive: 0 };
  for (const i of items) verdicts[i.verdict ?? 'inconclusive'] += 1;

  let runRes = null;
  let itemsRes = null;
  if (cloud && planId) {
    runRes = await writers.recordPlanVerificationRun({
      planId, commitSha: commit, url,
      totalCriteria: items.length, passedCount, failedCount, skippedCount,
      durationMs, runContext: 'ux-lock-verify',
      // One row per run → the run total is the correct granularity here.
      selectorPolicyViolations: policyTotal,
    });
    // Discriminated since §2b F2. A failed run insert used to yield `null`,
    // which silently skipped the per-criterion rows AND still emitted
    // `{ok:true, runId:null}`.
    if (!runRes?.ok) {
      process.stderr.write(`  [ux-lock-run] plan verification run NOT recorded (${runRes?.reason}): ${runRes?.message}\n`);
    } else {
      // A writer that THROWS is the same outcome as one that reports failure:
      // the rows were not written. Caught here so the report still prints.
      try {
        itemsRes = await writers.recordPlanVerificationItems(runRes.runId, planId, items);
      } catch (err) {
        itemsRes = { ok: false, inserted: 0, reason: 'write-threw', message: err?.message ?? String(err) };
      }
      if (!itemsRes?.ok) {
        process.stderr.write(`  [ux-lock-run] plan verification ITEMS NOT recorded (${itemsRes?.reason}) — the run row exists but has no criteria\n`);
      }
    }
  } else if (cloud) {
    process.stderr.write('  [ux-lock-run] no --plan-id — recorded nothing (plan_verification_* require a plan id)\n');
  }

  const outcome = verifyPersistOutcome({ cloud, planId, runRes, itemsRes });
  const envelope = {
    ok: outcome.ok, mode: 'verify', cloud,
    runId: runRes?.ok ? runRes.runId : null,
    ...(outcome.ok ? {} : {
      error: {
        code: 'PERSIST_FAILED',
        message: `verify ran but its ${outcome.persistFailed} write failed (${outcome.reason})`
          + `${outcome.message ? `: ${outcome.message}` : ''} — this report was NOT recorded`,
      },
      // `runId: null` alone cannot say WHY nothing was recorded — no --plan-id,
      // cloud off, or a failed insert all produced it. This names the third,
      // and which write it was.
      persistFailed: outcome.persistFailed,
    }),
    ...(itemsRes ? { itemsInserted: itemsRes.inserted ?? 0 } : {}),
    // The `skipped` column was missing, so the rows landed without it — a real
    // loss the writer reports; surfaced rather than read as a complete record.
    ...(itemsRes?.degraded ? { itemsDegraded: itemsRes.degraded } : {}),
    totalCriteria: items.length, passedCount, failedCount, skippedCount, verdicts,
    selectorPolicyViolations: policyTotal,
    orphanTests: orphanTests.length,
    items: items.map(i => ({ hash: i.criterionHash, severity: i.severity, passed: i.passed, verdict: i.verdict, ...(i.flaky ? { flaky: true } : {}), error: i.errorMessage })),
    hint: cloud ? undefined : 'AUDIT_DB_URL unset — ran spec, skipped recording',
  };
  return { envelope, exitCode: outcome.exitCode };
}

// ── dispatch ────────────────────────────────────────────────────────────────

async function main() {
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); process.exit(0); }
  // Refuse an unknown flag BEFORE any subcommand runs — a silently-dropped
  // `--strict-selectors` typo makes this command report success on a run it was
  // asked to gate.
  try {
    assertKnownFlags(process.argv, KNOWN_FLAGS, { cli: 'ux-lock-run.mjs' });
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); process.exit(2); }
    throw err;
  }
  if (subcommand === 'spec') return cmdSpec();
  if (subcommand === 'verify') return cmdVerify();
  process.stderr.write('Usage: node scripts/ux-lock-run.mjs <spec|verify> [options]\n'
    + '  spec   --spec <path> [--specs <glob>] [--commit <sha>] [--url <u>] [--run-context <ctx>] [--source-kind <k>] [--no-register]\n'
    + '  verify --plan <plan.md> --spec <verify-spec> [--plan-id <id>] [--commit <sha>] [--url <u>]\n'
    + '  selector-policy options (both): [--strict-selectors] [--test-root <dir>] [--alias prefix=dir]...\n'
    + '    lints spec + local-helper closure for unjustified structural selectors / app imports\n'
    + '    (warn by default; strict → exit 6; scan failure → exit 2, never a silent clean)\n');
  process.exit(2);
}

// `process.argv[1]` is undefined under `node --input-type=module -e`, which is
// how a test imports this module for its `valueAfterFlagAt` export — guard it,
// or importing the module for that export would run the whole CLI.
if (isInvokedAsScript(import.meta.url)) {
  main().catch(async (err) => {
    if (err instanceof CliExit) { await finishAndExit(err.exitCode); return; }
    process.stderr.write(`${err.stack || err.message}\n`); process.exit(3);
  });
}
