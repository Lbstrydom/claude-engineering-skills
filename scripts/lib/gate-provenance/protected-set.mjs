/**
 * @fileoverview The ONE protected-set model. The snapshot, the classification and the registered-only authorization check
 * all read this: registry entries + the base import closure of each registered gate entry point + the subprocess helpers
 * a closure module spawns (recursively, with their own closures). Comments are not code: a script only mentioned in one
 * is not protected by the mention, so protection never rests on prose - a helper no code names is declared in `spawns`.
 *
 * A module imported by a gate is code the verdict depends on; so is a script a gate SPAWNS, which no import graph sees.
 * Subprocess helpers (`.mjs`, `.cjs`, `.js`, `.sh`, `.ps1`, `.py` under `scripts/`) are named three ways in a closure module:
 * a whole string literal, several literals (`join(..., 'scripts', 'x.mjs')`), or inside a shell-command string
 * (`'node scripts/x.mjs --f'`). The module counts as spawning when it loads child_process (or the hidden-window wrapper)
 * itself, or imports by relative path a module that does (a local wrapper such as `runScript`). A `.sh`/`.ps1` helper is
 * read for the scripts its command lines run. Residual, which `spawns[]`
 * in `.gate-files.json` covers: computed paths, names with spaces inside a command string, scripts outside `scripts/`, and a wrapper two or more imports away.
 *
 * @module scripts/lib/gate-provenance/protected-set
 */
import path from 'node:path';
import { parse } from '@babel/parser';
import { collectImportClosure, parseImports, resolveSpecifier } from '../module-graph.mjs';

