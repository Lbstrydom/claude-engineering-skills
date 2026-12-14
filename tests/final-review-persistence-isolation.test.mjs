/**
 * @fileoverview Guards two persistence defects found live on 2026-07-26, when
 * the shadow final-review A/B produced its first real observation.
 *
 * WHAT HAPPENED. The Opus shadow returned a finding with a null `category`.
 * `audit_findings.category` is NOT NULL with no default, so the bulk INSERT
 * threw. Three things then compounded:
 *
 *   1. `recordFindings` swallowed the error and logged — correct for its
 *      best-effort pool callers, wrong inside a caller transaction.
 *   2. The failed statement had already put Postgres in an ABORTED tx state, so
 *      the enclosing `withTx`'s COMMIT silently degraded to a ROLLBACK. No error
 *      reached `recordFinalReviewFindings`, which believed it had persisted.
 *   3. Primary and shadow shared that one transaction, so the rollback also
 *      discarded the DELETE and the PRIMARY reviewer's findings. The run kept
 *      STALE findings from an earlier review and nothing said so.
 *
 * Net effect: `shadowOnlyQueue` was empty, the primary's findings were lost, and
 * the only trace was a single swallowed log line. This is the
 * unverified-write-success class AGENTS.md treats as HIGH.
 *
 * These are unit tests over the pure guard behaviour — no DB, no live API.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const SRC = ['record-findings', 'final-review']
  .map((m) => fs.readFileSync(`scripts/lib/store/runs-findings/${m}.mjs`, 'utf8'))
  .join('\n');

// Read the marker from source rather than importing it: the module is re-exported
// by `scripts/learning-store.mjs` via `export *`, and that barrel's surface is
// pinned to callable functions only (tests/learning-store-exports.test.mjs).
// Keeping the constant private respects that contract instead of widening a
// pinned public API so a test can import a string.
const MISSING_CATEGORY_MARKER = (() => {
  const m = SRC.match(/const MISSING_CATEGORY_MARKER = '([^']+)'/);
  assert.ok(m, 'precondition: MISSING_CATEGORY_MARKER is declared in the module');
  return m[1];
})();

/** Slice a named function's body out of the source for static assertions.
 *  Tries `export async function` first, then plain `export function` — the
 *  write-boundary guard (`filterPersistableRows`) is a pure, synchronous
 *  seam, unlike its neighbours here. */
function fnBody(name) {
  let start = SRC.indexOf(`export async function ${name}`);
  if (start === -1) start = SRC.indexOf(`export function ${name}`);
  assert.notEqual(start, -1, `precondition: ${name} exists`);
  const rest = SRC.slice(start);
  const end = rest.indexOf('\n}\n');
  return rest.slice(0, end === -1 ? rest.length : end);
}

describe('recordFindings — NOT NULL write-boundary guard', () => {
  it('exports a self-describing marker, not a neutral "unknown"', () => {
    // The value surfaces in dashboards and adjudication worksheets, so it must
    // read as a producer defect rather than a legitimate category.
    assert.match(MISSING_CATEGORY_MARKER, /missing/i);
    assert.ok(MISSING_CATEGORY_MARKER.length <= 80, 'must fit the schema category cap');
  });

  it('coerces a missing category rather than losing the row (detail stays gradeable)', () => {
    // The decision lives in `filterPersistableRows`, extracted from
    // `recordFindings`'s inline loop (2026-09-25, same plan as the
    // VALID_SEVERITIES tightening below) so it's directly unit-testable —
    // see tests/store-finding-verification-persistence.test.mjs for the
    // behavioural coverage. This file keeps the static-source assertion
    // pointed at the new seam rather than at `recordFindings`, which now
    // only calls it.
    const body = fnBody('filterPersistableRows');
    assert.match(
      body, /row\.category\s*=\s*MISSING_CATEGORY_MARKER/,
      'a null category must be coerced — dropping the row would discard a gradeable detail_snapshot',
    );
    assert.match(body, /coercedCategories/, 'and the coercion must be counted for the loud log');
  });

  it('DROPS a finding with no severity rather than fabricating one', () => {
    const body = fnBody('filterPersistableRows');
    // Asymmetric on purpose: severity is the metric the A/B stopping rule counts
    // (accepted shadow-only HIGH/MEDIUM per run). Inventing one would corrupt the
    // number the row exists to feed, which is worse than losing the row.
    // Keyed on VALID_SEVERITIES.has(), not truthiness (2026-09-25) — a truthy
    // but out-of-domain value (e.g. "CRITICAL") used to survive this guard and
    // hit the DB CHECK constraint instead, the same whole-batch-lost failure
    // one step later. See tests/record-findings-write-boundary.test.mjs for
    // the live-DB proof.
    assert.match(body, /if \(!VALID_SEVERITIES\.has\(row\.severity\)\)/, 'severity-less/invalid rows must be filtered');
    assert.match(body, /droppedFingerprints/, 'and named in the log — never a silent cap');
    assert.doesNotMatch(
      body, /severity:\s*row\.severity\s*\|\|\s*['"]/,
      'severity must never be defaulted to a literal',
    );
  });

  it('rethrows inside a caller transaction so COMMIT cannot silently become ROLLBACK', () => {
    const body = fnBody('recordFindings');
    assert.match(
      body, /if \(opts\.client\) throw err/,
      'swallowing inside a caller tx is what made the rollback invisible — the caller owns commit/rollback '
      + 'and must be told. The pool path keeps swallowing (best-effort telemetry).',
    );
  });
});

describe('recordFinalReviewFindings — the shadow cannot damage the primary', () => {
  const body = fnBody('recordFinalReviewFindings');

  it('nests the shadow in a savepoint inside the primary transaction', () => {
    // One outer transaction, so two reviews of a run cannot interleave halves; the nested
    // withTx is a SAVEPOINT, so a malformed shadow finding still cannot abort the primary's
    // writes (the 2026-07-26 failure). The behaviour is proved against Postgres in
    // tests/store-contracts-db.test.mjs.
    assert.equal((body.match(/await withTx\(/g) || []).length, 2);
    assert.match(body, /if \(shadowRan === true\) await writeShadow\(\);\n {4}\}\);/, 'the shadow runs before the outer transaction closes');
  });

  it('writes the primary FIRST, keeping the atomic upsert+prune replace contract', () => {
    const primaryAt = body.indexOf("'final-review', 0");
    const pruneAt = body.indexOf('pruneUnrecordedUnruled(client, { runId, passName: \'final-review\'');
    const shadowCallAt = body.indexOf('await writeShadow()');
    assert.ok(primaryAt !== -1 && pruneAt !== -1 && shadowCallAt !== -1, 'precondition: all three present');
    assert.ok(primaryAt < pruneAt, 'the primary UPSERT is followed by its own prune');
    assert.ok(pruneAt < shadowCallAt, 'the shadow write is invoked after the primary upsert and prune');
  });

  it('treats a shadow persistence failure as non-fatal and says so', () => {
    assert.match(
      body, /shadow, non-fatal/,
      'a shadow failure must be logged as explicitly non-fatal — it is observation-only',
    );
  });

  it('does NOT write shadow rows when the primary write failed', () => {
    // The shadow call sits inside the primary's transaction after its writes: a primary throw skips
    // it, and one that dropped every finding returns before it.
    const droppedReturn = body.indexOf('if (allDropped()) return;');
    assert.ok(droppedReturn !== -1 && droppedReturn < body.indexOf('await writeShadow()'));
  });
});
