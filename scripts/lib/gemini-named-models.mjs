/**
 * @fileoverview Gemini 4's element-named model ids (`gemini-4-neon`, `gemini-4-argon`, ...).
 *
 * Deliberately SEPARATE from `parseGeminiModel` in model-resolver.mjs: that parser's tier keys pricing
 * (`pricingKey` → `gemini-<tier>`) and sentinel selection (`latest-pro` picks tier `pro`), so folding these ids into
 * it would move their price lookup onto a `gemini-neon` family row and could enrol them in a sentinel bucket. Callers:
 * the model-eval pinned-model route (docs/research/experiment-10-gemini-neon-swap.md) and the freshness report.
 *
 * @module scripts/lib/gemini-named-models
 */

/**
 * Listed on the Gemini API on 2026-12-04 (helium: 2027-01-01), for generation 4 only. An explicit list and an exact generation, not
 * `[a-z]+` or `\d+`, so a typo in either stays unrecognised. Add a generation or element only once the API lists it.
 */
export const GEMINI_NAMED_VARIANTS = Object.freeze(['argon', 'carbon', 'helium', 'hydrogen', 'neon']);
export const GEMINI_NAMED_GENERATIONS = Object.freeze([4]);

/**
 * @param {string} id
 * @returns {{provider: 'google', family: 'gemini', tier: string, major: number, minor: number, isPreview: false, original: string}|null}
 */
export function parseGeminiNamedModel(id) {
  const m = /^gemini-(\d+)-([a-z]+)$/.exec(String(id));
  if (!m) return null;
  const major = Number.parseInt(m[1], 10);
  if (!GEMINI_NAMED_GENERATIONS.includes(major) || !GEMINI_NAMED_VARIANTS.includes(m[2])) return null;
  return { provider: 'google', family: 'gemini', tier: m[2], major, minor: 0, isPreview: false, original: id };
}
