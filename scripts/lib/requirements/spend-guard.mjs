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
import { BRAINSTORM_SYSTEM_PROMPT } from '../brainstorm/prompt.mjs';

/** The output cap every requirements call asks for (extraction, gap and pairing alike). */
export const DEFAULT_OUTPUT_CAP = 16_000;
/** Allowance for the message framing around the two texts (role markers, separators). */
export const FRAMING_TOKENS = 100;

/**
 * Upper bound of one call in USD; null when the model is unpriced. Input is counted as one token per UTF-8 byte of the user
 * text AND the system prompt: a token is never shorter than a byte, so this cannot undercount (a chars/4 estimate did, by a
 * fifth on dense code), at the price of reserving about 3 times the real input. Output is the full cap, which the provider
 * enforces (`max_completion_tokens`; reasoning tokens count inside it). It does not cover a price change mid-run.
 * @param {string} prompt
 * @param {string} model
 * @param {number} [maxTokens]
 * @param {string} [systemPrompt] the system prompt the call sends (the brainstorm one unless the caller names its own)
 * @returns {number|null}
 */
export function callUpperBoundUsd(prompt, model, maxTokens = DEFAULT_OUTPUT_CAP, systemPrompt = BRAINSTORM_SYSTEM_PROMPT) {
  if (!isPriced(model)) return null;
  const input = Buffer.byteLength(String(prompt ?? ''), 'utf8') + Buffer.byteLength(String(systemPrompt ?? ''), 'utf8') + FRAMING_TOKENS;
  return costFromUsage({ input_tokens: input, output_tokens: maxTokens }, model).totalUsd;
}

/**
 * Wrap `call` so no call starts unless spend plus its upper bound fits `maxUsd`.
 *
 * The prompt is `a.prompt` (pairing) or `a.topic` (extraction, gap); the model is `a.model` when the call names one, else
 * `model`; the output cap is `a.maxTokens`. `state` is shared by every wrapper of one run: `{spent, calls, stopped}`.
 *
 * @param {(a: object) => Promise<object>} call
 * @param {{model: string, maxUsd: number, state: {spent: number, calls: number, stopped: boolean}, systemPrompt?: string}} opts
 *   `systemPrompt` is the one the wrapped call sends when its arguments do not carry one (pairing sends its own)
 */
export function withBudget(call, { model, maxUsd, state, systemPrompt }) {
  return async (a) => {
    const bound = callUpperBoundUsd(a.prompt ?? a.topic, a.model ?? model, a.maxTokens ?? DEFAULT_OUTPUT_CAP, a.systemPrompt ?? systemPrompt);
    if (bound === null || state.spent + bound > maxUsd) { state.stopped = true; return { state: 'error', errorMessage: 'budget reached' }; }
    state.spent += bound;
    const r = await call(a);
    state.calls += 1;
    if (Number.isFinite(r?.estimatedCostUsd) && r.estimatedCostUsd >= 0) state.spent += r.estimatedCostUsd - bound;
    return r;
  };
}
