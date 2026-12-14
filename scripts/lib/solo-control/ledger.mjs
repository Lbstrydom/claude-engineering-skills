/**
 * @fileoverview The per-call cost ledger for experiment 5 — every provider
 * call (a cold pass, an apparatus 5-pass call, a gate call, a retry) appends
 * one row here, so `$/diff` is read from a real record instead of estimated.
 * Two aggregation predicates are deliberately NOT the same function (Gemini
 * R3-G2): scoring must credit a SHARED call (the 5-pass calls behind both
 * Arm A and Arm A+) to every arm that shares it, while the run's overall
 * budget must count that same call once, by its unique `callId`.
 *
 * docs/plans/reviewer-cost-value-experiment.md §2 ("Cost is recorded per call
 * into a ledger, then aggregated").
 *
 * @module scripts/lib/solo-control/ledger
 */

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { atomicWriteFileSync } from '../file-io.mjs';

/** callId is deterministic over the cell's identity — NOT randomly generated
 * — so a resumed/re-run cell for the SAME (commit, purpose, pass, chunk,
 * repeat, model) produces the SAME id, and a shared apparatus pass computed
 * once for two configurations (A and A+) is recognisably one call under two
 * `sharedBy` labels rather than two rows that happen to agree by luck. */
export function computeCallId({ commit, purpose, pass, chunkIndex, repeatIndex, resolvedModel, unit = null }) {
  for (const [k, v] of Object.entries({ commit, purpose, pass, resolvedModel })) {
    if (typeof v !== 'string' || v.length === 0) throw new Error(`computeCallId: "${k}" must be a non-empty string, got ${JSON.stringify(v)}`);
  }
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0) throw new Error(`computeCallId: chunkIndex must be a non-negative integer, got ${JSON.stringify(chunkIndex)}`);
  if (!Number.isInteger(repeatIndex) || repeatIndex < 0) throw new Error(`computeCallId: repeatIndex must be a non-negative integer, got ${JSON.stringify(repeatIndex)}`);
  return createHash('sha256').update([commit, purpose, pass, chunkIndex, repeatIndex, resolvedModel, ...(unit ? [unit] : [])].join('|')).digest('hex');
}

/** One id per PAID call (callId + a fresh nonce). callId is the cell's identity and is shared by design (a re-run or a
 * shared-pass credit is "the same cell"), which is exactly why it cannot be the unit the BUDGET counts: a `--force` rerun or a
 * resume that re-pays a cell is a second spend under the same callId. A row copied verbatim by a sharer keeps the payer's
 * spendId, so a shared call is still ONE spend event. */
export function computeSpendId(callId, nonce = randomUUID()) {
  return createHash('sha256').update(`${callId}|${nonce}`).digest('hex');
}

/** What the budget counts a row as. A row with no spendId predates the field: it dedupes by callId as it always did (the
 * stated limit in budgetVerdict), never as a distinct spend. */
export const budgetKey = (r) => r.spendId ?? r.callId;

export const LedgerRowSchema = z.object({
  callId: z.string(),
  spendId: z.string().nullable().default(null),
  arm: z.string(),
  sharedBy: z.array(z.string()).nullable().default(null),
  commit: z.string(),
  // The audited unit (`auditedSha:auditedTree`) of a discovered run: two rounds on one HEAD share `commit`, not this.
  unit: z.string().nullable().default(null),
  repeat: z.number().int().min(0),
  chunk: z.number().int().min(0),
  pass: z.string(),
  purpose: z.enum(['pass', 'gate', 'retry']),
  resolvedModel: z.string(),
  recipient: z.string(),
  usage: z.record(z.string(), z.number()).nullable().default(null),
  costUsd: z.number().nullable(),
  pricingVersion: z.string().nullable(),
  providerCostUsd: z.number().nullable().default(null),
  // Worst-case price of a row that holds a timed-out call: the budget counts it, `costUsd` stays null (the true bill is unknown).
  costCeilingUsd: z.number().nullable().default(null),
  state: z.enum(['ok', 'conformance-miss', 'provider-error', 'excluded']),
});

/** Append one validated row to the JSONL ledger. Never overwrites — the
 * ledger is a log, and a partial run's rows must survive a later resumed
 * run appending more. */
export function appendLedgerRow(ledgerPath, row) {
  const parsed = LedgerRowSchema.parse(row);
  fs.appendFileSync(ledgerPath, JSON.stringify(parsed) + '\n');
  return parsed;
}

/** Read every row currently on the ledger. Empty file / missing file both
 * read as `[]` — an experiment that has not spent yet is not an error. */
