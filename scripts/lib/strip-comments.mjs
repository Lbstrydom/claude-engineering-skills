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
export function stripComments(src) {
  let out = '';
  let i = 0;
  let quote = null; // "'" | '"' | '`' when inside a literal
  while (i < src.length) {
    const c = src[i], next = src[i + 1];
    if (quote) {
      if (c === '\\') { out += c + (next ?? ''); i += 2; continue; }
      if (c === quote) quote = null;
      out += c; i++; continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; out += c; i++; continue; }
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue; // leave the \n for the next iteration
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      out += ' '; // keep tokens from fusing across the removed block
      continue;
    }
    out += c; i++;
  }
  return out;
}
