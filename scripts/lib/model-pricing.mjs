/**
 * @fileoverview Versioned model-pricing table + usage→cost derivation.
 *
 * Plan: docs/plans/model-ab-experiment-harness.md (decision R1-M3). The
 * model-A/B/C burn-in must compare arms on COST as well as quality, and the
 * spend ledger enforces a hard EUR ceiling — both need a single, auditable
 * price source that covers the GPT/Gemini/Claude families AND the OpenRouter
 * OSS models the harness introduces.
 *
 * Design:
 *   - The rate card in model-pricing-table.mjs (`modelPricing`, version+SKU
 *     rows over family fallbacks; re-exported by config.mjs) stays the SSoT
 *     for the closed-catalog providers (GPT/Claude/Gemini) — this module
 *     layers the OSS ids on top rather than forking a second table (#5 SSoT).
 *   - Capture universal token **usage** always; **derive** cost. A model whose
 *     price is unknown yields a **null** cost (logged by the caller, never 0 —
 *     plan decision 8 / R1-M3), so an unpriced arm is excluded from the cost
 *     ratio rather than silently mis-scored as free.
 *   - Currency: prices are USD / 1M tokens. `toEur()` applies a coarse FIXED
 *     rate — the €ceiling is a safety cap, not accounting, so a fixed rate is
 *     structurally honest here (avoids a live-FX dependency the requirement
 *     doesn't need).
 *
 * @module scripts/lib/model-pricing
 */

import { modelPricing as familyPricing } from './model-pricing-table.mjs';
import { pricingKey, parseClaudeModel, parseGeminiModel, parseOpenAIModel } from './model-resolver.mjs';

/**
 * Prices keyed by the VERBATIM model id — both OpenRouter `vendor/model` slugs
 * and the bare ids of native direct-provider routes. Neither shape parses into
 * a family key, so `pricingKey()` returns them unchanged and `priceFor`'s first
 * lookup (raw `modelId` against this table) is what lands. Prices are USD / 1M
 * tokens and APPROXIMATE (OpenRouter routes to multiple upstream providers
 * whose prices drift).
 *
 * The null-cost policy covers anything unlisted — an unlisted id is not an
 * error, just an unpriced run excluded from the cost ratio. **But an id that
 * STAYS unlisted while it is actively collecting is the "always-null column
 * reads as free, not broken" defect** this repo already ate once (per-run cost
 * was NULL on all 128 runs for the column's entire life). If a campaign arm
 * reports `unpriced` in its progress output, it belongs here — enforced by
 * tests/cost-budget.test.mjs, which enumerates the committed campaign files.
 *
 * Keep these roughly current when refreshing the OSS_POOL heads in
 * model-resolver.mjs.
 * @type {Readonly<Record<string,{input:number,output:number,cachedInput?:number}>>}
 */
