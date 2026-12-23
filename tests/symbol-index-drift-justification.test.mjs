/**
 * @fileoverview Integration test (Tier 2/3 hybrid, disposable DB) for the
 * end-to-end @duplicate-justification -> excluded-from-drift-score path
 * (arch-drift-duplication-cleanup plan). Exercises recordDuplicateJustifications,
 * top_duplicate_clusters, and drift_score together against real rows — this
 * is the one seam where a silent miscount (excluding too much or too little)
 * would be a real regression, so it gets a real DB, not a mock.
 *
 * Env-gated: requires AUDIT_DB_TEST_URL. Skips cleanly when absent.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { getPool, closePool, _resetForTest, assertDisposableDbUrl } from '../scripts/lib/db/client.mjs';
import { upsertRepoByUuid } from '../scripts/lib/store/repo.mjs';
import {
  recordSymbolDefinitions,
  recordSymbolIndex,
  recordDuplicateJustifications,
  copyForwardUntouchedFiles,
} from '../scripts/lib/store/arch/symbols.mjs';
import { computeDriftScore, getTopDuplicateClusters } from '../scripts/lib/store/arch/neighbourhood.mjs';
import { insertRefreshRun } from './helpers/db-fixtures.mjs';
import { qualifyClusters } from '../scripts/lib/symbol-index/copy-baseline.mjs';

const TEST_URL = process.env.AUDIT_DB_TEST_URL;
const skip = TEST_URL ? false : 'AUDIT_DB_TEST_URL not set';

let savedUrl, repoId;
// Set at the END of before(). Teardown reads it to tell "setup finished, there
// are rows to remove" from "setup threw, and AUDIT_DB_URL is still production".
let setupComplete = false;
const REPO_UUID = `test-duplicate-justification-${crypto.randomUUID()}`;

async function makeSymbol(refreshId, repoId, { filePath, symbolName, kind, signatureHash, endLine = 5 }) {
  const defMap = await recordSymbolDefinitions(repoId, [{ canonicalPath: filePath, symbolName, kind }]);
  const definitionId = defMap[`${filePath}|${symbolName}|${kind}`];
  await recordSymbolIndex(refreshId, repoId, [{
    definitionId, filePath, startLine: 1, endLine, signatureHash, purposeSummary: null, domainTag: null,
  }]);
  return definitionId;
}

// No DB needed — runs unconditionally, unlike the disposable-DB suite below.
describe('drift.mjs — PRAGMA_CANDIDATE_POOL_CAP (docs/plans/refactor-symbol-index.md Phase 3, D4)', () => {
  it('_internals exposes the single source-of-truth cap constant', async () => {
    const { _internals } = await import('../scripts/symbol-index/drift.mjs');
    assert.equal(typeof _internals.PRAGMA_CANDIDATE_POOL_CAP, 'number');
    assert.ok(_internals.PRAGMA_CANDIDATE_POOL_CAP > 0);
  });

  it('isPragmaPoolCapped boundary: exactly CAP is not capped, CAP + 1 is (round-1 M2/M3 — exercises the REAL production predicate, not a re-derived tautology)', async () => {
    const { _internals } = await import('../scripts/symbol-index/drift.mjs');
    const { PRAGMA_CANDIDATE_POOL_CAP: CAP, isPragmaPoolCapped } = _internals;
    // No injectable `cap` argument (final-gate shadow finding 28bb874a) — the
    // predicate references PRAGMA_CANDIDATE_POOL_CAP directly, the same
    // identifier the query's `limit:` argument uses, so there is exactly one
    // place a cap value can come from. Boundary is proven against the real
    // constant, not a test-supplied override.
    assert.equal(isPragmaPoolCapped(CAP - 1), false);
    assert.equal(isPragmaPoolCapped(CAP), false, 'exactly CAP symbols: capped === false — reconciliation runs');
    assert.equal(isPragmaPoolCapped(CAP + 1), true, 'CAP + 1 symbols: capped === true — reconciliation skipped');

    // An UNKNOWN total is capped (2026-09-04). The count query is best-effort,
    // so `null` reaches this predicate whenever it failed — and `null > CAP` is
    // FALSE in JavaScript, because null coerces to 0. Without the type guard the
    // one input that means "I could not measure the pool" is the one that most
    // confidently reports the pool is complete, and reconciliation runs over a
    // possibly-truncated candidate set emitting false "unresolved pragma"
    // warnings. Each of these fails against a bare `>` comparison.
    for (const unknown of [null, undefined, NaN, Infinity, '5', {}]) {
      assert.equal(isPragmaPoolCapped(unknown), true,
        `${JSON.stringify(unknown) ?? String(unknown)}: an unmeasurable total must fail CLOSED`);
    }
    assert.equal(isPragmaPoolCapped(0), false,
      'zero is a real measured total, not an unknown — it must not be swallowed by the guard');
  });

  it('no duplicated literal: exactly one raw "20000" in drift.mjs — the constant\'s own definition (§1c one-sided-edit guard)', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'scripts', 'symbol-index', 'drift.mjs'), 'utf-8');
    const literalOccurrences = (src.match(/\b20000\b/g) || []).length;
    assert.equal(literalOccurrences, 1, 'every use site must reference PRAGMA_CANDIDATE_POOL_CAP instead of re-typing the number');
  });
});

describe('duplicate-justification exclusion — end-to-end (disposable DB)', { skip }, () => {
  before(async () => {
    savedUrl = process.env.AUDIT_DB_URL;
    assertDisposableDbUrl(TEST_URL, { productionUrl: savedUrl });
    await _resetForTest();
    process.env.AUDIT_DB_URL = TEST_URL;
    const repo = await upsertRepoByUuid({ repoUuid: REPO_UUID, name: 'duplicate-justification-test-repo', fingerprint: null });
    repoId = repo.id;
    setupComplete = true;
  });

  after(async () => {
    // SETUP FAILED ⇒ THERE IS NOTHING OF OURS TO CLEAN UP, AND THE POOL WOULD
    // NOT BE THE ONE WE MEANT (code-audit R1 M4). `assertDisposableDbUrl` runs
    // FIRST in `before()`, so when it refuses, `AUDIT_DB_URL` is still the real
    // one and `repoId` is undefined — and this hook would then open a pool
    // against PRODUCTION and issue `DELETE FROM symbol_index WHERE repo_id =
    // undefined`. The guard's whole purpose is to keep destructive statements
    // off a non-disposable database; running teardown after it fires hands them
    // straight there.
    //
    // Newly reachable as of 2026-09-04: that same guard now resolves `?host=`
    // overrides, so it refuses DSNs it previously admitted — this path went
    // from theoretical to on the happy road of a misconfigured DSN.
    //
    // The env IS still restored on this path. `before()` mutates
    // `AUDIT_DB_URL` before its last statement, so a throw in between leaves
    // TEST_URL in the environment for the rest of the process — returning
    // without undoing that would trade a destructive bug for a contaminating
    // one.
    if (!setupComplete) {
      if (savedUrl === undefined) delete process.env.AUDIT_DB_URL;
      else process.env.AUDIT_DB_URL = savedUrl;
      await closePool();
      return;
    }
    // try/finally so a thrown error from a DELETE can never leave
    // process.env.AUDIT_DB_URL pointed at TEST_URL for the rest of the
    // process (round-2 code audit M1). Env restoration happens BEFORE
    // closePool() (not after, inside the finally) — closePool() doesn't
    // read AUDIT_DB_URL, so ordering doesn't matter functionally, and this
    // way a hypothetical future closePool() rejection can't skip it either
    // (Gemini final-review G1 — closePool() itself already swallows its
    // only failure point, p.end(), internally, so this is defense-in-depth
    // against a future change to that function, not a fix for a live bug).
    const cleanupErrors = [];
    try {
      const pool = await getPool();
      if (pool) {
        // Each DELETE is attempted independently (a failure in one must not
        // skip the rest), but a failure is no longer swallowed — round-1
        // code audit H1/M1/M2 found the prior best-effort catches let this
        // hook report success while leaving rows behind in the disposable DB.
        const statements = [
          [`DELETE FROM symbol_index WHERE repo_id = $1`, [repoId]],
          [`DELETE FROM symbol_definitions WHERE repo_id = $1`, [repoId]],
          [`DELETE FROM refresh_runs WHERE repo_id = $1`, [repoId]],
        ];
        for (const [sql, params] of statements) {
          try {
            await pool.query(sql, params);
          } catch (err) {
            cleanupErrors.push(new Error(`${sql}: ${err?.message || err}`));
          }
        }
        // audit_repos is the one row `before()` guarantees exists (via
        // upsertRepoByUuid on a fresh crypto.randomUUID()) — rowCount === 0
        // here means the delete silently matched nothing, which is a real
        // signal something's wrong (round-2 code audit H2). The three
        // deletes above aren't checked the same way: they can legitimately
        // match 0 rows if the `it()` block failed before creating that data,
        // and asserting rowCount there would raise a false teardown failure
        // that masks the real test failure.
        try {
          const { rowCount } = await pool.query(`DELETE FROM audit_repos WHERE id = $1`, [repoId]);
          if (rowCount === 0) {
            cleanupErrors.push(new Error(`DELETE FROM audit_repos WHERE id = ${repoId}: matched 0 rows — expected exactly 1`));
          }
        } catch (err) {
          cleanupErrors.push(new Error(`DELETE FROM audit_repos WHERE id = $1: ${err?.message || err}`));
        }
      }
    } finally {
      if (savedUrl === undefined) delete process.env.AUDIT_DB_URL;
      else process.env.AUDIT_DB_URL = savedUrl;
      try { await closePool(); } catch { /* best-effort — env is already restored */ }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, `${cleanupErrors.length} teardown step(s) failed — disposable DB may have residual rows`);
    }
  });

  it('drift_score RPC returns a genuine JS number for `score` (symbol-index-pipeline-reliability-hardening Theme 2)', async () => {
    // computeDriftScore's result comes back through jsonb_build_object -> pg's
    // JSONB auto-parse, NOT a plain NUMERIC column read (which pg stringifies)
    // — drift.mjs's UNKNOWN guard (`Number.isFinite(drift.score) ? classify(...)
    // : DRIFT_STATUS.UNKNOWN`) depends on this being a real number, not a
    // numeric string that would fail Number.isFinite and always read UNKNOWN.
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    await makeSymbol(refreshId, repoId, { filePath: 'score-check.mjs', symbolName: 'zed', kind: 'function', signatureHash: `sig-score-${crypto.randomUUID()}` });

    const drift = await computeDriftScore({ repoId, refreshId, simDup: 0.85, simName: 0.9 });
    assert.equal(typeof drift.score, 'number', `drift.score must be a genuine number, got ${typeof drift.score}`);
    assert.ok(Number.isFinite(drift.score), 'drift.score must be finite for a normal snapshot');
  });

  it('a justified pair drops out of top_duplicate_clusters + drift_score, an unannotated pair does not', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);

    // Annotated pair: 2 files sharing a signature_hash, one will be justified.
    const annotatedHash = `sig-annotated-${crypto.randomUUID()}`;
    const d1 = await makeSymbol(refreshId, repoId, { filePath: 'a.mjs', symbolName: 'foo', kind: 'function', signatureHash: annotatedHash });
    await makeSymbol(refreshId, repoId, { filePath: 'b.mjs', symbolName: 'foo', kind: 'function', signatureHash: annotatedHash });

    // Unannotated pair: a completely separate duplicate, never justified.
    const plainHash = `sig-plain-${crypto.randomUUID()}`;
    await makeSymbol(refreshId, repoId, { filePath: 'c.mjs', symbolName: 'bar', kind: 'function', signatureHash: plainHash });
    await makeSymbol(refreshId, repoId, { filePath: 'd.mjs', symbolName: 'bar', kind: 'function', signatureHash: plainHash });

    // Before justification: both clusters present.
    const clustersBefore = await getTopDuplicateClusters({ repoId, refreshId, limit: 20 });
    assert.ok(clustersBefore.some((c) => c.signatureHash === annotatedHash), 'annotated cluster present before justification');
    assert.ok(clustersBefore.some((c) => c.signatureHash === plainHash), 'plain cluster present');

    // Justify d1 (a.mjs's foo).
    await recordDuplicateJustifications(refreshId, repoId, [
      { definitionId: d1, reason: 'intentional test duplicate', target: 'b.mjs:foo', source: 'a.mjs:1' },
    ]);

    const clustersAfter = await getTopDuplicateClusters({ repoId, refreshId, limit: 20 });
    assert.ok(!clustersAfter.some((c) => c.signatureHash === annotatedHash), 'annotated cluster excluded after justification (dropped below the >1-file threshold)');
    assert.ok(clustersAfter.some((c) => c.signatureHash === plainHash), 'plain (unannotated) cluster is UNAFFECTED');

    const drift = await computeDriftScore({ repoId, refreshId, simDup: 0.85, simName: 0.9 });
    assert.equal(drift.duplication_excluded_count, 1, 'exactly one declaration excluded');
  });

  it('a full reset+reapply un-flags a previously-justified row when justifications is empty on the next call (round-1 H1 regression)', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    const hash = `sig-reset-${crypto.randomUUID()}`;
    const d1 = await makeSymbol(refreshId, repoId, { filePath: 'e.mjs', symbolName: 'baz', kind: 'function', signatureHash: hash });
    await makeSymbol(refreshId, repoId, { filePath: 'f.mjs', symbolName: 'baz', kind: 'function', signatureHash: hash });

    await recordDuplicateJustifications(refreshId, repoId, [
      { definitionId: d1, reason: 'r', target: 'f.mjs:baz', source: 'e.mjs:1' },
    ]);
    let clusters = await getTopDuplicateClusters({ repoId, refreshId, limit: 20 });
    assert.ok(!clusters.some((c) => c.signatureHash === hash), 'excluded while justified');

    // Simulate the pragma being removed before the next refresh: call with
    // an EMPTY justifications array for the SAME refresh_id.
    await recordDuplicateJustifications(refreshId, repoId, []);
    clusters = await getTopDuplicateClusters({ repoId, refreshId, limit: 20 });
    assert.ok(clusters.some((c) => c.signatureHash === hash), 'cluster REAPPEARS once the justification is removed — the exact bug round-1 H1 found');
  });

  it('a changed reason/target overwrites the old value, not appends or leaves stale data (round-4 M9)', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    const hash = `sig-changed-${crypto.randomUUID()}`;
    const d1 = await makeSymbol(refreshId, repoId, { filePath: 'j.mjs', symbolName: 'quux', kind: 'function', signatureHash: hash });
    await makeSymbol(refreshId, repoId, { filePath: 'k.mjs', symbolName: 'quux', kind: 'function', signatureHash: hash });

    await recordDuplicateJustifications(refreshId, repoId, [
      { definitionId: d1, reason: 'original reason', target: 'k.mjs:quux', source: 'j.mjs:1' },
    ]);
    let row = (await pool.query(
      `SELECT duplicate_justification_reason, duplicate_justification_source FROM symbol_index WHERE definition_id = $1 AND refresh_id = $2`,
      [d1, refreshId],
    )).rows[0];
    assert.equal(row.duplicate_justification_reason, 'original reason');
    assert.equal(row.duplicate_justification_source, 'j.mjs:1');

    // Simulate the pragma's comment being edited before the next refresh —
    // same definition, different reason/source.
    await recordDuplicateJustifications(refreshId, repoId, [
      { definitionId: d1, reason: 'updated reason', target: 'k.mjs:quux', source: 'j.mjs:2' },
    ]);
    row = (await pool.query(
      `SELECT duplicate_justification_reason, duplicate_justification_source FROM symbol_index WHERE definition_id = $1 AND refresh_id = $2`,
      [d1, refreshId],
    )).rows[0];
    assert.equal(row.duplicate_justification_reason, 'updated reason', 'new reason replaces the old one, not appended');
    assert.equal(row.duplicate_justification_source, 'j.mjs:2', 'new source replaces the old one, not stale');
  });

  it('the floor-0 and floor-6 reads separate a 6-line group from a 5-line group in real SQL (drift-new-copies-rule section 2.2)', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    const big = `sig-six-${crypto.randomUUID()}`;
    const small = `sig-five-${crypto.randomUUID()}`;
    await makeSymbol(refreshId, repoId, { filePath: 'src/six-a.mjs', symbolName: 'sixLines', kind: 'function', signatureHash: big, endLine: 6 });
    await makeSymbol(refreshId, repoId, { filePath: 'src/six-b.mjs', symbolName: 'sixLines', kind: 'function', signatureHash: big, endLine: 6 });
    await makeSymbol(refreshId, repoId, { filePath: 'src/five-a.mjs', symbolName: 'fiveLines', kind: 'function', signatureHash: small, endLine: 5 });
    await makeSymbol(refreshId, repoId, { filePath: 'src/five-b.mjs', symbolName: 'fiveLines', kind: 'function', signatureHash: small, endLine: 5 });

    const all = await getTopDuplicateClusters({ repoId, refreshId, limit: 5000, minLines: 0 });
    const large = await getTopDuplicateClusters({ repoId, refreshId, limit: 5000, minLines: 6 });
    assert.equal(all.length, 2, 'floor 0 reads every group');
    assert.deepEqual(large.map((c) => c.signatureHash), [big], 'floor 6 keeps only the 6-line group, a subset of the first read');

    const q = qualifyClusters(all, large);
    assert.deepEqual(q.qualifying.map((g) => [g.name, g.large]), [['sixLines', true]]);
    assert.deepEqual(q.belowRule.map((g) => g.name), ['fiveLines']);
  });

  it('a 3-member cluster with ONE member justified still reports with file_count 2, not fully suppressed', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    const hash = `sig-triple-${crypto.randomUUID()}`;
    const d1 = await makeSymbol(refreshId, repoId, { filePath: 'g.mjs', symbolName: 'qux', kind: 'function', signatureHash: hash });
    await makeSymbol(refreshId, repoId, { filePath: 'h.mjs', symbolName: 'qux', kind: 'function', signatureHash: hash });
    await makeSymbol(refreshId, repoId, { filePath: 'i.mjs', symbolName: 'qux', kind: 'function', signatureHash: hash });

    await recordDuplicateJustifications(refreshId, repoId, [
      { definitionId: d1, reason: 'r', target: 'h.mjs:qux', source: 'g.mjs:1' },
    ]);
    const clusters = await getTopDuplicateClusters({ repoId, refreshId, limit: 20 });
    const cluster = clusters.find((c) => c.signatureHash === hash);
    assert.ok(cluster, 'cluster still reported — 2 unjustified members remain');
    assert.equal(cluster.fileCount, 2);
  });

  // Wine-cellar-app upstream bug report (2026-07-15): duplication_excluded_count
  // stayed 0 across two real incremental refreshes despite a correctly-formatted,
  // correctly-placed pragma. Every in-memory resolution step (findRepoPragmas,
  // extract.mjs's per-touched-file walk, resolvePragmasToDefinitions) was
  // separately live-verified to work correctly — including on an INCREMENTAL-
  // mode extract.mjs invocation — ruling out the reporter's own hypothesis
  // (finalSymbols narrowing). The one seam that ISN'T covered by the tests
  // above: this file's existing tests write BOTH duplicate-pair members under
  // ONE refresh_id (a full-refresh shape). A real incremental refresh, per
  // refresh.mjs's actual step order, writes the TOUCHED file's row (step 10)
  // and resolves+applies its pragma (step 12a) BEFORE copy-forwarding the
  // UNTOUCHED duplicate partner's row from the prior refresh (step 13) — so
  // this reproduces that exact cross-refresh shape and ordering.
  it('incremental refresh: pragma on a touched file whose duplicate partner is copy-forwarded from a PRIOR refresh (the exact bug-report scenario)', async () => {
    const pool = await getPool();
    const hash = `sig-incremental-${crypto.randomUUID()}`;

    // Refresh 1 (full): fileA:foo and fileB:foo share a signature_hash.
    const r1 = await insertRefreshRun(pool, repoId);
    const defA = await makeSymbol(r1, repoId, { filePath: 'fileA.mjs', symbolName: 'foo', kind: 'function', signatureHash: hash });
    await makeSymbol(r1, repoId, { filePath: 'fileB.mjs', symbolName: 'foo', kind: 'function', signatureHash: hash });

    // Refresh 2 (incremental): ONLY fileA touched (a pragma was added above
    // foo). Mirrors refresh.mjs's REAL order: recordSymbolIndex for the
    // touched file (step 10) -> recordDuplicateJustifications (step 12a) ->
    // copyForwardUntouchedFiles for fileB (step 13) — pragma resolution and
    // write happen BEFORE fileB's row exists under refresh 2 at all.
    const r2 = await insertRefreshRun(pool, repoId);
    const defMap2 = await recordSymbolDefinitions(repoId, [{ canonicalPath: 'fileA.mjs', symbolName: 'foo', kind: 'function' }]);
    const defA2 = defMap2['fileA.mjs|foo|function'];
    assert.equal(defA2, defA, 'symbol_definitions is stable across refreshes for an unchanged declaration');

    await recordSymbolIndex(r2, repoId, [
      { definitionId: defA2, filePath: 'fileA.mjs', startLine: 2, endLine: 4, signatureHash: hash, purposeSummary: null, domainTag: null },
    ]);
    const applied = await recordDuplicateJustifications(r2, repoId, [
      { definitionId: defA2, reason: 'test pragma', target: 'fileB.mjs:foo', source: 'fileA.mjs:1' },
    ]);
    assert.equal(applied, 1, 'the UPDATE must match exactly the touched-file row just written');

    const copied = await copyForwardUntouchedFiles({
      repoId, fromRefreshId: r1, toRefreshId: r2, touchedFileSet: new Set(['fileA.mjs']),
    });
    assert.equal(copied, 1, 'fileB (untouched) copy-forwards from refresh 1 into refresh 2');

    const clusters = await getTopDuplicateClusters({ repoId, refreshId: r2, limit: 20 });
    assert.ok(!clusters.some((c) => c.signatureHash === hash), 'cluster excluded once fileB is copy-forwarded into the same refresh');

    const drift = await computeDriftScore({ repoId, refreshId: r2, simDup: 0.85, simName: 0.9 });
    assert.equal(drift.duplication_excluded_count, 1, 'the bug-report symptom: this stayed 0 in the field');
    assert.equal(drift.duplication_pairs, 0, 'the pair must not count toward the drift score once excluded');
  });

  it('copyForwardUntouchedFiles carries the duplicate_justification* columns, not just the 7 identity/summary columns', async () => {
    const pool = await getPool();
    const hash = `sig-copyfwd-${crypto.randomUUID()}`;

    const r1 = await insertRefreshRun(pool, repoId);
    const defQ = await makeSymbol(r1, repoId, { filePath: 'quiet.mjs', symbolName: 'zap', kind: 'function', signatureHash: hash });
    await makeSymbol(r1, repoId, { filePath: 'noisy.mjs', symbolName: 'zap', kind: 'function', signatureHash: hash });
    await recordDuplicateJustifications(r1, repoId, [
      { definitionId: defQ, reason: 'intentional', target: 'noisy.mjs:zap', source: 'quiet.mjs:1' },
    ]);

    // Refresh 2 touches an unrelated file; quiet.mjs copy-forwards verbatim.
    const r2 = await insertRefreshRun(pool, repoId);
    await copyForwardUntouchedFiles({
      repoId, fromRefreshId: r1, toRefreshId: r2, touchedFileSet: new Set(['unrelated.mjs']),
    });

    const row = (await pool.query(
      `SELECT duplicate_justified, duplicate_justification_reason,
              duplicate_justification_target, duplicate_justification_source
         FROM symbol_index WHERE definition_id = $1 AND refresh_id = $2`,
      [defQ, r2],
    )).rows[0];
    assert.equal(row.duplicate_justified, true, 'a justified row must stay justified when copied forward — it lands on the NOT NULL DEFAULT false otherwise');
    assert.equal(row.duplicate_justification_reason, 'intentional', 'reason survives copy-forward');
    assert.equal(row.duplicate_justification_target, 'noisy.mjs:zap', 'target survives copy-forward');
    assert.equal(row.duplicate_justification_source, 'quiet.mjs:1', 'source survives copy-forward');
  });

  it('duplication_excluded_count is STABLE across full -> incremental when the justified declaration is in an UNTOUCHED file (the field oscillation)', async () => {
    const pool = await getPool();
    const hash = `sig-oscillate-${crypto.randomUUID()}`;

    // Refresh 1 (full): both members indexed, one justified by its pragma.
    const r1 = await insertRefreshRun(pool, repoId);
    const defP = await makeSymbol(r1, repoId, { filePath: 'pragma-side.mjs', symbolName: 'dup', kind: 'function', signatureHash: hash });
    await makeSymbol(r1, repoId, { filePath: 'other-side.mjs', symbolName: 'dup', kind: 'function', signatureHash: hash });
    await recordDuplicateJustifications(r1, repoId, [
      { definitionId: defP, reason: 'intentional', target: 'other-side.mjs:dup', source: 'pragma-side.mjs:1' },
    ]);
    const driftFull = await computeDriftScore({ repoId, refreshId: r1, simDup: 0.85, simName: 0.9 });
    assert.equal(driftFull.duplication_excluded_count, 1, 'baseline: the full refresh excludes it');

    // Refresh 2 (incremental): NEITHER duplicate file is touched. The pragma
    // sweep is full-repo but pragmaCandidates comes from finalSymbols
    // (touched files only), so nothing resolves -> the re-apply list is
    // empty. Both members then arrive purely via copy-forward.
    const r2 = await insertRefreshRun(pool, repoId);
    await recordDuplicateJustifications(r2, repoId, []);
    await copyForwardUntouchedFiles({
      repoId, fromRefreshId: r1, toRefreshId: r2, touchedFileSet: new Set(['somewhere-else.mjs']),
    });

    const driftIncr = await computeDriftScore({ repoId, refreshId: r2, simDup: 0.85, simName: 0.9 });
    assert.equal(
      driftIncr.duplication_excluded_count, driftFull.duplication_excluded_count,
      'the exclusion count must not decay across an incremental refresh (field: full=5, incremental=1, repeatedly)',
    );
    assert.equal(driftIncr.duplication_pairs, 0, 'and the justified pair must still not count toward drift');
  });

  // Timed-out-full recovery (field, 2026-07-20). A SIGKILL during the
  // synchronous ts-morph loop truncates a FULL extraction mid-way, so the tail
  // of files is never reached and their symbols (+ justification flags) vanish
  // from a snapshot that still publishes as "full". The recovery treats the
  // reached files as an incremental "touched" set and copies the rest forward —
  // but a full run has no git-diff of deletions, so it must NOT resurrect a
  // file that was genuinely deleted since the prior snapshot. copyForwardUntouchedFiles
  // gains an optional fileStillExists gate for exactly this case.
  it('copyForwardUntouchedFiles honours a fileStillExists gate — keeps un-reached existing files (with their flags), drops deleted ones', async () => {
    const pool = await getPool();
    const r1 = await insertRefreshRun(pool, repoId);
    const hashKept = `sig-kept-${crypto.randomUUID()}`;
    const hashGone = `sig-gone-${crypto.randomUUID()}`;
    const defKept = await makeSymbol(r1, repoId, { filePath: 'kept.mjs', symbolName: 'k', kind: 'function', signatureHash: hashKept });
    const defGone = await makeSymbol(r1, repoId, { filePath: 'gone.mjs', symbolName: 'g', kind: 'function', signatureHash: hashGone });
    await recordDuplicateJustifications(r1, repoId, [
      { definitionId: defKept, reason: 'k', target: 'x.mjs:k', source: 'kept.mjs:1' },
      { definitionId: defGone, reason: 'g', target: 'x.mjs:g', source: 'gone.mjs:1' },
    ]);

    // Refresh 2 reached NEITHER file (empty touched set — a timeout truncated
    // extraction before either). gone.mjs no longer exists on disk.
    const r2 = await insertRefreshRun(pool, repoId);
    const copied = await copyForwardUntouchedFiles({
      repoId, fromRefreshId: r1, toRefreshId: r2,
      touchedFileSet: new Set(),
      fileStillExists: (fp) => fp !== 'gone.mjs',
    });
    assert.equal(copied, 1, 'only the still-existing un-reached file copies forward');

    const rows = (await pool.query(
      `SELECT file_path, duplicate_justified FROM symbol_index WHERE refresh_id=$1 ORDER BY file_path`, [r2],
    )).rows;
    assert.deepEqual(rows.map((r) => r.file_path), ['kept.mjs'], 'the deleted file is NOT resurrected by copy-forward');
    assert.equal(rows[0].duplicate_justified, true, 'the kept file rides copy-forward WITH its justification flag');
  });

  it('copyForwardUntouchedFiles without a fileStillExists gate copies every untouched file (incremental behaviour unchanged)', async () => {
    const pool = await getPool();
    const r1 = await insertRefreshRun(pool, repoId);
    const h = `sig-nogate-${crypto.randomUUID()}`;
    await makeSymbol(r1, repoId, { filePath: 'p.mjs', symbolName: 'p', kind: 'function', signatureHash: h });
    await makeSymbol(r1, repoId, { filePath: 'q.mjs', symbolName: 'q', kind: 'function', signatureHash: `${h}-2` });

    const r2 = await insertRefreshRun(pool, repoId);
    const copied = await copyForwardUntouchedFiles({
      repoId, fromRefreshId: r1, toRefreshId: r2, touchedFileSet: new Set(),
    });
    assert.equal(copied, 2, 'no gate → both untouched files copy forward, exactly as before');
  });

  // ── size floor (docs/plans/duplicate-min-lines-floor.md) ────────────────────
  // A cluster is built from two files whose copies span `lines` lines.
  async function floorCluster(refreshId, { name, lines, hashSuffix, files = ['x', 'y'], nullSpan = false }) {
    const hash = `sig-floor-${hashSuffix}-${crypto.randomUUID()}`;
    for (const f of files) {
      const filePath = `${f}-${name}.mjs`;
      const defMap = await recordSymbolDefinitions(repoId, [{ canonicalPath: filePath, symbolName: name, kind: 'function' }]);
      await recordSymbolIndex(refreshId, repoId, [{
        definitionId: defMap[`${filePath}|${name}|function`], filePath,
        startLine: nullSpan ? null : 10, endLine: nullSpan ? null : 10 + lines - 1,
        signatureHash: hash, purposeSummary: null, domainTag: null,
      }]);
    }
    return hash;
  }

  it('floor: a below-floor cluster is suppressed, an above-floor duplicate is kept (positive control), and the count says so', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    const small = await floorCluster(refreshId, { name: 'sleep', lines: 3, hashSuffix: 'small' });
    const big = await floorCluster(refreshId, { name: 'realWork', lines: 8, hashSuffix: 'big' });

    const off = await getTopDuplicateClusters({ repoId, refreshId, limit: 50 });
    assert.ok(off.some((c) => c.signatureHash === small) && off.some((c) => c.signatureHash === big), 'floor off: both present (baseline)');

    const on = await getTopDuplicateClusters({ repoId, refreshId, limit: 50, minLines: 6 });
    assert.ok(!on.some((c) => c.signatureHash === small), 'the 3-line helper is suppressed at floor 6');
    assert.ok(on.some((c) => c.signatureHash === big), 'POSITIVE CONTROL: the 8-line duplicate survives the same floor');

    const drift = await computeDriftScore({ repoId, refreshId, minLines: 6 });
    assert.equal(drift.duplication_floor.min_lines, 6);
    assert.equal(drift.duplication_floor.suppressed_clusters, 1, 'exactly the small cluster');
    assert.equal(drift.duplication_floor.clusters_before - drift.duplication_floor.clusters_after, 1);
    assert.equal(drift.duplication_floor.rows_suppressed, 2);
    const driftOff = await computeDriftScore({ repoId, refreshId });
    assert.equal(driftOff.duplication_floor.suppressed_clusters, 0, 'floor off suppresses nothing, and says 0 truthfully');
    assert.equal(driftOff.duplication_pairs, 2, 'absolute: two 2-file clusters = 2 pairs with the floor off');
    assert.equal(drift.duplication_pairs, 1, 'absolute: only the 8-line cluster = 1 pair at floor 6');
    assert.equal(driftOff.duplication_pairs - drift.duplication_pairs, 1, 'the score drops by the suppressed pair — list and score share one population');
  });

  it('floor: the override is honoured — a lower floor keeps what the default floor removes', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    const small = await floorCluster(refreshId, { name: 'claim', lines: 4, hashSuffix: 'override' });
    assert.ok(!(await getTopDuplicateClusters({ repoId, refreshId, limit: 50, minLines: 6 })).some((c) => c.signatureHash === small));
    assert.ok((await getTopDuplicateClusters({ repoId, refreshId, limit: 50, minLines: 4 })).some((c) => c.signatureHash === small),
      'floor 4 keeps a 4-line symbol (span >= floor is kept)');
    assert.ok((await getTopDuplicateClusters({ repoId, refreshId, limit: 50, minLines: 0 })).some((c) => c.signatureHash === small), 'floor 0 disables');
  });

  it('floor: both RPCs are scoped to the requested repo — a mismatched (repo, refresh) pair sees nothing', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    const h = await floorCluster(refreshId, { name: 'scoped', lines: 9, hashSuffix: 'scope' });
    const other = await upsertRepoByUuid({ repoUuid: `${REPO_UUID}-other`, name: 'duplicate-floor-other-repo', fingerprint: null });
    try {
      assert.ok((await getTopDuplicateClusters({ repoId, refreshId, limit: 50, minLines: 6 })).some((c) => c.signatureHash === h), 'own repo sees it');
      assert.ok(!(await getTopDuplicateClusters({ repoId: other.id, refreshId, limit: 50, minLines: 6 })).some((c) => c.signatureHash === h), 'other repo does not');
      const drift = await computeDriftScore({ repoId: other.id, refreshId, minLines: 6 });
      assert.equal(drift.duplication_pairs, 0, 'drift_score uses the same repo scope as the list');
      assert.equal(drift.duplication_floor.clusters_before, 0);
    } finally {
      await pool.query('DELETE FROM audit_repos WHERE id = $1', [other.id]);
    }
  });

  it('floor: a symbol with an UNKNOWN span (NULL lines) is kept, never silently suppressed', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    const h = await floorCluster(refreshId, { name: 'nolines', lines: 1, hashSuffix: 'null', nullSpan: true });
    assert.ok((await getTopDuplicateClusters({ repoId, refreshId, limit: 50, minLines: 6 })).some((c) => c.signatureHash === h));
  });

  it('floor: a 3-file cluster with one sub-floor copy stays a cluster but the score/pairs change (mixed span)', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    const hash = `sig-floor-mixed-${crypto.randomUUID()}`;
    for (const [f, lines] of [['m1', 9], ['m2', 9], ['m3', 2]]) {
      const filePath = `${f}.mjs`;
      const defMap = await recordSymbolDefinitions(repoId, [{ canonicalPath: filePath, symbolName: 'mixed', kind: 'function' }]);
      await recordSymbolIndex(refreshId, repoId, [{
        definitionId: defMap[`${filePath}|mixed|function`], filePath, startLine: 1, endLine: lines,
        signatureHash: hash, purposeSummary: null, domainTag: null,
      }]);
    }
    const drift = await computeDriftScore({ repoId, refreshId, minLines: 6 });
    const f = drift.duplication_floor;
    assert.equal(drift.duplication_pairs, 1, 'absolute: the 2 surviving copies make exactly 1 pair');
    assert.equal(f.suppressed_clusters, 0, 'the cluster survives with 2 files');
    assert.equal(f.pairs_before - f.pairs_after, 2, 'but 3 pairs became 1 — pairs_before/after explain the score change');
    assert.equal(f.rows_suppressed, 1);
  });

  it('floor: legacy 3-/4-arg call shapes still resolve, and ACLs are service_role only (has_function_privilege)', async () => {
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    await floorCluster(refreshId, { name: 'legacy', lines: 2, hashSuffix: 'legacy' });
    const legacyList = await pool.query('SELECT * FROM top_duplicate_clusters($1::uuid, $2::uuid, $3::integer)', [repoId, refreshId, 50]);
    assert.ok(legacyList.rows.length >= 1, 'old 3-arg shape = floor off');
    const legacyScore = await pool.query('SELECT drift_score($1::uuid, $2::uuid, $3::numeric, $4::numeric) AS r', [repoId, refreshId, 0.85, 0.9]);
    assert.equal(legacyScore.rows[0].r.duplication_floor.min_lines, 0);

    // Vacuous-pass guard: the probe must be able to SEE a PUBLIC grant. now() is
    // executable by PUBLIC out of the box; if this reads false, 'public' is not
    // being resolved as the PUBLIC pseudo-role and every ACL assertion below is empty.
    const ctl = await pool.query("SELECT has_function_privilege('public', 'pg_catalog.now()'::regprocedure, 'EXECUTE') AS pub");
    assert.equal(ctl.rows[0].pub, true, 'ACL probe positive control');

    for (const sig of [
      'top_duplicate_clusters(uuid,uuid,integer,integer)',
      'drift_score(uuid,uuid,numeric,numeric,integer)',
    ]) {
      const { rows } = await pool.query(
        `SELECT has_function_privilege('public', $1::regprocedure, 'EXECUTE') AS pub,
                has_function_privilege('anon', $1::regprocedure, 'EXECUTE') AS anon,
                has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') AS auth,
                has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') AS svc`, [sig]);
      assert.deepEqual(rows[0], { pub: false, anon: false, auth: false, svc: true }, `${sig} ACL`);
    }
    const { rows: old } = await pool.query(
      `SELECT to_regprocedure('public.top_duplicate_clusters(uuid,uuid,integer)') AS a, to_regprocedure('public.drift_score(uuid,uuid,numeric,numeric)') AS b`);
    assert.deepEqual(old[0], { a: null, b: null }, 'the OLD overloads are gone — no second function with a default PUBLIC ACL');
  });

  it('floor: FLOOR_UNSUPPORTED only when the exact signature is absent; an internal 42883 is rethrown unchanged', async () => {
    const { withFloorProbe } = await import('../scripts/lib/db/rpc.mjs');
    const pool = await getPool();
    const refreshId = await insertRefreshRun(pool, repoId);
    // Signature absent: a nonexistent-signature probe maps 42883 -> FLOOR_UNSUPPORTED.
    await assert.rejects(
      () => withFloorProbe('public.no_such_fn_for_floor(uuid)', () => pool.query('SELECT no_such_fn_for_floor($1::uuid)', [refreshId])),
      (err) => err.code === 'FLOOR_UNSUPPORTED');
    // Signature present: a 42883 raised from ELSEWHERE is not a missing-floor signal.
    await assert.rejects(
      () => withFloorProbe('public.drift_score(uuid,uuid,numeric,numeric,integer)', () => pool.query('SELECT some_other_missing_fn()')),
      (err) => err.code === '42883');
    // Non-42883 errors propagate untouched.
    await assert.rejects(
      () => withFloorProbe('public.drift_score(uuid,uuid,numeric,numeric,integer)', () => pool.query('SELECT 1/0')),
      (err) => err.code === '22012');
  });
});
