/**
 * @fileoverview Finds local copies of the test helpers consolidated in
 * `tests/helpers/fixtures.mjs`. A copy is any top-level `const <name> = <init>`
 * in a test file whose initialiser has the same syntax tree as a helper declared
 * in the "consolidated" section of that module — under ANY local name. Spacing,
 * comments, quote style, optional parentheses, trailing commas and semicolons do
 * not matter; anything that changes behaviour (a literal's value, an operator,
 * an identifier) does.
 *
 * Why it exists: `arch:drift` scored 211 mostly on per-file copies of these
 * helpers; consolidating them without a stop lets the copies come back.
 *
 * Out of reach by design: a closure-bound copy of a FACTORY's product
 * (`const mk = (p) => { ...TMP.push(d) }` next to `trackedMkdtemp`) has a
 * different tree and is not reported.
 *
 * @module scripts/lib/test-helper-dups
 */
import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';

/** Marker comment that opens the consolidated section of fixtures.mjs. */
export const SECTION_MARKER = 'Small per-file helper copies consolidated';

const NOISE_KEYS = new Set(['start', 'end', 'loc', 'range', 'extra', 'comments', 'leadingComments', 'trailingComments', 'innerComments']);

/** Position- and trivia-free serialisation of an AST node. */
const shapeOf = (node) => JSON.stringify(node, (key, value) => {
  if (NOISE_KEYS.has(key)) return undefined;
  return typeof value === 'bigint' ? `${value}n` : value;
});

/**
 * Top-level `const X = init` declarations of `src` (exported or not).
 * Throws on a file that does not parse: an unread file must never pass.
 * @returns {{name: string, shape: string, exported: boolean, start: number, line: number}[]}
 */
export function topLevelConsts(src) {
  const { program } = parse(src, { sourceType: 'unambiguous', allowReturnOutsideFunction: true });
  const out = [];
  for (const stmt of program.body) {
    const decl = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt;
    if (decl?.type !== 'VariableDeclaration' || decl.kind !== 'const') continue;
    for (const d of decl.declarations) {
      if (d.id.type !== 'Identifier' || !d.init) continue;
      out.push({ name: d.id.name, shape: shapeOf(d.init), exported: stmt !== decl, start: d.start, line: d.loc.start.line });
    }
  }
  return out;
}

/** Consolidated helpers: every EXPORTED const declared after the section marker (a private one cannot be imported). */
export function consolidatedHelpers(fixturesSrc) {
  const at = fixturesSrc.indexOf(SECTION_MARKER);
  if (at < 0) throw new Error(`fixtures.mjs lost its "${SECTION_MARKER}" marker`);
  return topLevelConsts(fixturesSrc).filter((c) => c.start > at && c.exported);
}

/** Copies of `helpers` in `src`: `[{name, helper, line}]`. */
export function findCopies(src, helpers) {
  const byShape = new Map(helpers.map((h) => [h.shape, h.name]));
  return topLevelConsts(src).filter((c) => byShape.has(c.shape)).map((c) => ({ name: c.name, helper: byShape.get(c.shape), line: c.line }));
}

/** Every `.mjs`/`.js`/`.cjs` under `dir`, repo-relative with forward slashes. */
export function listTestFiles(repoRoot, dir = 'tests') {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full); } else if (/\.(?:m?js|cjs)$/.test(e.name)) out.push(path.relative(repoRoot, full).replace(/\\/g, '/'));
    }
  };
  walk(path.join(repoRoot, dir));
  return out.sort();
}
