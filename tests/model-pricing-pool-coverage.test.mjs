// Every OpenAI / Anthropic id the resolver can hand out offline must carry ITS
// OWN price row — not the family fallback. The 2026-09-23 refresh is why: the
// family row had been the only row, priced at a retired generation ($15/$75
// for `claude-opus` when Opus 5.5 is $4/$20; $2.50/$10 for `gpt-5` while
// `latest-gpt` resolved to gpt-6-astra at $10/$50), and nothing failed because
// a fallback reads as priced. This test iterates the POOL — the side a price
// table cannot see — so adding a pool entry without a row fails at push.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { STATIC_POOL, pricingKey, resolveModel, _resetCatalogCache, setCatalog, parseOpenAIModel } from '../scripts/lib/model-resolver.mjs';
import { modelPricing } from '../scripts/lib/model-pricing-table.mjs';
import { pricingKeys, priceFor, isPriced, costFromUsage, costForBudget } from '../scripts/lib/model-pricing.mjs';

/** The key `priceFor` lands on for an id — the first of pricingKeys() present in the table. */
function landingKey(id) {
  return pricingKeys(id).find((k) => Object.hasOwn(modelPricing, k)) ?? null;
}

describe('model pricing — STATIC_POOL coverage (2026-09-23)', () => {
  it('every OpenAI and Anthropic STATIC_POOL id lands on a version+SKU row, never the family fallback', () => {
    const offenders = [];
    for (const provider of ['openai', 'anthropic']) {
      for (const id of STATIC_POOL[provider]) {
        const key = landingKey(id);
        if (!key || key === pricingKey(id)) offenders.push(`${id} → ${key ?? 'UNPRICED'}`);
      }
    }
    assert.deepEqual(offenders, [], `pool ids priced by the coarse family row (or not at all): ${offenders.join(', ')}`);
  });

  it('every sentinel the offline resolver can return is priced', () => {
    _resetCatalogCache();
    for (const s of ['latest-gpt', 'latest-gpt-mini', 'latest-opus', 'latest-sonnet', 'latest-haiku', 'latest-pro', 'latest-flash', 'latest-flash-lite']) {
      const id = resolveModel(s, { silent: true });
      assert.equal(isPriced(id), true, `${s} → ${id} must be priced`);
    }
  });

  it('a gpt-6.2 id the LIVE catalog can hand out is priced on its own row (2026-11-20: latest-gpt → gpt-6.2-sol was unpriced)', () => {
    // The pool test above reads STATIC_POOL, which a live catalog outranks: gpt-6.2-sol was not in it then, so the
    // table could go without a row for it and every offline check stayed green. Inject the catalog the live path sees.
    try {
      setCatalog('openai', [...STATIC_POOL.openai, 'gpt-6.2-sol', 'gpt-6.2-astra']);
      const id = resolveModel('latest-gpt', { silent: true });
      assert.equal(id, 'gpt-6.2-sol', 'precondition: the injected catalog makes latest-gpt resolve to gpt-6.2-sol');
      for (const pick of [id, 'gpt-6.2-astra']) {
        assert.equal(isPriced(pick), true, `${pick} must be priced`);
        assert.equal(landingKey(pick), pick, `${pick} must land on its own version+SKU row`);
      }
      assert.deepEqual([priceFor('gpt-6.2-sol', { inputTokens: 1000 }).input, priceFor('gpt-6.2-sol', { inputTokens: 1000 }).output], [2, 10]);
      assert.deepEqual([priceFor('gpt-6.2-sol', { inputTokens: 272_001 }).input, priceFor('gpt-6.2-sol', { inputTokens: 272_001 }).output], [4, 15]);
      assert.deepEqual([priceFor('gpt-6.2-astra', { inputTokens: 1000 }).input, priceFor('gpt-6.2-astra', { inputTokens: 1000 }).output], [8, 40]);
    } finally {
      _resetCatalogCache();
    }
  });

  it('the user-facing claim that motivated the refresh: gpt-6-sol is cheaper than gpt-5.6-terra, and latest-gpt resolves offline to gpt-6.2-sol at the same base rate', () => {
    _resetCatalogCache();
    const sol = priceFor('gpt-6-sol', { inputTokens: 1000 });
    const terra = priceFor('gpt-5.6-terra', { inputTokens: 1000 });
    assert.equal(sol.input, terra.input, '$2 in on both');
    assert.ok(sol.output < terra.output, `$${sol.output} out on gpt-6-sol vs $${terra.output} on gpt-5.6-terra`);
    assert.equal(resolveModel('latest-gpt', { silent: true }), 'gpt-6.2-sol');
    const sol62 = priceFor('gpt-6.2-sol', { inputTokens: 1000 });
    assert.deepEqual([sol62.input, sol62.output], [sol.input, sol.output], 'gpt-6.2-sol keeps gpt-6-sol base rates');
    const sol61 = priceFor('gpt-6.1-sol', { inputTokens: 1000 });
    assert.deepEqual([sol61.input, sol61.output], [sol.input, sol.output], 'gpt-6.1-sol keeps gpt-6-sol base rates (2026-09-29)');
    const terra61 = priceFor('gpt-6.1-terra', { inputTokens: 1000 });
    assert.deepEqual([terra61.input, terra61.output], [sol61.input / 2, sol61.output / 2], 'gpt-6.1-terra is half gpt-6.1-sol (2026-10-28)');
  });

  it('two SKUs of one family never share a rate — astra vs sol vs luna at major 6', () => {
    const [astra, sol, luna] = ['gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna'].map((id) => priceFor(id, { inputTokens: 1000 }));
    assert.ok(astra.input > sol.input && sol.input > luna.input);
    assert.ok(astra.output > sol.output && sol.output > luna.output);
    assert.equal(pricingKey('gpt-6-astra'), pricingKey('gpt-6-sol'), 'same family key — which is exactly why the family key alone cannot be the price');
  });

  it('OpenAI 5.6/6 rows are prompt-size tiered at 272K: a long-context call bills at the long rate', () => {
    const short = priceFor('gpt-6-sol', { inputTokens: 272_000 });
    const long = priceFor('gpt-6-sol', { inputTokens: 272_001 });
    assert.equal(short.input, 2.00);
    assert.equal(long.input, 4.00);
    assert.equal(long.output, 15.00);
    const r = costForBudget({ input_tokens: 300_000, output_tokens: 0 }, 'gpt-6-sol');
    assert.equal(r.estimated, false);
    assert.equal(r.totalUsd, 300_000 * 4.00 / 1_000_000, 'the spend-cap path reserves at the long-context rate');
  });

  it('an unlisted PREMIUM OpenAI SKU is unpriced (null), not silently priced at the balanced family rate', () => {
    assert.equal(parseOpenAIModel('gpt-5.5-pro').isPremium, true, 'precondition: the fixture is a premium SKU');
    assert.equal(Object.hasOwn(modelPricing, 'gpt-5.5-pro'), false, 'precondition: no row of its own');
    assert.equal(priceFor('gpt-5.5-pro'), null);
    assert.equal(costFromUsage({ input_tokens: 10, output_tokens: 10 }, 'gpt-5.5-pro').priced, false);
    assert.equal(costForBudget({ input_tokens: 10, output_tokens: 10 }, 'gpt-5.5-pro').estimated, true, 'the spend cap over-estimates instead');
  });

  it('an unlisted NON-premium SKU still takes the family fallback (an operator pin the table has never seen)', () => {
    assert.equal(Object.hasOwn(modelPricing, 'gpt-5.7-terra'), false, 'precondition');
    assert.deepEqual(priceFor('gpt-5.7-terra'), modelPricing['gpt-5']);
  });

  it('Claude rows: Opus 5.5 is cheaper than Opus 5, and its 0.05x cache read is a real rate, not the 0.10x multiplier', () => {
    const o55 = priceFor('claude-opus-5-5');
    const o5 = priceFor('claude-opus-5');
    assert.ok(o55.input < o5.input && o55.output < o5.output);
    const hit = costFromUsage({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }, 'claude-opus-5-5');
    assert.equal(hit.inputUsd, 0.20, '$0.20/MTok cache read (0.05 x $4), not $0.40 (0.10 x $4)');
    const hit5 = costFromUsage({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }, 'claude-opus-5');
    assert.equal(hit5.inputUsd, 0.50, 'Opus 5 keeps the standard 0.10x multiplier');
    assert.deepEqual(priceFor('claude-sonnet-5'), { input: 2, output: 10 });
  });

  it('Sonnet 5.5 cache read is the published 0.05x ($0.10/MTok on $2), not the 0.10x multiplier (2026-10-20)', () => {
    // platform.claude.com pricing, footnote 2: cache hits on Opus 5.5 and
    // Sonnet 5.5 are 0.05x base input. The row once omitted `cachedInput`, so
    // costFromUsage fell back to CACHE_MULTIPLIER.read and over-counted 2x.
    const hit = costFromUsage({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }, 'claude-sonnet-5-5');
    assert.equal(hit.inputUsd, 0.10, '$0.10/MTok cache read (0.05 x $2), not $0.20 (0.10 x $2)');
    const hit5 = costFromUsage({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }, 'claude-sonnet-5');
    assert.equal(hit5.inputUsd, 0.20, 'Sonnet 5 keeps the standard 0.10x multiplier');
  });

  it('5.6 rows carry the published rates, not the 5.0 row the key chain would fall back to (2026-12-22)', () => {
    assert.deepEqual(priceFor('claude-opus-5-6'), { input: 4, output: 20, cachedInput: 0.20 });
    assert.deepEqual(priceFor('claude-sonnet-5-6'), { input: 2, output: 10, cachedInput: 0.10 });
  });

  it('the family fallbacks err HIGH for the current generation, never low', () => {
    // A fallback that under-prices is the one shape the spend cap exists to
    // prevent; the family row must sit at or above every current row's rate.
    for (const [family, members] of [
      ['claude-opus', ['claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8']],
      ['claude-sonnet', ['claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6']],
      ['claude-haiku', ['claude-haiku-5-5', 'claude-haiku-4-5']],
    ]) {
      for (const id of members) {
        const px = priceFor(id);
        assert.ok(modelPricing[family].input >= px.input && modelPricing[family].output >= px.output, `${family} fallback must not under-price ${id}`);
      }
    }
  });
});

