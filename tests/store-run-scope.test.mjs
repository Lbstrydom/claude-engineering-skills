/**
 * Pure tests for the run-scope SQL fragments and the repo-scope resolver (docs/plans/store-writer-repo-scoping-and-full-identity.md).
 * The real-Postgres half lives in control-marker-acceptance-db.test.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditPopulationGuard, runRepoGuard, NON_AUDIT_PASS_PATTERNS, FINAL_REVIEW_PASSES } from '../scripts/lib/store/run-scope.mjs';
import { FINAL_REVIEW_PASSES as overlapPasses } from '../scripts/lib/model-eval/shadow-overlap.mjs';
import { resolveScopeRepoId } from '../scripts/lib/store/run-repo-id.mjs';

/** The LIKE semantics the SQL relies on, restated for the pattern list: `%` any run, everything else literal. */
const likeMatches = (pattern, value) => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`).test(value);
const isAudit = (pass) => !NON_AUDIT_PASS_PATTERNS.some((p) => likeMatches(p, pass ?? ''));

test('population guard pushes ONE parameter and names it', () => {
  const params = ['run'];
  assert.match(auditPopulationGuard(params), /NOT LIKE ALL\(\$2::text\[\]\)/);
  assert.equal(params.length, 2);
  assert.deepEqual(params[1], [...NON_AUDIT_PASS_PATTERNS]);
});

test('population: audit passes in, final-review / model-ab-% / plan-baseline out, NULL classified as audit', () => {
  for (const p of ['merged', 'plan', 'structure', 'be-services', 'model-abstract', null]) assert.equal(isAudit(p), true, String(p));
  for (const p of ['final-review', 'final-review-shadow', 'model-ab-structure', 'model-ab-', 'plan-baseline']) assert.equal(isAudit(p), false, p);
});

test('the final-review pair has ONE definition (shadow-overlap re-exports the store one)', () => {
  assert.equal(overlapPasses, FINAL_REVIEW_PASSES);
  assert.deepEqual([...FINAL_REVIEW_PASSES], ['final-review', 'final-review-shadow']);
});

test('repo guard: absent repoId adds nothing and pushes nothing; present adds one EXISTS and one parameter', () => {
  const none = [1];
  assert.equal(runRepoGuard('run_id', none, undefined), '');
  assert.equal(runRepoGuard('run_id', none, null), '');
  assert.equal(none.length, 1);
  const some = [1, 2];
  assert.match(runRepoGuard('f.run_id', some, 'repo-x'), /EXISTS \(SELECT 1 FROM audit_runs r WHERE r\.id = f\.run_id AND r\.repo_id = \$3\)/);
  assert.deepEqual(some, [1, 2, 'repo-x']);
});

test('resolveScopeRepoId: a resolved ref returns the row id; a failure is loud (stderr) and null, never a throw', async () => {
  assert.equal(await resolveScopeRepoId({ profile: {}, resolve: async () => ({ kind: 'resolved', repoRowId: 'abc' }) }), 'abc');
  const lines = [];
  const orig = process.stderr.write;
  process.stderr.write = (c) => { lines.push(String(c)); return true; };
  try {
    assert.equal(await resolveScopeRepoId({ profile: {}, resolve: async () => ({ kind: 'error', error: 'boom' }) }), null);
    assert.equal(await resolveScopeRepoId({ profile: {}, resolve: async () => { throw new Error('down'); } }), null);
  } finally { process.stderr.write = orig; }
  assert.equal(lines.filter((l) => l.includes('[repo-scope] UNVERIFIED')).length, 2);
});

test('every final-review role is excluded from the audit population (derived, not a second list)', () => {
  for (const p of FINAL_REVIEW_PASSES) assert.equal(isAudit(p), false, p);
});
