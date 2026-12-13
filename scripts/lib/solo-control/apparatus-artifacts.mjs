/**
 * @fileoverview The apparatus run's pass runner, finding dedup, and the pre-gate and gate artifacts it shares between configurations.
 *
 * @module scripts/lib/solo-control/apparatus-artifacts
 */
import { PASS_PROMPTS } from '../prompt-seeds.mjs';
import { assertEgressSafe } from '../sensitive-egress-gate.mjs';
import { ShadowPassSchema } from '../audit-shadow.mjs';
import path from 'node:path';
import { OUT_DIR, CALL_LEDGER_PATH } from './run-env.mjs';
import { sharedPassCreditRows, readLedger, appendLedgerRow } from './ledger.mjs';
import { createHash } from 'node:crypto';
import { dupHash } from './cluster-propose.mjs';

// ── apparatus retro-run (arm A on historical known-defect commits) ───────────
//
// Git-mined known-defect commits have NO rows in the shadow view (they predate the
// experiment), so `merge` would refuse. This subcommand runs the ARM-A COMPOSITION
// (GPT 5-pass gen → Gemini net-new review) over the SAME extracted diffs the solo
// arms audit (identical context = fairness) and writes S-findings-A.json — which
// `merge` ingests through the same solo-file path (armLabel 'A').
//
// DELIBERATE plan deviation (documented): findings are NOT persisted to the
// production audit_findings store. Injecting retro experiment runs into the live
// ledger would contaminate the Phase-1 ledger-decomposition (every future
// kill-criterion query would count synthetic re-runs). Local file keeps the
// experiment out of production telemetry; the store stays production-only.

/** One GPT audit pass over a chunk (mirrors audit-shadow callModelDefault's GPT
 * path: Responses API + zodTextFormat over ShadowPassSchema, PASS_REASONING parity). */
export async function runGptPass(client, zodTextFormat, gptModel, passName, diff, reasoning) {
  const system = PASS_PROMPTS[passName] || `Audit the code for ${passName} issues.`;
  const userPrompt = [
    `## Task\nAudit the code CHANGE below for the "${passName}" concern. Return findings per the schema.`,
    `## Diff\n${diff}`,
  ].join('\n\n');
  assertEgressSafe(userPrompt, { label: `apparatus:${passName}` });
  const params = {
    model: gptModel,
    input: [{ role: 'system', content: system }, { role: 'user', content: userPrompt }],
    text: { format: zodTextFormat(ShadowPassSchema, 'shadow_pass') },
    max_output_tokens: 8000,
  };
  if (reasoning) params.reasoning = { effort: reasoning };
  const resp = await client.responses.parse(params);
  return { findings: resp.output_parsed?.findings || [], usage: resp.usage || null, ...(resp.output_parsed ? {} : { state: 'conformance-miss' }) };
}

/** Run the apparatus (arm A) retro over --commits. Incremental like cmdRun. */
/** The immutable pre-gate artifact path for one commit (plan §7: written BEFORE
 * any gate call, so --gate-only can replay the exact bytes the first gate saw). */
export const PREGATE_BASE_ARM = 'A'; // the ONE arm whose 5-pass run writes the pregate artifact every --gate-only run reuses

export const pregatePath = (sha) => path.join(OUT_DIR, `S-pregate-${PREGATE_BASE_ARM}-${sha}.json`);

/**
 * A `--gate-only` run reuses the 5-pass compute Arm A already paid for over
 * this commit. Credit those cells to THIS configuration by appending one row
 * per shared cell under the SAME callId (the ledger's documented "same call,
 * written once per sharing arm" shape), with `sharedBy` widened to include
 * this label. Nothing is fabricated — cost, usage and state are the base
 * arm's latest row for that cell, verbatim. The sharer declares itself, at
 * the moment it shares: Arm A cannot know at its own run time which gate
 * candidates will later be run over its artifact, so a sharer list written
 * by A was wrong the day a third candidate was added (measured 2026-09-21:
 * `sharedBy: ['A','A+']` was hardcoded at A's write, so A-sonnet and A-sol
 * held only their gate row — `aggregateCostForArm` priced them as gate-only
 * and `commitArmCompletion` read every one of their commits as `partial`,
 * which `score --decide` would have dropped cohort-wide).
 *
 * Idempotent under --resume: a second credit for the same cell writes a row
 * with identical callId and content, and every reader dedupes last-wins.
 * Returns the number of cells credited (0 when A never recorded any — the
 * gate arm is then honestly `partial` for this commit, never padded).
 */
export function creditSharedPassRows(sha, label, spendIds = null) { // null: an artifact written before it named its calls
  const credits = sharedPassCreditRows(readLedger(CALL_LEDGER_PATH), { commit: sha, baseArm: PREGATE_BASE_ARM, label, spendIds });
  for (const row of credits) appendLedgerRow(CALL_LEDGER_PATH, row);
  return credits.length;
}

/** Gate-output artifact path, tagged by a short gate label derived from the
 * resolved model id (falls back to a sanitised full id for an unrecognised gate). */
export function gatePath(sha, resolvedGateModel) {
  // Scoped to the known gate-vendor id SHAPES (gemini-*/claude-*), not a bare
  // substring match — "flash"/"pro" alone would also match a non-gate model
  // that happens to contain the word (e.g. deepseek-flash, the exp-5 cold-arm
  // challenger), colliding two unrelated models onto one gate-output filename.
  const tag = /^gemini-.*flash/i.test(resolvedGateModel) ? 'flash'
    : /^gemini-.*pro/i.test(resolvedGateModel) ? 'pro'
    : /^claude-.*sonnet/i.test(resolvedGateModel) ? 'sonnet'
    : /^claude-.*opus/i.test(resolvedGateModel) ? 'opus'
    : /^gpt-.*-sol$/i.test(resolvedGateModel) ? 'sol'
    : /^gpt-.*-terra$/i.test(resolvedGateModel) ? 'terra'
    : /^gpt-.*-luna$/i.test(resolvedGateModel) ? 'luna'
    : resolvedGateModel.replace(/[^a-z0-9]+/gi, '-');
  return path.join(OUT_DIR, `G-${tag}-A-${sha}.json`);
}

export function sha256hex(text) {
  return createHash('sha256').update(text || '').digest('hex');
}

// ── B/C retro (OSS-gen + optional GPT-round + per-arm Gemini) ────────────────
//
// Companion to `apparatus` (arm A retro) — generates LOCAL retro findings for
// arms B and C over the SAME known-defect commits, using the EXACT B/C
// composition the live model-A/B/C shadow harness runs (lib/audit-arms.mjs
// CANONICAL_ARMS): oss-gen (currently GLM-5.2 via OpenRouter, SHARED compute
// between B and C) → [B only] one independent GPT round → EACH arm's own
// Gemini review (B reviews the deduped oss-gen+gpt-round union; C reviews
// oss-gen alone). Same deliberate deviation as `apparatus`: local files only,
// never persisted to audit_findings — keeps this retro study out of the live
// ledger's bookkeeping (spend caps, per-arm cost accounting are all real-audit
// concepts this offline comparison must not contaminate).

/** Dedupe a finding list by (category, file, detail) — mirrors dupHash's key. */
export function dedupeFindings(list) {
  const seen = new Set();
  const out = [];
  for (const f of list) {
    const h = dupHash(f.category, f.section, f.detail);
    if (seen.has(h)) continue;
    seen.add(h);
    out.push(f);
  }
  return out;
}