export function readLedger(ledgerPath) {
  if (!fs.existsSync(ledgerPath)) return [];
  return fs.readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/**
 * SCORING aggregate for one arm: sum `costUsd` over every row that belongs
 * to the arm directly OR shares a row with it (the apparatus 5-pass calls
 * behind both A and A+). This is deliberately the LOOSER of the two
 * predicates — an arm's own $/diff must include compute it shares with a
 * sibling configuration, or A+ would appear to cost only its gate call.
 *
 * Cells are deduplicated by `callId`, LAST row wins — the same rule
 * completion.mjs applies. The ledger is append-only and `callId` is
 * deterministic over the cell's identity, so a resumed or re-run cell writes
 * a second row with the same id; without the dedupe that cell was billed to
 * the arm twice, and a first attempt that had landed unpriced (`costUsd:null`)
 * kept the whole arm's cost `unknown` forever, however many priced re-runs
 * followed it. Measured 2026-09-21: two conformance-miss rows from a broken
 * first launch of Arm E would have poisoned E's $/diff for the whole
 * experiment even after the re-run superseded them.
 *
 * @returns {{costUsd: number|null, complete: boolean}} `complete:false` (and
 *   `costUsd:null`) when any contributing cell's LATEST row has `costUsd:null`
 *   — an unpriced call makes the aggregate unknown, never a partial sum that
 *   silently reads low.
 */
export function aggregateCostForArm(rows, arm) {
  const byCallId = new Map();
  for (const r of rows) if (r.arm === arm || (r.sharedBy || []).includes(arm)) byCallId.set(r.callId, r);
  const mine = [...byCallId.values()];
  if (mine.length === 0) return { costUsd: null, complete: false };
  if (mine.some((r) => r.costUsd == null)) return { costUsd: null, complete: false };
  return { costUsd: +mine.reduce((a, r) => a + r.costUsd, 0).toFixed(4), complete: true };
}

/**
 * The rows a configuration appends to credit itself with cells another arm
 * paid for — the ledger's "same call, written once per sharing arm" shape.
 * Pure: takes the ledger rows, returns the rows to append. For every cell
 * (latest row per `callId`) on `commit` with `purpose:'pass'` that belongs to
 * `baseArm` (directly or via `sharedBy`), returns a copy under the SAME
 * callId with `arm: label` and `sharedBy` widened to include `label`. Cost,
 * usage and state are copied verbatim — nothing is fabricated, the call is
 * the same call. Returns `[]` when `label === baseArm` (an arm does not share
 * with itself) or when the base arm recorded nothing for the commit (the
 * sharer is then honestly `partial` there, never padded).
 *
 * Why the sharer writes this and not the payer: the payer cannot know, at its
 * own run time, which configurations will later reuse its artifact. A sharer
 * list hardcoded at the payer's write was wrong the day a third gate
 * candidate was added (2026-09-21 — see solo-control-audit.mjs
 * creditSharedPassRows for the measured consequence).
 *
 * @param {Array<object>} rows every ledger row
 * @param {{commit:string, baseArm:string, label:string}} target
 * @returns {Array<object>} rows to append, in ledger order
 */
export function sharedPassCreditRows(rows, { commit, baseArm, label, spendIds = null }) {
  if (label === baseArm) return [];
  const latest = new Map();
  for (const r of rows) {
    if (r.commit !== commit || r.purpose !== 'pass') continue;
    // The artifact names the calls that produced it: a later regeneration's rows are not what this gate reads.
    if (spendIds && !spendIds.includes(r.spendId)) continue;
    if (r.arm === baseArm || (r.sharedBy || []).includes(baseArm)) latest.set(r.callId, r);
  }
  return [...latest.values()].map((r) => ({ ...r, arm: label, sharedBy: [...new Set([...(r.sharedBy || [r.arm]), label])] }));
}

/**
 * BUDGET aggregate over the whole run: sum `costUsd` by UNIQUE `callId` — a
 * call shared by two configurations is one spend event and must be counted
 * once, never once per configuration that shares it. This is the stricter
 * predicate; conflating it with `aggregateCostForArm` above is exactly the
 * bug Gemini R3-G2 caught in an earlier draft (a single shared schema with
 * no stated predicate for either use).
 *
 * @returns {{spentUsd: number, complete: boolean}} `complete:false` when any
 *   row lacks a price — the running total is then a FLOOR, not the true
 *   spend, and callers must not compare it to the budget ceiling as if exact.
 */
export function aggregateBudgetSpent(rows) {
  const bySpend = new Map();
  for (const r of rows) if (!bySpend.has(budgetKey(r))) bySpend.set(budgetKey(r), r);
  const unique = [...bySpend.values()];
  const complete = unique.every((r) => r.costUsd != null);
  const spentUsd = +unique.reduce((a, r) => a + (r.costUsd ?? 0), 0).toFixed(4);
  return { spentUsd, complete };
}
