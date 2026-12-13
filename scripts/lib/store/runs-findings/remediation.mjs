/**
 * @fileoverview Fix-lifecycle projection onto audit_findings.remediation_state.
 * Re-exported by `../runs-findings.mjs`, the public surface.
 *
 * @module scripts/lib/store/runs-findings/remediation
 */
import { describeSchemaFault } from '../../db/errors.mjs';
import { many, withTx } from '../../db/query.mjs';
import { isCloudEnabled } from '../repo.mjs';
import { probeColumnExistence, strictColumnExists } from '../column-probes.mjs';
import { commitMoved } from '../runs-findings-results.mjs';

// ── Fix-lifecycle projection (docs/plans/remediation-state-fix-lifecycle.md) ──

export const TERMINAL_REMEDIATION = new Set(['fixed', 'verified', 'regressed']);

/**
 * PURE. Index a ledger's terminal-state entries by finding fingerprint →
 * remediationState, for O(1) reconciliation lookup. Non-terminal entries are
 * excluded (only fixed/verified/regressed are projected to the DB).
 * @param {object} ledger
 * @returns {Map<string,string>} fingerprint → terminal remediationState
 */
export function buildLedgerTerminalIndex(ledger) {
  const idx = new Map();
  for (const e of (ledger?.entries || [])) {
    if (!TERMINAL_REMEDIATION.has(e.remediationState)) continue;
    const fp = e.semanticHash;
    if (fp) idx.set(fp, e.remediationState);
  }
  return idx;
}

/**
 * PURE. Given recent DB rows `{finding_fingerprint, remediation_state}` and the
 * ledger terminal index, return the subset whose DB state DISAGREES with the
 * ledger's terminal state (a matching state is a no-op; a fingerprint absent
 * from the index is left alone). This is what makes the reconciliation both
 * bounded (caller supplies only recent rows) and COMPLETE — it heals
 * pending→terminal AND terminal→terminal divergence (Gemini-gate-3), unlike a
 * `remediation_state='pending'`-only filter.
 * write-boundary-hardening plan Phase 5 (debt 61809b947026/08cf3203f120):
 * carries the row's `id` through when the input row has one (real DB rows
 * from `reconcileRemediationProjection` do; hand-built test fixtures without
 * one are unaffected). This is what lets `markFindingsRemediation` address
 * the SPECIFIC divergent row it found instead of re-resolving "the newest
 * row for this fingerprint" — which silently reconciles the wrong row when
 * two runs in the window both raised the same fingerprint and only one
 * actually diverges.
 *
 * @param {Array<{finding_fingerprint:string, remediation_state:string, id?:string}>} dbRows
 * @param {Map<string,string>} index
 * @returns {Array<{fingerprint:string, state:string, id?:string}>}
 */
export function selectReconcileTargets(dbRows, index) {
  const out = [];
  for (const row of dbRows || []) {
    const want = index.get(row.finding_fingerprint);
    if (want && want !== row.remediation_state) {
      out.push({
        fingerprint: row.finding_fingerprint,
        state: want,
        // The state the sweep SAW: the write re-asserts it, so a newer projection is never overwritten.
        ...(row.id !== undefined ? { id: row.id, observedState: row.remediation_state ?? null } : {}),
      });
    }
  }
  return out;
}

/** Resolve a lifecycle update's target state from an explicit `state` or an action. */
function updateTargetState(u) {
  return u.state || (u.action === 'mark-regressed' ? 'regressed' : u.action === 'mark-fixed' ? 'fixed' : null);
}

/**
 * PURE. Partition raw lifecycle updates into `{valid, rejected}` — a valid
 * update has both a resolvable terminal `state` and a `findingFingerprint`.
 * Exported so validation is unit-testable directly (not masked behind a
 * cloud-off no-op — audit R1/M7). `rejected` carries a reason per input.
 * `id` (an `audit_findings.id`, e.g. from `selectReconcileTargets`) is
 * carried through when present on the input, so `markFindingsRemediation`
 * can address that specific row directly (write-boundary-hardening plan
 * Phase 5) — omitted from `valid`'s shape entirely when absent, so this
 * stays behaviour-identical for every existing caller/fixture that never
 * supplies one.
 *
 * @param {Array<object>} updates
 * @returns {{valid: Array<{fingerprint:string, state:string, resolvedRound:number|null, id?:string}>, rejected: Array<{update:object, reason:string}>}}
 */
