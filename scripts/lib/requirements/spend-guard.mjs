/**
 * @fileoverview One spend limit over every model call of the requirements layer.
 * Plan: docs/plans/rules-in-audits.md section 2.4 step 6 (moved here from `scripts/requirements-pairing-eval.mjs`).
 *
 * Before each call it RESERVES an upper bound (the estimated input plus the full output cap, at the model's price) and
 * refuses the call when the money already spent plus that reserve would pass `maxUsd`. The reserve is taken before the
 * first `await`, so calls started in parallel cannot all pass the same check. It is kept when a call throws or reports no
 * cost, and corrected only when a cost comes back. A model with no price is refused.
 *
 * @module scripts/lib/requirements/spend-guard
 */
import { isPriced, costFromUsage } from '../model-pricing.mjs';
import { estimateTokens } from '../repo-context.mjs';

/** The output cap every requirements call asks for (extraction, gap and pairing alike). */
export const DEFAULT_OUTPUT_CAP = 16_000;
/** Allowance for a system prompt or message framing that the caller's arguments do not show. */
export const FRAMING_TOKENS = 100;

/**
 * Upper bound of one call in USD: estimated input plus the full output cap; null when the model is unpriced.
 * @param {string} prompt
 * @param {string} model
 * @param {number} [maxTokens]
 * @returns {number|null}
 */
export function callUpperBoundUsd(prompt, model, maxTokens = DEFAULT_OUTPUT_CAP) {
  if (!isPriced(model)) return null;
  return costFromUsage({ input_tokens: estimateTokens(String(prompt ?? '')) + FRAMING_TOKENS, output_tokens: maxTokens }, model).totalUsd;
}

/**
 * Wrap `call` so no call starts unless spend plus its upper bound fits `maxUsd`.
 *
 * The prompt is `a.prompt` (pairing) or `a.topic` (extraction, gap); the model is `a.model` when the call names one, else
 * `model`; the output cap is `a.maxTokens`. `state` is shared by every wrapper of one run: `{spent, calls, stopped}`.
 *
 * @param {(a: object) => Promise<object>} call
 * @param {{model: string, maxUsd: number, state: {spent: number, calls: number, stopped: boolean}}} opts
 */
export function withBudget(call, { model, maxUsd, state }) {
  return async (a) => {
    const bound = callUpperBoundUsd(a.prompt ?? a.topic, a.model ?? model, a.maxTokens ?? DEFAULT_OUTPUT_CAP);
    if (bound === null || state.spent + bound > maxUsd) { state.stopped = true; return { state: 'error', errorMessage: 'budget reached' }; }
    state.spent += bound;
    const r = await call(a);
    state.calls += 1;
    if (Number.isFinite(r?.estimatedCostUsd) && r.estimatedCostUsd >= 0) state.spent += r.estimatedCostUsd - bound;
    return r;
  };
}
