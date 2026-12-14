/**
 * @fileoverview Which provider a model id belongs to, and which words would give an arm away in a blind worksheet.
 * Blinding policy, not persistence: `store/campaign.mjs` `buildModelRedactor` applies it.
 *
 * @module scripts/lib/provider-identity
 */
import { parseClaudeModel, parseGeminiModel, parseOpenAIModel } from './model-resolver.mjs';

/** Provider names that carry arm signal. `meta` is deliberately absent — it
 *  matches inside ordinary words ("metadata") and redacting it would corrupt
 *  the prose the adjudicator has to read. */
export const PROVIDER_TERMS = Object.freeze([
  'openai', 'anthropic', 'gemini', 'claude', 'openrouter', 'moonshotai',
  'moonshot', 'deepseek', 'qwen', 'zhipu', 'mistral', 'llama', 'grok',
  'kimi', 'opus', 'sonnet', 'haiku', 'gpt', 'glm',
]);

// ── D1c: derived-per-arm redaction coverage ─────────────────────────────────
//
// `PROVIDER_TERMS` above is a hand-maintained vocabulary and stays exactly as
// it was — this section does not touch or replace it. What it closes is the
// gap `PROVIDER_TERMS` cannot: a NEW arm whose vendor was never added to that
// list still leaks its identity narratively (a finding saying "Cohere found
// three issues") even though the arm's own model STRING is already redacted
// via `armModels` below. `resolveProviderIdentity` + `PROVIDER_ALIASES` derive
// coverage from the arm's OWN declaration, so adding an arm is one edit, not
// two — the second one invisible from the file being edited.

/** Bare model ids with no parseable/slug identity (D1c source 3). Kept small
 *  and explicit rather than guessed — every entry here was hit by a real
 *  committed arm (`grok-4.6`, no vendor segment, no version-parser match). */
const STATIC_RESIDUE = Object.freeze([
  { re: /^grok(-|$)/i, provider: 'xai' },
  // Added when the qwen/deepseek bake-off arms moved off the OpenRouter
  // `vendor/model` slug onto Alibaba Cloud's native bare ids (2026-08-17,
  // `qwen3.8-max` / `deepseek-v4-pro-0813` — no `/`, so source 2 above no
  // longer matches them and they would otherwise fall through to "unresolvable").
  { re: /^qwen(-|\d|$)/i, provider: 'qwen' },
  { re: /^deepseek(-|$)/i, provider: 'deepseek' },
]);

/**
 * Narrative alias vocabulary keyed by CANONICAL provider, not by arm — a
 * handful of providers, not N arms (D1c). A provider with no curated alias
 * redacts on its own resolved name only (`moonshotai`, `deepseek`, `qwen`,
 * `xai` carry none today); this is where a genuinely new alias is added,
 * once, for every arm that provider covers.
 */
const PROVIDER_ALIASES = Object.freeze({
  anthropic: ['anthropic', 'claude', 'opus', 'sonnet', 'haiku'],
  google: ['google', 'gemini'],
  openai: ['openai', 'gpt'],
});

/**
 * Provider identity for a declared arm's MODEL STRING. Three ordered
 * sources (D1c), each tried in turn:
 *  1. **First-party parsers already in this repo** — `parseClaudeModel` /
 *     `parseGeminiModel` / `parseOpenAIModel` for a fully-versioned id, with a
 *     bare-prefix fallback for a still-first-party but unversioned/sentinel-
 *     shaped string. Needed because this repo's OWN committed campaigns
 *     declare the literal `"claude-opus"` (no version digits) — the strict
 *     parser correctly refuses to match that as a versioned release, but it
 *     is unambiguously Anthropic and must not read as unresolvable.
 *  2. **The OpenRouter `vendor/model` slug** — the segment before the first
 *     `/`, lowercased. Covers gateway ids by construction
 *     (`moonshotai/kimi-k2-thinking`, `qwen/qwen3.8-max`).
 *  3. **`STATIC_RESIDUE`** — a small explicit table for known bare ids
 *     neither source covers (`grok-4.6` → `xai`).
 *
 * @param {string} model
 * @returns {string|null} a provider key, or `null` when unresolvable
 */
export function resolveProviderIdentity(model) {
  if (typeof model !== 'string' || model.length === 0) return null;
  const m = model.toLowerCase();
  if (parseClaudeModel(model) || /^claude(-|$)/.test(m)) return 'anthropic';
  if (parseGeminiModel(model) || /^gemini(-|$)/.test(m)) return 'google';
  if (parseOpenAIModel(model) || /^gpt(-|$)/.test(m)) return 'openai';
  const slash = model.indexOf('/');
  if (slash > 0) return model.slice(0, slash).toLowerCase();
  for (const { re, provider } of STATIC_RESIDUE) {
    if (re.test(m)) return provider;
  }
  return null;
}

/**
 * The redaction term set for ONE declared arm (D1c). An explicit
 * `arm.redactionTerms` is ADDITIVE, never a replacement — bake-off-campaign
 * gate finding G2: a version that let a declared override REPLACE the
 * derived provider aliases meant any arm declaring its own extra term (e.g.
 * a project codename) silently stopped redacting the standard provider name
 * too, under-redacting the blind-adjudication worksheet. Blinding is a
 * security boundary; a declared override must only ever ADD terms, never
 * drop ones auto-derivation would have caught. When `resolveProviderIdentity`
 * can't resolve at all, the declared override is the sole (still mandatory)
 * source — **unresolvable-and-undeclared is a REFUSAL, not a silent gap** — a
 * campaign with an unredactable arm is not run half-blind, it is not run
 * (fail-closed, the same posture `resolveAndClassify` already applies to
 * path classification).
 *
 * @param {{id: string, model: string, redactionTerms?: string[]}} arm
 * @returns {string[]}
 * @throws {Error} when unresolvable and no override is declared
 */
export function armRedactionTerms(arm) {
  const override = Array.isArray(arm?.redactionTerms) ? arm.redactionTerms : [];
  const provider = resolveProviderIdentity(arm?.model);
  const derived = provider ? (PROVIDER_ALIASES[provider] ?? [provider]) : [];
  if (derived.length === 0 && override.length === 0) {
    throw new Error(
      `[campaign] arm "${arm?.id}" (model "${arm?.model}") has no resolvable provider identity for blind `
      + 'adjudication — declare an explicit "redactionTerms": ["..."] on this arm in the campaign config.',
    );
  }
  return Array.from(new Set([...derived, ...override]));
}
