#!/usr/bin/env node
/**
 * @fileoverview arch:coverage-gate — the enforcement exit code for observed-
 * graph coverage, deliberately DOWNSTREAM of `arch:render`.
 *
 * Why a separate command rather than an exit code on render (§2.1.6, R3 H4):
 * `dashboard:setup` is `arch:refresh && arch:render && dashboard:build`, so a
 * non-zero render would abort the chain and the dashboard would NOT build
 * precisely when it has yellow to show. The gate must never be able to
 * suppress the artifact that displays the problem. So render always exits 0
 * and this owns the verdict.
 *
 * Wired into the pre-push `check`, NOT into `dashboard:setup`.
 *
 * Exit codes (matching visual-audit's convention):
 *   0 — verified / unknown, or enforce=false (report-only)
 *   2 — degraded / unverified under enforcement, or unusable config
 *   1 — tool error (unreadable envelope, bad JSON)
 *
 * Plan: docs/plans/observed-graph-coverage-honesty.md §2.1.6
 *
 * @module scripts/arch-coverage-gate
 */

import './lib/help-guard-run.mjs'; import './lib/load-env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { OBSERVED_FILE, ObservedDepsSchema } from './lib/observed-deps.mjs';
import { loadCoverageConfig } from './lib/symbol-index/domain-tagger.mjs';
import { assessMeasurementAge, coverageGateExitCode, GRAPH_STATUS } from './lib/symbol-index/graph-verdict.mjs';
import { log } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';

