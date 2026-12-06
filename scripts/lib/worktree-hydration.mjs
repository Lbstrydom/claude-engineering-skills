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
 *  - `node_modules`: every dependency package.json (and each npm workspace) declares must RESOLVE as Node resolves it
 *    (`node_modules/<name>` here or in an ancestor). One unrelated package in the directory is not an install. Remedy `npm ci`.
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
import { LAYOUT_CONSTANTS } from './sync-path-map.mjs';

/** Tracked declaration of a consumer's generated inputs: `{ "inputs": [{ "path": "...", "remedy": "npm run ..." }] }`. */
export const REQUIRED_INPUTS_FILE = '.worktree-required-inputs.json';

const ORDER = { node_modules: 0, input: 1, declaration: 1, tooling: 2 };

/** @param {string} dir @returns {boolean} true when `dir` holds at least one non-dot entry (a real install/sync). */
function hasRealEntry(dir) {
  try { return fs.readdirSync(dir).some((n) => !n.startsWith('.')); } catch { return false; }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';

/** Does `name` resolve the way Node resolves it: `node_modules/<name>` at `fromDir` or any ancestor? */
function resolvesDep(fromDir, name) {
  let dir = path.resolve(fromDir);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'node_modules', name))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

/** Declared dependency names of one manifest directory (dependencies + devDependencies; optional ones may legitimately be absent). */
function declaredDeps(pkg) {
  return [...Object.keys(isObj(pkg.dependencies) ? pkg.dependencies : {}), ...Object.keys(isObj(pkg.devDependencies) ? pkg.devDependencies : {})];
}

/** Workspace directories for the common `workspaces: ["packages/*", "apps/web"]` (or `{packages: [...]}`) forms. */
function workspaceDirs(rootDir, pkg) {
  const globs = Array.isArray(pkg.workspaces) ? pkg.workspaces : (isObj(pkg.workspaces) && Array.isArray(pkg.workspaces.packages) ? pkg.workspaces.packages : []);
  const dirs = [];
  for (const g of globs.filter(isText)) {
    if (g.endsWith('/*')) {
      const base = path.join(rootDir, g.slice(0, -2));
      try { for (const e of fs.readdirSync(base, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') dirs.push(path.join(base, e.name)); } catch { /* absent glob base: nothing declared there */ }
    } else dirs.push(path.join(rootDir, g));
  }
  return dirs;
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
    if (!isObj(pkg)) throw new Error('not a JSON object');
  } catch (err) {
    pkg = null;
    problems.push({ kind: 'declaration', what: `package.json unreadable (${err.code ?? err.message})`, remedy: 'restore package.json from git' });
  }

  if (pkg) {
    // Every declared dependency must RESOLVE as Node would (here or in an ancestor): a non-empty directory holding one
    // unrelated package, or an empty local one beside a real ancestor install, are both judged by the packages themselves.
    const units = [[rootDir, pkg]];
    for (const dir of workspaceDirs(rootDir, pkg)) {
      try { const w = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); if (isObj(w)) units.push([dir, w]); } catch { /* an unreadable workspace manifest is not a declaration of ours */ }
    }
    const missing = [...new Set(units.flatMap(([dir, m]) => declaredDeps(m).filter((d) => !resolvesDep(dir, d))))];
    if (missing.length) {
      const shown = missing.slice(0, 3).join(', ') + (missing.length > 3 ? `, +${missing.length - 3} more` : '');
      problems.push({ kind: 'node_modules', what: `${missing.length} declared dependenc${missing.length === 1 ? 'y does' : 'ies do'} not resolve (${shown})`, remedy: 'npm ci' });
    }
  }

  const consumer = fs.existsSync(path.join(rootDir, LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST));
  if (consumer && !hasRealEntry(path.join(rootDir, LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR))) {
    problems.push({ kind: 'tooling', what: `${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/ is missing or empty`, remedy: 'npm run skills:hydrate' });
  }

  const declFile = path.join(rootDir, REQUIRED_INPUTS_FILE);
  if (fs.existsSync(declFile)) {
    try {
      const decl = JSON.parse(fs.readFileSync(declFile, 'utf8'));
      const inputs = isObj(decl) ? decl.inputs : undefined;
      if (!Array.isArray(inputs)) throw new Error('"inputs" is not an array');
      for (const i of inputs) {
        if (!isObj(i) || !isText(i.path) || !isText(i.remedy)) throw new Error('each input needs a non-empty string path and remedy');
        const abs = path.resolve(rootDir, i.path);
        const rel = path.relative(path.resolve(rootDir), abs);
        if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`input path "${i.path}" must be inside the checkout and name a file or directory in it`);
        if (!fs.existsSync(abs)) problems.push({ kind: 'input', what: i.path, remedy: i.remedy });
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
