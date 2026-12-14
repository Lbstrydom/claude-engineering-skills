/**
 * @fileoverview Repo stack detection — pure functions used by the
 * `cross-skill.mjs detect-stack` subcommand. Shared detection logic for
 * /plan, /ship-checked which each run this at their Phase 0.
 *
 * All functions are synchronous; filesystem + `git ls-files` only. No
 * network, no cache. (`git ls-files` is a subprocess used by the
 * architecture-intent Java detection — bounded, falls back to root markers
 * when the repo is not a git checkout.)
 * @module scripts/lib/repo-stack
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync, execFileSync } from './child-process.mjs';
import { listRepoFiles } from './repo-inventory.mjs';

const PYTHON_MARKERS = ['pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.py', 'uv.lock'];
const JS_MARKERS = ['package.json'];
const JAVA_ROOT_MARKERS = [
  'pom.xml', 'build.gradle', 'build.gradle.kts',
  'settings.gradle', 'settings.gradle.kts',
];

/**
 * Detect the repo's primary stack.
 * @param {string} [cwd] — defaults to process.cwd()
 * @returns {{
 *   stack: 'js-ts' | 'python' | 'mixed' | 'unknown',
 *   pythonFramework: 'fastapi' | 'django' | 'flask' | 'none' | null,
 *   detectedFrom: string[],
 *   stackKinds: Array<'js-ts'|'python'|'java'|'csharp'|'postgres'>,
 * }}
 *
 * Note: `stack` and `stackKinds` are intentionally different models.
 * `stack` (consumed by /plan's principle-profile selector) stays the
 * 4-value enum. `stackKinds` (consumed by the arch-intent adapter
 * selector) is the per-stack list and is the ONLY field that carries
 * `java`/`postgres` — those have no /plan profile, so widening `stack`
 * would break that selector. Deliberate split.
 */
/**
 * The `detectRepoStack` values the architectural-memory extractor can index
 * (ts-morph for JS/TS, the Python parser stage for Python). ONE set, read by
 * both `symbol-index/refresh.mjs`'s stack gate and the fit-check verdict, so
 * the two cannot drift (docs/plans/python-arch-memory-indexing.md).
 */
export const ARCH_INDEXED_STACKS = Object.freeze(new Set(['js-ts', 'mixed', 'python']));

export function detectRepoStack(cwd = process.cwd()) {
  const detectedFrom = [];

  const jsMarkers = JS_MARKERS.filter(m => fs.existsSync(path.join(cwd, m)));
  const pyMarkers = PYTHON_MARKERS.filter(m => fs.existsSync(path.join(cwd, m)));
  detectedFrom.push(...jsMarkers, ...pyMarkers);

  // Validate package.json has deps (empty shell doesn't count as JS/TS stack)
  let hasJs = false;
  if (jsMarkers.length > 0) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
      hasJs = !!(
        (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) ||
        (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0)
      );
    } catch {
      hasJs = false;
    }
  }

  const hasPy = pyMarkers.length > 0;

  let stack;
  if (hasJs && hasPy) stack = 'mixed';
  else if (hasJs) stack = 'js-ts';
  else if (hasPy) stack = 'python';
  else stack = 'unknown';

  const pythonFramework = hasPy ? detectPythonFramework(cwd) : null;

  // Architecture-intent extension: list of stack kinds for per-stack
  // adapter selection.  For non-mixed: singleton or empty.
  const stackKinds = [];
  if (hasJs) stackKinds.push('js-ts');
  if (hasPy) stackKinds.push('python');
  if (hasJavaSources(cwd)) {
    stackKinds.push('java');
    // detectedFrom holds only JS/Python markers at this point, so any Java
    // root markers present are appended unconditionally.
    detectedFrom.push(...JAVA_ROOT_MARKERS.filter(m => fs.existsSync(path.join(cwd, m))));
  }
  if (hasCsharpSources(cwd)) stackKinds.push('csharp');
  if (hasPostgresSources(cwd)) stackKinds.push('postgres');

  return { stack, pythonFramework, detectedFrom, stackKinds };
}

