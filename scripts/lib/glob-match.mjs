/**
 * Minimal glob matcher supporting `**`, `*`, `?` (no brace expansion).
 *
 * Lives in a domain-neutral module because unrelated subsystems make decisions with it
 * (`visual/changed-scope.mjs` gate eligibility, `security/predicates.mjs` path-scope routing,
 * `accepted-debt-check.mjs`, `prepush-affected/*`, `test-tier.mjs`, `ci-flake-rerun.mjs`,
 * `audit/path-rules-context.mjs`). Before this extraction the security predicate imported it from the visual
 * subsystem, so a change made for visual diff scoping could silently alter security path routing.
 *
 * Anchored with `^…$` and matched against **repo-relative, forward-slashed** paths. Passing an
 * absolute path is a silent no-match - see the `path-scope` caller, which converts via
 * `path.relative(repoRoot, …)` first.
 *
 * **A WHOLE path segment `**` + `/` matches ZERO or more directories** (git, vitest, minimatch and
 * `audit/glob-match.mjs` agree): `tests/**` + `/x.test.js` matches `tests/x.test.js` AND
 * `tests/a/b/x.test.js`, and a leading `**` + `/x.test.js` matches `x.test.js`. Until 2026-12 the
 * `/` stayed literal, so both of those were silent NON-matches: a declared glob quietly missed the
 * very files at the root of the directory it named (wine, upstream report e0f7edb2's family).
 * A bare `**` (not followed by `/`), and one EMBEDDED in a name (`foo**` + `/x`), still match anything with
 * the slash literal: zero-directory matching applies only to a whole path segment. The change only ever
 * ADDS matches, and only for patterns holding a whole-segment `**` + `/`.
 */
// @duplicate-justification: target=scripts/lib/audit/glob-match.mjs:globMatch reason=this matcher also supports `?` and normalises backslashes, which the audit/marker matcher deliberately does not; both now share the zero-or-more-segments semantics for a whole-segment globstar, and merging them would change marker matching (`?` is a literal there)
export function globMatch(glob, filePath) {
  const g = String(glob).replace(/\\/g, '/');
  const p = String(filePath).replace(/\\/g, '/');
  // One left-to-right pass over the glob's own characters: no sentinel characters, so a control character in a glob stays a literal.
  let body = '';
  for (let i = 0; i < g.length;) {
    const segmentStart = i === 0 || g[i - 1] === '/';
    if (segmentStart && g.startsWith('**/', i)) {
      // A COMPLETE segment: zero or more directories. Consecutive ones collapse into one group (a/**/**/b == a/**/b).
      while (g.startsWith('**/', i)) i += 3;
      body += '(?:.*/)?';
    } else if (g.startsWith('**', i)) {
      body += '.*'; // embedded in a name or bare at the end: matches anything, a following slash stays literal
      i += 2;
    } else if (g[i] === '*') { body += '[^/]*'; i += 1; }
    else if (g[i] === '?') { body += '[^/]'; i += 1; }
    else { body += /[.+^${}()|[\]]/.test(g[i]) ? `\\${g[i]}` : g[i]; i += 1; }
  }
  return new RegExp(`^${body}$`).test(p);
}