export const OSS_PRICING = Object.freeze({
  'qwen/qwen3-coder':                  { input: 0.20, output: 0.80 },
  'deepseek/deepseek-chat-v3.1':       { input: 0.20, output: 0.80 },
  'z-ai/glm-4.6':                      { input: 0.40, output: 1.75 },
  'deepseek/deepseek-r1':              { input: 0.40, output: 2.00 },
  'moonshotai/kimi-k2-thinking':       { input: 0.55, output: 2.20 },
  'qwen/qwen3-235b-a22b-thinking':     { input: 0.20, output: 0.80 },
  // OSS reasoner candidates (verified live on OpenRouter 2026-07-01). GLM-5.2 is
  // the pool HEAD (best open-weight on the Intelligence Index + SWE-bench Pro);
  // DeepSeek-v4-pro (cheapest) + Qwen3.7-max are rotation. All ≪ the GPT baseline
  // ($5/$30), so the cost gate ("no OSS arm pricier than baseline") holds.
  'z-ai/glm-5.2':                      { input: 0.93,  output: 3.00 },
  // Verified live on OpenRouter 2026-08-20 (prompt/completion converted from
  // per-token to per-million): supersedes glm-5.2 as the pool HEAD.
  'z-ai/glm-5.3':                      { input: 1.40,  output: 4.40, cachedInput: 0.26 },
  'qwen/qwen3.7-max':                  { input: 1.25,  output: 3.75 },
  'deepseek/deepseek-v4-pro':          { input: 0.435, output: 0.87 },
  'deepseek/deepseek-v4-flash':        { input: 0.098, output: 0.196 },
  // Amazon Ergo, verified live on OpenRouter 2026-12-02 (catalog list price,
  // the Reka/io.net/Bedrock-global endpoints; InferenceNet's mxfp4 endpoint is
  // $0.90/$2.70 but lacks `structured_outputs`, so require_parameters drops it).
  // Cached read is $0.03 list but varies by endpoint ($0.027-$0.10): unclaimed.
  // A call served by Bedrock US ($1.10/$3.30) is under-costed ~10% by this row;
  // the response does not name the endpoint's rate. PRICING_VERSION is NOT bumped
  // for this row: it feeds the bake-off lockDigest (experiment 9 §1.2).
  'amazon/ergo-1.0':                   { input: 1.00,  output: 3.00 },
  // ── Native direct-provider routes (BARE ids, no vendor slug) ──────────────
  // Added 2026-08-17 after both arms reported `unpriced` for their whole life
  // in the final-review-scoped-2026q3 campaign, which renders as FREE in the
  // per-arm cost table rather than as missing.
  //
  // qwen3.8-max: PUBLISHED rates for Model Studio's international (Singapore)
  // endpoint — $2/$6, with cached input at $0.25 (an 8x discount). The cache
  // tier is not decorative here: this campaign re-sends near-identical
  // envelopes across arms and retries, and the real accrued bill came in ~4.5x
  // under a naive uncached estimate, which is only explicable with it. Note
  // qwen3.8-max carries NO free-tier allowance (console: "Not Supported"), so
  // every token is billed from the first call.
  'qwen3.8-max':                       { input: 2.00,  output: 6.00, cachedInput: 0.25 },
  // deepseek-v4-pro / -flash (DeepSeek's OWN api.deepseek.com, not the
  // OpenRouter slugs above): carried over from the OpenRouter figures as a
  // LABELLED approximation, not verified direct-API rates. Direct-provider
  // pricing is typically at or below a gateway's, so this errs HIGH — the safe
  // direction for a cost gate, which must never under-report an arm's spend.
  // Replace with the published rates when someone verifies them.
  'deepseek-v4-pro':                   { input: 0.435, output: 0.87 },
  'deepseek-v4-flash':                 { input: 0.098, output: 0.196 },
  // deepseek-flash (V4.1 Flash) — the CORRECT current native id (model-resolver.mjs
  // DEEPSEEK_POOL renamed deepseek-v4-flash -> deepseek-flash, exp-5). Verified live
  // against DeepSeek's own pricing docs 2026-09-21: PEAK-hour cache-miss rates
  // ($0.30 in / $1.20 out / $0.006 cached), not the cheaper off-peak tier
  // ($0.15/$0.60/$0.003) — same "errs HIGH" doctrine as the -v4- row above, because
  // an experiment run at an unpredictable hour must never under-report its spend.
  'deepseek-flash':                    { input: 0.30, output: 1.20, cachedInput: 0.006 },
  // mistral-5-flash (Mistral's own api.mistral.ai): $0.21 in / $0.60 out per 1M, measured 2026-12-21 (experiment 12). Reasoning tokens bill as output.
  'mistral-5-flash':                   { input: 0.21, output: 0.60 },
});