// Conventional migration directories. Only `supabase/migrations` is a
// content-check-free strong signal (Supabase is Postgres-exclusive); the
// rest are dialect-agnostic and fall through to the content check.
const PG_STRONG_DIR = 'supabase/migrations';
// Postgres-DISTINCTIVE content markers. Excluded as NOT Postgres-exclusive:
// `create table` (generic), `returning`/`on conflict` (SQLite/MariaDB also),
// and `$$` — MySQL/MariaDB schema dumps use `DELIMITER $$` for stored
// procedures, so a dollar sequence is not Postgres-distinctive. The three
// retained markers are genuinely Postgres-only: row-level-security policies,
// the PL/pgSQL language, and the `jsonb` type. Lowercased before test.
const PG_CONTENT_MARKERS = ['create policy', 'language plpgsql', 'jsonb'];

/**
 * Data-driven Postgres detection (architecture-intent PR-C). True when
 * EITHER a `supabase/migrations` directory exists (Supabase is
 * Postgres-exclusive — an unambiguous signal) OR `git ls-files` reports
 * `.sql` files AND a bounded content sample contains a Postgres-distinctive
 * DDL marker. Generic ANSI SQL and other dialects do not trigger detection.
 *
 * @param {string} cwd
 * @returns {boolean}
 */
export function hasPostgresSources(cwd = process.cwd()) {
  if (fs.existsSync(path.join(cwd, PG_STRONG_DIR))) return true;
  let sqlFiles = [];
  try {
    const out = execSync('git ls-files --cached --others --exclude-standard -- "*.sql"', {
      cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
    sqlFiles = out.split('\n').map(l => l.trim()).filter(Boolean);
  } catch {
    return false; // not a git repo — strong-dir fast path already returned false
  }
  // Bounded content sample — widened to first ≤20 files, first 16 KiB each
  // (H4: the prior 5×4 KiB window could miss a Postgres repo whose
  // distinctive syntax appears later). Still bounded — detection never
  // scans the whole file set.
  const SAMPLE_BYTES = 16 * 1024;
  for (const rel of sqlFiles.slice(0, 20)) {
    let head = '';
    let fd;
    try {
      fd = fs.openSync(path.join(cwd, rel), 'r');
      const buf = Buffer.alloc(SAMPLE_BYTES);
      const n = fs.readSync(fd, buf, 0, SAMPLE_BYTES, 0);
      head = buf.toString('utf-8', 0, n).toLowerCase();
    } catch { continue; }
    finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* already closed */ } } }
    if (PG_CONTENT_MARKERS.some(mk => head.includes(mk))) return true;
  }
  return false;
}

/**
 * Data-driven Java detection (architecture-intent PR-B). True when EITHER a
 * Java build marker sits in the repo root (fast path) OR `git ls-files`
 * reports at least one `.java` file (covers monorepos with nested modules
 * and no root marker). The `git ls-files` call is wrapped — a non-git repo
 * falls back to the root-marker fast path only.
 *
 * The top-level `stack` field is NOT extended to a Java value; only
 * `stackKinds` gains `java`, which is all the arch-intent adapter selector
 * reads.
 *
 * @param {string} cwd
 * @returns {boolean}
 */
export function hasJavaSources(cwd = process.cwd()) {
  if (JAVA_ROOT_MARKERS.some(m => fs.existsSync(path.join(cwd, m)))) return true;
  try {
    // --cached --others --exclude-standard: tracked AND untracked-not-ignored,
    // so a freshly-added (uncommitted) .java file is still detected — matches
    // how adapter-contract.mjs::inventoryFiles enumerates source files.
    // maxBuffer raised to 64 MiB: the default 1 MiB overflows in large
    // monorepos (>~12k .java files) and would throw maxBuffer-exceeded.
    const list = (args) => execSync(`git ls-files ${args}`, {
      cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    }).split('\n').filter(l => l.trim().length > 0);
    const present = new Set(list('--cached --others --exclude-standard -- "*.java"'));
    // `--cached` still lists a tracked file deleted from the working tree; the deletion must win (same as hasCsharpSources).
    for (const gone of list('--deleted -- "*.java"')) present.delete(gone);
    return present.size > 0;
  } catch {
    return false; // not a git repo — fast path already returned false
  }
}

