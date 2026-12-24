/**
 * @fileoverview Dated list prices for the CES benchmark (docs/plans/ces-benchmark.md §2.5, D10), USD per 1M tokens,
 * and the three cost figures built from them: the run estimate, the strict bound and the measured cost.
 *
 * Dependency free on purpose: it is copied, with gateway.mjs alone, into the gateway container.
 *
 * @module scripts/lib/ces-benchmark/prices
 */

export const PRICES_READ_ON = '2026-12-23';

const SOURCES = {
  anthropic: 'https://platform.claude.com/docs/en/about-claude/pricing',
  openai: 'https://developers.openai.com/api/docs/pricing',
  google: 'https://aistudio.google.com/docs/pricing',
};

/** `write5m`/`write1h` are the short and long cache writes: 5m/1h (Anthropic), 30m/12h (OpenAI); Google has none. */
const rate = (input, write5m, write1h, cacheRead, output) => ({ input, write5m, write1h, cacheRead, output });

const model = (provider, base, long = null) => ({ ...base, long, source: SOURCES[provider] });

const opus = model('anthropic', rate(4, 5, 8, 0.2, 20));
const sonnet = model('anthropic', rate(2, 2.5, 4, 0.1, 10));
const sol = model('openai', rate(2, 2.5, 5, 0.1, 10), { above: 272000, ...rate(4, 5, 10, 0.2, 15) });

export const PRICES = {
  anthropic: {
    'claude-opus-5-6': opus,
    'claude-opus-5-5': opus,
    'claude-sonnet-5-6': sonnet,
    'claude-sonnet-5-5': sonnet,
    'claude-haiku-5-5': model('anthropic', rate(0.1, 0.125, 0.2, 0.01, 0.5),
      { above: 100000, ...rate(0.5, 0.625, 1, 0.05, 2.5) }),
  },
  openai: {
    'gpt-6.1-terra': model('openai', rate(1, 1.25, 2.5, 0.05, 5), { above: 272000, ...rate(2, 2.5, 5, 0.1, 7.5) }),
    'gpt-6.1-sol': sol,
    'gpt-6.2-sol': sol,
    'gpt-6-luna': model('openai', rate(0.1, 0.125, 0.25, 0.01, 0.5), { above: 272000, ...rate(0.2, 0.25, 0.5, 0.02, 0.75) }),
  },
  google: {
    'gemini-3.1-pro-preview': model('google', rate(2, 2, 2, 0.2, 12), { above: 200000, ...rate(4, 4, 4, 0.4, 18) }),
  },
};

const DATE_SUFFIX = /-(\d{8}|\d{4}-\d{2}-\d{2})$/;

/** The price of a model, by exact id or the id plus a date suffix; otherwise null. */
export function priceFor(provider, id) {
  if (!Object.hasOwn(PRICES, provider) || typeof id !== 'string') return null;
  const table = PRICES[provider];
  if (Object.hasOwn(table, id)) return table[id];
  const base = id.replace(DATE_SUFFIX, '');
  return Object.hasOwn(table, base) ? table[base] : null;
}

const tierFor = (price, promptTokens) => (price.long && promptTokens > price.long.above ? price.long : price);

/** Worst case for the RUN cap: one token per two bytes, at the dearest write price the request asks for. */
export function runEstimateUsd({ provider, model: id, bodyBytes, maxOutput, longCache = false, extraTokens = 0 }) {
  const price = priceFor(provider, id);
  if (!price) return null;
  const tokens = Math.ceil(bodyBytes / 2) + extraTokens;
  const tier = tierFor(price, tokens);
  const write = Math.max(tier.input, longCache ? tier.write1h : tier.write5m);
  return (tokens * write + maxOutput * tier.output) / 1e6;
}

/** Bound for the STAGE cap: a token never covers less than a byte, plus 2,000 for text the provider adds. */
export function strictBoundUsd({ provider, model: id, bodyBytes, maxOutput, extraTokens = 0 }) {
  const price = priceFor(provider, id);
  if (!price) return null;
  const tokens = bodyBytes + 2000 + extraTokens;
  const tiers = price.long && tokens > price.long.above ? [price, price.long] : [price];
  const write = Math.max(...tiers.map((t) => Math.max(t.input, t.write5m, t.write1h)));
  const output = Math.max(...tiers.map((t) => t.output));
  return (tokens * write + maxOutput * output) / 1e6;
}

/** Cost of real usage; `input` excludes cached and written tokens. Null if unpriced or any count is unusable. */
export function costOf({ provider, model: id, tokens }) {
  const price = priceFor(provider, id);
  if (!price || !tokens) return null;
  const { input, cacheRead, cacheWrite5m, cacheWrite1h, output } = tokens;
  const all = [input, cacheRead, cacheWrite5m, cacheWrite1h, output];
  if (!all.every((n) => Number.isFinite(n) && n >= 0)) return null;
  const tier = tierFor(price, input + cacheRead + cacheWrite5m + cacheWrite1h);
  return (input * tier.input + cacheRead * tier.cacheRead + cacheWrite5m * tier.write5m
    + cacheWrite1h * tier.write1h + output * tier.output) / 1e6;
}