export function normalizeRemediationUpdates(updates) {
  const valid = [], rejected = [];
  for (const u of (Array.isArray(updates) ? updates : [])) {
    // write-boundary-hardening plan Phase 9 (debt a6b21fc5011f): a null/
    // non-object array entry passes the top-level array check, but
    // `updateTargetState(u)` reads `u.state` — on `null` that throws
    // TypeError OUTSIDE this function entirely, past markFindingsRemediation's
    // per-row try/catch, defeating its fail-open-per-row contract. Reject it
    // as an invalid input instead of letting it throw.
    if (u == null || typeof u !== 'object') { rejected.push({ update: u, reason: 'update is not an object' }); continue; }
    const state = updateTargetState(u);
    const fingerprint = u.findingFingerprint || u.fingerprint;
    if (!state) { rejected.push({ update: u, reason: 'no resolvable remediation state' }); continue; }
    if (!TERMINAL_REMEDIATION.has(state)) { rejected.push({ update: u, reason: `non-terminal state "${state}"` }); continue; }
    if (!fingerprint) { rejected.push({ update: u, reason: 'missing findingFingerprint' }); continue; }
    valid.push({
      fingerprint, state, resolvedRound: u.resolvedRound ?? null,
      ...(u.id !== undefined ? { id: u.id } : {}),
      ...(u.observedState !== undefined ? { observedState: u.observedState } : {}),
    });
  }
  return { valid, rejected };
}

/**
 * Project fix-lifecycle updates onto `audit_findings.remediation_state` for a
 * repo, addressing rows by `(repo_id, finding_fingerprint)` within the
 * `unlocked_fixes` 14-day window (the exact population the view reads). Updates
 * the denormalised column AND upserts the parallel `finding_adjudication_events`
 * row. Fail-open (never throws to the audit). Idempotent — setting the same
 * state twice is a no-op. The `audit_findings` write asserts an affected row
 * (RETURNING id): a 0-row update is logged, never silently counted as success
 * (audit R1/H2 — gate honesty).
 *
 * @param {string} repoId - audit_repos.id
 * @param {Array<{findingFingerprint:string, state?:string, action?:string, resolvedRound?:number}>} updates
 * @returns {Promise<{updated:number}>}
 */
/**
 * The single write of a terminal `remediation_state` onto an ALREADY-RESOLVED
 * `audit_findings.id` — extracted from `markFindingsRemediation`'s loop body
 * (behaviour-preserving; locked by its existing test suite) so a second
 * caller that already knows the row id (no fingerprint/window resolution
 * needed) doesn't duplicate this transaction's careful rules. See the inline
 * comments below for what each of them protects against.
 *
 * `repoId` is REQUIRED (positional, thrown on absence — main's PR #117):
 * folded into the terminal UPDATE's own WHERE clause via an atomic `EXISTS`,
 * never checked via a separate prior SELECT. The row-id caller and
 * `applyRemediationVerificationResults` used to verify repo ownership with a
 * SELECT and only then issue the write — a real TOCTOU window (the finding's
 * repo association could change between the two statements) this closes.
 *
 * `fingerprint` (round-2 audit H3, optional): the same atomic-predicate
 * treatment for identity, not just ownership — the ownership SELECT this
 * replaces never checked that a caller-supplied `findingId` actually carried
 * the caller-supplied fingerprint, so a mismatched (id, fingerprint) pair
 * could still target the wrong finding. `null` by default (no predicate
 * added) for callers that already resolved the exact row by fingerprint and
 * need no re-check.
 *
 * `throttleStamp` (write-boundary-hardening plan Phase 8, debt a2999cbf144f,
 * optional): when supplied, the `remediation_last_checked_*` throttle
 * columns are stamped as a THIRD statement inside this function's own
 * `withTx`, instead of `applyRemediationVerificationResults` running a
 * second, separately-transactional UPDATE after this one returns. A failure
 * anywhere in the transaction now rolls back the terminal state too, so
 * "verified but not counted" (the confirmed bug: the terminal write landing
 * while a later, independent throttle-stamp failure discounted it) is
 * structurally impossible rather than merely less likely.
 *
 * @param {string} repoId - audit_repos.id; the finding must belong to it
 * @param {string} findingId - audit_findings.id, already resolved by the caller
 * @param {string} state - a member of TERMINAL_REMEDIATION
 * `fromOpenOnly` (optional): write only while the row is still NULL/pending/planned
 * (or already `state` — a re-application stays idempotent) — the verification
 * reconciler's eligibility, re-asserted in the predicate so a state recorded
 * after the row was selected is never overwritten.
 *
 * @param {{resolvedRound?: number|null, throttleStamp?: {checkedAtCommit: string}|null, fingerprint?: string|null, fromOpenOnly?: boolean}} [opts]
 * @returns {Promise<{affected: number, throttleStamped: boolean|null}>} `throttleStamped`
 *   is `null` when no `throttleStamp` was requested.
 */