function main() {
  // AGENTS.md CLI smoke contract — proves imports survive relocation into a
  // consumer's scripts/.claude-skills/ tree.
  if (process.argv.includes('--selfcheck-relocation')) {
    console.log('OK');
    process.exit(0);
  }

  const repoRoot = path.resolve(process.cwd());
  const envelopePath = path.join(repoRoot, OBSERVED_FILE);

  // The config is read with a COLLECTING warn callback, not the default
  // stderr one. §2.1.4 "BINDING ON PHASE 4": graceful degradation is right
  // for arch:render (a malformed domain-map must not take down the artifact
  // that shows the problem) but is a hole in the GATE. `enforce: "true"` — a
  // string — parses as invalid, falls back to enforce:false, and hands back a
  // gate that reports success while enforcing nothing. Green without having
  // checked anything, one typo away. So the gate refuses to run on a config
  // it could not parse cleanly.
  //
  // But ONLY on `invalid` warnings (Cluster B final gate, HIGH). `unknown`
  // exists precisely so a consumer on an older sync survives a newer schema
  // key; treating it as fatal would turn the forward-compat mechanism into
  // the breakage it was built to prevent — every consumer's CI failing the
  // moment someone adds a key upstream.
  const configWarnings = [];
  const config = loadCoverageConfig(repoRoot, (m, kind) => {
    if (kind === 'unknown') log(`arch:coverage-gate: note — ${m} (forward-compat; not fatal)`);
    else configWarnings.push(m);
  });
  if (configWarnings.length > 0) {
    log('arch:coverage-gate: FAILED — the coverage config did not parse cleanly.');
    log('  A gate cannot enforce a policy it had to guess at. Fix these, then re-run:');
    for (const w of configWarnings) log(`    · ${w}`);
    process.exit(2);
  }

  if (!fs.existsSync(envelopePath)) {
    // Not a gate failure BY DEFAULT: a repo that has never rendered has nothing
    // to judge, and failing here would block first-time consumers for a
    // non-problem. That leniency is correct for "never rendered" and wrong for
    // "the envelope should be here and isn't" — in a sandboxed pre-push run the
    // envelope is copied in deliberately, so its absence means the sandbox was
    // built wrong, and exiting 0 would be a gate reporting success having read
    // nothing. Callers that KNOW an envelope should exist opt into the strict
    // reading; the default is unchanged for every existing consumer.
    if ((process.env.ARCH_COVERAGE_REQUIRE_ENVELOPE ?? '').trim() === '1') {
      log(`arch:coverage-gate: FAILED — ${OBSERVED_FILE} is absent but ARCH_COVERAGE_REQUIRE_ENVELOPE=1.`);
      log('  The caller asserted an envelope would be present, so this is a broken');
      log('  invocation, not an unrendered repo. Refusing to report a coverage');
      log('  verdict for a graph that was never read.');
      process.exit(2);
    }
    log(`arch:coverage-gate: no ${OBSERVED_FILE} — run \`npm run arch:render\` first (skipping)`);
    process.exit(0);
  }

  let envelope;
  try {
    envelope = ObservedDepsSchema.parse(JSON.parse(fs.readFileSync(envelopePath, 'utf-8')));
  } catch (err) {
    log(`arch:coverage-gate: could not read ${OBSERVED_FILE} — ${err.message}`);
    process.exit(1);   // tool error, not a verdict
  }

  // A pre-feature envelope has no `coverage` block. That is `unknown`, which
  // does NOT fail the gate — we cannot fault a repo for a measurement that
  // did not exist when it rendered. It also must never read as `verified`.
  //
  // …but ARCH_COVERAGE_REQUIRE_ENVELOPE=1 means the caller asserted a MEANINGFUL
  // envelope would be here, and `unknown` is precisely "no coverage was
  // measured". Checking existsSync alone left the flag half-done: a truncated or
  // pre-feature envelope satisfied it and then exited 0 having judged nothing —
  // the same shape of hole the flag was added to close (sandbox-honesty rule,
  // scripts/prepush-check.mjs fileoverview). Presence is not evidence; content is.
  const strictEnvelope = (process.env.ARCH_COVERAGE_REQUIRE_ENVELOPE ?? '').trim() === '1';
  if (strictEnvelope && !envelope.coverage?.verdict) {
    log(`arch:coverage-gate: FAILED — ${OBSERVED_FILE} carries no coverage verdict but ARCH_COVERAGE_REQUIRE_ENVELOPE=1.`);
    log('  The envelope exists but was rendered without a coverage measurement,');
    log('  so there is nothing to judge. Re-run `npm run arch:render` with a');
    log('  build that emits the coverage block.');
    process.exit(2);
  }

  const verdict = envelope.coverage?.verdict
    ?? { status: GRAPH_STATUS.UNKNOWN, reason: 'not_measured' };
  // A PRESENT verdict of `unknown` (stale, not measured, malformed) is the same
  // "nothing was judged" as a missing one.
  if (strictEnvelope && verdict.status === GRAPH_STATUS.UNKNOWN) {
    log(`arch:coverage-gate: FAILED — the coverage verdict is UNKNOWN (${verdict.reason}) but ARCH_COVERAGE_REQUIRE_ENVELOPE=1.`);
    log('  Nothing was judged. Re-run `npm run arch:refresh && npm run arch:render`.');
    process.exit(2);
  }

  // A verdict is a statement about the graph that was MEASURED, and `arch:render` reuses an envelope it did not
  // re-extract: the pre-push sandbox read one dated 63 days earlier and printed VERIFIED. Age is judged on the
  // measurement's own `measuredAt`, never on the file's mtime (a copy resets mtime and keeps the stale content).
  // Only a PRESENT coverage block carries a measurement to age. A legacy envelope has none: that is `unknown`
  // (handled by the verdict path and by ARCH_COVERAGE_REQUIRE_ENVELOPE above), never a staleness failure.
  const age = envelope.coverage
    ? assessMeasurementAge({ measuredAt: envelope.coverage.measuredAt })
    : { state: 'fresh', ageDays: 0, measuredAt: null, maxAgeDays: 0 };
  const ageLabel = age.state === 'unmeasured'
    ? 'measuredAt is future-dated (an undated or unparseable stamp is refused earlier, by the envelope schema, with exit 1)'
    : `measured ${age.measuredAt} (${age.ageDays.toFixed(1)} days old, bound ${age.maxAgeDays})`;
  if (age.state !== 'fresh' && config.enforce) {
    log(`arch:coverage-gate: FAILED — the coverage measurement is ${age.state === 'stale' ? 'STALE' : 'UNMEASURED'}: ${ageLabel}.`);
    log('  Under enforcement an old or undated measurement never passes: it describes a graph that may no longer exist.');
    log('  Refresh it on the default branch: `npm run arch:refresh && npm run arch:render`.');
    process.exit(2);
  }
  if (age.state !== 'fresh') {
    log(`arch:coverage-gate: note — ${age.state === 'stale' ? 'stale' : 'unmeasured'} measurement (${ageLabel}); this would FAIL under enforcement`);
  }

  const exitCode = coverageGateExitCode(verdict, config);
  const label = `${verdict.status.toUpperCase()}${verdict.reason ? ` (${verdict.reason})` : ''}`;

  if (exitCode === 0 && !config.enforce
      && (verdict.status === GRAPH_STATUS.DEGRADED || verdict.status === GRAPH_STATUS.UNVERIFIED)) {
    // Report-only stage: say plainly that this WOULD have failed, so the
    // rollout's first cycle produces real signal instead of silence.
    log(`arch:coverage-gate: ${label} — report-only (enforce=false); this would FAIL under enforcement`);
  } else if (exitCode === 0) {
    log(`arch:coverage-gate: ${label}`);
  } else {
    log(`arch:coverage-gate: FAILED — observed graph is ${label}.`);
    log('  The graph is not trustworthy enough to be an authority. Either fix coverage');
    log('  or set `coverage.enforce: false` in .audit-loop/domain-map.json deliberately.');
  }

  const cov = envelope.coverage;
  if (cov?.extraction) {
    log(`  extraction: ${cov.extraction.cruised}/${cov.extraction.eligible} eligible files cruised`
      + `${cov.stale ? ' [copied forward — not measured this run]' : ''}`);
  }
  if (cov?.attribution) {
    log(`  attribution: ${cov.attribution.attributed}/${cov.attribution.attributable} attributable edges`);
  }

  process.exit(exitCode);
}

if (isInvokedAsScript(import.meta.url)) {
  main();
}
