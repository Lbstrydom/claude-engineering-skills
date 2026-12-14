/**
 * @fileoverview Shared, single-source finalize for code-audit triage outcomes.
 *
 * Closes the data-loop gap deterministically: the orchestrator (openai-audit.mjs)
 * finalizes the PRIOR round's outcomes at the start of each R2+ invocation — the
 * invocation the agent already makes for R2+ suppression — so a standalone
 * `/audit-code` labels its findings without an agent-discretionary bash step.
 *
 * This is the ONE choke point shared by the orchestrator, `write-code-outcomes.mjs`
 * (manual/cloud-off-CI fallback), and `cross-skill.mjs finalize-outcomes` (/cycle).
 * Composes `recordTriageOutcomes` (cloud + marker-guarded local) + the
 * needs-triage reconciliation, so all three call sites produce identical state.
 *
 * Plan: docs/plans/deterministic-outcome-capture.md (orchestrator-only, v2).
 *
 * @module scripts/lib/finalize-outcomes
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { recordTriageOutcomes } from './outcome-sync.mjs';
import { resolveScopeRepoId } from './store/run-repo-id.mjs';
import { semanticId } from './findings.mjs';
import {
  markRunFindingsNeedsTriage, markRunFindingsAutoDismissed, recordAdjudicationEvent,
  updatePassStatsPostDeliberation, updateRunMeta,
} from './store/runs-findings.mjs';
import { refreshRunAdjudicationCounts } from './store/run-aggregates.mjs';
import { isCloudEnabled } from './store/repo.mjs';
import { atomicWriteFileSync } from './file-io.mjs';
import { isControlMarkerDetail } from './audit/control-markers.mjs';

const CONTROL_MARKER_DISMISS_REASON =
  'control-marker: auto-dismissed — machine-generated coverage notice, not a real finding';

// Permissive schemas: assert only the shape finalize needs, `.passthrough()` so
// underscore annotations (`_cloudRunId`, `_outcomeCapture`, …) never break load.
const ResultSchema = z.object({ findings: z.array(z.any()) }).passthrough();
const LedgerSchema = z.object({ entries: z.array(z.any()) }).passthrough();

// Canonical `…-r<N>-result.json` filename pattern — the single regex for the
// naming convention, reused by both helpers below (no second parser elsewhere).
const RESULT_PATH_RE = /^(.*)-r(\d+)-result\.json$/;

/**
 * Parse a code-audit `--out`/`--result` path into its identity components
 * `{ sid, round }` via the single canonical regex — the authoritative source
 * for BOTH the session id and the round a result file belongs to. Used by the
 * manual CLI to derive a stable idempotency identity (and to reconcile the
 * round against `--round`/`result.round`). Non-matching path → `{null, null}`.
 *
 * @param {string|null} outPath
 * @returns {{ sid: string|null, round: number|null }}
 */
export function parseResultPath(outPath) {
  if (!outPath) return { sid: null, round: null };
  const m = path.basename(outPath).match(RESULT_PATH_RE);
  if (!m) return { sid: null, round: null };
  return { sid: m[1], round: Number.parseInt(m[2], 10) };
}

/**
 * Record the round a result belongs to ON the result, so its `--out` file
 * names its own round — the field half of the identity `parseResultPath` reads
 * from the filename. Upstream report 01f5cfd1: openai-audit's result carried
 * no `round`, and write-ledger-entries (which reads it) recorded every R2+
 * triage at round 1. Only a real positive integer is stamped: a result is never
 * given a round nobody asserted, so an unparseable `--round` leaves it absent.
 *
 * `diffBase` — the commit the round's `--scope diff` change set was measured against — is stamped as `_diffBase` so the
 * final reviewer can rebuild the SAME hunks from the transcript (docs/plans/final-review-hunk-windows.md D1). Only a
 * full hex object id is stamped: the provisional `'HEAD~1'` a plan/full-scope round carries, or anything else, is not.
 *
 * @template T
 * @param {T} result — mutated and returned
 * @param {unknown} round
 * @param {unknown} [diffBase]
 * @returns {T}
 */
export function stampAuditRound(result, round, diffBase = null, identity = null) {
  if (result && typeof result === 'object' && Number.isInteger(round) && round >= 1) result.round = round;
  // The audited target (tree + sha), so a later verifier can prove it reads the bytes this round read.
  if (result && typeof result === 'object' && typeof identity?.auditedTree === 'string' && identity.auditedTree) result._auditedTree = identity.auditedTree;
  if (result && typeof result === 'object' && isFullObjectId(identity?.auditedSha)) result._auditedSha = identity.auditedSha;
  if (result && typeof result === 'object' && isFullObjectId(diffBase)) result._diffBase = diffBase;
  return result;
}

