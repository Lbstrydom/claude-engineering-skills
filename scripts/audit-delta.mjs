#!/usr/bin/env node
import './lib/help-guard-run.mjs';
/**
 * @fileoverview `audit-delta` — verify a SMALL commit that landed after an audited (often capped) code audit, without
 * spending a full round and without a human call. It audits ONLY `<from>..<head>`, is not a round, and prints one
 * `Audit-Delta:` line the PR body cites. What it refuses, and why, is the contract in
 * `scripts/lib/audit/delta-verify.mjs` (the NEVER list): over the size cap, a merge or rewrite in the range, a file
 * outside the original scope (unless `--allow-new-files "<reason>"`), any governance or sensitive path, a parent with no
 * evidence. A refusal means: run a full round. It never makes a refused change pass.
 *
 * Usage:
 *   node scripts/audit-delta.mjs --from <audited-sha> --plan <plan-file> [--head HEAD] [--base <audited-base>]
 *                                [--allow-new-files "<reason>"] [--check-only]
 *
 * Exit codes: 0 PASS (or ELIGIBLE with --check-only) · 1 cannot run · 2 REFUSED (full round required) ·
 * 3 UNMEASURED (the delta audit was incomplete) · 5 FAIL (findings). Only 0 is a pass.
 *
 * @module scripts/audit-delta
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requiredFlagValue, assertKnownFlags, emit, finishAndExit, hasFlag } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { runDelta } from './lib/audit/delta-run.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** One scoped audit over the delta diff, as a fresh round-1 subject (the delta is its own subject, size-capped). */
function runAudit({ planFile, patchFile, changed, resultFile }) {
  const r = spawnSync(process.execPath, [
    path.join(ROOT, 'scripts', 'openai-audit.mjs'), 'code', planFile, '--round', '1',
    '--diff', patchFile, '--changed', changed.join(','), '--files', changed.join(','), '--out', resultFile,
  ], { cwd: process.cwd(), stdio: ['ignore', process.stderr.fd, 'inherit'] }); // stdout is audit-delta's ONE JSON value
  let result = null;
  try { result = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch { /* no result file: UNMEASURED, never a pass */ }
  return { result, status: r.status ?? 1 };
}

async function main() {
  const argv = process.argv;
  assertKnownFlags(argv, ['--from', '--head', '--plan', '--base', '--allow-new-files', '--check-only', '--selfcheck-relocation'], { cli: 'audit-delta' });
  if (hasFlag('selfcheck-relocation')) { console.log('OK'); return 0; }
  const from = requiredFlagValue(argv, '--from', 'audit-delta');
  if (!from) { emit({ ok: false, error: '--from <audited-sha> is required' }); return 1; }
  const out = await runDelta({
    root: process.cwd(), from, head: requiredFlagValue(argv, '--head', 'audit-delta') ?? 'HEAD', planFile: requiredFlagValue(argv, '--plan', 'audit-delta'), base: requiredFlagValue(argv, '--base', 'audit-delta'),
    allowNewFiles: requiredFlagValue(argv, '--allow-new-files', 'audit-delta'), checkOnly: hasFlag('check-only'), io: { runAudit },
  });
  emit({ ok: out.code === 'PASS' || out.code === 'ELIGIBLE', ...out });
  if (out.note) process.stderr.write(`${out.note}\n`);
  if (out.refusals) for (const x of out.refusals) process.stderr.write(`audit-delta: REFUSED ${x.code}: ${x.detail}${x.paths ? ` [${x.paths.join(', ')}]` : ''}\n`);
  return out.exitCode;
}

if (isInvokedAsScript(import.meta.url)) {
  main().then((code) => finishAndExit(code), (err) => {
    process.stderr.write(`audit-delta: cannot run: ${err.message}\n`);
    return finishAndExit(1);
  });
}