describe('model pricing: gemini-4-argon (final-review trial, 2026-10-14)', () => {
  it('lands on its own row, not unpriced and not the Pro tier schedule', () => {
    assert.equal(landingKey('gemini-4-argon'), 'gemini-4-argon');
    assert.equal(isPriced('gemini-4-argon'), true);
    const px = priceFor('gemini-4-argon');
    // The introductory $2/$10 ended 2026-11-30; Google's pricing page lists
    // $4/$20 (cache $0.20) on 2026-12-04 (experiment 10).
    assert.equal(px.input, 4.00);
    assert.equal(px.output, 20.00);
  });

  it('a budget read of an Argon review is priced from the row, never the fallback estimate', () => {
    const c = costForBudget({ input_tokens: 1_000_000, output_tokens: 100_000 }, 'gemini-4-argon');
    assert.equal(c.estimated, false, 'priced from its own row, not the conservative fallback');
    assert.ok(Math.abs(c.totalUsd - 6.00) < 1e-9, 'expected 1M in at $4 + 100K out at $20 = $6.00, got ' + c.totalUsd);
  });
});

describe('model pricing: gemini-4-neon and gemini-4-carbon (experiment 10, 2026-12-04)', () => {
  // Rates read verbatim from Google's pricing page on 2026-12-04, Standard tier:
  // Neon $3 in / $0.15 cached / $15 out; Carbon (Argon's announced successor,
  // which Argon calls route to from 2026-12-15) $4 / $0.20 / $20. Neither has a
  // prompt-length tier, so neither may fall through to the tiered `gemini-pro` row.
  for (const [id, input, cachedInput, output] of [
    ['gemini-4-neon', 3.00, 0.15, 15.00],
    ['gemini-4-carbon', 4.00, 0.20, 20.00],
  ]) {
    it(`${id} lands on its own flat row`, () => {
      assert.equal(landingKey(id), id);
      assert.equal(isPriced(id), true);
      assert.deepEqual(priceFor(id), { input, output, cachedInput });
    });

    it(`${id}: a 1M-in / 100K-out review is priced from the row`, () => {
      const c = costForBudget({ input_tokens: 1_000_000, output_tokens: 100_000 }, id);
      assert.equal(c.estimated, false);
      const want = input + output / 10;
      assert.ok(Math.abs(c.totalUsd - want) < 1e-9, `expected $${want}, got ${c.totalUsd}`);
    });
  }
});

