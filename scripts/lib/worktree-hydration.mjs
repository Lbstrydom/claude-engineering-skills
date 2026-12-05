/**
 * @fileoverview Is this checkout HYDRATED enough for a gate to mean anything? Asked up front, in
 * milliseconds, before the pre-push hook builds a sandbox or starts a gate.
 *
 * **Why (upstream report 26d0993a, wine, 2026-12-05, twice).** A push from a fresh linked worktree ran the
 * pre-push gate and failed minutes in for ENVIRONMENT reasons (empty `node_modules`, no rendered
 * `public/index.html`), not the diff. Each cost a full gate run plus a re-push, and the failure read as a test
 * failure. `git worktree add` copies tracked files only; everything gitignored and generated is absent.
 *
 * **What it checks (each is a different remedy):**
 *  - `node_modules`: the nearest one at or above the root (Node's own resolution, `findNodeModules`) must hold a
 *    real entry, when package.json declares dependencies. Remedy `npm ci`.
 *  - `scripts/.claude-skills/`: must be non-empty, but ONLY in a consumer — the tracked hydrate bootstrap
 *    (`.audit-loop/hydrate-bootstrap.mjs`, written by the sync) is the consumer signal; this repo, the source of
 *    that tree, has none and needs none. Remedy `npm run skills:hydrate`.
 *  - Declared generated inputs: a consumer lists its own (rendered pages, build outputs) in the TRACKED
 *    {@link REQUIRED_INPUTS_FILE}; each carries its own remedy. A malformed declaration is a problem, never a
 *    silent pass — a checker that cannot read its contract has checked nothing.
 *
 * **Extends, does not replace**: the remedies are the ones `skills:hydrate` / the worktree-preflight marker already
 * name; this adds the pre-push-time detection those markers cannot (they only help a reader who opens a SKILL.md).
 *
 * @module scripts/lib/worktree-hydration
 */
import fs from 'node:fs';
import path from 'node:path';
import { findNodeModules } from './node-modules-resolver.mjs';
import { LAYOUT_CONSTANTS } from './sync-path-map.mjs';

/** Tracked declaration of a consumer's generated inputs: `{ "inputs": [{ "path": "...", "remedy": "npm run ..." }] }`. */
export const REQUIRED_INPUTS_FILE = '.worktree-required-inputs.json';

const ORDER = { node_modules: 0, input: 1, declaration: 1, tooling: 2 };

/** @param {string} dir @returns {boolean} true when `dir` holds at least one non-dot entry (a real install/sync). */
function hasRealEntry(dir) {
  try { return fs.readdirSync(dir).some((n) => !n.startsWith('.')); } catch { return false; }
}

/**
 * @param {string} rootDir the checkout (worktree) root
 * @returns {{ok: boolean, problems: Array<{kind: 'node_modules'|'tooling'|'input'|'declaration', what: string, remedy: string}>}}
 */
export function assessHydration(rootDir) {
  const problems = [];
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  } catch (err) {
    problems.push({ kind: 'declaration', what: `package.json unreadable (${err.code ?? err.message})`, remedy: 'restore package.json from git' });
  }

  const declares = pkg && (Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length) > 0;
  if (declares) {
    const nm = findNodeModules(rootDir);
    if (!nm || !hasRealEntry(nm)) problems.push({ kind: 'node_modules', what: nm ? `${nm} is empty` : 'no node_modules found', remedy: 'npm ci' });
  }

  const consumer = fs.existsSync(path.join(rootDir, LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST));
  if (consumer && !hasRealEntry(path.join(rootDir, LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR))) {
    problems.push({ kind: 'tooling', what: `${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/ is missing or empty`, remedy: 'npm run skills:hydrate' });
  }

  const declFile = path.join(rootDir, REQUIRED_INPUTS_FILE);
  if (fs.existsSync(declFile)) {
    try {
      const inputs = JSON.parse(fs.readFileSync(declFile, 'utf8')).inputs;
      if (!Array.isArray(inputs)) throw new Error('"inputs" is not an array');
      for (const i of inputs) {
        if (typeof i?.path !== 'string' || typeof i?.remedy !== 'string') throw new Error('each input needs a string path and remedy');
        if (!fs.existsSync(path.join(rootDir, i.path))) problems.push({ kind: 'input', what: i.path, remedy: i.remedy });
      }
    } catch (err) {
      problems.push({ kind: 'declaration', what: `${REQUIRED_INPUTS_FILE} unreadable (${err.message})`, remedy: `fix or delete ${REQUIRED_INPUTS_FILE}` });
    }
  }

  problems.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  return { ok: problems.length === 0, problems };
}

/**
 * The refusal text: labelled NOT RUN (an environment verdict, never a test failure) with each distinct remedy once.
 * @param {{problems: Array<{what: string, remedy: string}>}} assessment
 * @param {string} rootDir
 * @returns {string}
 */
export function formatNotRun({ problems }, rootDir) {
  const remedies = [...new Set(problems.map((p) => p.remedy))];
  return [
    `✗  pre-push NOT RUN — this worktree is not hydrated (environment, not your diff): ${rootDir}`,
    ...problems.map((p) => `     - ${p.what}`),
    '   Fix, then push again (no gate was started, nothing was verified):',
    ...remedies.map((r) => `     ${r}`),
  ].join('\n');
}