async function projectRemediationState(repoId, findingId, state, { resolvedRound = null, throttleStamp = null, fingerprint = null, fromOpenOnly = false, expectCheckedCommit, expectCheckedAt, expectState } = {}) {
  if (!repoId) throw new Error('projectRemediationState requires repoId');
  // `expectCheckedCommit` (undefined = not asserted): the verdict was reached against the row as read; a newer stamped commit makes it stale.
  const guardChecked = expectCheckedCommit !== undefined && throttleStamp !== null;
  // Own-model telemetry slice 1: chronology columns exist only on a migrated store.
  const chron = await strictColumnExists('audit_findings', 'fix_recorded_at', many, isCloudEnabled);
  // Campaign verdicts are separate provenance: this projection never rewrites them.
  const evScope = await strictColumnExists('finding_adjudication_events', 'event_origin', many, isCloudEnabled) ? " AND event_origin IS DISTINCT FROM 'campaign' AND method IS NULL" : '';
  // The first terminal-fix transition is provable only from a state that cannot
  // follow an earlier fix: NULL/pending/planned (SET reads the old row). Already
  // fixed OR regressed (a regression implies an earlier fix) keeps a NULL stamp.
  const FIRST_FIX = `$1 IN ('fixed','verified') AND fix_recorded_at IS NULL
                     AND (remediation_state IS NULL OR remediation_state IN ('pending','planned'))`;
  const chronSet = chron ? `,
              fix_recorded_at = CASE WHEN ${FIRST_FIX} THEN now() ELSE fix_recorded_at END,
              fixed_before_adjudication = CASE
                WHEN fixed_before_adjudication IS NULL AND first_decided_at IS NOT NULL AND ${FIRST_FIX}
                THEN (now() <= first_decided_at) ELSE fixed_before_adjudication END` : '';
  const params = [state, findingId, repoId, fingerprint, fromOpenOnly];
  const extra = [];
  if (guardChecked) {
    params.push(expectCheckedCommit);
    extra.push(`AND remediation_last_checked_commit IS NOT DISTINCT FROM $${params.length}::text`);
    // Two verifications of ONE commit differ only in when they stamped. Milliseconds: a JS Date carries no more.
    if (expectCheckedAt !== undefined) {
      params.push(expectCheckedAt);
      extra.push(`AND date_trunc('milliseconds', remediation_last_checked_at) IS NOT DISTINCT FROM date_trunc('milliseconds', $${params.length}::timestamptz)`);
    }
  }
  if (expectState !== undefined) {
    params.push(expectState);
    extra.push(`AND (remediation_state IS NOT DISTINCT FROM $${params.length}::text OR remediation_state = $1)`);
  }
  return withTx(async () => {
    // `user_action` is filled here, and ONLY out of an undecided state.
    //
    // The two axes are independent (`remediation_state` = did a fix land;
    // `user_action` = what did we decide about the finding), and nothing
    // has ever written the second one at fix time — so a finding could be
    // fixed, have its fix recorded, and still read as never adjudicated.
    // Measured 2026-08-23 on the live store: **1,512 findings in this repo
    // alone (549 HIGH) carried remediation_state fixed/verified with
    // user_action NULL**, which is why the credit for a real catch lands in
    // a source comment and the audit's tail reads as noise. A shipped fix
    // is evidence the finding was real, which is exactly the inference
    // `/ship-checked` Step 6.7's card already offers a human ("`accepted` only for a
    // fixed-but-unlabelled one").
    //
    // The NULL/`needs_triage` guard is the same one the `needs_triage` and
    // `auto_dismissed` writers above use, and it is what keeps this a
    // PROJECTION rather than a re-adjudication: a human `dismissed`,
    // `deferred` or `accepted-permanent` is never overwritten. A
    // `dismissed` row that later lands a fix stays contradictory ON PURPOSE
    // — `classifyFinalReviewOutcome` surfaces those for reconciliation, and
    // silently resolving one here is what the sibling comment below refuses
    // to do for `adjudication_outcome`.
    // `$1 IN ('fixed','verified')` is load-bearing: `TERMINAL_REMEDIATION`
    // also admits `regressed`, and a regressed finding is terminal but
    // emphatically NOT fixed — stamping `fix-now` on one would fabricate a
    // decision nobody made, out of the one signal that says the opposite.
    const rows = await many(
      `UPDATE audit_findings
          SET remediation_state = $1,
              user_action = CASE
                WHEN $1 IN ('fixed','verified')
                 AND (user_action IS NULL OR user_action = 'needs_triage')
                THEN 'fix-now'
                ELSE user_action END${chronSet}
        WHERE id = $2
          AND EXISTS (SELECT 1 FROM audit_runs r WHERE r.id = audit_findings.run_id AND r.repo_id = $3)
          AND ($4::text IS NULL OR finding_fingerprint = $4)
          AND (NOT $5::boolean OR remediation_state IS NULL OR remediation_state IN ('pending', 'planned', $1))
          ${extra.join(' ')}
        RETURNING id`,
      params
    );
    // 0-row → do not write a phantom event. Indistinguishable here between
    // "no such row" and "row exists but failed the repoId/fingerprint
    // predicate" — both mean the same thing to a caller: this write did not
    // happen, for a reason that must not be silently retried against a
    // different row.
    if (rows.length === 0) {
      if (guardChecked) {
        // A conflict only when the commit actually moved since it was read; any other zero-row outcome stays an unapplied write.
        if (await commitMoved(findingId, repoId, expectCheckedCommit, expectCheckedAt)) return { affected: 0, throttleStamped: null, state: 'conflict' };
      }
      return { affected: 0, throttleStamped: null };
    }
    // UPDATE, never delete+insert: `finding_adjudication_events.adjudication_outcome`
    // is NOT NULL with no default, and this projector never re-adjudicates a
    // finding (Gemini-gate-2 — that would desync the DB from a human
    // severity_adjusted ruling), so it must touch remediation_state (+round,
    // when known) only, leaving adjudication_outcome/ruling/ruling_rationale
    // untouched on the existing row.
    const eventRows = resolvedRound != null
      ? await many(
          `UPDATE finding_adjudication_events SET remediation_state = $1, round = $2 WHERE finding_id = $3${evScope} RETURNING id`,
          [state, resolvedRound, findingId]
        )
      : await many(
          `UPDATE finding_adjudication_events SET remediation_state = $1 WHERE finding_id = $2${evScope} RETURNING id`,
          [state, findingId]
        );
    if (eventRows.length === 0) {
      process.stderr.write(`  [lifecycle] projectRemediationState(${findingId}): audit_findings projected but no adjudication_events row exists to update\n`);
    }
    let throttleStamped = null;
    if (throttleStamp) {
      const throttleRows = await many(
        `UPDATE audit_findings SET remediation_last_checked_at = now(), remediation_last_checked_commit = $1${
          // The sweep's commit is an upper bound for the fix, kept apart from
          // fix_commit_sha (an explicitly identified fix) so no reader mistakes it.
          chron && (state === 'fixed' || state === 'verified')
            ? ', fix_verified_commit = COALESCE(fix_verified_commit, $1)' : ''}
          WHERE id = $2 RETURNING id`,
        [throttleStamp.checkedAtCommit, findingId]
      );
      throttleStamped = throttleRows.length > 0;
      // round-3 audit M1: checking this invariant AFTER projectRemediationState
      // returns (round-2 audit H1's fix, in applyRemediationVerificationResults)
      // only detects a violation post-commit — this transaction has already
      // committed the terminal write by the time the caller sees it. Provably
      // unreachable in practice (same transaction, same row id the terminal
      // UPDATE just matched — Postgres holds that row's lock across both
      // statements), but "provably unreachable" is exactly why this must throw
      // HERE, inside the transaction: if it is ever violated, the whole write
      // should roll back rather than commit a terminal state whose throttle
      // stamp silently failed to land alongside it.
      if (!throttleStamped) {
        throw new Error(`projectRemediationState(${findingId}): throttle-stamp UPDATE affected 0 rows in the same transaction as the terminal write it must accompany — invariant violated`);
      }
    }
    return { affected: rows.length, throttleStamped };
  });
}

