/**
 * @fileoverview Generation-pass shadow — the model-A/B/C observation-only runner.
 *
 * Plan: docs/plans/model-ab-experiment-harness.md (Cluster B, Phase 3).
 * Generalizes the final-review shadow (runShadowReview) to the GENERATION
 * passes: when `AUDIT_MODEL_SHADOW` names arms, `runMultiPassCodeAudit` runs the
 * baseline (A) as today AND spawns each configured arm's generation
 * observation-only, stamping `stage` + `source_model` + `bucket` on findings and
 * recording per-arm cost/conformance. NOTHING an arm produces gates or ships.
 *
 * Load-bearing invariants (all enforced here):
 *  - **Redact ONCE upstream** (decision 11): the signature takes `redactedContext`
 *    (never raw paths), so an arm cannot structurally bypass the egress gate.
 *  - **Schema preflight** (decision 13): with the shadow ENABLED + cloud on,
 *    missing schema is a HARD refusal — NO spend without persistence. Cloud off →
 *    skip (no persistence → no point spending).
 *  - **Spend cap** (decision 12): reserve-then-reconcile against the € ceiling;
 *    a call is refused when the reservation would breach the cap. No budget set →
 *    refuse (no unbounded burn).
 *  - **Awaited-but-non-gating** (decision 12): the caller awaits persistence; the
 *    shadow NEVER affects A's verdict; a per-arm timeout marks the rest
 *    `unverified` so a hung provider can't stall.
 *  - **Best-effort per arm/stage** (mirrors runShadowReview): one failing stage
 *    logs + is skipped; the baseline audit + ship path are untouched.
 *
 * The MODEL CALL is an injectable dependency (`deps.callModel` / `deps.callGemini`)
 * so tests drive the orchestration deterministically without real APIs.
 *
 * @module scripts/lib/audit-shadow
 */

import { geminiClientOptions, geminiRequestConfig } from './gemini-client.mjs';
import { z } from 'zod';
import { ProducerFindingSchema } from './schemas.mjs';
import { PASS_PROMPTS } from './prompt-seeds.mjs';
import { semanticId } from './findings.mjs';
import { resolveModel } from './model-resolver.mjs';
import { costForBudget, toEur } from './model-pricing.mjs';
import { executionPlan } from './audit-arms.mjs';
import { auditShadowConfig, PASS_REASONING, openaiConfig } from './config.mjs';
import { capReasoning } from './reasoning-ceiling.mjs';
import { assertEgressSafe } from './sensitive-egress-gate.mjs';
import {
  modelAbSchemaReady, ensureArmSet, reserveSpend, reconcileSpend, releaseSpend, releaseOrphanedReservations,
} from './store/model-ab.mjs';
import { recordFindings, recordPassStats, updateRunMeta } from './store/runs-findings.mjs';
import { mulberry32 } from './rng.mjs';
import { normalizeGeminiUsage } from './gemini-usage.mjs';

// ── Deterministic seeded RNG for arm-order randomization (D10/M5) ─────────────
// The order of the INDEPENDENT generation units is shuffled per assignment
// and the SEED is recorded on the run (audit_runs.arm_order_seed) so a run's
// exact ordering is replayable. Deterministic given the seed (no Math.random
// in the shuffle). mulberry32 itself now lives in rng.mjs (shared-lib,
// arch-drift-duplication-cleanup) — this file keeps its own in-place
// Fisher-Yates wrapper since it mutates `arr` directly (different semantics
// from rng.mjs's copy-returning `seededShuffleCopy`, not a plain duplicate).

