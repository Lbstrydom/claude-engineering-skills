/**
 * Minimal glob matcher supporting `**`, `*`, `?` (no brace expansion).
 *
 * Lives in a domain-neutral module because unrelated subsystems make decisions with it
 * (`visual/changed-scope.mjs` gate eligibility, `security/predicates.mjs` path-scope routing,
 * `accepted-debt-check.mjs`, `prepush-affected/*`, `test-tier.mjs`, `ci-flake-rerun.mjs`,
 * `checklist/match.mjs`). Before this extraction the security predicate imported it from the visual
 * subsystem, so a change made for visual diff scoping could silently alter security path routing.
 *
 * Anchored with `^…$` and matched against **repo-relative, forward-slashed** paths. Passing an
 * absolute path is a silent no-match - see the `path-scope` caller, which converts via
 * `path.relative(repoRoot, …)` first.
 *
 * **`**` + `/` matches ZERO or more directory segments** (git, vitest, minimatch and
 * `audit/glob-match.mjs` agree): `tests/**` + `/x.test.js` matches `tests/x.test.js` AND
 * `tests/a/b/x.test.js`, and a leading `**` + `/x.test.js` matches `x.test.js`. Until 2026-12 the
 * `/` stayed literal, so both of those were silent NON-matches: a declared glob quietly missed the
 * very files at the root of the directory it named (wine, upstream report e0f7edb2's family).
 * A bare `**` (not followed by `/`) still matches anything, `/` included. The change only ever
 * ADDS matches, and only for patterns containing `**` + `/`.
 */
// @duplicate-justification: target=scripts/lib/audit/glob-match.mjs:globMatch reason=this matcher also supports `?` and normalises backslashes, which the audit/marker matcher deliberately does not; both now share the `**/` zero-or-more-segments semantics, and merging them would change marker matching (`?` is a literal there)
export function globMatch(glob, filePath) {
  const g = String(glob).replace(/\\/g, '/');
  const p = String(filePath).replace(/\\/g, '/');
  const DSTAR = '\x00'; // sentinel for a bare ** so the single-* pass doesn't touch it
  const DSLASH = '\x01'; // sentinel for ** followed by / : zero or more whole directory segments
  const body = g
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replace(/\*\*\//g, DSLASH)
    .replace(/\*\*/g, DSTAR)
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .split(DSLASH).join('(?:.*/)?')
    .split(DSTAR).join('.*');
  return new RegExp(`^${body}$`).test(p);
}
