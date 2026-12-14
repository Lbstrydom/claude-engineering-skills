/**
 * @fileoverview What a code audit sets up before its first pass: the cloud run row, the write-spill drain, the cloud
 * false-positive policy and debt memory. Every store write here goes through `durableWrite` and the learning-write gate.
 *
 * @module scripts/lib/audit/run-setup
 */
import { selectEventSource, loadDebtLedger, appendEvents, reconcileLocalToCloud } from '../debt-memory.mjs';
import {
  isCloudEnabled,
  resolveRepoForStore,
  upsertPlan,
  recordRunStart,
  loadFalsePositivePatterns,
  backfillLearningOutcome,
  insertLearningDecision,
} from '../../learning-store.mjs';
import { durableWrite, drainSpill } from '../durable-write.mjs';
import { buildCloudFpPolicy } from '../suppression-policy.mjs';
import {
  recordDecision as _learningRecordDecision,
  installLifecycleHooks as _learningInstallHooks,
  allPassesPropensity,
} from '../learning/decision-logger.mjs';
import { PASS_NAMES } from '../config.mjs';
import { writeLearningState, tallyWriteOutcomes } from '../robustness.mjs';
import { runStartIdentity } from './audit-identity.mjs';
// Imported for its REGISTRATIONS: `durableWrite` throws for an unregistered writer id.
import '../audit-store-writers.mjs';

/**
 * @returns {Promise<{cloudRunId: string|null, cloudRepoId: string|null, cloudFpPolicy: object|null, debtContext: object,
 *   debtLedger: object, debtRunId: string, newlyEscalated: object[], writeOutcomes: object}>}
 */