// ANY way of reaching child_process: a static import (named, aliased, namespace or default), require, or a dynamic import.
// The text form also sees a load spelled inside a source string (a `node -e` program).
const CHILD_PROCESS = /(?:from|require\s*[(]|import\s*[(])[^'"`]{0,20}['"](?:node:)?child_process['"]/;
// A module specifier that spawns: child_process, or this repo's hidden-window wrapper (`child-process.mjs`, by relative
// path). A same-named file elsewhere also matches, which only protects more.
const SPAWN_SPECIFIER = /^(?:(?:node:)?child_process|[.]{1,2}[/](?:[^/]+[/])*child-process[.]mjs)$/;
const HELPER_EXT = '(?:mjs|cjs|js|sh|ps1|py)';
const HELPER_PATH = new RegExp(`[.]${HELPER_EXT}$`);
const SCRIPT_LITERAL = new RegExp(`['"\`]((?:[.]/)?scripts/[A-Za-z0-9_./+@-]+[.]${HELPER_EXT})['"\`]`, 'g');
// A script inside a shell-command string. Flags are not parsed (a flag's value would have to be known per interpreter):
// a command segment that names an interpreter protects EVERY script token in it; so does a segment that starts with one,
// after any environment assignments and command prefixes (`NODE_ENV=test exec ./scripts/x.sh`).
const INTERPRETER = /\b(?:node|bash|sh|pwsh|powershell|python3?|tsx)(?:[.]exe)?(?![A-Za-z0-9_./\\-])/;
const COMMAND_SCRIPT = new RegExp(
  `(?<![A-Za-z0-9_-]|[A-Za-z0-9_][./\\\\])(?:[.][/\\\\])?(scripts[/\\\\][A-Za-z0-9_./\\\\+@-]+[.]${HELPER_EXT})(?![A-Za-z0-9_-]|[./\\\\][A-Za-z0-9_])`, 'g');
const BEFORE_EXECUTABLE = /^[\s"']*(?:(?:[A-Za-z_]\w*=[^\s"']*|env|exec|time|nohup|sudo)\s+)*["']?$/;
const SHELL_HELPER = /[.](?:sh|ps1)$/;
const SCRIPTS_HEAD = /^(?:\.\/)?scripts(?:\/|$)/;

/** A string literal's value, a template with no substitution included; null for anything computed. */
function literalValue(node) {
  if (node?.type === 'StringLiteral') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
}

/** Every node of the syntax tree. */
function* nodesOf(ast) {
  const stack = [ast.program];
  while (stack.length) {
    const node = stack.pop();
    yield node;
    for (const child of Object.values(node)) {
      for (const c of Array.isArray(child) ? child : [child]) if (c && typeof c.type === 'string') stack.push(c);
    }
  }
}

/** True when a real import, re-export, require or dynamic import loads a spawning module. */
function loadsSpawnModule(ast) {
  for (const node of nodesOf(ast)) {
    const isCallLoad = node.type === 'CallExpression' && (node.callee.type === 'Import' || node.callee.name === 'require');
    const specifier = literalValue(isCallLoad ? node.arguments[0] : node.source);
    if (specifier !== null && SPAWN_SPECIFIER.test(specifier)) return true;
  }
  return false;
}

/**
 * Script paths spelled as SEVERAL literals: the arguments of a call (`join(root, 'scripts', 'lib', 'a.mjs')`) or the
 * elements of an array. Read from the syntax tree, so comments and string contents cannot bend it. Every prefix that names
 * a helper file is a candidate: a later `'..'` can move the path, and protecting one file too many is the safe direction.
 */
function splitPathScripts(ast) {
  const out = [];
  const read = (list) => {
    const values = list.map(literalValue);
    for (let i = 0; i < values.length; i++) {
      if (values[i] === null || !SCRIPTS_HEAD.test(values[i])) continue;
      const parts = [];
      for (let j = i; j < values.length && values[j] !== null; j++) {
        parts.push(values[j]);
        const joined = path.posix.normalize(parts.join('/'));
        if (HELPER_PATH.test(joined)) out.push(joined);
      }
    }
  };
  for (const node of nodesOf(ast)) {
    if (Array.isArray(node.arguments)) read(node.arguments);
    if (node.type === 'ArrayExpression') read(node.elements);
  }
  return out;
}

/** The source with every comment blanked (offsets kept), and its syntax tree. */
function withoutComments(content) {
  const ast = parse(content, { sourceType: 'module', errorRecovery: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, attachComment: false });
  let code = content;
  for (const c of [...ast.comments].reverse()) code = code.slice(0, c.start) + ' '.repeat(c.end - c.start) + code.slice(c.end);
  return { ast, code };
}

/** Script paths a shell-command text runs. */
function scriptsInCommand(text) {
  const out = [];
  for (const segment of String(text).split(/[;&|()\n]/)) {
    const runs = INTERPRETER.test(segment);
    for (const m of segment.matchAll(COMMAND_SCRIPT)) {
      if (runs || BEFORE_EXECUTABLE.test(segment.slice(0, m.index))) out.push(path.posix.normalize(m[1].replaceAll('\\', '/')));
    }
  }
  return out;
}

/** Script paths named inside string literals and template text that read as a shell command. */
function commandScripts(ast) {
  const out = [];
  for (const node of nodesOf(ast)) {
    if (node.type === 'StringLiteral') out.push(...scriptsInCommand(node.value));
    else if (node.type === 'TemplateElement') out.push(...scriptsInCommand(node.value.cooked ?? ''));
  }
  return out;
}

/** True when this source itself loads child_process or the wrapper (any binding). */
function spawnsDirectly(content) {
  if (typeof content !== 'string' || !/child[_-]process/.test(content)) return false;
  const { ast, code } = withoutComments(content);
  return CHILD_PROCESS.test(code) || loadsSpawnModule(ast);
}

/** True when a relative import of `from` is a local wrapper: a module that itself spawns. One level only. */
function importsSpawnWrapper(content, { from, repoFiles, readFile }) {
  if (!from || !readFile) return false;
  return parseImports(content, { dynamic: true }).some((specifier) => {
    const { resolved } = resolveSpecifier({ fromFile: from, specifier, repoFiles });
    return Boolean(resolved) && /[.][cm]?js$/.test(resolved) && spawnsDirectly(readFile(resolved));
  });
}

/**
 * Existing repo scripts a spawning module names.
 * @param {string} content
 * @param {Set<string>} repoFiles
 * @param {{from?: string, readFile?: (p: string) => string|null}} [at] with both, a local spawn wrapper is followed
 */
export function subprocessScripts(content, repoFiles, { from, readFile } = {}) {
  // Every form of naming spells `scripts`.
  if (typeof content !== 'string' || !content.includes('scripts')) return [];
  // A shell helper runs what its command lines name; any other non-JS helper is not read for further helpers.
  if (from && SHELL_HELPER.test(from)) return scriptsInCommand(content.replace(/^\s*#.*$/gm, '')).filter((p) => repoFiles.has(p));
  if (from && !/[.][cm]?js$/.test(from)) return [];
  const { ast, code } = withoutComments(content);
  const named = new Set();
  for (const m of code.matchAll(SCRIPT_LITERAL)) named.add(m[1].replace(/^[.][/]/, ''));
  for (const p of [...splitPathScripts(ast), ...commandScripts(ast)]) named.add(p);
  const found = [...named].filter((p) => repoFiles.has(p));
  if (!found.length) return [];
  return spawnsDirectly(content) || importsSpawnWrapper(content, { from, repoFiles, readFile }) ? found : [];
}

/**
 * Closure of `entryPoints` over imports AND spawned helper scripts, to a fixpoint.
 * @returns {{files: string[], helpers: string[], unresolved: object[]}}
 */
export function protectedClosure({ entryPoints, repoFiles, readFile }) {
  const set = repoFiles instanceof Set ? repoFiles : new Set(repoFiles);
  const roots = new Set(entryPoints);
  const helpers = new Set();
  let closure;
  for (;;) {
    closure = collectImportClosure({ entryPoints: [...roots], repoFiles: set, readFile });
    let grew = false;
    for (const f of closure.files) {
      for (const h of subprocessScripts(readFile(f), set, { from: f, readFile })) {
        if (!roots.has(h) && !closure.files.includes(h)) { roots.add(h); helpers.add(h); grew = true; }
      }
    }
    if (!grew) break;
  }
  return { files: closure.files, helpers: [...helpers].sort(), unresolved: closure.unresolved };
}
