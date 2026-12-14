#!/usr/bin/env node
/**
 * @fileoverview Sensitivity re-score of a checklist pilot replay: distinct checks per PR, counted separately from entries.
 *
 * Usage:
 *   node scripts/checklist-recount.mjs --replay-json <file> [--counts <file>] [--checklist <file>] [--json]
 *
 * `--replay-json` is the output of `checklist-pilot.mjs --replay ... --json`. The frozen instrument gives every entry
 * `checks: 1` unless declared, and the frozen checklist declares none, so the per-entry counts live in a separate,
 * hand-judged file. The result is a sensitivity re-score, never a confirmation run. Read-only.
 *
 * Exit codes: 0 scored (pass or fail is in the output) | 2 usage error or unusable input
 *
 * @module scripts/checklist-recount
 */
import './lib/help-guard-run.mjs';
import fs from 'node:fs';
import { assertKnownFlags, finishAndExit } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { sha256File } from './lib/checklist/pilot.mjs';

const FLAGS = ['--replay-json', '--counts', '--checklist', '--json', '--help', '-h', '--selfcheck-relocation'];
const DEFAULT_COUNTS = 'docs/research/checklist-pilot-check-counts.json';
const THRESHOLDS = Object.freeze({ median: 5, max: 12 });

function statsOf(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length / 2;
  const median = s.length % 2 ? s[Math.floor(mid)] : (s[mid - 1] + s[mid]) / 2;
  return { median, max: s.at(-1), min: s[0], distribution: s, thresholds: THRESHOLDS };
}

/** Throws on anything that could silently understate a count. */
function countsById(counts, entries) {
  const textOf = new Map(entries.map((e) => [e.id, e.check]));
  if (textOf.size !== entries.length) throw new Error('the checklist has an id twice');
  const byId = new Map();
  for (const c of counts.entries) {
    if (!textOf.has(c.id) || byId.has(c.id)) throw new Error(`unknown id or counted twice: ${c.id}`);
    if (!Number.isInteger(c.checks) || c.checks < 1 || c.basis?.length !== c.checks) throw new Error(`${c.id}: checks must be >= 1 with one basis per check`);
    const missing = c.basis.find((b) => !b || !textOf.get(c.id).includes(b));
    if (missing !== undefined) throw new Error(`${c.id}: basis is not in the check text: ${missing}`);
    if (new Set(c.basis).size !== c.basis.length) throw new Error(`${c.id}: basis repeated, so it is one check`);
    const declared = entries.find((e) => e.id === c.id).checks;
    if (c.checks < declared) throw new Error(`${c.id}: the checklist declares ${declared} checks`);
    byId.set(c.id, c.checks);
  }
  const uncounted = entries.find((e) => !byId.has(e.id));
  if (uncounted) throw new Error(`no count for ${uncounted.id}`);
  return byId;
}

export function recount({ replay, counts, entries }) {
  if (counts.checklistSha256 !== replay.checklistSha256) throw new Error('counts and replay name different checklist files');
  if (replay.incompletePrs.length) throw new Error(`replay has incomplete PRs: ${replay.incompletePrs.join(', ')}`);
  if (!replay.perPr.length) throw new Error('replay scored no PRs');
  const partial = replay.perPr.find((p) => p.incomplete.length);
  if (partial) throw new Error(`replay has incomplete PRs: ${partial.pr}`);
  const repeated = ['sha', 'pr'].some((key) => {
    const seen = replay.perPr.map((p) => p[key]).filter((v) => v != null);
    return new Set(seen).size !== seen.length;
  });
  if (repeated) throw new Error('replay has a PR listed twice');
  const twice = replay.perPr.find((p) => new Set(p.fired.map((f) => f.id)).size !== p.fired.length);
  if (twice) throw new Error(`replay lists an entry twice in one PR: ${twice.pr}`);
  const byId = countsById(counts, entries);
  const perPr = replay.perPr.map((p) => ({
    pr: p.pr,
    entries: p.fired.length,
    checks: p.fired.reduce((n, f) => {
      if (!byId.has(f.id)) throw new Error(`replay fired an uncounted entry: ${f.id}`);
      return n + byId.get(f.id);
    }, 0),
  }));
  const checks = statsOf(perPr.map((p) => p.checks));
  return {
    label: 'sensitivity re-score (counts judged by hand after the confirmation run; not a confirmation)',
    rule: counts.rule,
    scoredCount: perPr.length,
    entries: statsOf(perPr.map((p) => p.entries)),
    checks,
    pass: checks.median <= THRESHOLDS.median && checks.max <= THRESHOLDS.max,
    perPr,
  };
}

export function flag(argv, name, fallback) {
  const i = argv.findLastIndex((a) => a === name || a.startsWith(`${name}=`));
  if (i === -1) return fallback;
  const v = argv[i] === name ? argv[i + 1] : argv[i].slice(name.length + 1);
  if (!v || v.startsWith('--')) throw new Error(`${name} requires a value`);
  return v;
}

async function main() {
  try {
    assertKnownFlags(process.argv, FLAGS, { cli: 'checklist-recount' });
    if (process.argv.includes('--selfcheck-relocation')) {
      process.stdout.write('OK\n');
      return 0;
    }
    const replayFile = flag(process.argv, '--replay-json');
    if (!replayFile) throw new Error('--replay-json <file> is required');
    const checklistFile = flag(process.argv, '--checklist', '.audit-loop/checklist.json');
    const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
    const replay = read(replayFile);
    if (sha256File(checklistFile) !== replay.checklistSha256) throw new Error('the checklist on disk is not the one the replay used');
    const r = recount({ replay, counts: read(flag(process.argv, '--counts', DEFAULT_COUNTS)), entries: read(checklistFile).entries });
    process.stdout.write(process.argv.includes('--json')
      ? `${JSON.stringify(r, null, 2)}\n`
      : `${r.label}\nchecks median ${r.checks.median}/${THRESHOLDS.median}, max ${r.checks.max}/${THRESHOLDS.max}; entries median ${r.entries.median}, max ${r.entries.max}; ${r.scoredCount} PRs: ${r.pass ? 'PASS' : 'FAIL'}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`checklist-recount: ${err.message}\n`);
    return 2;
  }
}

if (isInvokedAsScript(import.meta.url)) await finishAndExit(await main());