export async function markFindingsRemediation(repoId, updates) {
  if (!repoId || !await isCloudEnabled()) return { updated: 0, attempted: 0 };
  const { valid, rejected } = normalizeRemediationUpdates(updates);
  // `rejected` (round-1 audit M2): previously computed by `normalizeRemediationUpdates`
  // and then silently discarded — a caller could not distinguish "5 sent, 5
  // processed" from "5 sent, 2 rejected as malformed input, 3 processed",
  // which matters most for exactly the case Phase 9's null-safety fix added
  // (a non-object array entry): catching bad input only to make it invisible
  // in the receipt defeats part of the point of catching it.
  if (valid.length === 0) return { updated: 0, attempted: 0, rejected: rejected.length };
  // `attempted` is returned alongside `updated` (audit 2026-08-13) so a caller
  // can see a SHORTFALL without re-deriving it. This is fail-open PER ROW: a
  // throw is caught, logged, and the loop continues — so `updated` alone cannot
  // distinguish "projected all 5" from "projected 2 of 5 and logged 3 failures",
  // and the on-disk ledger then diverges from the store with nobody counting.
  let updated = 0;
  // One lookup for every fingerprint-only update, not one per update.
  const byFingerprint = new Map();
  let lookupFailed = null;
  const unresolved = [...new Set(valid.filter((u) => u.id === undefined).map((u) => u.fingerprint))];
  if (unresolved.length > 0) {
    try {
      const found = await many(
        `SELECT DISTINCT ON (f.finding_fingerprint) f.finding_fingerprint, f.id
           FROM audit_findings f JOIN audit_runs r ON r.id = f.run_id
          WHERE r.repo_id = $1 AND f.finding_fingerprint = ANY($2::text[])
            AND r.created_at > now() - interval '14 days'
          ORDER BY f.finding_fingerprint, f.created_at DESC`,
        [repoId, unresolved]
      );
      for (const row of found) byFingerprint.set(row.finding_fingerprint, row.id);
    } catch (err) {
      lookupFailed = err.message; // distinct from "fingerprint not found", which only shows as updated < attempted
      process.stderr.write(describeSchemaFault(err, 'markFindingsRemediation') ?? '');
      process.stderr.write(`  [lifecycle] markFindingsRemediation: fingerprint lookup failed (${unresolved.length} update(s) not applied): ${err.message}\n`);
    }
  }
  for (const { fingerprint: fp, state, resolvedRound, id, observedState } of valid) {
    try {
      let findingId;
      if (id !== undefined) {
        // Row-id path (write-boundary-hardening plan Phase 5, debt
        // 61809b947026/08cf3203f120): the caller (reconcileRemediationProjection,
        // via selectReconcileTargets) already identified this SPECIFIC divergent
        // row — address it directly instead of re-resolving "newest row for this
        // fingerprint", which can silently reconcile the wrong row when two runs
        // in the window both raised the same fingerprint.
        //
        // repo ownership AND fingerprint (round-2 audit H2/H3) are enforced in
        // `projectRemediationState`'s own UPDATE predicate below, not via a
        // prior SELECT here — a SELECT-then-write leaves a TOCTOU window where
        // the finding's repo association (or fingerprint) could change between
        // the two statements, and a separate ownership-only SELECT never
        // checked that `id` actually carries the fingerprint the caller
        // supplied, so a mismatched (id, fingerprint) pair could silently
        // target the wrong finding.
        findingId = id;
      } else {
        // Fingerprint-only path, for the ledger-driven /audit-code projection, which has
        // no row id (docs/plans/runs-findings-write-boundary-hardening.md Phase 5).
        findingId = byFingerprint.get(fp);
        if (!findingId) continue;
      }
      // repoId + fingerprint always threaded through: for the row-id path
      // this IS the ownership/identity check (see above); for the
      // fingerprint-only path it's a same-transaction re-assertion of what
      // the resolving SELECT just found, closing that path's own smaller
      // TOCTOU window between resolve and write.
      const { affected } = await projectRemediationState(repoId, findingId, state, { resolvedRound, fingerprint: fp, expectState: observedState });
      if (affected > 0) updated += 1;
      else process.stderr.write(`  [lifecycle] markFindingsRemediation(${fp}): 0-row update (not found, not owned by repo ${repoId}, fingerprint mismatch, or state changed since read) — not counted\n`);
    } catch (err) {
      process.stderr.write(`  [lifecycle] markFindingsRemediation(${fp}) failed: ${err.message}\n`);
    }
  }
  return { updated, attempted: valid.length, rejected: rejected.length, ...(lookupFailed ? { lookupFailed } : {}) };
}