describe('model pricing — Fable (fleet p-ddc3, read 2026-10-25)', () => {
  it('claude-fable-5-1 is priced at its own row with the published 0.025x cache read', () => {
    assert.equal(isPriced('claude-fable-5-1'), true, 'a Fable run must report a cost, not null');
    const cost = costFromUsage({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }, 'claude-fable-5-1');
    assert.equal(cost.totalUsd, 0.25);
  });

  // docs/plans/fable-vs-opus-decision-eval.md §2.1: at 809a615e priceFor('claude-fable-5-2')
  // was null, so a Fable 5.2 arm would report no cost at all. Published rate (bundled
  // claude-api skill, read 2026-11-15): $8 in / $40 out, cache read $0.20 (0.025x).
  it('claude-fable-5-2 is priced at its own row: $8/$40, cache read $0.20', () => {
    assert.equal(isPriced('claude-fable-5-2'), true, 'a Fable 5.2 arm must report a cost, not null');
    const px = priceFor('claude-fable-5-2');
    assert.equal(px.input, 8);
    assert.equal(px.output, 40);
    const read = costFromUsage({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }, 'claude-fable-5-2');
    assert.ok(Math.abs(read.totalUsd - 0.20) < 1e-9, `cache read must be $0.20/MTok, got ${read.totalUsd}`);
    const write = costFromUsage({ input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1_000_000 }, 'claude-fable-5-2');
    assert.ok(Math.abs(write.totalUsd - 10) < 1e-9, `5-min cache write must be $10/MTok (1.25x), got ${write.totalUsd}`);
  });
});
