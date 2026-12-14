#!/usr/bin/env node
/**
 * @fileoverview `spawn:hidden:gate` — a child process is spawned hidden by
 * default, so a new direct use of `child_process` may not appear.
 *
 * On Windows a console program spawned by a console-less process (a detached
 * worker, a GUI host) opens a visible window unless the spawn passes
 * `windowsHide`. `scripts/lib/child-process.mjs` passes it by default; this gate
 * keeps callers on that wrapper. It is enforced by tests/hidden-spawns.test.mjs.
 *
 * What is an offender:
 *   - under `scripts/`: any import, re-export, dynamic import or require of
 *     `child_process` outside the wrapper, and any source STRING that loads it
 *     (a `node -e` program);
 *   - under both roots: a use of a statically imported binding other than as a
 *     call whose options end in `windowsHide: true`, so a baselined file cannot
 *     gain an unhidden call;
 *   - under `.claude/hooks/` (standalone, so they cannot import the wrapper) a
 *     static import alone is allowed.
 *
 * Drift-only against `.hidden-spawn-baseline.json`: growth fails, and so does an
 * unrecorded shrink. Shrink the baseline; raising it is the owner's call.
 *
 * Usage: node scripts/check-hidden-spawns.mjs [--json] [--update]
 * Exit codes: 0 — at baseline · 1 — drift or scan failure · 2 — argv error.
 *
 * @module scripts/check-hidden-spawns
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import { emit, hasFlag, assertKnownFlags, ArgvError } from './lib/cli-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';

const KNOWN_FLAGS = ['--json', '--update', '--selfcheck-relocation'];
const BASELINE_PATH = '.hidden-spawn-baseline.json';
const WRAPPER = 'scripts/lib/child-process.mjs';
const SCAN_DIRS = ['scripts', '.claude/hooks'];
const MODULE = /^(node:)?child_process$/;
const traverse = _traverse?.default?.default ?? _traverse?.default ?? _traverse;
const LOADS_IN_STRING = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)['"](?:node:)?child_process['"]/;

function listSources(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'node_modules') listSources(p, out);
    } else if (/\.(mjs|cjs|js)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

const literal = (n) => (n?.type === 'StringLiteral' ? n.value : null);

/** The specifier a node loads, when the node is a module load. */
function loadedModule(n) {
  if (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') {
    return literal(n.source);
  }
  if (n.type === 'ImportExpression') return literal(n.source);
  if (n.type === 'CallExpression' && (n.callee.type === 'Import' || n.callee.name === 'require')) {
    return literal(n.arguments[0]);
  }
  return null;
}

const keyName = (p) => (p.computed ? null : p.key?.name ?? p.key?.value);

/**
 * True when the call's last object argument sets `windowsHide: true` and nothing
 * after that property (a spread, a computed key, a second one) can override it.
 */
function isHiddenCall(call) {
  const options = call.arguments.findLast((a) => a.type === 'ObjectExpression');
  if (!options) return false;
  const at = options.properties.findLastIndex((p) => keyName(p) === 'windowsHide' && p.value?.value === true);
  return at >= 0 && options.properties.slice(at + 1).every((p) => p.type !== 'SpreadElement' && keyName(p) && keyName(p) !== 'windowsHide');
}

/** Default, namespace and `{ default as cp }` bind the module, not one function. */
const isModuleBinding = (s) => s.type !== 'ImportSpecifier' || (s.imported.name ?? s.imported.value) === 'default';

/** A use of an imported binding is safe only as the callee of a hidden call. */
function isHiddenUse(ref, isNamespace) {
  let callee = ref;
  if (isNamespace) {
    if (!ref.parentPath.isMemberExpression() || ref.key !== 'object') return false;
    callee = ref.parentPath;
  }
  return callee.key === 'callee' && callee.parentPath.isCallExpression() && isHiddenCall(callee.parentPath.node);
}

/**
 * Offences in one source text.
 *
 * @param {string} source
 * @param {string} rel repo-relative path, forward slashes
 * @returns {string[]} one entry per offence: `import`, `string` or `unhidden-use`
 */
export function findOffences(source, rel) {
  if (rel === WRAPPER) return [];
  const ast = parse(source, { sourceType: 'unambiguous', allowReturnOutsideFunction: true });
  // A hook is standalone and may import child_process statically; its uses are judged.
  const isHook = rel.startsWith('.claude/hooks/');
  const out = [];
  traverse(ast, {
    enter(p) {
      const n = p.node;
      const spec = loadedModule(n);
      if (spec && MODULE.test(spec)) {
        if (!isHook || n.type !== 'ImportDeclaration') out.push('import');
        for (const s of n.type === 'ImportDeclaration' ? n.specifiers : []) {
          const refs = p.scope.getBinding(s.local.name)?.referencePaths ?? [];
          for (const ref of refs) {
            if (!isHiddenUse(ref, isModuleBinding(s))) out.push('unhidden-use');
          }
        }
        return;
      }
      // An embedded `node -e` program cannot be judged from here: always recorded.
      const text = n.type === 'StringLiteral' ? n.value : n.type === 'TemplateElement' ? n.value.raw : null;
      if (text && LOADS_IN_STRING.test(text)) out.push('string');
    },
  });
  return out;
}

