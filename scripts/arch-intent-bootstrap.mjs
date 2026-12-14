#!/usr/bin/env node
/**
 * @fileoverview Bootstrap a repo for architecture-intent.
 *
 * Behaviour:
 *   1. Copies `docs/architecture-intent.template.md` → `docs/architecture-intent.md`
 *      if the live doc is absent. Never overwrites.
 *   2. With `--baseline-from-graph`: runs the detected stack's adapter and
 *      seeds `allowedDeps` in `.audit-loop/domain-map.json` from the current
 *      import graph. Without the flag: leaves `allowedDeps` field omitted
 *      (loader treats absent/null as SKIPPED_NO_BASELINE).
 *   3. NEVER writes `allowedDeps: {}` — that's "everything forbidden" which
 *      is an operator's explicit choice, not a sensible default.
 *
 * Idempotent. Exit 0 on success or no-op (already populated). Non-zero when a
 * requested baseline could not be written.
 *
 * Usage:
 *   node scripts/arch-intent-bootstrap.mjs                       # template + null allowedDeps
 *   node scripts/arch-intent-bootstrap.mjs --baseline-from-graph # template + baselined allowedDeps
 *
 * @module scripts/arch-intent-bootstrap
 */

import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './lib/file-io.mjs';
import { assertKnownFlags, ArgvError } from './lib/cli-io.mjs';
import { detectRepoStack } from './lib/repo-stack.mjs';
import { loadArchIntentConfig } from './lib/arch-intent/load-config.mjs';
import { inventoryFiles, loadAdapter } from './lib/arch-intent/adapter-contract.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { VENDOR_DOMAIN } from './lib/arch-intent/domain-resolver.mjs';

const REPO_ROOT = process.cwd();
const TEMPLATE_PATH = path.join(REPO_ROOT, 'docs/architecture-intent.template.md');
const LIVE_DOC_PATH = path.join(REPO_ROOT, 'docs/architecture-intent.md');
const DOMAIN_MAP = '.audit-loop/domain-map.json';

function log(msg) { process.stdout.write(`  [arch-intent-bootstrap] ${msg}\n`); }

async function copyTemplate() {
  if (fs.existsSync(LIVE_DOC_PATH)) {
    log(`SKIP: ${path.relative(REPO_ROOT, LIVE_DOC_PATH)} already exists`);
    return false;
  }
  if (!fs.existsSync(TEMPLATE_PATH)) {
    log(`WARN: template not found at ${path.relative(REPO_ROOT, TEMPLATE_PATH)} — skipping doc copy`);
    return false;
  }
  fs.mkdirSync(path.dirname(LIVE_DOC_PATH), { recursive: true });
  fs.copyFileSync(TEMPLATE_PATH, LIVE_DOC_PATH);
  log(`Copied template → ${path.relative(REPO_ROOT, LIVE_DOC_PATH)}`);
  return true;
}

/**
 * Seed `allowedDeps` from the observed import graph. All-or-nothing: an adapter
 * that exists but fails to load or run throws, so no partial baseline (which
 * would read every missing stack's edge as a violation) is ever written.
 *
 * @param {string} [repoRoot]
 * @param {{load?: typeof loadAdapter}} [deps]
 * @returns {Promise<boolean>} true when written, false when already populated
 * @throws when a requested baseline cannot be written
 */