/**
 * C# detection: a `.csproj`, `.sln`, `.slnx` or `.cs` path anywhere under `cwd`. Read from git's own inventory —
 * tracked AND untracked-not-ignored, minus deletions, the same population the audit's scope uses (it mirrors
 * `repo-inventory.mjs::listRepoFiles`) — so a freshly added (uncommitted) project is detected and a deleted-but-tracked
 * one is not. Scoped to `cwd`, unlike `listRepoFiles`, which always lists the whole repository. A non-git directory
 * falls back to that inventory's filesystem walk. Not a root-marker probe:
 * a monorepo's C# service (storyline's `services/template-renderer-openxml`) has no marker at the repo root.
 *
 * `csharp` is a stack the symbol indexer and the architecture-intent adapters do NOT cover (no adapter exists), so its
 * presence is what makes fit-check say PARTIAL/MISMATCH and the map banner say "not indexed" instead of staying silent.
 *
 * @param {string} cwd
 * @returns {boolean}
 */
export function hasCsharpSources(cwd = process.cwd()) {
  const globs = ['*.csproj', '*.sln', '*.slnx', '*.cs'];
  const run = (args) => execFileSync('git', [...args, '--', ...globs], {
    cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024,
  }).split('\n').filter((l) => l.trim().length > 0);
  try {
    // Scoped to `cwd` by git itself: a directory inside a larger repository (a fixture, a package) sees only its own files.
    const present = new Set(run(['ls-files', '--cached', '--others', '--exclude-standard']));
    // `--cached` still lists a tracked file that was deleted from the working tree; the deletion must win.
    for (const gone of run(['ls-files', '--deleted'])) present.delete(gone);
    return present.size > 0;
  } catch {
    // not a git work-tree: the canonical inventory's filesystem walk
    try {
      return listRepoFiles({ baseDir: cwd }).files.some((f) => /\.(?:csproj|sln|slnx|cs)$/i.test(f));
    } catch {
      return false;
    }
  }
}

/**
 * Detect the Python framework from pyproject.toml / requirements.txt / Pipfile
 * by looking for framework package names in dependency declarations. Prefers
 * the first match in order FastAPI → Django → Flask. Does not parse TOML
 * properly — a substring match is sufficient for detection.
 * @param {string} cwd
 * @returns {'fastapi'|'django'|'flask'|'none'}
 */
export function detectPythonFramework(cwd = process.cwd()) {
  const candidates = ['pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.py'];
  let deps = '';
  for (const f of candidates) {
    const p = path.join(cwd, f);
    if (fs.existsSync(p)) {
      try { deps += '\n' + fs.readFileSync(p, 'utf8').toLowerCase(); } catch { /* skip unreadable */ }
    }
  }
  // manage.py is a strong Django signal even without deps file
  if (fs.existsSync(path.join(cwd, 'manage.py'))) return 'django';
  if (/\bfastapi\b/.test(deps)) return 'fastapi';
  if (/\bdjango\b/.test(deps)) return 'django';
  if (/\bflask\b/.test(deps)) return 'flask';
  return 'none';
}

/**
 * Detect the Python environment manager — used by /ship-checked for pre-push tool discovery.
 * Caller must opt in (skills that don't need this pay nothing).
 * @param {string} cwd
 * @returns {'poetry'|'uv'|'pipenv'|'venv'|'none'}
 */
export function detectPythonEnvironmentManager(cwd = process.cwd()) {
  if (fs.existsSync(path.join(cwd, 'poetry.lock'))) return 'poetry';
  if (fs.existsSync(path.join(cwd, 'uv.lock')) || fs.existsSync(path.join(cwd, 'uv.toml'))) return 'uv';
  if (fs.existsSync(path.join(cwd, 'Pipfile.lock'))) return 'pipenv';
  if (fs.existsSync(path.join(cwd, '.venv')) || fs.existsSync(path.join(cwd, 'venv'))) return 'venv';
  return 'none';
}