/**
 * Prompt-cache multipliers against the model's BASE input price.
 *
 * Anthropic 5-minute ephemeral caching: a cache WRITE is 1.25x base and a cache
 * READ is 0.10x. Both are multipliers, not separate prices, so they compose with
 * whatever the model's input price is.
 *
 * The write premium is the load-bearing half. It is why caching is opt-in
 * (finalReviewConfig.promptCache): one send that is never re-read costs 1.25x,
 * a 25% penalty. Two identical sends cost 1.25 + 0.10 = 1.35x instead of 2.0x.
 * Pricing the write at 1.0 — or ignoring these fields entirely — would report
 * that as a 90% saving, which is the number the raw read discount suggests and
 * roughly triple the real one.
 *
 * Only the Anthropic transport emits these usage fields today; every other
 * provider leaves them absent, which sanitizes to 0 and leaves its cost
 * arithmetic byte-identical to before caching existed. If a second provider
 * starts reporting cache usage, check its multipliers before reusing these —
 * OpenAI and Google price cache reads differently and charge no write premium.
 */
export const CACHE_MULTIPLIER = Object.freeze({ write: 1.25, read: 0.10 });

/**
 * True iff a `modelPricing`/`OSS_PRICING` entry is TIERED (`{tiers: [...]}`)
 * rather than flat (`{input, output}`). Every price-table consumer in this
 * module branches on this once, at the point of lookup, rather than each
 * re-deriving it — a second ad-hoc "does this look tiered" check is exactly
 * the kind of duplicate classifier this repo has been bitten by before.
 */
function isTieredEntry(entry) {
  return !!entry && Array.isArray(entry.tiers) && entry.tiers.length > 0;
}

/**
 * Select the tier whose `maxInputTokens` first covers `inputTokens` (tiers are
 * ordered ascending, inclusive upper edge — 200,000 selects tier 1, 200,001
 * selects tier 2). Returns the LAST tier if every bound is somehow exceeded
 * (a defensively-unreachable case given `Infinity` terminates every real
 * schedule, kept so this can never return undefined).
 */
function selectTier(tiers, inputTokens) {
  for (const t of tiers) if (inputTokens <= t.maxInputTokens) return t;
  return tiers[tiers.length - 1];
}

/** Coarse fixed USD→EUR rate for the burn-in spend cap (safety ceiling, not accounting). */
export const EUR_PER_USD = 0.92;

/** Effective-date stamp for the price table — bump when refreshing OSS_PRICING (audit R1 L4). */
export const PRICING_VERSION = '2026-09-23';

/**
 * Multiple of the priciest KNOWN model used to derive the spend-cap fallback.
 * 2x is a judgement call, not a proof (see FALLBACK_PRICE_USD) — it is the
 * headroom by which a brand-new model may exceed today's most expensive one
 * before the reservation stops being an over-estimate.
 */
export const FALLBACK_MARGIN = 2;

/**
 * Conservative fallback price (USD/1M) for an UNPRICED model, used ONLY by the
 * spend-cap path (never the analytics cost ratio), so an unknown-price arm can
 * never UNDER-count against the hard € ceiling (audit R1 H7 — "can't meter it →
 * over-estimate, never treat as free").
 *
 * DERIVED from the price tables (`max(listed) × FALLBACK_MARGIN`), not
 * hand-picked — debt `f68a6dbc`. It was the literal `{15, 75}`, and the
 * priciest listed model (claude-opus) is also `{15, 75}`: **headroom had
 * decayed to exactly 1.0x**, and the invariant below threw only on `>`, so the
 * tie passed. `costForBudget` reserves an unlisted model at this rate, so any
 * model above Opus — the ordinary case for a new frontier release, which is
 * what an unpriced id usually IS — under-reserved against the ceiling, the one
 * direction that function exists to prevent. A hand-maintained constant beside
 * a table that grows toward it will always drift back into that tie; deriving
 * it means it cannot.
 *
 * **What this does and does not establish.** It CANNOT prove a bound on a
 * price nobody has: no finite constant can, and the original debt entry is
 * right about that. What it now guarantees is (1) the fallback strictly
 * dominates every KNOWN price, checked below rather than remembered, (2) it
 * tracks the table automatically, so adding a pricier model raises it, and
 * (3) every use is still flagged `estimated: true` by `costForBudget` and
 * persisted by the spend ledger, so a reservation made this way is always
 * identifiable as a guess rather than a measurement. A model priced above
 * `FALLBACK_MARGIN ×` the current maximum remains under-reserved — the residual
 * is bounded and visible instead of silent and zero.
 */