export async function generateBaseline(repoRoot = REPO_ROOT, { load = loadAdapter } = {}) {
  const domainMapPath = path.join(repoRoot, DOMAIN_MAP);
  if (!fs.existsSync(domainMapPath)) {
    throw new Error(`baseline NOT written: ${DOMAIN_MAP} not found — create it with rules first, then re-run bootstrap`);
  }
  const domainMap = loadArchIntentConfig(repoRoot);
  // `{}` is the operator's "everything forbidden"; only an ABSENT field is unset.
  if (domainMap.allowedDeps !== null) {
    log(`SKIP: allowedDeps already populated (has ${Object.keys(domainMap.allowedDeps).length} keys)`);
    return false;
  }

  const { stackKinds } = detectRepoStack(repoRoot);
  if (stackKinds.length === 0) {
    throw new Error('baseline NOT written: no detected stack. Supported: js-ts, python, java');
  }

  log(`Detecting current import graph via stacks=[${stackKinds.join(', ')}]...`);
  const { mapped } = await inventoryFiles(repoRoot, domainMap);
  log(`Inventory: ${mapped.size} mapped files`);

  // Force allowedDeps={} so EVERY observed edge becomes a violation (the
  // baseline = "freeze reality, narrow over time" — we need the full
  // observed-edge set, not just edges that already violated the partial
  // existing allowedDeps).  M4 fix: don't rely on violations as a proxy
  // for the full graph; force the graph to BE violations.
  const probeMap = { ...domainMap, allowedDeps: {} };

  // Run ALL detected stacks' adapters (M12 fix — was: only stackKinds[0])
  const baseline = {};
  let analysed = 0;
  for (const stackKind of stackKinds) {
    const { module: adapter, missing } = await load(stackKind);
    if (missing) {
      log(`WARN: skipping stack ${stackKind}: no adapter for it`);
      continue;
    }
    analysed++;
    const report = await adapter.default({ mapped, domainMap: probeMap, repoPath: repoRoot });
    log(`  ${stackKind}: ${report.violations.length} observed edges`);
    for (const v of report.violations) {
      if (!baseline[v.fromDomain]) baseline[v.fromDomain] = new Set();
      if (v.toDomain !== VENDOR_DOMAIN) baseline[v.fromDomain].add(v.toDomain);
    }
  }
  // `allowedDeps: {}` means "everything forbidden" — never write it by default.
  if (analysed === 0 || Object.keys(baseline).length === 0) {
    throw new Error(`baseline NOT written: no observed edges from ${analysed} analysed stack(s)`);
  }
  // Convert sets → sorted arrays for stable diffs
  const baselineMap = {};
  for (const [k, set] of Object.entries(baseline)) {
    baselineMap[k] = Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  // Read existing file (preserve top-level keys), update allowedDeps,
  // write atomically (M11 fix — bootstrap should not corrupt durable state
  // on a crash mid-write).
  const raw = JSON.parse(fs.readFileSync(domainMapPath, 'utf-8'));
  raw.allowedDeps = baselineMap;
  atomicWriteFileSync(domainMapPath, JSON.stringify(raw, null, 2) + '\n');
  // `report` is block-scoped to the adapter loop above; count the persisted edges instead
  // (the old reference threw a ReferenceError AFTER the baseline was written, exiting 1).
  const edgeCount = Object.values(baselineMap).reduce((n, arr) => n + arr.length, 0);
  log(`Wrote baseline: ${Object.keys(baselineMap).length} domains, ${edgeCount} edges`);
  return true;
}

const KNOWN_FLAGS = ['--baseline-from-graph', '--help', '-h'];

const USAGE = [
  'usage: node scripts/arch-intent-bootstrap.mjs [--baseline-from-graph]',
  '  (no flag)              copy docs/architecture-intent.template.md if the live doc is absent; leave allowedDeps unset',
  '  --baseline-from-graph  also seed allowedDeps in .audit-loop/domain-map.json from the current import graph',
  '  --help, -h             print this and exit; writes nothing',
].join('\n');

async function main() {
  const argv = process.argv.slice(2);
  // `--help` is handled BEFORE any side effect, and unknown flags are refused:
  // this CLI used to ignore both, so `--help` ran the bootstrap (2026-11-21).
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  try {
    assertKnownFlags(process.argv, KNOWN_FLAGS, { cli: 'arch-intent-bootstrap' });
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); process.exit(2); }
    throw err;
  }
  const flags = new Set(argv);
  log(`Bootstrap starting in ${REPO_ROOT}`);

  await copyTemplate();

  if (flags.has('--baseline-from-graph')) {
    log('--baseline-from-graph: generating from current import graph');
    await generateBaseline();
  } else {
    log('No --baseline-from-graph flag: allowedDeps will remain unset (pass will SKIP_NO_BASELINE)');
    log('To seed: re-run with --baseline-from-graph');
  }

  log('Bootstrap complete');
}

if (isInvokedAsScript(import.meta.url)) {
  main().catch(err => {
    process.stderr.write(`bootstrap fatal: ${err.message}\n`);
    process.exit(1);
  });
}
