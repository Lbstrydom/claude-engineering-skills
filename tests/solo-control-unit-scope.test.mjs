import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scopeExternalToUnits, unitKeyOf } from '../scripts/lib/solo-control/unit-scope.mjs';
import { EXTERNAL_FINDINGS_SQL } from '../scripts/lib/solo-control/store-queries.mjs';

const run = (perCommit) => ({ armLabel: 'S', perCommit });
const ext = (commit_sha, audited_sha, audited_tree, canonical_id = 'c1', arm = 'A') => ({ commit_sha, audited_sha, audited_tree, canonical_id, arm });

test('unitKeyOf joins sha and tree, null when either is missing', () => {
  assert.equal(unitKeyOf({ audited_sha: 'a', audited_tree: 't' }), 'a:t');
  assert.equal(unitKeyOf({ audited_sha: 'a', audited_tree: null }), null);
  assert.equal(unitKeyOf({}), null);
});

test('two units on one HEAD refuse, naming both', () => {
  const r = scopeExternalToUnits([ext('h', 'a1', 't1'), ext('h', 'a2', 't2')],
    [run([{ sha: 'h', unitKey: 'a1:t1', state: 'ran' }, { sha: 'h', unitKey: 'a2:t2', state: 'ran' }])]);
  assert.equal(r.refuse, true);
  assert.deepEqual(r.conflated, [{ commit: 'h', units: ['a1:t1', 'a2:t2'] }]);
  assert.match(r.logs.join('\n'), /a1:t1[\s\S]*a2:t2[\s\S]*--allow-unit-conflation/);
});

test('allowConflation passes every unit\'s rows through and warns', () => {
  const rows = [ext('h', 'a1', 't1', 'k1'), ext('h', 'a2', 't2', 'k2')];
  const r = scopeExternalToUnits(rows, [run([{ sha: 'h', unitKey: 'a1:t1' }, { sha: 'h', unitKey: 'a2:t2' }])], { allowConflation: true });
  assert.equal(r.refuse, false);
  assert.deepEqual(r.rows, rows);
  assert.match(r.logs.join('\n'), /conflat/i);
});

test('one unit keeps only its own identity; other-tree and NULL-identity rows are dropped and counted', () => {
  const rows = [ext('h', 'a1', 't1', 'k1'), ext('h', 'a1', 't9', 'k2'), ext('h', null, null, 'k3')];
  const r = scopeExternalToUnits(rows, [run([{ sha: 'h', unitKey: 'a1:t1' }])]);
  assert.deepEqual(r.rows.map((x) => x.canonical_id), ['k1']);
  assert.equal(r.dropped, 2);
  assert.match(r.logs.join('\n'), /2 .*row/);
});

test('a manual commit (bare-sha key) and unknown commits pass through', () => {
  const rows = [ext('m', null, null), ext('z', 'a', 't')];
  const r = scopeExternalToUnits(rows, [run([{ sha: 'm', unitKey: 'm' }])]);
  assert.deepEqual(r.rows, rows);
  assert.equal(r.dropped, 0);
  assert.equal(r.refuse, false);
});

test('legacy perCommit without unitKey falls back to sha (no scoping)', () => {
  const rows = [ext('h', 'a1', 't1')];
  const r = scopeExternalToUnits(rows, [run([{ sha: 'h' }])]);
  assert.deepEqual(r.rows, rows);
});

test('the external query selects and de-duplicates by unit identity', () => {
  assert.match(EXTERNAL_FINDINGS_SQL, /v\.audited_sha/);
  assert.match(EXTERNAL_FINDINGS_SQL, /v\.audited_tree/);
  assert.match(EXTERNAL_FINDINGS_SQL, /DISTINCT ON \(ar\.repo_id, v\.commit_sha, v\.audited_sha, v\.audited_tree, v\.arm, v\.canonical_id\)/);
});

test('pass-through commits keep one row per (commit, arm, canonical): the newest audit run, as before units', () => {
  const rows = [
    { ...ext('m', 'a1', 't1'), run_created_us: '1767225600000100', run_id: 'r1' },
    { ...ext('m', 'a2', 't2'), run_created_us: '1767225600000900', run_id: 'r2' },
  ];
  const manual = scopeExternalToUnits(rows, [run([{ sha: 'm' }])]);
  assert.deepEqual(manual.rows.map((x) => x.run_id), ['r2']);
  const allowed = scopeExternalToUnits(rows, [run([{ sha: 'm', unitKey: 'a1:t1' }, { sha: 'm', unitKey: 'a2:t2' }])], { allowConflation: true });
  assert.deepEqual(allowed.rows.map((x) => x.run_id), ['r2']);
});

test('a commit reviewed both as a unit and as a whole commit diff is scoped AND warned about', () => {
  const r = scopeExternalToUnits([ext('h', 'a1', 't1')], [run([{ sha: 'h', unitKey: 'a1:t1' }]), { armLabel: 'A', perCommit: [{ sha: 'h', state: 'ran' }] }]);
  assert.equal(r.refuse, false);
  assert.match(r.logs.join('\n'), /whole commit diff/);
});

test('the external query selects the run order columns the de-duplication needs', () => {
  assert.match(EXTERNAL_FINDINGS_SQL, /AS run_created_us/);
  assert.match(EXTERNAL_FINDINGS_SQL, /v\.run_id/);
});

test('a unit whose review never ran and left no findings neither conflates nor scopes', () => {
  const rows = [ext('h', 'a1', 't1', 'k1'), ext('h', 'a2', 't2', 'k2')];
  const r = scopeExternalToUnits(rows, [run([{ sha: 'h', unitKey: 'a1:t1', state: 'ran' }, { sha: 'h', unitKey: 'a2:t2', state: 'diff-error' }])]);
  assert.equal(r.refuse, false);
  assert.deepEqual(r.rows.map((x) => x.canonical_id), ['k1']);
  const partial = scopeExternalToUnits(rows, [run([{ sha: 'h', unitKey: 'a1:t1', state: 'ran' }, { sha: 'h', unitKey: 'a2:t2', state: 'provider-error', findings: [{}] }])]);
  assert.equal(partial.refuse, true);
});
