#!/usr/bin/env node
/**
 * @fileoverview Gate: every skill whose documented commands reach the synced
 * tooling tree must carry the worktree-preflight marker block.
 *
 * **What it protects.** In a consumer, `scripts/.claude-skills/` is gitignored
 * and therefore absent from every linked git worktree, while the `.claude/`
 * tree holding the SKILL.md is copied in by the harness. A skill without the
 * marker sends an agent at a command that cannot run there, and the only
 * feedback is a bare `MODULE_NOT_FOUND`. Reported by a consumer 2026-08-13;
 * full incident in `docs/runbooks/consumer-adoption.md` §"Linked git worktrees".
 *
 * **Why it is a gate and not a note.** The same defect class has now shipped
 * four times (`check-cli-flags`, `check-npm-run-args`, `build-audit-transcript`,
 * and this) — the instruction reaches the consumer and the tool does not. Prose
 * has not stopped it. The subject set is derived from the filesystem by
 * `skillsInvokingSyncedTooling`, so a NEW skill is in scope the moment it
 * documents such a command, without anyone remembering to enrol it.
 *
 * Usage:
 *   node scripts/check-worktree-preflight.mjs           # gate; exit 1 on any gap
 *   node scripts/check-worktree-preflight.mjs --json    # machine-readable report
 *
 * Exit codes:
 *   0  every in-scope skill carries the marker
 *   1  at least one skill is missing it, or carries an edited copy
 *   2  usage error
 *
 * @module scripts/check-worktree-preflight
 */