export const FALLBACK_PRICE_USD = (() => {
  // Flatten TIERED entries (e.g. the xAI grok-4.6 rate card) into one
  // {input,output} pair per tier BEFORE scanning for a maximum. Skipping this
  // would either crash (px.input is undefined on a {tiers:[...]} entry, which
  // the finite-number guard below would then correctly refuse) or, if the
  // guard were loosened instead, silently exclude the tiered model's real
  // rates from the max-scan — the fallback must dominate every REAL price,
  // including a tier the flat-shaped scan cannot see without this step.
  const listed = [...Object.entries(OSS_PRICING), ...Object.entries(familyPricing)]
    .flatMap(([id, px]) => (isTieredEntry(px)
      ? px.tiers.map((t, i) => [`${id}[tier${i}]`, t])
      : [[id, px]]));
  if (listed.length === 0) {
    throw new Error('[model-pricing] cannot derive FALLBACK_PRICE_USD: both price tables are empty, so there is no maximum to bound the spend cap with.');
  }
  for (const [id, px] of listed) {
    if (!Number.isFinite(px?.input) || !Number.isFinite(px?.output) || px.input < 0 || px.output < 0) {
      throw new Error(`[model-pricing] price["${id}"] is not a finite non-negative {input,output} (${JSON.stringify(px)}) — a spend-cap floor derived from it would be meaningless.`);
    }
  }
  const maxInput = Math.max(...listed.map(([, px]) => px.input));
  const maxOutput = Math.max(...listed.map(([, px]) => px.output));
  if (!(maxInput > 0) || !(maxOutput > 0)) {
    throw new Error(`[model-pricing] every listed price is 0 on one side (max in=${maxInput}, out=${maxOutput}) — refusing to derive a 0 spend-cap floor, which would treat unpriced models as free.`);
  }
  return Object.freeze({ input: maxInput * FALLBACK_MARGIN, output: maxOutput * FALLBACK_MARGIN });
})();

// Self-enforcing invariant (audit R4 M5 / R5 M3, tightened for f68a6dbc): the
// budget fallback must STRICTLY dominate every known price — OSS *and* the
// family table, EVERY tier of a tiered entry included (same flatten as the
// derivation above; the loop below iterates the raw tables directly, so it
// needs the same treatment or a tiered entry's per-tier rates go unchecked).
// `>` allowed a tie, which is how the margin reached 1.0x unnoticed; `>=`
// makes a tie the failure it always was. Now that the value is derived this
// is a post-condition on the derivation rather than a reminder to a human, so
// it can only fire on a real bug above.
for (const [id, entry] of [...Object.entries(OSS_PRICING), ...Object.entries(familyPricing)]) {
  const tiers = isTieredEntry(entry) ? entry.tiers : [entry];
  for (const px of tiers) {
    if (px.input >= FALLBACK_PRICE_USD.input || px.output >= FALLBACK_PRICE_USD.output) {
      throw new Error(`[model-pricing] FALLBACK_PRICE_USD {${FALLBACK_PRICE_USD.input}/${FALLBACK_PRICE_USD.output}} must STRICTLY exceed price["${id}"] {${px.input}/${px.output}} — a tie is not an over-estimate.`);
    }
  }
}

/** A trustworthy meterable token count: an actual finite non-negative NUMBER.
 * Strict `typeof` (consolidated Gemini gate R5): `Number(null|false|''|[])` all
 * coerce to 0, so a `Number()`-based check would accept junk as a valid 0-count. */
