/**
 * @fileoverview The ONE protected-set model. The snapshot, the classification and the registered-only authorization check
 * all read this: registry entries + the base import closure of each registered gate entry point + the subprocess helpers
 * a closure module spawns (recursively, with their own closures).
 *
 * A module imported by a gate is code the verdict depends on; so is a script a gate SPAWNS, which no import graph sees.
 * Subprocess helpers are found as string literals (`scripts/x.mjs`, or `join(..., 'scripts', 'x.mjs')`) in a closure
 * module that mentions a process-spawning call. Computed paths are not followed - the residual, named in the doc.
 *
 * @module scripts/lib/gate-provenance/protected-set
 */
import path from 'node:path';
import { collectImportClosure } from '../module-graph.mjs';

// ANY way of reaching child_process: a static import (named, aliased, namespace or default), require, or a dynamic import.
const CHILD_PROCESS = /(?:from|require\s*[(]|import\s*[(])[^'"`]{0,20}['"](?:node:)?child_process['"]/;
const SCRIPT_LITERAL = /['"`]((?:\.\/)?scripts\/[A-Za-z0-9_./-]+\.mjs)['"`]/g;
// `'scripts', 'a.mjs'`, `'scripts', 'lib', 'a.mjs'` and `'scripts/lib', 'a.mjs'`: a literal under `scripts`, then every
// literal argument after it, joined.
// Between two arguments: blanks, a comma and comments (the text is read raw, see `subprocessScripts`).
const GAP = String.raw`(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*`;
const ARG = String.raw`['"\x60][A-Za-z0-9_./-]+['"\x60]`;
const JOIN_LITERAL = new RegExp(String.raw`['"\x60]((?:\.\/)?scripts(?:\/[A-Za-z0-9_.-]+)*\/?)['"\x60]((?:${GAP},${GAP}${ARG})+)`, 'g');
const JOIN_SEGMENT = /['"`]([^'"`]+)['"`]/g;

/** Existing repo scripts named by a module that imports child_process (any binding). */
export function subprocessScripts(content, repoFiles) {
  if (typeof content !== 'string' || !CHILD_PROCESS.test(content)) return [];
  const out = new Set();
  for (const m of content.matchAll(SCRIPT_LITERAL)) out.add(m[1].replace(/^\.\//, ''));
  for (const m of content.matchAll(JOIN_LITERAL)) {
    // Comments go first: quoted text inside one is not an argument.
    const segments = [...m[2].replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*\n/g, ' ').matchAll(JOIN_SEGMENT)].map((s) => s[1]);
    // The script is the argument that ends in `.mjs`; anything after it is an argument of the spawned command.
    const end = segments.findIndex((s) => s.endsWith('.mjs'));
    // Normalised: `join()` resolves `..` and `.`, so the spawned file is the resolved one.
    if (end !== -1) out.add(path.posix.normalize([m[1], ...segments.slice(0, end + 1)].join('/')));
  }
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
