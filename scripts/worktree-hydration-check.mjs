#!/usr/bin/env node
/**
 * @fileoverview The consumer pre-push hook's hydration probe (upstream report 26d0993a). A thin CLI over `assessHydration`
 * ([lib/worktree-hydration.mjs](lib/worktree-hydration.mjs)): is the checkout at `--root` (default: cwd) hydrated enough for a gate to mean anything?
 *
 * Exit 0 hydrated, 7 NOT hydrated (never 1: node itself exits 1 on a crash or a module-load failure, which the hook must read as "the probe could not run") (stderr carries `pre-push NOT RUN` and each remedy once), 2 usage error. The hook treats ANY other status as
 * "the probe could not run" and refuses, so a crash is never read as a pass.
 *
 * It lives beside the other synced CLIs but the hook may run it from the MAIN checkout's copy or the source checkout: in a fresh linked
 * worktree `scripts/.claude-skills/` is empty (that is the very condition being detected), so `--root` names the worktree being pushed from.
 *
 * Usage: node scripts/.claude-skills/worktree-hydration-check.mjs [--root <dir>]
 * @module scripts/worktree-hydration-check
 */
import './lib/help-guard-run.mjs';
import path from 'node:path';
import { assertKnownFlags, ArgvError, finishAndExit } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { HYDRATION_NOT_HYDRATED_EXIT } from './lib/prepush-hydration-block.mjs';
import { execFileSync } from './lib/child-process.mjs';
import { resolveMainWorktree } from './skills-hydrate.mjs';
import { assessHydration, formatNotRun } from './lib/worktree-hydration.mjs';

const KNOWN_FLAGS = ['--root', '--help', '-h', '--selfcheck-relocation'];
const HELP = `Usage: node scripts/.claude-skills/worktree-hydration-check.mjs [--root <dir>]

Is this checkout hydrated (node_modules, scripts/.claude-skills/, declared generated inputs)? Exit 0 yes, 7 no (remedies on stderr), 2 usage error.`;

async function main() {
  try { assertKnownFlags(process.argv, KNOWN_FLAGS, { cli: 'worktree-hydration-check.mjs' }); } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); await finishAndExit(2); return; }
    throw err;
  }
  const argv = process.argv.slice(2);
  let rootArg;
  for (let k = 0; k < argv.length; k += 1) {
    const eq = argv[k].startsWith('--root=') ? argv[k].slice('--root='.length) : null;
    const val = eq !== null ? eq : (argv[k] === '--root' ? argv[k + 1] : undefined);
    if (eq === null && argv[k] !== '--root') continue;
    if (!val || val.startsWith('-') || rootArg !== undefined) { process.stderr.write('--root needs exactly one directory\n'); await finishAndExit(2); return; }
    rootArg = val;
    if (eq === null) k += 1;
  }
  if (process.argv.includes('--help') || process.argv.includes('-h')) { process.stderr.write(`${HELP}\n`); await finishAndExit(0); return; }
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); await finishAndExit(0); return; }
  const root = path.resolve(rootArg ?? process.cwd());
  const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 });
  const assessment = assessHydration(root, { mainRoot: resolveMainWorktree(run) });
  if (assessment.ok) { await finishAndExit(0); return; }
  process.stderr.write(`${formatNotRun(assessment, root)}\n`);
  await finishAndExit(HYDRATION_NOT_HYDRATED_EXIT);
}

if (isInvokedAsScript(import.meta.url)) await main();