/**
 * Resolve an explicit `--base` for a round whose scope came from an explicit `--files` allowlist. Without this the scope-diff
 * block (which validates and resolves the base) never runs for an allowlist, so the round recorded NO `_diffBase` and the final
 * reviewer could not map changed lines (CES verification-lessons, Cluster B round 3: /cycle's documented cluster command passes
 * `--files`). Same rule as the scope-diff block: an explicit base that cannot be validated stops the run, never demotes.
 * @param {{source: string, explicitBase: string|null, resolve: (a: {explicitBase: string, workingTreeDirty: boolean}) => {ok: boolean, baseSha?: string, reason?: string, detail?: string}}} a
 * @returns {string|null} the resolved full base sha, or null when this is not an allowlist round with an explicit base
 */
export function resolveAllowlistBase({ source, explicitBase, resolve }) {
  if (source !== 'allowlist' || !explicitBase) return null;
  const snap = resolve({ explicitBase, workingTreeDirty: false });
  if (!snap?.ok || !isFullObjectId(snap.baseSha)) {
    const err = new Error(`AGENT FIX: --base ${JSON.stringify(explicitBase)}: ${snap?.reason ?? 'could not be resolved'}${snap?.detail ? ` — ${snap.detail}` : ''}. Pass a base that is an ancestor of HEAD in this checkout.`);
    err.auditScopeFatal = true;
    throw err;
  }
  return snap.baseSha;
}

/**
 * The diff base a round's result records as `_diffBase`: the scope-diff base when `--scope diff` derived the change set, or a
 * validated explicit `--base` given alongside `--files`. Never the provisional `HEAD~1` (stampAuditRound also refuses a non-sha).
 * @param {{coverageChanged?: unknown, explicitBaseResolved?: boolean, auditBaseCommit?: unknown}} opts
 * @returns {string|null}
 */
export function diffBaseToStamp(opts = {}) {
  return (opts.coverageChanged || opts.explicitBaseResolved) && isFullObjectId(opts.auditBaseCommit) ? opts.auditBaseCommit : null;
}

/** A full git object id (SHA-1 or SHA-256) — the only shape a stamped diff base may take. */
export function isFullObjectId(value) {
  return typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
}

/**
 * Map a code-audit `--out` path to its prior-round result + the session id.
 * The SINGLE source of truth for the `…-r<N>-result.json` naming convention
 * (cited verbatim in skills/audit-code/SKILL.md). Fail-soft: a non-matching
 * stem, round < 2, or a filename whose embedded round disagrees with the
 * `round` argument all yield `priorResultPath: null` (orchestrator → loud WARN).
 *
 * @param {{ outPath?: string|null, round?: number }} args
 * @returns {{ priorResultPath: string|null, sid: string|null, priorRound: number|null }}
 */
export function resolveAuditArtifacts({ outPath, round } = {}) {
  const NONE = { priorResultPath: null, sid: null, priorRound: null };
  if (!outPath || !Number.isInteger(round) || round < 2) return NONE;
  // Delegate to the single path parser (one regex, one parse). A non-matching
  // stem, or a filename round disagreeing with the round argument (drifted
  // artifact identity vs runtime params), is a loud no-op upstream.
  const { sid, round: fileRound } = parseResultPath(outPath);
  if (!sid || fileRound !== round) return NONE;
  const priorRound = round - 1;
  const priorResultPath = path.join(path.dirname(outPath), `${sid}-r${priorRound}-result.json`);
  return { priorResultPath, sid, priorRound };
}

/**
 * Load + validate a result + ledger pair from disk. Tolerates a bare-array
 * ledger (wraps as `{ entries }`). Throws on a malformed result/ledger shape.
 *
 * @param {{ resultPath: string, ledgerPath: string }} args
 * @returns {{ result: object, ledger: object }}
 */
export function loadAuditInputs({ resultPath, ledgerPath }) {
  const result = ResultSchema.parse(JSON.parse(fs.readFileSync(path.resolve(resultPath), 'utf-8')));
  const ledgerRaw = JSON.parse(fs.readFileSync(path.resolve(ledgerPath), 'utf-8'));
  const ledger = LedgerSchema.parse(Array.isArray(ledgerRaw) ? { entries: ledgerRaw } : ledgerRaw);
  return { result, ledger };
}

