/**
 * @fileoverview Arm-eval run orchestration (produce → judge → cross-check → persist).
 *
 * Plan: docs/plans/arm-eval-framework.md §6 (CLIs) / D7 (inert). Ties the pieces
 * together for ONE session (one task, all arms): build the repo-intent pack,
 * produce each arm's output, judge the set blinded+double-pass, run the objective
 * cross-checks, and persist the session/runs/outputs/judgments/crosschecks.
 *
 * INERT by default: refuses without a VALID budget cap (no unbounded burn), enforces it by reserving before and
 * reconciling after every model call (budget-guard.mjs), and no-ops off-cloud. Egress is enforced inside the producers + judge. PURE orchestration
 * — producers, judge, cross-checks, and store are injectable (`deps`) for tests.
 *
 * @module scripts/lib/arm-eval/run
 */

import { randomUUID } from 'node:crypto';
import { getExperiment } from './experiments.mjs';
import { buildIntentContext } from './intent-context.mjs';
import { judgeSession, JUDGE_MAX_TOKENS, JUDGE_SYSTEM, _internals as judgeInternals } from './judge.mjs';
import { createBudgetGuard, validateBudgetCap, estimateInputTokens, BudgetStop } from './budget-guard.mjs';
import { runCrossChecks } from './cross-checks.mjs';
import { producePlan } from './producers/plan.mjs';
import { produceBrainstorm } from './producers/brainstorm.mjs';
import { parsePlanIntent } from './plan-seed.mjs';
import { exportSession } from './export.mjs';
import { redactSecrets as shapeRedact } from '../secret-patterns.mjs';

function defaultDeps() {
  return {
    producePlan, produceBrainstorm, judgeSession, runCrossChecks, buildIntentContext,
    // store writers (dynamic import to keep this module load-light off-cloud)
    store: null,
    // cross-check underlying tools (unwired → checks report 'unavailable')
    crossCheckDeps: {},
    seed: null,
  };
}

/**
 * Run one arm-eval session.
 * @param {{ experimentType:string, task:string, repoId?:string|null, phase?:string,
 *   seed?:number, budgetCapEur?:number|null, deps?:object }} input
 * @returns {Promise<{ state:string, sessionId?:string, arms?:string[], judged?:boolean,
 *   conformance?:Record<string,boolean>, missing?:string[] }>}
 */