// ── Remediation-state verification reconciler writer ────────────────────────
// docs/plans/remediation-state-verification-reconciler.md. ID-addressed —
// unlike `markFindingsRemediation` above, the caller already knows
// `audit_finding_id` (it came straight off the row
// `getStaleAcceptedFindingsForVerification` selected), so there is no
// fingerprint+window resolution to do and no reason to inherit that
// function's 14-day bound, which would defeat this reconciler's entire
// purpose. `resolved` writes the terminal `remediation_state='verified'`
// (via the same `projectRemediationState` transaction `markFindingsRemediation`
// uses); `still-present`/`uncertain` only bump the two throttle columns —
// this is what stops an unresolved verdict from being re-asked on every
// subsequent run while the file sits unchanged (see the plan's Decision B).

const VALID_VERIFICATION_OUTCOMES = new Set(['resolved', 'still-present', 'uncertain']);

/**
 * Apply out-of-band verification results to `audit_findings`. Fail-open PER
 * ACTION, mirroring `markFindingsRemediation` — one bad row never aborts the
 * batch. `repoId` scopes BOTH writes here (the terminal `projectRemediationState`
 * call and this function's own throttle-column `UPDATE`) via an atomic `EXISTS`
 * clause — a `findingId` from another repo affects nothing.
 *
 * @param {string} repoId
 * @param {Array<{findingId: string, outcome: 'resolved'|'still-present'|'uncertain',
 *                 checkedAtCommit: string, rationale?: string}>} actions
 * @param {{many?: Function}} [deps] test seam for the throttle-column probe only
 * @returns {Promise<{updated: number, attempted: number}>}
 */