/**
 * Split the never-ruled ("pending") findings into the two reconciliation
 * buckets: genuine un-triaged findings vs CONTROL-STATE markers (e.g.
 * `ADJACENCY_INCOMPLETE` — a wave's own machine-generated coverage notice,
 * never a real finding a ledger would rule on). A ledger can't adjudicate a
 * control marker, so without this split it falls through to the same
 * `needs_triage` reconciliation as a genuinely un-ruled finding and clutters
 * the human triage queue (and the weekly digest) with byte-identical noise —
 * mirrors the exclusion already applied to the cluster-density memory-health
 * metric (`control_marker_prefixes` in
 * supabase/migrations/20260720210000_memory_health_control_markers.sql).
 *
 * Pure — no I/O — so this is unit-testable independent of the DB dispatch.
 *
 * @param {object[]} enriched - findings already enriched with adjudicationOutcome
 * @returns {{ needsTriageFps: string[], autoDismissFps: string[] }}
 */
export function splitPendingFindings(enriched) {
  const fingerprint = f => f._hash || semanticId(f);
  const pending = enriched.filter(f => f.adjudicationOutcome === 'pending');
  const needsTriageFps = pending
    .filter(f => !isControlMarkerDetail(f.detail))
    .map(fingerprint)
    .filter(Boolean);
  const autoDismissFps = pending
    .filter(f => isControlMarkerDetail(f.detail))
    .map(fingerprint)
    .filter(Boolean);
  return { needsTriageFps, autoDismissFps };
}

/**
 * Finalize one round's triage outcomes. Cloud is the transactionally-idempotent
 * SSoT (recordAdjudicationEvent = scoped delete+insert in withTx); the local
 * `.audit/outcomes.jsonl` append is marker-guarded by `key = _cloudRunId ?? sid`.
 *
 * @param {{ result: object, ledger: object, round: number, store: object|null, sid?: string|null }} args
 * @returns {Promise<{ round: number, labelled: number, total: number, cloudOk: boolean, skippedLocal: boolean, needsTriage: number, autoDismissed: number }>}
 */
export async function finalizeRoundOutcomes({ result, ledger, round, store, sid = null, repoId = null }) {
  const findings = Array.isArray(result?.findings) ? result.findings : [];
  const cloudRunId = result?._cloudRunId || null;
  const idempotencyKey = (cloudRunId || sid) ? `${cloudRunId || sid}:${round}` : null;

  // A control marker is not a claim about the code, so a ledger may dismiss it
  // but never accept it: an honoured `accepted` bypassed the split below and
  // surfaced in `unremediated_acceptances` as an obligation (live store
  // 2026-10-02: 30 control markers carried `accepted`, 3 still open in the
  // view). Refused, it stays pending and is auto-dismissed like any un-ruled
  // marker.
  const { enriched, cloudOk, localSkipped } = await recordTriageOutcomes(
    store, cloudRunId, findings, ledger,
    { round, idempotencyKey, repoId, cannotAccept: f => isControlMarkerDetail(f.detail) },
  );

  // Reconciliation: findings the ledger never ruled on stay `pending`. Genuine
  // ones get flagged needs_triage (cloud only, non-destructive) so a truncated
  // ledger can't silently dark-drop a finding; control-state markers are routed
  // to auto_dismissed instead so they never reach the human triage queue.
  // Mirrors cross-skill finalize-outcomes.
  let needsTriage = 0;
  let autoDismissed = 0;
  let reconcileFailed = false;
  if (store && cloudRunId) {
    const { needsTriageFps, autoDismissFps } = splitPendingFindings(enriched);
    if (needsTriageFps.length > 0) {
      try {
        const res = await markRunFindingsNeedsTriage(cloudRunId, needsTriageFps, { repoId });
        needsTriage = res?.updated ?? 0;
        if (res?.ok === false) { reconcileFailed = true; process.stderr.write(`  [finalize] needs-triage reconcile FAILED (not "nothing to flag"): ${res.error}\n`); }
      } catch (err) {
        reconcileFailed = true;
        process.stderr.write(`  [finalize] needs-triage reconcile failed: ${err.message}\n`);
      }
    }
    if (autoDismissFps.length > 0) {
      try {
        const res = await markRunFindingsAutoDismissed(cloudRunId, autoDismissFps, CONTROL_MARKER_DISMISS_REASON, { repoId });
        autoDismissed = res?.updated ?? 0;
        if (res?.ok === false) { reconcileFailed = true; process.stderr.write(`  [finalize] auto-dismiss reconcile FAILED (not "nothing to dismiss"): ${res.error}\n`); }
      } catch (err) {
        reconcileFailed = true;
        process.stderr.write(`  [finalize] auto-dismiss reconcile failed: ${err.message}\n`);
      }
    }
  }

  const labelled = enriched.filter(f => f.adjudicationOutcome !== 'pending').length;
  return {
    round,
    labelled,
    total: findings.length,
    cloudOk: cloudOk && !reconcileFailed,
    skippedLocal: Boolean(localSkipped),
    needsTriage,
    autoDismissed,
    enriched,
  };
}