export async function runArmEvalSession({ experimentType, task, repoId = null, phase = 'prospective', seed = null, budgetCapEur = null, deps = {} }) {
  const d = { ...defaultDeps(), ...deps };
  if (typeof task !== 'string' || !task.trim()) throw new Error('runArmEvalSession: task/topic required');
  const exp = getExperiment(experimentType);   // throws on unknown

  // Budget refusal (D7 — no unbounded burn). The framework spends real API on
  // produce + judge; require an explicit ceiling.
  if (budgetCapEur == null) return { state: 'refused-no-budget' };
  // A cap that is not a finite number > 0 cannot bound anything (NaN compares false against every spend): refuse before any producer is built.
  const capCheck = validateBudgetCap(budgetCapEur);
  if (!capCheck.ok) return { state: 'refused-invalid-budget', reason: capCheck.reason };
  const guard = createBudgetGuard({ capEur: budgetCapEur });
  // Producers and the judge share ONE accumulator. The judge wrapper reserves with the judge's own token cap; an injected test judge that
  // reports no usage keeps its whole reservation charged.
  const innerJudge = d.judgeDeps?.callJudge ?? judgeInternals.callJudgeDefault;
  const judgeDeps = {
    ...d.judgeDeps,
    callJudge: async (args) => {
      const { resolveModel } = await import('../model-resolver.mjs');
      const res = guard.reserve({ model: resolveModel('latest-opus', { silent: true }), inputTokens: estimateInputTokens(JUDGE_SYSTEM, args?.prompt, args?.schema ? JSON.stringify(args.schema) : ''), maxTokens: JUDGE_MAX_TOKENS, backend: 'sdk' });   // the judge is pinned to sdk (judge.mjs)
      if (!res.ok) throw new BudgetStop(res.state, res.reason);
      try { const out = await innerJudge({ ...args, noRetry: true }); guard.reconcile(res.reservationId, out?.usage ?? null); return out; }
      catch (err) { guard.reconcile(res.reservationId, null); throw err; }
    },
  };
  const producerDeps = { ...d.producerDeps, budgetGuard: guard };

  const store = d.store || await import('../store/arm-eval.mjs');
  const schema = await store.armEvalSchemaReady();
  if (!schema.cloud) return { state: 'skipped-cloud-off' };
  if (!schema.ready) return { state: 'refused-schema-preflight', missing: schema.missing };

  // Every arm's models are checked BEFORE the session is recorded or a paid call is made: an arm the guard can only refuse must not be
  // discovered after an earlier arm has already spent.
  // (Only when the REAL producers will run: an injected producer cannot spend, so a test double is not refused for its arm's model list.)
  if (!deps.producePlan && !deps.produceBrainstorm) {
    const { resolveModel } = await import('../model-resolver.mjs');
    const { providerFor } = await import('./producers/model-call.mjs');
    const { isPriced } = await import('../model-pricing.mjs');
    for (const arm of exp.arms) for (const m of arm.models ?? []) {
      const resolved = resolveModel(m, { silent: true });
      if (!isPriced(resolved)) return { state: 'refused-budget-unenforceable', reason: `arm ${arm.id} uses ${m}: no price entry for ${resolved}, so its spend cannot be bounded` };
      if (providerFor(resolved) === 'gemini') return { state: 'refused-budget-unenforceable', reason: `arm ${arm.id} uses ${m}: a Gemini call has no verified output bound (thinking tokens are billed beyond maxOutputTokens)` };
    }
  }

  const sessionId = randomUUID();
  const runSeed = Number.isFinite(seed) ? (seed >>> 0) : (Math.floor(Math.random() * 0xffffffff) >>> 0);

  // Repo-intent pack (plan experiment grounds the coherence/intent dims).
  const intent = experimentType === 'plan-authoring' ? d.buildIntentContext({ repoRoot: process.cwd() }) : { present: false, pack: null, intentScorable: false };

  // task_text: verbatim prompt for the committed archive (shape-redacted at
  // write; the egress gate in the producers covers the wire path separately).
  await store.recordSession({ sessionId, repoId, experimentType, taskId: hashTask(task), taskText: shapeRedact(task).text, phase, configVersion: '1', rubricVersion: '1', seed: runSeed });

  // ── Produce each arm's output ──────────────────────────────────────────────
  // The stop is returned and logged. `arm_eval_sessions` has no terminal-state column, and a schema change is deferred, not improvised here.
  const stopped = (err) => {
    process.stderr.write(`  [arm-eval] session ${sessionId} stopped: ${err.state} (${err.reason}); spent EUR ${guard.spentEur().toFixed(4)} of ${guard.capEur}\n`);
    return { state: err.state, sessionId, reason: err.reason, spentEur: guard.spentEur(), capEur: guard.capEur };
  };
  try {
  const outputs = [];
  const conformance = {};
  for (const arm of exp.arms) {
    const runId = randomUUID();
    let produced;
    if (experimentType === 'plan-authoring') produced = await d.producePlan({ task, arm, contextPack: intent.pack, deps: producerDeps });
    else produced = await d.produceBrainstorm({ topic: task, arm, deps: producerDeps });
    conformance[arm.id] = !!produced.conformant;
    await store.recordRun({ runId, sessionId, arm: arm.id, resolvedModel: { models: arm.models, resolved: produced.resolvedModel || produced.resolvedModels } });
    if (produced.outputHash) {
      // Store the produced text as output_ref so the blinded human-adjudication
      // queue can show it (label-only, arm hidden) without re-generating.
      await store.recordOutput({ runId, outputHash: produced.outputHash, outputRef: produced.output ?? null, producerConformant: !!produced.conformant, normalized: false });
      if (produced.conformant) outputs.push({ arm: arm.id, runId, outputHash: produced.outputHash, text: produced.output });
    }
  }

  // ── Judge the conformant outputs (blinded, double-pass) ─────────────────────
  let judged = false;
  // An UNAVAILABLE judge (transport failure) scored nothing: surfaced distinctly so
  // a caller counts it as an outage, never as a judge-quality or arm-quality result.
  let judgeUnavailable = false;
  if (outputs.length >= 2) {
    const jr = await d.judgeSession({ experimentType, outputs, contextPack: intent.pack, intentScorable: intent.intentScorable, seed: runSeed, deps: judgeDeps });
    judgeUnavailable = Boolean(jr.unavailable);
    if (jr.conformant) {
      judged = true;
      for (let pass = 0; pass < jr.passes.length; pass++) {
        for (const [label, arm] of Object.entries(jr.labelToArm)) {
          const o = outputs.find((x) => x.arm === arm);
          if (o && jr.passes[pass][label]) {
            await store.recordJudgment({ runId: o.runId, outputHash: o.outputHash, judgePass: pass + 1, presentationOrder: Number(label.replace('output-', '')), rubricVersion: '1', scores: jr.passes[pass][label] });
          }
        }
      }
    }
  }

  // ── Objective cross-checks (plan experiment) ────────────────────────────────
  if (exp.crossChecks.length && experimentType === 'plan-authoring') {
    for (const o of outputs) {
      const results = await d.runCrossChecks({ checks: exp.crossChecks, planText: o.text, planIntent: parsePlanIntent(o.text), intentDescription: task, deps: d.crossCheckDeps });
      for (const r of results) await store.recordCrossCheck({ runId: o.runId, checkName: r.checkName, checkVersion: r.checkVersion, status: r.status, score: r.score, findings: r.findings, evidenceRefs: r.evidenceRefs, failureReason: r.failureReason });
    }
  }

  // ── Committed archive export (auto-capture; best-effort, never fails the run) ─
  let archived = null;
  try {
    const ex = await exportSession(sessionId, { store: d.store || undefined });
    archived = ex.written ? ex.file : null;
  } catch (err) {
    process.stderr.write(`  [arm-eval] archive export failed (non-fatal): ${err.message}\n`);
  }

  return { state: 'ran', sessionId, arms: exp.arms.map((a) => a.id), judged, judgeUnavailable, conformance, seed: runSeed, archived, spentEur: guard.spentEur() };
  } catch (err) {
    if (err?.budgetStop) return stopped(err);
    throw err;
  }
}

/** Stable task-id: a normalized content hash (whitespace/case) — the diversity unit. */
export function hashTask(task) {
  const norm = String(task).toLowerCase().replace(/\s+/g, ' ').trim();
  // small FNV-1a → hex (deterministic, no crypto import needed for a short id)
  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) { h ^= norm.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return 'task-' + (h >>> 0).toString(16).padStart(8, '0');
}
