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
import { isPlainObject } from './cli-io.mjs';

/** Tracked declaration of a consumer's generated inputs: `{ "inputs": [{ "path": "...", "remedy": "npm run ..." }] }`. */
export const REQUIRED_INPUTS_FILE = '.worktree-required-inputs.json';

const ORDER = { node_modules: 0, input: 1, declaration: 1, tooling: 2 };

/** @param {string} dir @returns {boolean} true when `dir` holds at least one non-dot entry (a real install/sync). */
function hasRealEntry(dir) {
  try { return fs.readdirSync(dir).some((n) => !n.startsWith('.')); } catch { return false; }
}

const isText = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Does `name` resolve the way Node resolves it: a PARSEABLE `node_modules/<name>/package.json` at `fromDir` or any ancestor? An empty
 * directory or a corrupt manifest is not a package. A fast resolver check, not `npm ls`: entry points are not verified.
 */
function resolvesDep(fromDir, name) {
  let dir = path.resolve(fromDir);
  for (;;) {
    try { if (isPlainObject(JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', name, 'package.json'), 'utf8')))) return true; } catch { /* absent or corrupt: keep walking */ }
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

/**
 * Declared dependency names of one manifest (dependencies + devDependencies, minus any name also in optionalDependencies,
 * which npm lets be absent). A section that is present but not an object is a declaration problem, not an empty one.
 * @returns {{names: string[], bad: string[]}}
 */
function declaredDeps(pkg) {
  const bad = [];
  const section = (k) => { if (pkg[k] === undefined) return {}; if (!isPlainObject(pkg[k])) { bad.push(k); return {}; } return pkg[k]; };
  const optional = new Set(Object.keys(section('optionalDependencies')));
  return { names: [...Object.keys(section('dependencies')), ...Object.keys(section('devDependencies'))].filter((n) => !optional.has(n)), bad };
}

/** npm-workspace glob -> RegExp over a forward-slash relative directory: `*`, `**`, `{a,b}` (no other syntax is claimed). */
function globToRegExp(g) {
  if (/[\[\]?]/.test(g)) throw new Error(`workspace pattern "${g}" uses syntax this check does not implement ([ ] ?)`);
  if ((g.match(/{/g) ?? []).length !== (g.match(/}/g) ?? []).length) throw new Error(`workspace pattern "${g}" has unbalanced braces`);
  const sl = '/';
  let re = '';
  for (let i = 0; i < g.length; i += 1) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') { re += '.*'; i += 1; if (g[i + 1] === sl) i += 1; }
    else if (c === '*') re += '[^/]*';
    else if (c === '{') re += '(?:';
    else if (c === '}') re += ')';
    else if (c === ',') re += '|';
    else re += c.replace(/[.+?^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/**
 * Workspace manifests of an npm workspace root: every directory under the root (not dot, not node_modules, as deep as a pattern can reach) that
 * holds a package.json and matches a positive pattern and no `!` pattern.
 * @returns {{dirs: string[], bad: string[]}}
 */
function workspaceDirs(rootDir, pkg) {
  const raw = Array.isArray(pkg.workspaces) ? pkg.workspaces : (isPlainObject(pkg.workspaces) ? pkg.workspaces.packages : undefined);
  if (pkg.workspaces === undefined) return { dirs: [], bad: [] };
  if (!Array.isArray(raw) || !raw.every(isText)) return { dirs: [], bad: ['workspaces'] };
  const norm = (g) => g.replace(/^[.]\//, '').replace(/\/$/, '');
  const bad = [];
  const compile = (g) => { try { return globToRegExp(norm(g)); } catch (err) { bad.push(err.message); return null; } };
  const include = raw.filter((g) => !g.startsWith('!')).map(compile).filter(Boolean);
  const exclude = raw.filter((g) => g.startsWith('!')).map((g) => compile(g.slice(1))).filter(Boolean);
  if (bad.length) return { dirs: [], bad };
  // Walk no deeper than a pattern can reach: its segment count, or a fixed ceiling when it has a '**'.
  const reach = Math.max(1, ...raw.filter((g) => !g.startsWith('!')).map((g) => (g.includes('**') ? 8 : norm(g).split('/').length)));
  const dirs = [];
  const walk = (rel, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(path.join(rootDir, rel), { withFileTypes: true }); } catch (err) { bad.push(`cannot read workspace tree ${rel || '.'} (${err.code ?? err.message})`); return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (include.some((re) => re.test(r)) && !exclude.some((re) => re.test(r)) && fs.existsSync(path.join(rootDir, r, 'package.json'))) dirs.push(path.join(rootDir, r));
      if (depth + 1 < reach) walk(r, depth + 1);
    }
  };
  walk('', 0);
  return { dirs, bad };
}

/**
 * @param {string} rootDir the checkout (worktree) root
 * @param {{mainRoot?: string|null}} [opts] `mainRoot`: the MAIN checkout of this repo when `rootDir` is a linked worktree of it (the caller resolves it; this module stays git-free).
 * @returns {{ok: boolean, problems: Array<{kind: 'node_modules'|'tooling'|'input'|'declaration', what: string, remedy: string}>}}
 */
export function assessHydration(rootDir, { mainRoot = null } = {}) {
  const problems = [];
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    if (!isPlainObject(pkg)) throw new Error('not a JSON object');
  } catch (err) {
    pkg = null;
    // No package.json at all is a non-JS repo: nothing to resolve, so no node_modules problem. A present-but-unreadable or malformed one (a dangling symlink included: lstat sees the entry) is still a problem.
    if (err.code !== 'ENOENT' || fs.lstatSync(path.join(rootDir, 'package.json'), { throwIfNoEntry: false })) problems.push({ kind: 'declaration', what: `package.json unreadable (${err.code ?? err.message})`, remedy: 'restore package.json from git' });
  }

  if (pkg) {
    // Every declared dependency must RESOLVE as Node would (here or in an ancestor, as a real package): a directory holding one
    // unrelated package, an empty package directory, or an empty local one beside a real ancestor install are judged by the
    // packages themselves. A workspace manifest we cannot read is a declaration problem, never a silent skip.
    const units = [[rootDir, pkg, 'package.json']];
    const ws = workspaceDirs(rootDir, pkg);
    for (const k of ws.bad) problems.push({ kind: 'declaration', what: /\s/.test(k) ? k : `package.json "${k}" is malformed`, remedy: 'fix package.json' });
    for (const dir of ws.dirs) {
      const rel = path.relative(rootDir, dir).split(path.sep).join('/');
      try {
        const w = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        if (!isPlainObject(w)) throw new Error('not a JSON object');
        units.push([dir, w, `${rel}/package.json`]);
      } catch (err) { problems.push({ kind: 'declaration', what: `${rel}/package.json unreadable (${err.code ?? err.message})`, remedy: 'restore it from git' }); }
    }
    const missing = new Set();
    for (const [dir, m, label] of units) {
      const d = declaredDeps(m);
      for (const k of d.bad) problems.push({ kind: 'declaration', what: `${label} "${k}" is not an object`, remedy: 'fix package.json' });
      for (const n of d.names) if (!resolvesDep(dir, n)) missing.add(n);
    }
    if (missing.size) {
      const all = [...missing];
      const shown = all.slice(0, 3).join(', ') + (all.length > 3 ? `, +${all.length - 3} more` : '');
      problems.push({ kind: 'node_modules', what: `${all.length} declared dependenc${all.length === 1 ? 'y does' : 'ies do'} not resolve (${shown})`, remedy: 'npm ci' });
    }
  }

  const consumer = fs.existsSync(path.join(rootDir, LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST));
  if (consumer && !hasRealEntry(path.join(rootDir, LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR))) {
    problems.push({ kind: 'tooling', what: `${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/ is missing or empty`, remedy: 'npm run skills:hydrate' });
  }

  // A copy goes STALE: `skills:hydrate` copies once and nothing rechecks it (wine, 2026-12-06: 8 of 17 hydrated worktrees carried a pre-fix tree and a fix
  // read as "not in effect"). The bundle stamp (`commitSha` of the upstream commit the tree came from) must equal the main checkout's. A main stamp we cannot
  // read is not a verdict on this worktree (nothing to compare against), and the main checkout itself is the source, never stale.
  if (consumer && mainRoot && path.resolve(mainRoot) !== path.resolve(rootDir) && hasRealEntry(path.join(rootDir, LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR))) {
    const stamp = (dir) => { try { const sha = JSON.parse(fs.readFileSync(path.join(dir, LAYOUT_CONSTANTS.MANIFEST_PATH), 'utf8'))?.commitSha; return typeof sha === 'string' && /^[0-9a-f]{7,64}$/i.test(sha) ? sha.toLowerCase() : null; } catch { return null; } };
    const main = stamp(mainRoot);
    const here = stamp(rootDir);
    if (main && here !== main) {
      problems.push({ kind: 'tooling', what: `${LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR}/ is STALE: its bundle stamp is ${here ? here.slice(0, 8) : 'missing'}, the main checkout's is ${main.slice(0, 8)}`, remedy: 'npm run skills:hydrate' });
    }
  }

  const declFile = path.join(rootDir, REQUIRED_INPUTS_FILE);
  if (fs.existsSync(declFile)) {
    try {
      const decl = JSON.parse(fs.readFileSync(declFile, 'utf8'));
      const inputs = isPlainObject(decl) ? decl.inputs : undefined;
      if (!Array.isArray(inputs)) throw new Error('"inputs" is not an array');
      for (const i of inputs) {
        if (!isPlainObject(i) || !isText(i.path) || !isText(i.remedy)) throw new Error('each input needs a non-empty string path and remedy');
        const abs = path.resolve(rootDir, i.path);
        const rel = path.relative(path.resolve(rootDir), abs);
        if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error(`input path "${i.path}" must be inside the checkout and name a file or directory in it`);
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