/**
 * Finalize ONE round's triage outcomes from its result + ledger artifacts and stamp the compact capture status
 * onto the result file. The single body behind both capture paths: the R2+ start of the next round
 * (`finalizePriorRoundOutcomes`) and the end of the triage that rules the round (`write-ledger-entries`), so the
 * final round — which has no "next round" to carry the capture — is labelled too. Idempotent: the cloud write is a
 * scoped delete+insert and the local append is marker-guarded by `<runId|sid>:<round>`. Never throws.
 *
 * @param {{ resultPath: string, ledgerPath: string, round: number, sid?: string|null }} args
 * @returns {Promise<object|null>} the stamped capture status, or null when the inputs could not be loaded
 */
export async function captureRoundOutcomes({ resultPath, ledgerPath, round, sid = null }) {
  let inputs;
  try {
    inputs = loadAuditInputs({ resultPath, ledgerPath });
  } catch (err) {
    process.stderr.write(`  [finalize] WARN: round ${round} inputs unreadable (${err.message}); skipping capture\n`);
    return null;
  }
  const { result, ledger } = inputs;
  const cloud = await isCloudEnabled();
  const store = cloud ? { recordAdjudicationEvent, updatePassStatsPostDeliberation, updateRunMeta, refreshRunAdjudicationCounts } : null;
  let capture;
  try {
    // Fail CLOSED on the cloud half (code-audit R1): without a verified repo the run-id writes are declined, local capture still runs.
    const repoId = store ? await resolveScopeRepoId() : null;
    const status = await finalizeRoundOutcomes({ result, ledger, round, store: store && repoId == null ? null : store, sid, repoId });
    // Stamp a COMPACT status (scalars only) — never spread `status.enriched`
    // (the full findings payload) into the artifact; it's caller-only.
    capture = {
      status: 'captured', round: status.round, labelled: status.labelled,
      total: status.total, cloudOk: status.cloudOk,
      skippedLocal: status.skippedLocal, needsTriage: status.needsTriage,
      autoDismissed: status.autoDismissed,
    };
    process.stderr.write(`  [finalize] round ${round}: ${status.labelled}/${status.total} labelled `
      + `(cloud: ${status.cloudOk ? 'yes' : 'no'}${status.skippedLocal ? ', local skipped' : ''})\n`);
  } catch (err) {
    capture = { status: 'failed', round, reason: err.message };
    process.stderr.write(`  [finalize] WARN: finalize round ${round} failed: ${err.message}\n`);
  }
  // Stamp machine-readable capture status onto the result artifact
  // (M5). atomicWriteFileSync — never a torn write on crash.
  try { result._outcomeCapture = capture; atomicWriteFileSync(resultPath, JSON.stringify(result)); }
  catch { /* best-effort annotation */ }
  return capture;
}

/**
 * Deterministic outcome capture (orchestrator-only). At the start of an R2+
 * audit invocation — the one the agent already makes for R2+ suppression —
 * finalize the PRIOR round's triage outcomes from the ledger the agent just
 * wrote. Best-effort: any failure logs and the round-N audit proceeds unchanged
 * (never worse than a skipped manual step). Captures rounds 1..N-1; the final
 * converged round uses /cycle or the manual write-code-outcomes.mjs CLI.
 *
 * Mode-agnostic: works off the result+ledger artifacts, so both the code
 * path (legacy-production-audit.mjs) and the plan path (openai-audit.mjs's
 * plan branch, 2026-07-13) call this same function — one capture semantics.
 * Plan: docs/plans/deterministic-outcome-capture.md
 *
 * @param {{ outFile: string|null, round: number, ledgerFile: string|null }} args
 */
export async function finalizePriorRoundOutcomes({ outFile, round, ledgerFile }) {
  if (!(round >= 2 && ledgerFile && outFile)) return;
  try {
    const { priorResultPath, sid, priorRound } = resolveAuditArtifacts({ outPath: outFile, round });
    if (!priorResultPath) {
      process.stderr.write(`  [finalize] WARN: could not resolve prior-round result from --out (${outFile}); skipping capture\n`);
      return;
    }
    if (!fs.existsSync(priorResultPath)) {
      process.stderr.write(`  [finalize] prior-round result not found (${priorResultPath}); skipping\n`);
      return;
    }
    await captureRoundOutcomes({ resultPath: priorResultPath, ledgerPath: ledgerFile, round: priorRound, sid });
  } catch (err) {
    process.stderr.write(`  [finalize] WARN: prior-round capture failed: ${err.message}\n`);
  }
}