export function isValidCount(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

/**
 * Clamp a raw token count to a finite, non-negative integer (audit R1 H4).
 * Exported so the OSS adapter's usage normalizer shares ONE clamp (audit R2 M3)
 * — no second `?? 0` path that could pass through negative/garbage tokens.
 */
export function sanitizeTokens(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/**
 * Round to 6 decimal places — cents-of-a-cent precision, enough for
 * per-token pricing, short of float noise. Consolidated here (arch:drift
 * duplication cleanup) — `campaign/verdict.mjs`, `comparison/cost.mjs` and
 * `comparison/spend.mjs` each had their own copy; neither `campaign` nor
 * `comparison` declares `allowedDeps` for the other, so this money-domain
 * helper lives beside the rest of this repo's pricing/rounding logic
 * instead, which both already depend on.
 */
export function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Ordered price-table lookup keys for a model id, MOST specific first, ending
 * in `pricingKey()`'s family key (model-resolver.mjs). `priceFor()` below walks
 * them in order; the first key present in `modelPricing` wins.
 *
 * Why a chain and not the family key alone (2026-09-23): the SKU became the
 * price axis. Under one family key, gpt-6-astra ($10/$50), gpt-6-sol ($2/$10)
 * and gpt-5.5 ($5/$30) all keyed `gpt-5`/`gpt-6`, and claude-opus-5-5
 * ($4/$20) keyed `claude-opus` beside the retired Opus 4.1 rate ($15/$75) that
 * row still carried. One row per family cannot be right for more than one of
 * them, and the one it was right for was the retired one.
 *
 *   openai:    gpt-5.6-terra-2026-08-01  → ['gpt-5.6-terra', 'gpt-5']
 *              gpt-5.6-luna              → ['gpt-5.6-luna', 'gpt-5-mini']
 *              gpt-5-2025-11-01          → ['gpt-5']            (a date is not a SKU)
 *              gpt-6-astra               → ['gpt-6-astra']      (premium: no fallback)
 *   anthropic: claude-opus-5-5           → ['claude-opus-5-5', 'claude-opus-5', 'claude-opus']
 *              claude-haiku-4-5-20251001 → ['claude-haiku-4-5', 'claude-haiku-4', 'claude-haiku']
 *   google:    gemini-3.1-pro-preview    → ['gemini-pro']       (Google's alias is the row)
 *   other:     verbatim id               → [id]
 *
 * A PREMIUM OpenAI SKU (pro, sol below 6, astra) gets NO family fallback:
 * every fallback here errs cheap (the family row is the balanced SKU's rate;
 * a premium SKU costs 5–6x that), and cheap is the one direction the spend
 * cap must never take. Unlisted premium ⇒ null ⇒ `costForBudget`'s
 * over-estimate, and `isPriced` false — honest, not free.
 * @param {string} modelId
 * @returns {string[]} non-empty
 */
export function pricingKeys(modelId) {
  const family = pricingKey(modelId);
  const claude = parseClaudeModel(modelId);
  if (claude) {
    const keys = [];
    if (claude.minor) keys.push(`claude-${claude.tier}-${claude.major}-${claude.minor}`);
    keys.push(`claude-${claude.tier}-${claude.major}`, family);
    return keys;
  }
  if (parseGeminiModel(modelId)) return [family];
  const openai = parseOpenAIModel(modelId);
  if (openai) {
    const version = `${openai.family}-${openai.major}${openai.minor ? `.${openai.minor}` : ''}`;
    // The first dash-segment is the SKU (terra, luna, pro, turbo); a leading
    // digit means a snapshot date or context tag, which is not one.
    const firstSeg = openai.variant ? openai.variant.split('-')[0] : null;
    const sku = firstSeg && !/^\d/.test(firstSeg) ? firstSeg : null;
    const specific = sku ? `${version}-${sku}` : version;
    if (openai.isPremium) return [specific];
    return specific === family ? [family] : [specific, family];
  }
  return [family];
}

/**
 * Look up the {input, output} per-1M-token price for a resolved model id.
 * Tries the OSS table (full id) first, then the config table by each of
 * `pricingKeys()` in order (version+SKU row before the family fallback — see
 * that function for why the family alone stopped being a price on 2026-09-23),
 * then a bare-id lookup. Returns null when the model is unpriced.
 *
 * TIERED entries (currently: xAI's grok-4.6, KD-7) are resolved to a concrete
 * `{input,output}` here too, so every existing caller keeps working against
 * the same return shape:
 *   - `opts.inputTokens` given (a real measured count) → the tier that count
 *     falls into. This is the ONLY path that reflects what a call will
 *     actually be billed.
 *   - `opts.inputTokens` omitted → the CHEAPEST tier, returned as an
 *     INFORMATIONAL price only (so `isPriced()` and the FALLBACK_PRICE_USD
 *     derivation have a representative number to work with). Never treat this
 *     branch's output as a real bill — `costFromUsage` always has a measured
 *     count by the time it prices anything, so this branch is not its path.
 *
 * @param {string} modelId - resolved concrete model id (NOT a sentinel)
 * @param {{inputTokens?: number}} [opts]
 * @returns {{input:number, output:number, cachedInput?:number}|null}
 */
export function priceFor(modelId, opts = {}) {
  if (!modelId || typeof modelId !== 'string') return null;
  const resolve = (entry) => {
    if (!entry) return null;
    if (!isTieredEntry(entry)) return entry;
    return isValidCount(opts.inputTokens) ? selectTier(entry.tiers, opts.inputTokens) : entry.tiers[0];
  };
  if (Object.hasOwn(OSS_PRICING, modelId)) return resolve(OSS_PRICING[modelId]);
  // adbda8c8 fix — these were bare bracket lookups while the OSS_PRICING
  // check one line up already used Object.hasOwn: two different lookup
  // disciplines inside one function. A model id colliding with an
  // Object.prototype member ('constructor', 'toString', 'valueOf') returned a
  // truthy NON-price whose .input/.output are undefined, which then priced as
  // NaN while still reporting priced:true — a fabricated cost, not a caught
  // error. Match the safer adjacent pattern.
  for (const key of pricingKeys(modelId)) {
    if (Object.hasOwn(familyPricing, key)) return resolve(familyPricing[key]);
  }
  if (Object.hasOwn(familyPricing, modelId)) return resolve(familyPricing[modelId]);
  return null;
}

/** True iff the model has a known price (i.e. the cost ratio may include it). */
export function isPriced(modelId) {
  return priceFor(modelId) !== null;
}

/**
 * Derive USD cost from a token-usage object. Accepts either the audit-loop's
 * usage shape ({input_tokens, output_tokens, ...}) or an OpenAI-style
 * ({prompt_tokens, completion_tokens}). Reasoning tokens are already counted
 * in output_tokens by the providers, so they are NOT double-charged here.
 *
 * Cache-aware: when the provider reports `cache_creation_input_tokens` /
 * `cache_read_input_tokens`, those tokens are NOT in `input_tokens` (Anthropic
 * moves them out), so they are priced separately at CACHE_MULTIPLIER rather
 * than dropped. Dropping them is not a rounding error — on a cache hit it
 * reports a full-size review as near-free. `inputTokens` is returned as the
 * TOTAL prompt size across all three buckets, so a caller comparing prompt
 * sizes across runs sees the same number cached or not.
 *
 * `priced` and `unmeterable` are ORTHOGONAL and are never collapsed into one
 * flag: `priced` is a property of the MODEL (is there a price for it?),
 * `unmeterable` a property of the USAGE (can it be trusted?). All four
 * combinations occur. The monetary fields are non-null iff
 * `priced && !unmeterable`; token counts are always the sanitized observation,
 * because they describe what was seen, not what was billable.
 *
 * @param {object|null} usage
 * @param {string} modelId - resolved concrete model id
 * @returns {{ totalUsd: number|null, inputUsd: number|null, outputUsd: number|null,
 *            priced: boolean, unmeterable: boolean, inputTokens: number, outputTokens: number,
 *            cacheWriteTokens: number, cacheReadTokens: number }}
 */
export function costFromUsage(usage, modelId) {
  const rawIn = usage?.input_tokens ?? usage?.prompt_tokens;
  const rawOut = usage?.output_tokens ?? usage?.completion_tokens;
  // c5808479 fix — this function had no missing-usage guard at all, unlike its
  // sibling costForBudget (see its `unmeterable` below, from which this test is
  // copied verbatim so the two can never disagree). sanitizeTokens() clamps
  // absent/garbage counts to 0, so costFromUsage(null, <priced model>) returned
  // `priced: true, totalUsd: 0` — a FALSE REPORT OF SUCCESSFUL $0 PRICING,
  // indistinguishable from a genuinely free call, which is strictly worse than
  // the honest null this module's own null-cost policy demands for the
  // unpriced case. A true zero (`{input_tokens: 0, output_tokens: 0}`) is
  // meterable and still prices to a real 0 — "zero" and "absent" are now
  // distinguishable, which is the entire point.
  const unmeterable = !usage || usage.usageMissing === true || !isValidCount(rawIn) || !isValidCount(rawOut);
  // Sanitize FIRST (audit R1 H4): non-finite / negative / NaN token counts →
  // 0, floored to integers — otherwise a garbage `usage` yields a negative or
  // Infinity cost while still reporting priced:true.
  const uncachedTokens = sanitizeTokens(rawIn);
  const cacheWriteTokens = sanitizeTokens(usage?.cache_creation_input_tokens);
  const cacheReadTokens = sanitizeTokens(usage?.cache_read_input_tokens);
  const inputTokens = uncachedTokens + cacheWriteTokens + cacheReadTokens;
  const outputTokens = sanitizeTokens(rawOut);
  // Pass the MEASURED total prompt size, never estimated — this is what
  // selects the correct tier for a tiered model (KD-7: "select the applicable
  // tier from normalized usage"). A flat-priced model ignores the extra field.
  const px = priceFor(modelId, { inputTokens });
  if (!px || unmeterable) {
    // Null-cost policy (plan decision 8): unknown price → null, NEVER 0 — now
    // extended to unknown USAGE for the same reason.
    return {
      totalUsd: null, inputUsd: null, outputUsd: null, priced: !!px, unmeterable,
      inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens,
    };
  }
  // A tier can carry its OWN cached-input rate (`cachedInput`, a real per-1M
  // price) rather than a multiplier on the base rate — KD-7: xAI's cached
  // ratio is 0.25, not the global CACHE_MULTIPLIER.read (0.10) tuned for
  // Anthropic. When present it is used directly; otherwise the global
  // multiplier applies exactly as before (every non-xAI caller is unaffected).
  const cacheReadRate = Number.isFinite(px.cachedInput) ? px.cachedInput : px.input * CACHE_MULTIPLIER.read;
  const inputUsd = (
    uncachedTokens * px.input
    + cacheWriteTokens * px.input * CACHE_MULTIPLIER.write
    + cacheReadTokens * cacheReadRate
  ) / 1_000_000;
  const outputUsd = (outputTokens * px.output) / 1_000_000;
  return {
    totalUsd: inputUsd + outputUsd,
    inputUsd,
    outputUsd,
    priced: true,
    unmeterable: false,
    inputTokens,
    outputTokens,
    cacheWriteTokens,
    cacheReadTokens,
  };
}

/**
 * Sum two provider usage records, for a call that took more than one billed
 * attempt. Every finite numeric field present in either side is added (token
 * counts, cache reads/writes, thinking tokens, latency, a self-reported
 * `provider_cost_usd`); boolean flags (`usageMissing`) are OR-ed, so one
 * unreported attempt keeps the total marked unreliable. `null` only when
 * neither attempt reported usage: nothing is fabricated.
 *
 * Overwriting instead of summing is the defect this exists for: a retried
 * call was costed as its LAST attempt, so every retry read as free.
 * @param {object|null} a
 * @param {object|null} b
 * @returns {object|null}
 */
export function sumUsage(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = (typeof out[k] === 'number' && Number.isFinite(out[k]) ? out[k] : 0) + v;
    } else if (typeof v === 'boolean') {
      out[k] = Boolean(out[k]) || v;
    } else if (!(k in out)) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Cost for the SPEND-CAP path — never null (audit R1 H7). An unknown price
 * falls back to FALLBACK_PRICE_USD (a conservative OVER-estimate) so the hard €
 * ceiling can never be silently overshot by an unmetered arm. `estimated:true`
 * flags the fallback so the ledger/CLI can surface it. Distinct from
 * `costFromUsage` (analytics), which stays null-honest and excludes unpriced
 * runs from the cost RATIO.
 *
 * @param {object|null} usage
 * @param {string} modelId
 * @returns {{ totalUsd:number, estimated:boolean, inputTokens:number, outputTokens:number }}
 */
export function costForBudget(usage, modelId) {
  const rawIn = usage?.input_tokens ?? usage?.prompt_tokens;
  const rawOut = usage?.output_tokens ?? usage?.completion_tokens;
  // Honor the adapter's EXPLICIT `usageMissing` flag FIRST (consolidated Gemini
  // gate R3): normaliseUsage sanitizes missing usage to 0 — a VALID count — so
  // re-deriving from token validity alone would read a successful-but-unmeterable
  // call as a real €0 (defeating the reserve-then-reconcile ceiling). The flag is
  // authoritative when present.
  // `unmeterable` (audit R5 H4): flag set OR usage absent OR either field absent/invalid.
  // When true, `totalUsd` is NOT authoritative (it can only reflect the 0s that
  // absent counts sanitize to) — the reserve-then-reconcile ledger MUST keep
  // its pre-flight reservation instead of reconciling down to this figure, so
  // an unmetered call can never zero the burn against the € ceiling.
  const unmeterable = !usage || usage.usageMissing === true || !isValidCount(rawIn) || !isValidCount(rawOut);
  // Cached prompt tokens are billed but live OUTSIDE `input_tokens`, so omitting
  // them UNDER-reserves against the hard € ceiling — the one direction this
  // function exists to make impossible. Absent on every non-Anthropic provider,
  // where they sanitize to 0 and the arithmetic is unchanged. Their absence is
  // NOT part of the `unmeterable` test: they are optional fields, and treating a
  // provider that never reports them as unmeterable would pin every run to its
  // pre-flight reservation.
  const cacheWriteTokens = sanitizeTokens(usage?.cache_creation_input_tokens);
  const cacheReadTokens = sanitizeTokens(usage?.cache_read_input_tokens);
  const inputTokens = sanitizeTokens(rawIn) + cacheWriteTokens + cacheReadTokens;
  const outputTokens = sanitizeTokens(rawOut);
  // Same measured-tokens tier selection as costFromUsage — the spend-cap path
  // must reserve against the TIER THIS CALL ACTUALLY LANDS IN, not the cheapest
  // one, or a >200K xAI call would reserve at the tier-1 rate.
  const px = priceFor(modelId, { inputTokens });
  const estimated = !px;
  const rate = px || FALLBACK_PRICE_USD;
  // USD-space, matching costFromUsage's structure exactly — a token-space
  // "billable input" combining three different per-token rates into one
  // number is fragile the moment one of those rates isn't a multiplier of
  // rate.input (which `cachedInput` deliberately isn't; see costFromUsage).
  const cacheReadRate = Number.isFinite(rate.cachedInput) ? rate.cachedInput : rate.input * CACHE_MULTIPLIER.read;
  const totalUsd = (
    sanitizeTokens(rawIn) * rate.input
    + cacheWriteTokens * rate.input * CACHE_MULTIPLIER.write
    + cacheReadTokens * cacheReadRate
    + outputTokens * rate.output
  ) / 1_000_000;
  return { totalUsd, estimated, unmeterable, inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens };
}

/** Convert a USD amount to EUR via the fixed burn-in rate. null passes through. */
export function toEur(usd) {
  return (usd == null || !Number.isFinite(usd)) ? null : usd * EUR_PER_USD;
}

/**
 * A single-call mode's usage with its own price on it (code mode sums per-pass prices instead). A price already
 * carried is kept; an unpriced model or unmetered reply is null, never a fabricated 0.
 * @param {object|null|undefined} usage
 * @param {string} modelId - the model that served the request
 */
export function withRequestCost(usage, modelId) {
  if (!usage || usage.costUsd !== undefined) return usage;
  return { ...usage, costUsd: costFromUsage(usage, modelId).totalUsd };
}
