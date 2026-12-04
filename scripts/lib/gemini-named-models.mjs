/**
 * @fileoverview Gemini 4's element-named model ids (`gemini-4-neon`, `gemini-4-argon`, ...).
 *
 * Deliberately SEPARATE from `parseGeminiModel` in model-resolver.mjs: that parser's tier keys pricing
 * (`pricingKey` → `gemini-<tier>`) and sentinel selection (`latest-pro` picks tier `pro`), so folding these ids into
 * it would move their price lookup onto a `gemini-neon` family row and could enrol them in a sentinel bucket. Today's
 * only caller is the model-eval pinned-model route (docs/research/experiment-10-gemini-neon-swap.md).
 *
 * @module scripts/lib/gemini-named-models
 */

/** Listed on the Gemini API on 2026-12-04. An explicit list, not `[a-z]+`, so a typo stays unrecognised. */
export const GEMINI_NAMED_VARIANTS = Object.freeze(['argon', 'carbon', 'hydrogen', 'neon']);

/**
 * @param {string} id
 * @returns {{provider: 'google', family: 'gemini', tier: string, major: number, minor: number, isPreview: false, original: string}|null}
 */
export function parseGeminiNamedModel(id) {
  const m = /^gemini-(\d+)(?:\.(\d+))?-([a-z]+)$/.exec(String(id));
  if (!m || !GEMINI_NAMED_VARIANTS.includes(m[3])) return null;
  return {
    provider: 'google', family: 'gemini', tier: m[3],
    major: Number.parseInt(m[1], 10), minor: m[2] ? Number.parseInt(m[2], 10) : 0,
    isPreview: false, original: id,
  };
}