import path from 'node:path';
import { assertKnownFlags, ArgvError, finishAndExit } from './lib/cli-io.mjs';
import {
  EXEMPTIONS,
  checkSkill,
  checkMarkerRemedies,
  checkMarkerCommand,
  checkDocumentedRecipes,
  skillsInvokingSyncedTooling,
} from './lib/worktree-preflight.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const G = '\x1b[32m', R = '\x1b[31m', X = '\x1b[0m', B = '\x1b[1m', D = '\x1b[2m';

const KNOWN_FLAGS = ['--json'];

/**
 * Stable diagnostic code per failure status, and the remedy that clears it.
 *
 * The code is what a poison pill matches on: an exit code alone cannot tell
 * "detected the gap" from "crashed before looking".
 */
const FAILURES = {
  missing: {
    code: 'wtpf/marker-missing',
    remedy: 'add the marker block from scripts/lib/worktree-preflight.mjs (MARKER_BLOCK), verbatim',
  },
  edited: {
    code: 'wtpf/marker-edited',
    remedy: 'the block was edited — restore it byte-for-byte, or change MARKER_BLOCK and re-run the inserter',
  },
  'no-skill-md': {
    code: 'wtpf/no-skill-md',
    remedy: 'skill directory has no SKILL.md',
  },
  'reference-missing': {
    code: 'wtpf/reference-missing',
    remedy: 'the marker points at references/worktree-preflight.md — run `node scripts/sync-shared-audit-refs.mjs` to distribute it',
  },
  'reference-edited': {
    code: 'wtpf/reference-edited',
    remedy: 'references/worktree-preflight.md no longer carries CONSUMER_HYDRATE_NPM_SCRIPT verbatim — edit the canonical in docs/audit/shared-references/ and re-sync',
  },
};

function main() {
  assertKnownFlags(process.argv, KNOWN_FLAGS, { cli: 'check-worktree-preflight' });
  const json = process.argv.includes('--json');

  const inScope = skillsInvokingSyncedTooling(ROOT);
  const results = inScope.map(s => checkSkill(ROOT, s));
  const failures = results.filter(r => r.status !== 'ok');
  // The marker's REMEDY must be runnable, not merely present — see
  // `checkMarkerRemedies`. Repo-wide (one package.json), so it is not a
  // per-skill failure row.
  const remedies = checkMarkerRemedies(ROOT);
  // Every documented copy of a canonical recipe must still quote the constant.
  const recipes = checkDocumentedRecipes(ROOT);
  // The command the block prints is named by path, and the path exists.
  const command = checkMarkerCommand(ROOT);
  const ok = failures.length === 0 && remedies.ok && recipes.ok && command.ok;

  if (json) {
    process.stdout.write(`${JSON.stringify({
      ok,
      inScope: inScope.length,
      exemptions: Object.keys(EXEMPTIONS),
      failures,
      remedies,
      recipes,
      command,
    }, null, 2)}\n`);
    return finishAndExit(ok ? 0 : 1);
  }

  if (!recipes.ok) {
    for (const m of recipes.mismatches) {
      process.stdout.write(
        `${R}✗${X} ${m.file}:${m.line} ${D}wtpf/recipe-drift — this copy no longer matches its `
        + `canonical constant in scripts/lib/worktree-preflight.mjs. The writer and the reader `
        + `must resolve the SAME path.${X}\n`,
      );
    }
  }

  if (!command.ok) {
    const code = command.aliases.length ? 'wtpf/marker-names-alias'
      : command.missingPaths.length ? 'wtpf/marker-path-missing' : 'wtpf/marker-wrong-command';
    process.stdout.write(
      `${R}✗${X} MARKER_BLOCK ${D}${code} — the only command must be \`node scripts/hydrate-bootstrap.mjs\`, an existing file, with no package-manager script `
      + `(aliases: ${command.aliases.join(', ') || 'none'}; missing: ${command.missingPaths.join(', ') || 'none'}; `
      + `paths named: ${command.paths.join(', ') || 'none'}).${X}\n`,
    );
    process.stderr.write(`${code} scripts/lib/worktree-preflight.mjs:MARKER_BLOCK\n`);
  }

  if (remedies.missing.length > 0) {
    process.stdout.write(
      `${R}✗${X} package.json ${D}wtpf/remedy-missing — the preflight remedy runs `
      + `${remedies.missing.map(n => `\`npm run ${n}\``).join(', ')}, which package.json does not define. `
      + `Add the script (it must ride on TRACKED content to reach a worktree at all).${X}\n`,
    );
  }
  if (remedies.circular.length > 0) {
    process.stdout.write(
      `${R}✗${X} package.json ${D}wtpf/remedy-circular — ${remedies.circular.map(n => `\`${n}\``).join(', ')} `
      + `runs a file inside the gitignored scripts/.claude-skills/ tree it exists to copy, so it dies on `
      + `MODULE_NOT_FOUND in a fresh linked worktree. Use a self-contained entry (references/worktree-preflight.md).${X}\n`,
    );
  }

  for (const f of failures) {
    const { code, remedy } = FAILURES[f.status];
    process.stdout.write(`${R}✗${X} skills/${f.skill}/SKILL.md ${D}${code} — ${remedy}${X}\n`);
  }

  const exempt = Object.keys(EXEMPTIONS).length;
  process.stdout.write(
    `\n${B}worktree-preflight:${X} ${inScope.length} skill(s) in scope, `
    + `${failures.length} without the marker, ${exempt} exempt, `
    + `${remedies.checked.length - remedies.missing.length}/${remedies.checked.length} remedy script(s) defined, `
    + `${recipes.checked - recipes.mismatches.length}/${recipes.checked} documented recipe(s) matching — `
    + `${ok ? `${G}OK${X}` : `${R}FAIL${X}`}\n`,
  );

  if (!recipes.ok) {
    for (const m of recipes.mismatches) {
      process.stderr.write(`wtpf/recipe-drift ${m.file}:${m.line}\n`);
    }
  }

  if (!remedies.ok) {
    for (const name of remedies.missing) {
      process.stderr.write(`wtpf/remedy-missing package.json:scripts.${name}\n`);
    }
    for (const name of remedies.circular) {
      process.stderr.write(`wtpf/remedy-circular package.json:scripts.${name}\n`);
    }
    process.stderr.write(
      `${R}The worktree-preflight reference prescribes a remedy package.json does not define, `
      + `or defines in a place a fresh worktree cannot reach, `
      + `so the instruction cannot be followed where it is printed.${X}\n`,
    );
  }

  if (failures.length > 0) {
    // Codes on stderr, one per failing skill: the poison pill matches these, and
    // an exit code alone cannot separate "found the gap" from "crashed first".
    for (const f of failures) {
      process.stderr.write(`${FAILURES[f.status].code} skills/${f.skill}/SKILL.md\n`);
    }
    process.stderr.write(
      `${R}A skill documents a command into scripts/.claude-skills/ but does not warn `
      + `that the tree is absent in a linked worktree.${X}\n`
      + `${D}Why this is gated: docs/runbooks/consumer-adoption.md §"Linked git worktrees"${X}\n`,
    );
  }
  return finishAndExit(ok ? 0 : 1);
}

const invokedDirectly = isInvokedAsScript(import.meta.url);

if (invokedDirectly) {
  try {
    main();
  } catch (err) {
    if (err instanceof ArgvError || err?.code === 'ARGV_ERROR') {
      process.stderr.write(`${err.message}\n`);
      await finishAndExit(2);
    }
    throw err;
  }
}