export async function applyRemediationVerificationResults(repoId, actions, { many: probeMany = many } = {}) {
  if (!repoId || !await isCloudEnabled()) return { updated: 0, attempted: 0 };
  const valid = (Array.isArray(actions) ? actions : []).filter(
    (a) => a && typeof a.findingId === 'string' && a.findingId
      && VALID_VERIFICATION_OUTCOMES.has(a.outcome) && typeof a.checkedAtCommit === 'string' && a.checkedAtCommit
  );
  if (valid.length === 0) return { updated: 0, attempted: 0 };
  // A store that hasn't yet run the `remediation_last_checked_*` migration
  // (a consumer on its own DSN, not-yet-migrated) degrades to "the throttle
  // columns are absent" — probed once (columnExists caches per-process), not
  // per action, and skipped rather than left to fail loudly on every row.
  // The terminal write below never touches these columns, so a `resolved`
  // verdict still lands correctly either way — only the re-check throttle is
  // unavailable until the store migrates, which fails toward MORE
  // verification (never toward silently skipping a real check).
  //
  // round-4 audit H1: `columnExists`'s bare boolean can't tell "confirmed
  // absent" from "an exhausted transient probe" — both used to read as
  // "throttle columns absent" here, so a rare blip could silently skip
  // EVERY action's throttle stamp for the whole batch, not just log-and-omit
  // one field the way `updateRunMeta`'s targeted fix (round-3 H2) does.
  // `probeColumnExistence` exposes `definitive` so this can distinguish them:
  // a genuinely un-migrated store still degrades exactly as before, but an
  // unresolved probe now logs loudly and is NOT silently treated the same as
  // confirmed absence.
  const { present: hasThrottleColumns, definitive: throttleColumnsDefinitive } =
    await probeColumnExistence('audit_findings', 'remediation_last_checked_at', probeMany, isCloudEnabled);
  if (!hasThrottleColumns && !throttleColumnsDefinitive) {
    process.stderr.write(`  [lifecycle] applyRemediationVerificationResults: remediation_last_checked_at probe failed transiently — treating throttle columns as unavailable for THIS batch only (not a confirmed un-migrated store); re-verification may fire sooner than intended for these ${valid.length} action(s)\n`);
  }
  const probeUnresolved = !hasThrottleColumns && !throttleColumnsDefinitive;
  let updated = 0;
  let conflicts = 0;
  for (const { findingId, outcome, checkedAtCommit, readCheckedCommit, readCheckedAt } of valid) {
    try {
      // An unresolved probe cannot build the commit guard, so a verdict read at an older commit is held rather than applied unguarded.
      if (probeUnresolved && readCheckedCommit !== undefined) { conflicts += 1; process.stderr.write(`  [lifecycle] applyRemediationVerificationResults(${findingId}): throttle probe unresolved — verdict held\n`); continue; }
      // Repo-scope verification (write-boundary-hardening plan round-1 audit
      // H1/H10, hardened round-2 H2): `repoId` is enforced in EACH write's own
      // WHERE clause below (via `projectRemediationState`'s `repoId` option,
      // or inline here for the throttle-only path) — not via a prior SELECT.
      // A SELECT-then-write here left a TOCTOU window where the finding's
      // repo association could change between the ownership check and the
      // write; folding the check into the write predicate closes it.
      if (outcome === 'resolved') {
        // write-boundary-hardening plan Phase 8: the terminal write and the
        // throttle stamp are now ONE atomic call — see projectRemediationState's
        // `throttleStamp` option. Previously these were two independent
        // statements/transactions; a failure of the second discounted a
        // `verified` state that had already landed. Now either both land or
        // neither does.
        // fromOpenOnly: the verdict is about the row as SELECTED (pending/planned);
        // a state recorded since (e.g. regressed) is newer evidence, not overwritten.
        const { affected, state: writeState } = await projectRemediationState(repoId, findingId, 'verified', {
          resolvedRound: null,
          throttleStamp: hasThrottleColumns ? { checkedAtCommit } : null,
          fromOpenOnly: true,
          expectCheckedCommit: readCheckedCommit,
          expectCheckedAt: readCheckedAt,
        });
        if (writeState === 'conflict') {   // a newer verification landed since the read: the finding stays open, never reported resolved
          process.stderr.write(`  [lifecycle] applyRemediationVerificationResults(${findingId}): conflict — checked at a newer commit since read; left open for the next verification\n`);
          conflicts += 1;
          continue;
        }
        if (affected === 0) {
          process.stderr.write(`  [lifecycle] applyRemediationVerificationResults(${findingId}): 0-row update on the terminal write (not found, not owned by repo ${repoId}, or no longer pending/planned) — not counted\n`);
          continue;
        }
        // round-3 audit M1: the throttle-stamp/terminal-write invariant is now
        // enforced INSIDE projectRemediationState's own transaction (it throws
        // and rolls back there, rather than this caller detecting it after the
        // fact once the write has already committed) — see its throttleStamp
        // block. `affected > 0` here is therefore already a guarantee that
        // either both landed or the whole write rolled back and this call
        // rejected with an error.
        updated += 1;
        continue;
      }
      if (!hasThrottleColumns) {
        // Nothing to project (not resolved) and nowhere to stamp the throttle
        // — genuinely a no-op on this store, not a failure.
        continue;
      }
      // Not 'resolved': a single, already-atomic UPDATE — no terminal write
      // to compose with here, but STILL repo-scoped in the predicate itself
      // (round-2 audit H2), not via a separate prior SELECT.
      const rows = await many(
        `UPDATE audit_findings SET remediation_last_checked_at = now(), remediation_last_checked_commit = $1
          WHERE id = $2
            AND EXISTS (SELECT 1 FROM audit_runs r WHERE r.id = audit_findings.run_id AND r.repo_id = $3)
            ${readCheckedCommit !== undefined ? 'AND remediation_last_checked_commit IS NOT DISTINCT FROM $4::text' : ''}
          RETURNING id`,
        readCheckedCommit !== undefined ? [checkedAtCommit, findingId, repoId, readCheckedCommit] : [checkedAtCommit, findingId, repoId]
      );
      if (rows.length > 0) updated += 1;
      else if (readCheckedCommit !== undefined && await commitMoved(findingId, repoId, readCheckedCommit)) { conflicts += 1; process.stderr.write(`  [lifecycle] applyRemediationVerificationResults(${findingId}): tracking update lost to a newer check (or not owned) — left for the next verification\n`); }
      else process.stderr.write(`  [lifecycle] applyRemediationVerificationResults(${findingId}): 0-row tracking-column update (not found, or not owned by repo ${repoId}) — not counted\n`);
    } catch (err) {
      process.stderr.write(`  [lifecycle] applyRemediationVerificationResults(${findingId}) failed: ${err.message}\n`);
    }
  }
  return { updated, attempted: valid.length, ...(conflicts > 0 ? { conflicts } : {}) };
}

