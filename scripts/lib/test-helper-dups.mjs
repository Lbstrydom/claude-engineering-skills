/**
 * @fileoverview Finds local copies of the test helpers consolidated in
 * `tests/helpers/fixtures.mjs`. A copy is any top-level `const <name> = <rhs>;`
 * in a `tests/**` file whose whitespace-normalised RHS equals the RHS of a
 * helper exported from the "consolidated" section of that module — under ANY
 * local name, so a renamed copy is still caught.
 *
 * Why it exists: `arch:drift` scored 211 mostly on per-file copies of these
 * helpers; consolidating them without a stop lets the copies come back.
 *
 * @module scripts/lib/test-helper-dups
 */
import fs from 'node:fs';
import path from 'node:path';

/** Marker comment that opens the consolidated section of fixtures.mjs. */
export const SECTION_MARKER = 'Small per-file helper copies consolidated';

export const norm = (t) => t.replace(/\s+/g, ' ').trim();

/**
 * Top-level `const X = RHS;` statements of `src` as `{name, rhs, line}`.
 * Statement end = the first line that closes all brackets and ends in `;`.
 * Strings, template literals and backslash escapes are skipped when counting.
 */
export function topLevelConsts(src) {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:export )?const (\w+) = (.*)$/.exec(lines[i]);
    if (!m) continue;
    let depth = 0; let quote = null; let end = -1;
    for (let j = i; j < lines.length && end < 0; j++) {
      const L = j === i ? m[2] : lines[j];
      for (let k = 0; k < L.length; k++) {
        const ch = L[k];
        if (quote) { if (ch === '\\') k++; else if (ch === quote) quote = null; continue; }
        if (ch === '\\') { k++; continue; }
        if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
        if ('({['.includes(ch)) depth++; else if (')}]'.includes(ch)) depth--;
      }
      if (quote !== '`') quote = null;
      if (depth <= 0 && /;\s*$/.test(L)) end = j;
    }
    if (end < 0) continue;
    const text = [m[2], ...lines.slice(i + 1, end + 1)].join('\n');
    out.push({ name: m[1], rhs: norm(text.replace(/;\s*$/, '')), line: i + 1 });
    i = end;
  }
  return out;
}

/** Consolidated helpers: `{name, rhs}` for every const after the section marker. */
export function consolidatedHelpers(fixturesSrc) {
  const at = fixturesSrc.indexOf(SECTION_MARKER);
  if (at < 0) throw new Error(`fixtures.mjs lost its "${SECTION_MARKER}" marker`);
  const tail = fixturesSrc.slice(at);
  return topLevelConsts(tail).filter((c) => c.rhs.length >= 20);
}

/** Copies of `helpers` in `src`: `[{name, helper, line}]`. */
export function findCopies(src, helpers) {
  const byRhs = new Map(helpers.map((h) => [h.rhs, h.name]));
  return topLevelConsts(src).filter((c) => byRhs.has(c.rhs)).map((c) => ({ name: c.name, helper: byRhs.get(c.rhs), line: c.line }));
}

/** Every `*.mjs` under `dir`, repo-relative with forward slashes. */
export function listTestFiles(repoRoot, dir = 'tests') {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full); } else if (e.name.endsWith('.mjs')) out.push(path.relative(repoRoot, full).replace(/\\/g, '/'));
    }
  };
  walk(path.join(repoRoot, dir));
  return out.sort();
}
