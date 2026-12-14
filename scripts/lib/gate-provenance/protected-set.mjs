/**
 * @fileoverview The ONE protected-set model. The snapshot, the classification and the registered-only authorization check
 * all read this: registry entries + the base import closure of each registered gate entry point + the subprocess helpers
 * a closure module spawns (recursively, with their own closures). Comments are not code: a script only mentioned in one
 * is not protected by the mention, so protection never rests on prose - a helper no code names is declared in `spawns`.
 *
 * A module imported by a gate is code the verdict depends on; so is a script a gate SPAWNS, which no import graph sees.
 * Subprocess helpers are found as string literals (`scripts/x.mjs` in the raw text, or `join(..., 'scripts', 'x.mjs')` in the syntax tree) in a closure
 * module that mentions a process-spawning call. Computed paths are not followed - the residual, named in the doc.
 *
 * @module scripts/lib/gate-provenance/protected-set
 */
import path from 'node:path';
import { parse } from '@babel/parser';
import { collectImportClosure } from '../module-graph.mjs';

// ANY way of reaching child_process: a static import (named, aliased, namespace or default), require, or a dynamic import.
// `child-process.mjs` is this repo's hidden-window wrapper: a module importing it spawns just the same.
const CHILD_PROCESS = /(?:from|require\s*[(]|import\s*[(])[^'"`]{0,20}['"](?:(?:node:)?child_process|(?:[.]{1,2}\/)[^'"`]*child-process[.]mjs)['"]/;
const SCRIPT_LITERAL = /['"`]((?:\.\/)?scripts\/[A-Za-z0-9_./-]+\.mjs)['"`]/g;
const SCRIPTS_HEAD = /^(?:\.\/)?scripts(?:\/|$)/;

/** A string literal's value, a template with no substitution included; null for anything computed. */
function literalValue(node) {
  if (node?.type === 'StringLiteral') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
}

/**
 * Script paths spelled as SEVERAL literals: the arguments of a call (`join(root, 'scripts', 'lib', 'a.mjs')`) or the
 * elements of an array. Read from the syntax tree, so comments and string contents cannot bend it. Every prefix that names
 * a `.mjs` is a candidate: a later `'..'` can move the path, and protecting one file too many is the safe direction.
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
        if (joined.endsWith('.mjs')) out.push(joined);
      }
    }
  };
  const stack = [ast.program];
  while (stack.length) {
    const node = stack.pop();
    if (Array.isArray(node.arguments)) read(node.arguments);
    if (node.type === 'ArrayExpression') read(node.elements);
    for (const child of Object.values(node)) {
      for (const c of Array.isArray(child) ? child : [child]) if (c && typeof c.type === 'string') stack.push(c);
    }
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

/** Existing repo scripts named by a module that imports child_process (any binding). */
export function subprocessScripts(content, repoFiles) {
  if (typeof content !== 'string' || !CHILD_PROCESS.test(content)) return [];
  const { ast, code } = withoutComments(content);
  if (!CHILD_PROCESS.test(code)) return [];
  const out = new Set();
  for (const m of code.matchAll(SCRIPT_LITERAL)) out.add(m[1].replace(/^\.\//, ''));
  for (const p of splitPathScripts(ast)) out.add(p);
  return [...out].filter((p) => repoFiles.has(p));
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
      for (const h of subprocessScripts(readFile(f), set)) {
        if (!roots.has(h) && !closure.files.includes(h)) { roots.add(h); helpers.add(h); grew = true; }
      }
    }
    if (!grew) break;
  }
  return { files: closure.files, helpers: [...helpers].sort(), unresolved: closure.unresolved };
}