export async function setUpAuditRun({
  ctx, repoProfile, noCloudRecording, learningWritesAllowed, planFile, scopeMode, runId, auditIdentity,
  changedFiles, diffLinesChanged, diffFilesChanged, round, auditBaseCommit, noDebtLedger, readOnlyDebt,
  debtLedgerPath, debtEventsPath, escalateRecurring,
}) {
  // Record audit start in cloud store (fire-and-forget). noCloudRecording
  // (set by the tiered-shadow-compare harness when this function runs as
  // the tiered pipeline's internal required-generator-failure fallback,
  // concurrently with the REAL, gating legacy audit for the same commit) —
  // this branch is invisible/observation-only by design and must never
  // write audit_runs/audit_findings/etc.; it previously tried to avoid
  // colliding with the real run's row via a `<runId>-shadow` id, which
  // isn't a valid uuid and just failed loudly on every reuse-probe/insert.
  let cloudRunId = null;
  let cloudRepoId = null;
  // Durable-write tally for this run (plan decision 3). Declared here so it
  // exists on EVERY exit path, including the ones that never reach the cloud
  // block — an absent tally and an all-zero tally must not be the same thing.
  const writeOutcomes = { written: 0, spilled: 0, lost: 0, skipped: 0, telemetryLost: 0, byWriter: {} };
  if (!noCloudRecording && (await isCloudEnabled()) && repoProfile) {
    // Cluster A (§2.1): resolve the STABLE audit_repos.id via repo_uuid identity
    // (not the volatile content fingerprint that fragmented B1). The returned
    // repoRowId is what every child table's repo_id FK stores.
    const repoRef = await resolveRepoForStore({ profile: repoProfile }).catch((err) => {
      process.stderr.write(`  [learning] repo identity unresolved: ${err?.message || err}\n`);
      return null;
    });
    cloudRepoId = repoRef?.repoRowId ?? null;
    if (cloudRepoId) {
      // Best-effort commit + branch capture — anchors the audit run to a code state.
      let commitSha = null;
      let branch = null;
      try {
        const { execFileSync } = await import('../child-process.mjs');
        commitSha = execFileSync('git', ['rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      } catch { /* not a git repo, or git not on PATH */ }

      // If we have a plan file path, register it so audit_runs.plan_id links back.
      let planId = null;
      if (planFile) {
        // Discriminated result since 2026-08-12 (durability plan decision 6).
        // The `.catch(() => null)` this replaces collapsed a store failure into
        // the same null a plan-less run produces, so the audit recorded
        // `plan_id: null` — indistinguishable from a deliberate ad-hoc audit.
        const planRes = await upsertPlan(cloudRepoId, {
          path: planFile,
          skill: 'plan',
          status: 'in_progress',
          commitSha,
        }).catch((err) => ({ ok: false, reason: 'write-failed', message: err?.message ?? String(err) }));
        if (planRes.ok) {
          planId = planRes.planId;
        } else if (planRes.reason === 'write-failed') {
          // Degrade to a local-only run AND count it, so the audit reports the
          // lost linkage instead of proceeding as if no plan existed. Not a
          // registered durable writer — there is no envelope and nothing to
          // replay — so it is tallied under its own id, which is why `byWriter`
          // exists rather than a bare total.
          process.stderr.write(`  [learning] plan linkage lost: ${planRes.message}\n`);
          tallyWriteOutcomes(writeOutcomes, [{ outcome: 'lost', writerId: 'audit.planLink', error: planRes.message }]);
        } else {
          // cloud-off / invalid-input: today's silence, one line of why.
          process.stderr.write(`  [learning] no plan linkage (${planRes.reason}): ${planRes.message}\n`);
        }
      }

      // R2-H2: no `.catch(() => null)`. `recordRunStart` never throws — every
      // failure path logs `[learning] recordRunStart failed: …` and returns
      // null itself — so the catch was DEAD CODE that advertised a swallow
      // which was not happening, and would have masked a genuine future throw.
      // Same removal, same reasoning, as the `recordDiffComplexity` call below.
      cloudRunId = await recordRunStart(cloudRepoId, planFile || 'ad-hoc', 'code', {
        scopeMode, commitSha, branch, planId, runId, ...runStartIdentity(auditIdentity),
      });
      (await import('./bind-call-log.mjs')).bindAuditCallLog({ runId: cloudRunId, repoId: cloudRepoId, branch: ctx?.auditedBranch ?? branch, auditedTree: ctx?.auditedTree ?? null, auditBaseCommit });
      // Phase 1 — adaptive-learning-v1 telemetry.  Compute diff_complexity
      // (file count, LOC, scope mode) and record pass_selection decision
      // pre-wave with outcome=null; the outcome is backfilled at audit-end.
      // Plan: docs/plans/adaptive-learning-phase-1-foundation.md §2 data flow
      if (cloudRunId) {
        const diffComplexity = {
          fileCount: Array.isArray(changedFiles) ? changedFiles.length : null,
          diffLines: diffLinesChanged,
          diffFiles: diffFilesChanged,
          scopeMode: scopeMode || null,
        };
        // 656f6586: gated on learningWritesAllowed (previously unconditional
        // — a shadow/observation-only run would still record diff-complexity
        // telemetry). The function returns { ok, error? } — never throws —
        // so `.catch()` was dead code masking nothing; check the result and
        // log a failure instead of silently discarding it.
        // Permission WRAPS durability — the composition already used at the
        // bandit/fp-pattern sites. `writeLearningState` answers "may this run
        // persist?" and reports nothing; `durableWrite` answers "did it land?".
        // Logging the failure (what this did before) is not the same as
        // REPRESENTING it: a logged failure leaves `writeOutcomes` untouched and
        // the run still reports complete.
        await writeLearningState(learningWritesAllowed, async () => {
          tallyWriteOutcomes(writeOutcomes, [await durableWrite('audit.diffComplexity', {
            runId: cloudRunId, complexity: diffComplexity, run_id: cloudRunId,
          })]);
        });

        // Record pass_selection decision (telemetry-only in v1; choice always
        // 'all' until Phase 3 promotes pass-selector to live).
        try {
          _learningRecordDecision({
            decisionType: 'pass_selection',
            repoId: cloudRepoId,
            auditRunId: cloudRunId,
            round: round || 1,
            sequence: 0,
            context: {
              scopeMode: scopeMode || null,
              fileCount: diffComplexity.fileCount,
              diffLines: diffComplexity.diffLines,
            },
            choice: { chose: 'all' },
            outcome: null, ...allPassesPropensity(PASS_NAMES.length, ctx?.auditedTree),
          });
          _learningInstallHooks({ insertLearningDecision, backfillLearningOutcome, isCloudEnabled });
        } catch (err) {
          process.stderr.write(`  [learning] pass_selection telemetry failed (non-blocking): ${err?.message || err}\n`);
        }
      }
    }
  }

  // ── Drain the write-spill queue (plan Phase 3) ────────────────────────────
  // At run START, not at the end: the store has just been shown to be reachable
  // (the run row above was written through it), and anything spilled by a
  // previous run should land before this run starts adding to the queue.
  //
  // Gated on `cloudRunId` because a drain replays into the store — with cloud
  // off `drainSpill` refuses anyway (`state: 'unavailable'`), and this avoids
  // taking the lock to be told so. Never fails the audit: a drain is
  // housekeeping, and the artifacts stay on disk for the next attempt.
  //
  // `unavailable` is REPORTED, not swallowed. It is not `drained: 0` — that is
  // the vacuous-pass distinction the shared core exists to preserve, and a
  // silent one here would hide exactly the backlog this feature accumulates.
  if (cloudRunId && !noCloudRecording) {
    try {
      // No `repoRoot`: it defaults to `process.cwd()`, which is what every other
      // root-taking call in this orchestrator passes explicitly (`runArchitecturePass`,
      // the duplication and adjacency analyses). Passing the default back in would
      // just be a second spelling of the same resolution.
      const drained = await drainSpill({ isCloudEnabled });
      if (drained.state === 'drained') {
        process.stderr.write(`  [durable-write] drained ${drained.drained} spilled write(s) (${drained.rejected} quarantined, ${drained.failed} retained)\n`);
      } else if (drained.state === 'unavailable') {
        process.stderr.write(`  [durable-write] spill drain unavailable: ${drained.reason}\n`);
      }
    } catch (err) {
      process.stderr.write(`  [durable-write] spill drain error: ${err?.message || err}\n`);
    }
  }

  // ── Cloud FP-pattern policy (Layer 3 input) ──────────────────────────────
  // Read the cross-repo/cross-machine FP patterns once per run and resolve them
  // into a cloud-only policy. cloudRepoId == null (cloud off, or the repo never
  // resolved) → policy stays null → the Layer-3 pass below is a no-op and the
  // run is byte-identical to a pre-cloud-FP audit.
  //
  // The lifecycle state is logged explicitly because "no patterns yet" and "the
  // read blew up" must be distinguishable: with rows only accumulating from
  // 2026-07-17 this layer is legitimately inert for a while, and a silent inert
  // layer is indistinguishable from a broken one.
  let cloudFpPolicy = null;
  if (!cloudRepoId) {
    // cloudRepoId is null for TWO different reasons and they must not read the
    // same: cloud genuinely off (expected, silent) vs cloud on but the repo
    // never resolved (a real failure that would otherwise make this layer
    // silently absent — the exact inert-vs-broken conflation this feature's
    // lifecycle logging exists to prevent).
    if (!noCloudRecording && repoProfile && await isCloudEnabled()) {
      process.stderr.write(`  [cloud-fp] repo unresolved — falling back to local-only\n`);
    }
  } else {
    try {
      const envelope = await loadFalsePositivePatterns(cloudRepoId);
      const built = buildCloudFpPolicy(envelope);
      cloudFpPolicy = built.policy;
      if (built.lifecycleState === 'loaded-active') {
        process.stderr.write(
          `  [cloud-fp] policy active: ${built.counts.repo} repo + ${built.counts.global} global patterns\n`
        );
      } else if (built.lifecycleState === 'loaded-zero') {
        process.stderr.write(`  [cloud-fp] no patterns yet (repo=0 global=0) — layer inert\n`);
      } else if (built.lifecycleState === 'degraded-global-dropped') {
        process.stderr.write(`  [cloud-fp] global scope unusable (${built.reason}) — repo patterns only\n`);
      } else {
        process.stderr.write(`  [cloud-fp] load failed (${built.reason}) — falling back to local-only\n`);
      }
    } catch (err) {
      // The loader is internally fail-open; this catches a synchronous throw and
      // gives it its OWN named state rather than laundering it into "no data".
      // err.name only — err.message can carry a DSN fragment.
      process.stderr.write(`  [cloud-fp] load failed (${err.name}) — falling back to local-only\n`);
      cloudFpPolicy = null;
    }
  }

  // ── Phase D: Debt Memory ─────────────────────────────────────────────────
  // Load persistent debt ledger so normal audits don't resurface known debt.
  // Runs every round (not just R2+) — debt is persistent across audit runs.
  const debtContext = selectEventSource({
    noDebtLedger,
    // R2-H3: `readOnly` now carries the observation-only capability too, not
    // just the `--read-only-debt` flag. `cloudEnabled` below already blocked
    // the CLOUD debt writes for such a run, but `selectEventSource` degrades to
    // a LOCAL source with `canWrite: !readOnly` — so a shadow run still wrote
    // local debt events and escalations, against a mode documented as "the
    // concurrent real audit is the only writer".
    //
    // Production behaviour is UNCHANGED: both callers that set
    // `noCloudRecording` (tiered-shadow-compare, verify-anchor-contract) also
    // set `noDebtLedger` + `readOnlyDebt` already, and a test pins that the
    // five flags travel together. That is exactly why this is worth closing —
    // the guarantee rested on callers remembering, which is the "convention,
    // not a capability boundary" shape `writeLearningState` exists to replace.
    readOnly: readOnlyDebt || !learningWritesAllowed,
    repoId: cloudRepoId,
    // cloudRepoId is only set inside the `await isCloudEnabled()` block above,
    // so a non-null value proves cloud is on and the repo resolved.
    // 9d9d478a: also require learningWritesAllowed — previously a shadow/
    // observation-only run still wrote debt events to the SHARED cloud
    // store; selectEventSource degrades gracefully to the local event log
    // when cloudEnabled is false (matching the pattern the other 5 already-
    // migrated write sites use — a downgrade, not a hard block), so this is
    // additive, not a new failure mode.
    cloudEnabled: cloudRepoId != null && learningWritesAllowed,
  });
  // Opportunistic local→cloud reconciliation when we're online (fix R3-H3)
  if (debtContext.source === 'cloud') {
    await reconcileLocalToCloud(debtContext, { eventsPath: debtEventsPath }).catch(e => {
      process.stderr.write(`  [debt] reconcile skipped: ${e.message}\n`);
    });
  }
  const debtLedger = await loadDebtLedger(debtContext, {
    ledgerPath: debtLedgerPath,
    eventsPath: debtEventsPath,
  });
  if (debtLedger.entries.length > 0) {
    const alreadyEscalated = debtLedger.entries.filter(e => e.escalated).length;
    process.stderr.write(`  [debt] ${debtLedger.entries.length} debt entries loaded (${alreadyEscalated} escalated)\n`);
  }
  // Audit session ID for event-log attribution. `Date.now()` alone is not
  // collision-safe (0342d9cc): two audits started in the same process, or on
  // the same machine in the same millisecond, would share one debt-event
  // session id and one round-1 manifest filename. `process.pid` distinguishes
  // concurrent processes; the random suffix distinguishes concurrent calls
  // within one process (this session id is a log-attribution key, not a
  // security token, so Math.random() is sufficient entropy here).
  const debtRunId = `audit-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

  // Phase D.3 escalation gate: flip escalated=true on entries with
  // distinctRunCount >= threshold so they bypass suppression this round.
  // Emits one 'escalated' event per entry newly escalated.
  const newlyEscalated = [];
  if (escalateRecurring && Number.isFinite(escalateRecurring) && escalateRecurring > 0 && debtContext.canWrite) {
    const nowIso = new Date().toISOString();
    for (const entry of debtLedger.entries) {
      const runs = entry.distinctRunCount ?? entry.occurrences ?? 0;
      if (runs >= escalateRecurring && !entry.escalated) {
        entry.escalated = true;           // in-memory flag bypasses suppression
        entry.escalatedAt = nowIso;
        newlyEscalated.push({
          ts: nowIso,
          runId: debtRunId,
          topicId: entry.topicId,
          event: 'escalated',
        });
      }
    }
    if (newlyEscalated.length > 0) {
      const r = await appendEvents(debtContext, newlyEscalated, { eventsPath: debtEventsPath });
      if (r.written === newlyEscalated.length) {
        process.stderr.write(`  [debt] escalated ${r.written} recurring entries (distinctRunCount >= ${escalateRecurring}) to ${r.source}\n`);
      } else {
        process.stderr.write(`  [debt] escalation write incomplete: ${r.written}/${newlyEscalated.length} event(s) written to ${r.source} (distinctRunCount >= ${escalateRecurring})\n`);
      }
    }
  }

  return { cloudRunId, cloudRepoId, cloudFpPolicy, debtContext, debtLedger, debtRunId, newlyEscalated, writeOutcomes };
}
