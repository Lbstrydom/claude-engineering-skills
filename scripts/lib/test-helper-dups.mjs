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

/**
 * Whitespace-normalise code. Runs of whitespace collapse ONLY outside string and
 * template literals, so `' a  b '` and `' a b '` stay different (a behavioural
 * variant is not a copy). Regex literals are not special-cased: a regex with a
 * run of spaces would be collapsed, which can only over-report, never hide a copy.
 */
export function norm(text) {
  let out = ''; let quote = null; let space = false;
  for (let k = 0; k < text.length; k++) {
    const ch = text[k];
    if (quote) {
      out += ch;
      if (ch === '\\') { out += text[++k] ?? ''; } else if (ch === quote) quote = null;
      continue;
    }
    if (/\s/.test(ch)) { space = true; continue; }
    if (space && out) out += ' ';
    space = false;
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    out += ch;
  }
  return out;
}

/**
 * Top-level `const X = RHS;` statements of `src` as `{name, rhs, line}`.
 * Statement end = the first line that closes all brackets and ends in `;`.
 * Strings, template literals and backslash escapes are skipped when counting.
 */
export function topLevelConsts(src) {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:export )?const (\w+)\s*=\s*(.*)$/.exec(lines[i]);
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
      // A statement ends at a closed bracket depth on a `;` line, or - for a
      // semicolonless one - when the next line starts a new top-level construct.
      if (depth <= 0 && quote === null) {
        const next = lines[j + 1];
        if (/;\s*$/.test(L) || next === undefined || /^(?:[A-Za-z_$/@]|\s*$)/.test(next)) end = j;
      }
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