/** @returns {{ids: string[], errors: string[]}} line-independent `file::kind#n` identities */
export function scanTree(repoRoot) {
  const ids = [];
  const errors = [];
  for (const dir of SCAN_DIRS) {
    for (const abs of listSources(path.join(repoRoot, dir)).sort()) {
      const rel = path.relative(repoRoot, abs).split(path.sep).join('/');
      try {
        const seen = {};
        for (const kind of findOffences(fs.readFileSync(abs, 'utf8'), rel)) {
          seen[kind] = (seen[kind] ?? 0) + 1;
          ids.push(`${rel}::${kind}#${seen[kind]}`);
        }
      } catch (err) {
        errors.push(`${rel}: ${err.message}`);
      }
    }
  }
  return { ids, errors };
}

/** @returns {string[] | null} null when missing or malformed: that fails the gate. */
function readBaseline(repoRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(repoRoot, BASELINE_PATH), 'utf8'));
    if (Array.isArray(parsed?.ids) && new Set(parsed.ids).size === parsed.ids.length) return parsed.ids;
    process.stderr.write('  [hidden-spawns] baseline is malformed (expected unique `ids`)\n');
  } catch (err) {
    process.stderr.write(`  [hidden-spawns] baseline unreadable: ${err.message}\n`);
  }
  return null;
}

function writeBaseline(repoRoot, ids) {
  const body = {
    _description: 'Uses of child_process that do not go through scripts/lib/child-process.mjs, per '
      + 'scripts/check-hidden-spawns.mjs. Shrink this list; raising it needs the owner.',
    total: ids.length,
    ids,
  };
  fs.writeFileSync(path.join(repoRoot, BASELINE_PATH), `${JSON.stringify(body, null, 2)}\n`);
}

function main() {
  if (process.argv.includes('--selfcheck-relocation')) {
    console.log('OK');
    process.exit(0);
  }
  try {
    assertKnownFlags(process.argv, KNOWN_FLAGS, { cli: 'check-hidden-spawns' });
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); process.exit(2); }
    throw err;
  }

  const repoRoot = path.resolve(process.cwd());
  const { ids, errors } = scanTree(repoRoot);

  if (hasFlag('update')) {
    if (errors.length > 0) {
      process.stderr.write(`  [hidden-spawns] refusing to re-baseline, scan failed:\n    ${errors.join('\n    ')}\n`);
      process.exitCode = 1;
      return;
    }
    writeBaseline(repoRoot, ids);
    process.stderr.write(`  [hidden-spawns] baseline re-written: ${ids.length}\n`);
    return;
  }

  const read = readBaseline(repoRoot);
  const base = read ?? [];
  const known = new Set(base);
  const current = new Set(ids);
  const added = ids.filter((id) => !known.has(id));
  const removed = base.filter((id) => !current.has(id));
  const ok = read !== null && errors.length === 0 && added.length === 0 && removed.length === 0;

  if (hasFlag('json')) {
    // emit() sets the non-zero exit status for ok:false.
    emit({ ok, total: ids.length, baseline: base.length, added, removed, scanErrors: errors });
    return;
  }
  if (errors.length > 0) {
    process.stderr.write(`  [hidden-spawns] SCAN FAILED:\n    ${errors.join('\n    ')}\n`);
  }
  if (added.length > 0) {
    process.stderr.write(
      `  [hidden-spawns] DRIFT: ${added.length} NEW use(s) of child_process that may open a console window:\n`
      + `${added.map((id) => `    ${id}\n`).join('')}`
      + `  Fix: import from ${WRAPPER} (hooks: pass \`windowsHide: true\`).\n`,
    );
  } else if (removed.length > 0) {
    process.stderr.write(
      `  [hidden-spawns] ${ids.length}, down from ${base.length} — ratchet DOWN with:\n`
      + '    node scripts/check-hidden-spawns.mjs --update\n',
    );
  }
  if (!ok) { process.exitCode = 1; return; }
  process.stderr.write(`  [hidden-spawns] ${ids.length} direct use(s), at baseline\n`);
}

if (isInvokedAsScript(import.meta.url)) {
  main();
}
