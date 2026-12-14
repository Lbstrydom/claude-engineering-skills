#!/usr/bin/env node
/**
 * @fileoverview CLI facade for the cross-skill data loop.
 *
 * Skills (/ux-lock, /persona-test, /ship-checked) invoke this script instead of
 * raw curl: one testable persistence entrypoint, with a graceful no-op when the
 * cloud store is unavailable.
 *
 * Usage:
 *   node scripts/cross-skill.mjs <subcommand> [--json <payload>|--payload-file <path>|--stdin]
 *
 * Every subcommand is an entry in `lib/cross-skill/registry.mjs`, which holds
 * its flags, scope policy and lazily loaded handler; `lib/cross-skill/dispatch.mjs`
 * validates the argv against that entry and owns the outcome contract. This file
 * only routes, so keep handler imports out of it
 * (docs/plans/cross-skill-command-registry.md).
 *
 * Output is single-line JSON for downstream skill-markdown parsing.
 *
 * @module scripts/cross-skill
 */

import './lib/load-env.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { emit, finishAndExit, assertKnownFlags, ArgvError } from './lib/cli-io.mjs';
import { REGISTRY, UNIVERSAL_FLAGS, getCommand, normalizeFlag, payloadFlags, registryCommandNames } from './lib/cross-skill/registry.mjs';
import { dispatch } from './lib/cross-skill/dispatch.mjs';

/**
 * Every flag the CLI knows, derived from the registry (never hand-listed). It
 * refuses a typo before any early branch can answer OK for it; `dispatch()`
 * then applies the command's own stricter list.
 */
const ANY_FLAG = [...new Set([
  '--help', '-h', '--inventory-json', ...UNIVERSAL_FLAGS,
  ...REGISTRY.flatMap((c) => [
    ...(c.flags ?? []).map((f) => `--${normalizeFlag(f).name}`), ...payloadFlags(c.payload),
  ]),
])];

async function main() {
  const subcommand = process.argv[2];
  try {
    assertKnownFlags(process.argv, ANY_FLAG, { cli: 'cross-skill.mjs' });
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); process.exit(2); }
    throw err;
  }
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); return finishAndExit(0); }
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    process.stdout.write(
      'Usage: node scripts/cross-skill.mjs <subcommand> [--json <payload>|--stdin]\n\n' +
      'Subcommands:\n' +
      registryCommandNames().sort().map(k => `  ${k}`).join('\n') + '\n'
    );
    return finishAndExit(0);
  }
  // Introspection for the registry conformance/ratchet suites: the names the
  // RUNNING CLI serves. `legacy` stays in the shape, always empty, so the
  // conservation law (`registry ∪ legacy = INVENTORY`) keeps its two sides.
  if (process.argv.includes('--inventory-json')) {
    process.stdout.write(`${JSON.stringify({ registry: registryCommandNames().sort(), legacy: [] })}\n`);
    return finishAndExit(0);
  }
  if (!getCommand(subcommand)) {
    emit({ ok: false, error: { code: 'UNKNOWN_SUBCOMMAND', message: `Unknown subcommand: ${subcommand}`,
      validSubcommands: registryCommandNames().sort() } });
    return finishAndExit(2);
  }
  const r = await dispatch(process.argv, {});
  if (r.envelope) emit(r.envelope);
  return finishAndExit(r.exitCode);
}

if (isInvokedAsScript(import.meta.url)) main();