/** In-place Fisher–Yates shuffle driven by a seeded PRNG (replayable). */
export function seededShuffle(arr, seed) {
  const rng = mulberry32(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Canonical-dedup a finding list by semantic hash (within-assignment cross-stage
 * union — plan §7 Gemini R2: an arm's gemini reviews the DEDUPED union of its
 * upstream stages so a finding both stages raised isn't double-fed). */
function dedupByHash(findings) {
  const seen = new Set();
  const out = [];
  for (const f of findings) {
    const h = f._hash || semanticId(f);
    if (seen.has(h)) continue;
    seen.add(h);
    out.push(f);
  }
  return out;
}

/**
 * Waves that are NOT generator passes: a mechanical detector plus a narrow
 * keep/drop bouncer, rather than "read the code and generate findings". They
 * are excluded from the arm comparison because comparing model arms on a
 * bouncer's yes/no is meaningless — and because each one enrolled here costs a
 * real model call per arm per shadow run.
 *
 * **Named as a set rather than a chain of `!==` (2026-07-17).** Adding
 * `adjacency` to `PASS_PROMPTS` silently enrolled it here and broke the
 * spend-cap test — 5 gen passes per arm became 6. The failure was loud (a test
 * caught it), but the *reason* it was easy to miss is that the exclusion lived
 * as an inline filter with no name to look for. A future wave author now has
 * one obvious place to declare their wave's shape.
 */
export { MECHANICAL_WAVES } from './mechanical-waves.mjs'; // declared there (shared-lib) so telemetry/coverage.mjs can read it too
import { MECHANICAL_WAVES } from './mechanical-waves.mjs';

/** The generation passes an arm runs — DERIVED from PASS_PROMPTS (minus the
 * mechanical waves) so the shadow's decomposition can't drift from the baseline
 * pass set (R2 M2). */
export const SHADOW_PASSES = Object.freeze(Object.keys(PASS_PROMPTS).filter((p) => !MECHANICAL_WAVES.includes(p)));

/** Reservation TTL — orphaned reservations older than this are released on
 * startup. Config-driven (audit R3 M4). */
export const RESERVATION_TTL_MS = auditShadowConfig.reservationTtlMs;

/** Per-pass max output tokens. The spend reservation estimates at THIS cap (not
 * a smaller guess) so a reservation can never UNDER-reserve vs the actual call
 * — the € ceiling is only ever over-, never under-charged pre-flight (R1 H8).
 * Config-driven (audit R3 M4). */
const PASS_MAX_TOKENS = auditShadowConfig.passMaxTokens;

/** Conservative input-token safety margin on the reservation estimate — chars/4
 * can under-count tokenization, so over-reserve slightly (audit R3 H1; the
 * reserve-then-reconcile bounded-overshoot is the plan's design, this just
 * tightens the pre-flight bound). */
const INPUT_EST_SAFETY = 1.2;

/** Shadow pass result schema — the OSS conformance check validates against this. */
export const ShadowPassSchema = z.object({
  // `lineQuote` omitted: the shadow ARMS run the unchanged PASS_PROMPTS seeds without the line-anchor block, so the arms
  // stay like for like WITH EACH OTHER; the anchor is not a compared dimension (arms are scored on category/section/detail).
  findings: z.array(ProducerFindingSchema.omit({ lineQuote: true })).max(50),
  summary: z.string().max(1000).default(''),
});

/**
 * Build the per-pass user prompt from the ALREADY-redacted context (decision 11).
 *
 * **`planContent` is deliberately NOT redacted here** (audit 2026-08-13 raised
 * this as an egress bypass; investigating it showed the opposite). The
 * assembled prompt — plan included — goes through `assertEgressSafe` at the
 * single call site below, whose own contract is that it does not trust
 * `redactedContext`'s provenance and aborts BEFORE any provider call. So the
 * plan is covered, by a gate rather than by a scrubber.
 *
 * That distinction is the point, and it is why the "fix" was reverted:
 * redacting the plan here would let a run whose plan contains a secret PROCEED
 * quietly, converting a loud, correct refusal into a silent pass and denying
 * the operator the one signal that their plan document holds a credential.
 * Locked by `tests/audit-shadow.test.mjs` — "egress: a secret in the plan
 * ABORTS the run".
 */
function buildPassUserPrompt(passName, planContent, redactedContext) {
  return [
    `## Task\nAudit the code below for the "${passName}" concern. Return findings per the schema.`,
    planContent ? `## Plan\n${planContent}` : '',
    `## Code (redacted)\n${redactedContext}`,
  ].filter(Boolean).join('\n\n');
}

/** System prompt for the shadow's PLAN-audit arms (stage_type='audit-plan'). */
const PLAN_SHADOW_SYSTEM =
  'You are an elite software-architecture auditor reviewing a PLAN before implementation. '
  + 'Find gaps: unhandled states, contract holes, missing error/edge paths, scope/rigor issues, '
  + 'security/persistence/concurrency risks, and duplicated or contradictory design. Return findings per the schema.';

/** Build the plan-audit user prompt (the subject IS the plan document). */
function buildPlanAuditUserPrompt(planContent) {
  return `## Task\nAudit the PLAN below BEFORE implementation. Return findings per the schema.\n\n## Plan\n${planContent}`;
}

/**
 * Per-`stage_type` job spec (plan D9 / v2.1): which passes an arm runs, and the
 * per-pass system prompt / user prompt / reasoning tier. `audit-code` is the
 * built path (5 code passes, byte-identical to before); `audit-plan` runs ONE
 * plan-audit pass per arm over the plan document. The DAG, attribution,
 * spend-cap, per-arm gemini, and persistence are stage-type-agnostic — only the
 * pass set + prompts differ, so the A/B/C comparison is directly comparable
 * across skills (only `stage_type` distinguishes the rows).
 */
function stageConfigFor(stageType) {
  if (stageType === 'audit-plan') {
    return {
      passes: ['plan'],
      systemFor: () => PLAN_SHADOW_SYSTEM,
      // In plan mode the audited SUBJECT (redactedContext) is the plan itself.
      userFor: (_passName, planContent, subject) => buildPlanAuditUserPrompt(subject || planContent),
      reasoningFor: () => openaiConfig.reasoning,   // match the production plan-audit tier
    };
  }
  // Default: audit-code (the built path).
  return {
    passes: SHADOW_PASSES,
    systemFor: (passName) => PASS_PROMPTS[passName] || `Audit the code for ${passName} issues.`,
    userFor: (passName, planContent, subject) => buildPassUserPrompt(passName, planContent, subject),
    // Same ceiling production applies in _callGPTOnce, or the parity control breaks.
    reasoningFor: (passName) => {
      const tier = PASS_REASONING[passName];
      return tier ? capReasoning(tier, openaiConfig.reasoning) : null;
    },
  };
}

/**
 * Race a promise against a timeout; on timeout reject with a tagged error.
 * NOTE (audit R1 M8): this bounds the ORCHESTRATION, not the underlying request
 * — the winning timer doesn't abort the in-flight provider call. Resource-wise
 * that call is separately bounded by its OWN timeout (the OSS adapter's
 * `timeoutMs`, the GPT SDK default), so a hung provider can't leak indefinitely;
 * this outer race just guarantees the shadow returns. Threading an
 * AbortController through `callModel` for hard cancellation is a v2 refinement.
 */
function withTimeout(promise, ms, label) {
  if (!(ms > 0)) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`[shadow-timeout] ${label} exceeded ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Run one generation stage (a model over the 5 passes), reserving/reconciling
 * spend per pass and collecting findings + per-pass stats. Stops early if the
 * spend cap refuses a reservation (the rest of the stage is skipped, logged).
 */
async function runStage({ stage, provider, model, redactedContext, planContent, runId, budget, deps, cfg }) {
  const findings = [];
  const passStats = [];
  const stageCfg = cfg || stageConfigFor('audit-code');
  for (const passName of stageCfg.passes) {
    const system = stageCfg.systemFor(passName);
    const userPrompt = stageCfg.userFor(passName, planContent, redactedContext);

    // Defence-in-depth egress scan (audit R1 H3/M6): the redact-once upstream
    // producer is the structural guarantee, but scanning the assembled payload
    // here means we don't rely on `redactedContext`'s PROVENANCE — a secret that
    // slipped through aborts BEFORE any provider call, for OSS and GPT alike.
    assertEgressSafe(userPrompt, { label: `shadow:${stage}:${passName}` });

    // Pre-flight spend reservation, estimating output at the CAP (never under —
    // audit R1 H8) and guarding finiteness (audit R1 H1; costForBudget is
    // never-null but be defensive).
    const estTokensIn = Math.ceil(((system.length + userPrompt.length) / 4) * INPUT_EST_SAFETY);
    const est = costForBudget({ input_tokens: estTokensIn, output_tokens: PASS_MAX_TOKENS }, model);
    const estEurRaw = toEur(est.totalUsd);
    // costForBudget is provably finite (sanitized tokens × finite rates + the
    // module-load fallback-dominance invariant), so this branch is unreachable —
    // but if it ever fires, fail CLOSED (reserve the whole cap → refuses further
    // passes), never fail OPEN with a €0 under-charge (audit R4 H1).
    const estEur = Number.isFinite(estEurRaw) ? estEurRaw : budget.capEur;
    const reservation = await deps.reserveSpend({
      runId, armId: null, stage, reservedEur: estEur, estimated: est.estimated,
      capEur: budget.capEur, activeTtlMs: RESERVATION_TTL_MS,
    });
    if (!reservation.ok) {
      // Two refusals, and they are NOT the same fact (audit H2): `cap-exceeded`
      // means the ceiling did its job; `stale-reservations` means the ceiling
      // could not be computed honestly because reservations past the TTL count
      // as €0 while possibly still spending. Logging both as "cap reached"
      // would report a healthy refusal for an accounting failure.
      if (reservation.reason === 'stale-reservations') {
        process.stderr.write(`  [shadow] REFUSING ${stage}/${passName} — ${reservation.hint}\n`);
      } else {
        process.stderr.write(`  [shadow] spend cap reached (${reservation.spentEur?.toFixed?.(2)}/${budget.capEur} EUR) — skipping ${stage}/${passName}\n`);
      }
      passStats.push({ stage, passName, model, skipped: reservation.reason || 'cap-exceeded' });
      break;
    }

    // Reasoning PARITY (D4a): feed the SAME per-pass effort tier the production
    // pipeline uses (config.PASS_REASONING for code passes; the production
    // plan-audit reasoning tier for the plan pass) to BOTH the OSS adapter and
    // the GPT round, so the experiment measures model quality, not effort.
    const reasoningEffort = stageCfg.reasoningFor(passName);
    let call;
    try {
      call = await deps.callModel({ provider, model, system, userPrompt, passName, stage, reasoningEffort });
    } catch (err) {
      // Egress refusals MUST surface loudly — but RELEASE the reservation first
      // (audit R1 M1) so an aborted call doesn't leak budget until TTL expiry.
      // Normalize the caught value (audit R3 M1): `throw null` / a non-Error
      // must not crash the cleanup path.
      const msg = (err && typeof err.message === 'string') ? err.message : String(err);
      if (msg.includes('[egress-gate]')) {
        // The call never happened → RELEASE (free) the reservation, not
        // reconcile-unmeterable (which would KEEP it) — audit R2 H2.
        await deps.releaseSpend({ ledgerId: reservation.ledgerId });
        throw err;
      }
      call = { result: null, conformant: false, failed: true, usage: { usageMissing: true }, error: msg };
    }

    // Settle the reservation. A FAILED call (a thrown provider exception OR an
    // adapter-degraded `failed:true` — e.g. HTTP 500/429/timeout) produced NO
    // billable result → RELEASE the reservation, freeing the budget (consolidated
    // Gemini gate G1 — a provider outage/429 storm must NOT drain the € cap with
    // phantom max-cost charges). `reconcile-unmeterable` (which KEEPS the
    // pre-flight estimate) is reserved for a SUCCESSFUL response merely missing
    // its usage block — the call happened and may have cost, so keep conservatively.
    const actual = costForBudget(call.usage, model);
    if (call.failed) {
      await deps.releaseSpend({ ledgerId: reservation.ledgerId });
    } else {
      await deps.reconcileSpend({
        ledgerId: reservation.ledgerId,
        actualEur: toEur(actual.totalUsd) ?? 0,
        unmeterable: actual.unmeterable,
      });
    }

    const passFindings = call.result?.findings || [];
    for (const f of passFindings) {
      f._stage = stage;
      f._sourceModel = model;
      f._pass = passName;
      findings.push(f);
    }
    passStats.push({
      stage, passName, model,
      conformant: !!call.conformant, failed: !!call.failed,
      usage: call.usage || null, costUsd: actual.totalUsd, usageUnmeterable: actual.unmeterable,
      raised: passFindings.length,
      // Reasoning effort recorded per pass (D4a) — the requested tier the
      // adapter echoes back (or what we asked for). Transport is DERIVABLE from
      // (stage, source_model): oss-gen→OpenRouter, gpt-*→OpenAI Responses,
      // gemini→Google — so it is recorded implicitly, not duplicated.
      reasoning: call.requestedReasoningEffort ?? reasoningEffort,
    });
  }
  return { findings, passStats };
}

/** Stamp bucket (both | shadow-only) on shadow findings vs the baseline's set. */
function bucketAgainstBaseline(shadowFindings, baseline) {
  const baseline_ = Array.isArray(baseline) ? baseline : (baseline?.findings || baseline?.allFindings || []);
  const baseHashes = new Set(baseline_.map((f) => f._hash || semanticId(f)));
  for (const f of shadowFindings) {
    const h = f._hash || semanticId(f);
    f._hash = h;
    f._bucket = baseHashes.has(h) ? 'both' : 'shadow-only';
  }
}

/** Persist per-stage findings + per-pass stats (observation-only; awaited). */
async function persist(runId, findings, passStats, round, deps) {
  const byStage = new Map();
  for (const f of findings) {
    if (!byStage.has(f._stage)) byStage.set(f._stage, []);
    byStage.get(f._stage).push(f);
  }
  for (const [stage, fs] of byStage) {
    await deps.recordFindings(runId, fs, `model-ab-${stage}`, round);
  }
  for (const st of passStats) {
    // 'cap-exceeded' skip = no call happened → nothing to meter (correctly omitted).
    if (st.skipped) continue;
    // Per-arm gemini shares stage='gemini'+model, so the pass_name carries the
    // arm to stay legible; the pass_stats unique grain (migration 20260701140000)
    // includes `arm` so B-gemini and C-gemini never collide on the unique key.
    const armSuffix = st.arm ? `-${st.arm}` : '';
    // A stage-level timeout/failure ('unverified') is a COVERAGE LOSS — record it
    // so the conformance denominator isn't silently undercounted (audit R1 M3,
    // the silent-clean class): a dropped pass must read as a conformance MISS,
    // never vanish.
    if (st.unverified) {
      await deps.recordPassStats(runId, `model-ab-${st.stage}${armSuffix}-unverified`, {
        raised: 0, stage: st.stage, sourceModel: null, arm: st.arm ?? null,
        structuredOutputOk: false, usageUnmeterable: true,
      }, round);
      continue;
    }
    await deps.recordPassStats(runId, `model-ab-${st.stage}${armSuffix}-${st.passName}`, {
      raised: st.raised || 0,
      inputTokens: st.usage?.input_tokens,
      outputTokens: st.usage?.output_tokens,
      latencyMs: st.usage?.latency_ms,
      sourceModel: st.model,
      stage: st.stage,
      arm: st.arm ?? null,             // per-arm cost attribution (D7/M1)
      reasoning: st.reasoning ?? null, // per-pass reasoning effort (D4a)
      // A failed pass (call threw/degraded) is a conformance MISS regardless of
      // the model's own claim.
      structuredOutputOk: !!st.conformant && !st.failed,
      costUsd: st.costUsd,
      usageUnmeterable: st.usageUnmeterable,
    }, round);
  }
}

/**
 * Run the generation shadow for the configured arms. Observation-only; returns a
 * summary and NEVER throws into the caller's verdict path (best-effort), EXCEPT
 * an egress-gate refusal which is intentionally propagated.
 *
 * v2 execution DAG (plan §4 R2-H4 / §6): the generation stages `oss-gen`
 * (shared by B+C, computed ONCE, reused IN-MEMORY) and `gpt-round` (B only) are
 * MUTUALLY INDEPENDENT — each audits the SAME redacted code on its own; the GPT
 * round is NOT fed oss-gen's output (the diversity thesis). Their order is
 * arm-order-RANDOMIZED per assignment (seeded, replayable — D10/M5). Then EACH
 * arm runs its OWN `gemini` over ITS upstream findings: B-gemini reviews the
 * canonical-deduped union of oss-gen+gpt-round; C-gemini reviews oss-gen. Every
 * arm-specific finding (gemini, gpt-round) carries an explicit `_arm` tag (H1).
 *
 * @param {{
 *   redactedContext: string,     // decision 11 — already redacted, never raw paths
 *   arms: object[],              // resolveArms(env).arms
 *   baseline?: object,           // baseline (A) result, for bucketing
 *   runId?: string|null,
 *   planContent?: string,
 *   round?: number,
 *   phase?: string,              // calibration|prospective (assignment grain)
 *   promptVariant?: string,      // default|probe-A|probe-B (prompt-sensitivity probe)
 *   attempt?: number,            // rerun counter (grain, NOT diversity)
 *   seed?: number,               // arm-order RNG seed (replay); auto if absent
 *   deps?: object,               // injectable model/store seam (tests)
 * }} input
 * @returns {Promise<{state:string, findingCount?:number, stages?:string[], missing?:string[]}>}
 */
export async function runGenerationShadow({
  redactedContext, arms, baseline = null, runId = null, planContent = '', round = 1,
  capEur = auditShadowConfig.budgetEur,
  stageType = 'audit-code',
  phase = (process.env.AUDIT_MODEL_SHADOW_PHASE || 'prospective'),
  promptVariant = (process.env.AUDIT_MODEL_SHADOW_PROMPT_VARIANT || 'default'),
  attempt = Number.parseInt(process.env.AUDIT_MODEL_SHADOW_ATTEMPT || '1', 10) || 1,
  seed = null,
  deps = {},
}) {
  const d = { ...defaultDeps(), ...deps };

  if (!Array.isArray(arms) || arms.length === 0) return { state: 'skipped-no-arms' };
  if (typeof redactedContext !== 'string') {
    throw new Error('runGenerationShadow: redactedContext must be a string (redact-once upstream — decision 11)');
  }

  // Preflight (decision 13): cloud on + schema not ready → HARD refusal (no spend).
  const schema = await d.modelAbSchemaReady();
  if (!schema.cloud) return { state: 'skipped-cloud-off' };
  if (!schema.ready) {
    process.stderr.write(`  [shadow] REFUSING to run — model-A/B schema not ready (missing: ${schema.missing.join(', ')}). Run: node scripts/setup-postgres.mjs --migrate\n`);
    return { state: 'refused-schema-preflight', missing: schema.missing };
  }

  // No budget → refuse (decision 12 — never an unbounded burn).
  if (capEur == null) {
    process.stderr.write('  [shadow] REFUSING to run — AUDIT_MODEL_SHADOW_BUDGET_EUR is unset (no unbounded burn).\n');
    return { state: 'refused-no-budget' };
  }

  await d.ensureArmSet(2);   // v2 arm-set (the composition arms)
  const released = await d.releaseOrphanedReservations({ ttlMs: RESERVATION_TTL_MS });
  if (released > 0) process.stderr.write(`  [shadow] released ${released} orphaned reservation(s) from a prior run\n`);

  const plan = executionPlan(arms);
  const budget = { capEur };

  // Deterministic arm-order seed (D10/M5): generated when absent, recorded on the
  // run so the exact independent-unit ordering is replayable.
  const armOrderSeed = Number.isFinite(seed) ? (seed >>> 0) : (Math.floor(Math.random() * 0xffffffff) >>> 0);

  // Stamp the assignment grain on the run (H5 / §4 R2-M2). `stageType` records
  // WHICH skill this run belongs to (audit-code | audit-plan) so the scorer can
  // compare A/B/C across skills (D9). assignment_id is left for the view's
  // COALESCE(assignment_id, commit_sha, run_id) — commit_sha is the natural
  // assignment key for the default (attempt 1, default variant) case.
  await d.updateRunMeta(runId, { stageType, phase, promptVariant, attempt, armOrderSeed });

  // Per-stage-type job spec (pass set + prompts). Byte-identical for audit-code.
  const cfg = stageConfigFor(stageType);

  // Resolve the shared generation models from the arm configs (B and C share).
  const ossArm = arms.find((a) => a.generation.provider === 'oss');
  const ossModel = ossArm ? resolveModel(ossArm.generation.modelSentinel) : null;
  const gptModel = resolveModel('latest-gpt');
  const geminiModel = resolveModel('latest-pro');

  const allFindings = [];
  const allStats = [];
  const stagesRun = [];
  const ossFindings = [];       // in-memory, reused for B's + C's gemini inputs
  const gptRoundFindings = [];  // in-memory, reused for B's gemini input

  // INDEPENDENT generation units (compute-sharing: oss-gen + gpt-round ONCE),
  // arm-order-randomized. `arm` tags the ARM-SPECIFIC gpt-round (B only); oss-gen
  // is shared (arm null → the view derives {B,C}).
  const genJobs = [];
  if (plan.wantsOssGen && ossModel) genJobs.push({ stage: 'oss-gen', provider: 'oss', model: ossModel, arm: null });
  if (plan.wantsGptRound) {
    const gptRoundArm = arms.find((a) => a.gptRound)?.id ?? null;   // B-only in v2
    genJobs.push({ stage: 'gpt-round', provider: 'gpt', model: gptModel, arm: gptRoundArm });
  }
  seededShuffle(genJobs, armOrderSeed);

  for (const job of genJobs) {
    try {
      const res = await withTimeout(
        runStage({ stage: job.stage, provider: job.provider, model: job.model, redactedContext, planContent, runId, budget, deps: d, cfg }),
        auditShadowConfig.perArmTimeoutMs, `stage:${job.stage}`,
      );
      // Stamp the explicit arm on ARM-SPECIFIC-stage findings (gpt-round → B).
      // Shared oss-gen findings keep _arm undefined → view derives {B,C}.
      for (const f of res.findings) { if (job.arm) f._arm = job.arm; }
      // Also stamp the arm on the pass-stats for per-arm cost attribution (D7/M1).
      for (const st of res.passStats) { if (job.arm) st.arm = job.arm; }
      allFindings.push(...res.findings);
      allStats.push(...res.passStats);
      stagesRun.push(job.stage);
      if (job.stage === 'oss-gen') ossFindings.push(...res.findings);
      else if (job.stage === 'gpt-round') gptRoundFindings.push(...res.findings);
    } catch (err) {
      if (err && typeof err.message === 'string' && err.message.includes('[egress-gate]')) throw err;
      process.stderr.write(`  [shadow] stage ${job.stage} failed/timed out (unverified): ${err.message}\n`);
      allStats.push({ stage: job.stage, arm: job.arm ?? null, unverified: true, error: err.message });
    }
  }

  // PER-ARM gemini (the DAG's review layer). Each arm with a Gemini gate reviews
  // ITS OWN upstream findings (B: oss-gen+gpt-round deduped union; C: oss-gen) —
  // arm-specific, so findings + cost carry an explicit `_arm`. Spend-capped per
  // arm so it can't overshoot the € ceiling.
  for (const arm of arms) {
    if (!arm.geminiGate) continue;
    let upstream = [];
    if (arm.generation.provider === 'oss') upstream.push(...ossFindings);
    if (arm.gptRound) upstream.push(...gptRoundFindings);
    upstream = dedupByHash(upstream);   // within-assignment cross-stage union (§7 Gemini R2)

    const estIn = Math.ceil(redactedContext.length / 4) + 2000;
    const gEst = costForBudget({ input_tokens: estIn, output_tokens: PASS_MAX_TOKENS }, geminiModel);
    const gRes = await d.reserveSpend({
      runId, armId: arm.id, stage: 'gemini', reservedEur: toEur(gEst.totalUsd) ?? 0,
      estimated: gEst.estimated, capEur: budget.capEur, activeTtlMs: RESERVATION_TTL_MS,
    });
    if (!gRes.ok) {
      process.stderr.write(`  [shadow] spend cap reached — skipping gemini stage for arm ${arm.id}\n`);
      allStats.push({ stage: 'gemini', arm: arm.id, skipped: 'cap-exceeded' });
      continue;
    }
    try {
      const g = await withTimeout(
        d.callGemini({ collectedFindings: upstream, redactedContext, planContent, model: geminiModel, runId, arm: arm.id }),
        auditShadowConfig.perArmTimeoutMs, `stage:gemini:${arm.id}`,
      );
      const gUsage = g?.passStats?.[0]?.usage || null;
      const gActual = costForBudget(gUsage, geminiModel);
      await d.reconcileSpend({ ledgerId: gRes.ledgerId, actualEur: toEur(gActual.totalUsd) ?? 0, unmeterable: gActual.unmeterable });
      if (g && Array.isArray(g.findings)) {
        for (const f of g.findings) { f._stage = 'gemini'; f._sourceModel = geminiModel; f._pass = 'gemini'; f._arm = arm.id; allFindings.push(f); }
        stagesRun.push(`gemini:${arm.id}`);
      }
      // Stamp the arm on gemini pass-stats (per-arm cost — B-gemini vs C-gemini).
      if (g && Array.isArray(g.passStats)) { for (const st of g.passStats) { st.arm = arm.id; } allStats.push(...g.passStats); }
    } catch (err) {
      // A TIMEOUT is not "the call didn't happen" (audit 2026-08-13 H1/H5).
      // `withTimeout` races a timer against the provider promise and does NOT
      // abort it, so when the timer wins the request is very likely still in
      // flight — and will be billed. Releasing the reservation there frees
      // budget for another call while the timed-out one is still spending:
      // a spend-cap bypass, in the mechanism whose whole job is the cap.
      //
      // This file already has the right vocabulary for it and simply took the
      // wrong branch. Its own rule: `reconcile-unmeterable` KEEPS the
      // conservative pre-flight estimate and is "reserved for a SUCCESSFUL
      // response merely missing its usage block — the call happened and may
      // have cost, so keep conservatively". A timeout is exactly that case.
      // RELEASE stays correct for a genuine non-call (egress refusal, a
      // connect-time 5xx/429) where nothing was sent.
      const timedOut = typeof err?.message === 'string' && err.message.includes('[shadow-timeout]');
      if (timedOut) {
        await d.reconcileSpend({ ledgerId: gRes.ledgerId, actualEur: 0, unmeterable: true });
      } else {
        await d.releaseSpend({ ledgerId: gRes.ledgerId });   // call didn't complete → free it (R2 H2)
      }
      process.stderr.write(`  [shadow] gemini stage for arm ${arm.id} ${timedOut ? 'TIMED OUT (reservation kept — the call may still bill)' : 'failed'} (unverified): ${err.message}\n`);
      allStats.push({ stage: 'gemini', arm: arm.id, unverified: true, timedOut, error: err.message });
    }
  }

  bucketAgainstBaseline(allFindings, baseline);
  await persist(runId, allFindings, allStats, round, d);

  return {
    state: 'ran',
    findingCount: allFindings.length,
    stages: stagesRun,
    seed: armOrderSeed,
    shadowOnly: allFindings.filter((f) => f._bucket === 'shadow-only').length,
  };
}

/**
 * Classify an error thrown out of the shadow block for the CALLER
 * (`runMultiPassCodeAudit` / plan-mode shadow in openai-audit.mjs). The shadow
 * is opt-in and observation-only (module header: "the shadow NEVER affects A's
 * verdict") — so no error surfacing here, including an intentionally-propagated
 * egress-gate refusal (see `runGenerationShadow` doc above), may be RE-THROWN
 * past this point. A rethrow would abort the primary audit before its `--out`
 * write, destroying an already-successful result over an unrelated side
 * experiment. Log loudly instead; an egress refusal gets a marker so it's
 * visible in the persisted result.
 *
 * @param {Error} err
 * @returns {{ log: string, marker: {state: string} | null }}
 */
export function classifyShadowFailure(err) {
  const message = (err && typeof err.message === 'string') ? err.message : String(err);
  const isEgressRefusal = message.includes('[egress-gate]');
  return {
    log: `model-A/B shadow ${isEgressRefusal ? 'REFUSED (egress-gate)' : 'failed'} (non-gating): ${message}`,
    marker: isEgressRefusal ? { state: 'refused-egress' } : null,
  };
}

// ── Default (production) deps ────────────────────────────────────────────────

function defaultDeps() {
  return {
    modelAbSchemaReady,
    ensureArmSet,
    reserveSpend,
    reconcileSpend,
    releaseSpend,
    releaseOrphanedReservations,
    recordFindings,
    recordPassStats,
    updateRunMeta,
    callModel: callModelDefault,
    callGemini: callGeminiDefault,
  };
}

/** Production model dispatch: OSS via the adapter, GPT via responses.parse.
 * `reasoningEffort` (D4a parity) is forwarded to BOTH transports. */
async function callModelDefault({ provider, model, system, userPrompt, passName, reasoningEffort = null }) {
  if (provider === 'oss') {
    const { createOpenRouterClient } = await import('./openai-client.mjs');
    const { ossStructuredCall } = await import('./oss-structured-output.mjs');
    const client = await createOpenRouterClient();
    // ossStructuredCall echoes requestedReasoningEffort in its result shape.
    return ossStructuredCall(client, {
      model, system, userPrompt, schema: ShadowPassSchema, schemaName: 'shadow_pass',
      maxTokens: PASS_MAX_TOKENS, passName: `oss-${passName}`, reasoningEffort,
    });
  }
  // GPT path — Responses API + zodTextFormat (mirrors the baseline GPT calls).
  const { createOpenAIClient } = await import('./openai-client.mjs');
  const { zodTextFormat } = await import('openai/helpers/zod');
  const client = await createOpenAIClient({ purpose: 'gpt' });
  const start = Date.now();
  // Bound the GPT provider call with an AbortController + timeout (audit R3 H2)
  // so a hung request self-terminates — parity with the OSS adapter's timeout.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), auditShadowConfig.callTimeoutMs);
  let resp;
  try {
    const params = {
      model,
      input: [{ role: 'system', content: system }, { role: 'user', content: userPrompt }],
      text: { format: zodTextFormat(ShadowPassSchema, 'shadow_pass') },
      max_output_tokens: PASS_MAX_TOKENS,
    };
    // Reasoning parity — the GPT round runs at the SAME per-pass effort tier.
    if (reasoningEffort) params.reasoning = { effort: reasoningEffort };
    resp = await client.responses.parse(params, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  const parsed = resp.output_parsed ?? null;
  return {
    result: parsed,
    conformant: !!parsed,
    failed: !parsed,
    requestedReasoningEffort: reasoningEffort,
    usage: {
      input_tokens: resp.usage?.input_tokens ?? 0,
      output_tokens: resp.usage?.output_tokens ?? 0,
      reasoning_tokens: resp.usage?.output_tokens_details?.reasoning_tokens ?? 0,
      latency_ms: Date.now() - start,
      usageMissing: !resp.usage,
    },
  };
}

/** Production Gemini stage — additional findings over the shadow's collection.
 * `arm` (which arm's review this is) is accepted for context/logging; the caller
 * stamps `_arm` on the returned findings + pass-stats. */
async function callGeminiDefault({ collectedFindings, redactedContext, planContent, model, arm = null }) {
  if (!process.env.GEMINI_API_KEY) {
    return { findings: [], passStats: [{ stage: 'gemini', passName: 'gemini', model, skipped: 'no-key' }] };
  }
  const { GoogleGenAI } = await import('@google/genai');
  const { zodToGeminiSchema } = await import('./schemas.mjs');
  const ai = new GoogleGenAI(geminiClientOptions());
  const priorList = (collectedFindings || []).slice(0, 40).map((f) => `- [${f.severity}] ${f.category}: ${f.detail?.slice(0, 160)}`).join('\n');
  const prompt = [
    'You are the final-gate reviewer. Below are findings already raised by a prior audit.',
    'Emit ONLY NET-NEW findings the prior audit MISSED (do not restate). Return per the schema.',
    planContent ? `## Plan\n${planContent}` : '',
    `## Prior findings\n${priorList || '(none)'}`,
    `## Subject under audit (code or plan)\n${redactedContext}`,
  ].filter(Boolean).join('\n\n');
  const start = Date.now();
  const resp = await ai.models.generateContent({
    model,
    contents: prompt,
    config: geminiRequestConfig({ responseMimeType: 'application/json', responseSchema: zodToGeminiSchema(ShadowPassSchema) }),
  });
  let parsed = null;
  try { parsed = JSON.parse(resp.text); } catch { /* conformance miss */ }
  // BILLED output via the shared oracle — candidates alone excludes thoughts,
  // which Google also bills at the output rate (~2.5x understatement measured).
  const g = normalizeGeminiUsage(resp.usageMetadata);
  const usage = {
    input_tokens: g.input_tokens,
    output_tokens: g.output_tokens,
    thinking_tokens: g.thinking_tokens,
    latency_ms: Date.now() - start,
    usageMissing: g.usageMissing,
  };
  return {
    findings: parsed?.findings || [],
    passStats: [{
      stage: 'gemini', passName: 'gemini', model,
      conformant: !!parsed, failed: !parsed, usage,
      costUsd: costForBudget(usage, model).totalUsd, usageUnmeterable: costForBudget(usage, model).unmeterable,
      raised: parsed?.findings?.length || 0,
    }],
  };
}
