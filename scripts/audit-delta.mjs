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
 *   node scripts/audit-delta.mjs --post-cap --sid <SID> --plan <plan-file> [--check-only] [--allow-new-files "<reason>"]
 *
 * `--post-cap` (opt-in per repo: `.audit-loop/post-cap-delta.json`, off by default) takes `<from>` from the capped audit's
 * own gate-evidence marker, bound to `--sid`'s last round result; it is exclusive with `--from`. See `lib/audit/post-cap-route.mjs`.
 *
 * Exit codes: 0 PASS (or ELIGIBLE with --check-only) · 1 cannot run · 2 REFUSED (full round required) ·
 * 3 UNMEASURED (the delta audit was incomplete) · 5 FAIL (findings). Only 0 is a pass.
 *
 * @module scripts/audit-delta
 */
import { spawnSync } from './lib/child-process.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requiredFlagValue, assertKnownFlags, emit, finishAndExit, hasFlag } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { runDelta } from './lib/audit/delta-run.mjs';
import { GATE_EVIDENCE_RELPATH } from './lib/audit/gate-evidence.mjs';
import { readEvidenceMarker, readPostCapPolicy, resolveRepoRoot, gatherPostCapFacts, decidePostCapRoute, routeEnvelope, mapDeltaOutcome } from './lib/audit/post-cap-route.mjs';

/**
 * The auditor CLI this module spawns: its SIBLING file, never `<repo>/scripts/openai-audit.mjs`. Here both live in
 * `scripts/`; in a consumer both land in `scripts/.claude-skills/`, where a repo-root-relative path resolved to
 * `scripts/scripts/openai-audit.mjs` and refused every delta (upstream report 743d33e8).
 * @param {string} moduleFile absolute path of this module
 * @returns {string}
 */
export function auditorScriptFor(moduleFile) {
  return path.join(path.dirname(moduleFile), 'openai-audit.mjs');
}

/** One scoped audit over the delta diff, as a fresh round-1 subject (the delta is its own subject, size-capped). */
function runAudit({ planFile, patchFile, changed, resultFile }) {
  const r = spawnSync(process.execPath, [
    auditorScriptFor(fileURLToPath(import.meta.url)), 'code', planFile, '--round', '1',
    '--diff', patchFile, '--changed', changed.join(','), '--files', changed.join(','), '--out', resultFile,
  ], { cwd: process.cwd(), stdio: ['ignore', process.stderr.fd, 'inherit'] }); // stdout is audit-delta's ONE JSON value
  let result = null;
  try { result = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch { /* no result file: UNMEASURED, never a pass */ }
  return { result, status: r.status ?? 1 };
}

async function main() {
  const argv = process.argv;
  assertKnownFlags(argv, ['--from', '--head', '--plan', '--base', '--allow-new-files', '--check-only', '--post-cap', '--sid', '--selfcheck-relocation'], { cli: 'audit-delta' });
  if (hasFlag('selfcheck-relocation')) { console.log('OK'); return 0; }
  let from = requiredFlagValue(argv, '--from', 'audit-delta');
  let planArg = requiredFlagValue(argv, '--plan', 'audit-delta');
  const postCap = hasFlag('post-cap');
  const root = postCap ? resolveRepoRoot(process.cwd()) : process.cwd();
  let expectRunId = null;
  if (postCap) {
    const sid = requiredFlagValue(argv, '--sid', 'audit-delta');
    if (from || !sid || requiredFlagValue(argv, '--head', 'audit-delta')) { emit({ ok: false, error: '--post-cap takes --sid <SID> and is exclusive with --from and --head (it audits the checked-out HEAD)' }); return 1; }
    // The audit runner starts from process.cwd() and gets root-relative paths: go to the root, keeping --plan as the caller meant it.
    if (planArg) planArg = path.resolve(process.cwd(), planArg);
    process.chdir(root);
    const evidence = readEvidenceMarker(path.join(root, GATE_EVIDENCE_RELPATH)); // null: the decision says no-evidence
    const decision = decidePostCapRoute({ policy: readPostCapPolicy({ root }), evidence, facts: gatherPostCapFacts({ root, sid }) });
    if (decision.action !== 'delta') {
      const r = routeEnvelope(decision);
      emit(r.envelope);
      for (const l of r.stderr) process.stderr.write(`audit-delta: ${l}
`);
      return r.exitCode;
    }
    from = decision.from;
    expectRunId = decision.runId;
  } else if (!from) { emit({ ok: false, error: '--from <audited-sha> is required' }); return 1; }
  const out = await runDelta({
    root, from, expectRunId, head: requiredFlagValue(argv, '--head', 'audit-delta') ?? 'HEAD', planFile: planArg, base: requiredFlagValue(argv, '--base', 'audit-delta'),
    allowNewFiles: requiredFlagValue(argv, '--allow-new-files', 'audit-delta'), checkOnly: hasFlag('check-only'), io: { runAudit },
  });
  const mapped = mapDeltaOutcome(out);
  emit(mapped.envelope);
  for (const l of mapped.stderr) process.stderr.write(`${l}
`);
  return mapped.exitCode;
}

if (isInvokedAsScript(import.meta.url)) {
  main().then((code) => finishAndExit(code), (err) => {
    process.stderr.write(`audit-delta: cannot run: ${err.message}\n`);
    return finishAndExit(1);
  });
}