/**
 * Self-healing sweep (fail-open). DB-DRIVEN for O(recent): fetch the repo's
 * `audit_findings` rows within the 14-day `unlocked_fixes` window (regardless of
 * current remediation_state — Gemini-gate-3), then project any whose state
 * disagrees with the ledger's terminal index. Heals a projection that a prior
 * round's fail-open write dropped, including terminal→terminal (fixed→regressed)
 * divergence a pending-only filter would miss.
 *
 * @param {string} repoId
 * @param {object} ledger - parsed adjudication ledger
 * @returns {Promise<{reconciled:number}>}
 */
export async function reconcileRemediationProjection(repoId, ledger) {
  if (!repoId || !await isCloudEnabled()) return { reconciled: 0, attempted: 0, ok: true, reason: 'cloud-off' };
  const index = buildLedgerTerminalIndex(ledger);
  if (index.size === 0) return { reconciled: 0, attempted: 0, ok: true, reason: 'empty-ledger' };
  try {
    const rows = await many(
      `SELECT f.id, f.finding_fingerprint, f.remediation_state
       FROM audit_findings f JOIN audit_runs r ON r.id = f.run_id
       WHERE r.repo_id = $1 AND r.created_at > now() - interval '14 days'
         AND f.adjudication_outcome IN ('accepted','severity_adjusted')`,
      [repoId]
    );
    const targets = selectReconcileTargets(rows, index);
    if (targets.length === 0) return { reconciled: 0, attempted: 0, ok: true, reason: 'already-consistent' };
    const { updated, attempted } = await markFindingsRemediation(repoId, targets);
    // ok means EVERY attempted projection landed: markFindingsRemediation is fail-open per row, so a shortfall is a partial heal, not a clean one.
    if (updated !== attempted) return { reconciled: updated, attempted, ok: false, reason: 'partial', updated };
    return { reconciled: updated, attempted, ok: true, reason: null };
  } catch (err) {
    process.stderr.write(`  [lifecycle] reconcileRemediationProjection failed: ${err.message}\n`);
    // `ok:false` is the whole point of this return (audit 2026-08-13). This used
    // to be a bare `{reconciled: 0}` — byte-identical to the HEALTHY
    // "already-consistent" case above. A sweep that THREW and a projection that
    // needed no healing are opposite facts, and the caller could not tell them
    // apart: the self-heal silently not running looked exactly like the
    // self-heal having nothing to do. That is the believable-false-zero shape
    // the durability work exists to eliminate, in the very function whose job
    // is to repair divergence.
    return { reconciled: 0, attempted: 0, ok: false, reason: err.message };
  }
}
