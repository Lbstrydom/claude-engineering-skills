/**
 * @fileoverview Quote-aware comment stripping for source scans (`check-cli-flags`, `check-emit-exit-agreement`). A library of
 * its own so a gate can use it without importing a CLI whose path list and child_process import become its own edges.
 * @module scripts/lib/strip-comments
 */

/**
 * Strip `//` and block comments, leaving string/template literals intact.
 *
 * Needed because both `rejectsUnknownFlags` routes (check-cli-flags.mjs) are text matches, and PROSE
 * ABOUT a guard is not a guard. Live case (2026-07-20, found while adding
 * polarity): `sync-to-repos.mjs` — which writes into consumer repos and is
 * unguarded — silently left the census because a comment added in the SAME
 * commit that fixed the sync-payload gap mentions `assertKnownFlags` by name.
 * The gate then reported it under "baseline can shrink — fixed or gone", i.e.
 * a regression dressed as a win. The header's warning that a detector
 * misreporting the FIXED state trains people to ignore it applies at least as
 * hard in this direction: misreporting the BROKEN state is silent.
 *
 * A naive `/\/\/.*$/` would eat real code after a `'http://…'` literal, so
 * quotes are tracked. Comments are stripped only for the GUARD check, never for
 * `parsesFlags` — see that function for why the asymmetry is deliberate.
 */
// A `/` starts a regex literal where an expression may start: at the beginning, after an operator or opening bracket,
// or after a keyword that takes an expression. Anywhere else it is division.
function opensRegex(out, last) {
  if (last === '' || '(,=:[!&|?{;+-*%<>~^'.includes(last)) return true;
  return /(?:^|[^\w$.])(?:return|typeof|case|in|of|delete|void|throw|new|else|do|yield|await)\s*$/.test(out.slice(-12));
}

/** Index just past the regex literal opening at `i`, or -1 when the line ends first (so it was not one). */
function regexEnd(src, i) {
  let inClass = false;
  for (let j = i + 1; j < src.length && src[j] !== '\n'; j++) {
    if (src[j] === '\\') j++;
    else if (inClass) inClass = src[j] !== ']';
    else if (src[j] === '[') inClass = true;
    else if (src[j] === '/') return j + 1;
  }
  return -1;
}

export function stripComments(src) {
  let out = '';
  // The last non-blank character of CODE kept so far: it decides whether a `/` opens a regex literal or divides.
  let last = '';
  // One entry per open `${` of a template literal: the `{` depth inside it, so its closing `}` returns to the template.
  const braces = [];
  let i = 0;
  let quote = null; // "'" | '"' | '`' when inside a literal
  while (i < src.length) {
    const c = src[i], next = src[i + 1];
    if (quote) {
      if (c === '\\') { out += c + (next ?? ''); i += 2; continue; }
      if (quote === '`' && c === '$' && next === '{') { braces.push(0); quote = null; last = '{'; out += c + next; i += 2; continue; }
      if (c === quote) { quote = null; last = c; }
      out += c; i++; continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; out += c; i++; continue; }
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue; // leave the \n for the next iteration
    }
    if (c === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      // A space keeps tokens from fusing; the newlines keep every later line number where it was.
      out += ' ' + src.slice(start, i).replace(/[^\n]/g, '');
      continue;
    }
    if (c === '/' && opensRegex(out, last)) {
      const end = regexEnd(src, i);
      if (end !== -1) { out += src.slice(i, end); i = end; last = '/'; continue; }
    }
    out += c; i++;
    if (braces.length) {
      if (c === '{') braces[braces.length - 1]++;
      else if (c === '}' && braces[braces.length - 1]-- === 0) { braces.pop(); quote = '`'; }
    }
    if (!/\s/.test(c)) last = c;
  }
  return out;
}
