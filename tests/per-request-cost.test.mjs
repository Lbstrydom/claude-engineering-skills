/**
 * A tiered model's price depends on EACH REQUEST's prompt size, so a run or pass total must be the sum of per-request
 * prices, never a re-pricing of the summed token total.
 *
 * Measured 2026-12-02 (7 days, one store): `audit_runs.total_cost_estimate` read 31.5% above the sum of the per-call
 * `llm_call_provenance.cost_usd`. Every non-map-reduce run matched exactly (259/259); 126 of 608 map-reduce runs read
 * ~2x, because a 1M-token pass of sub-threshold calls was priced in the long-context tier. `audit_pass_stats.cost_usd`
 * carried the same defect. The tier test below is the negative control: it proves the two pricings really diverge for
 * the production audit model, so the equality assertions are not vacuous.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.MODEL_CATALOG_REFRESH = 'skip';
process.env.LEARNING_DISABLE = '1';
process.env.AUDIT_DB_URL = '';
process.env.AUDIT_NO_PREFLIGHT = '1';

const { addUsage, usageCostUsd, sumUsageCost } = await import('../scripts/lib/robustness.mjs');
const { costFromUsage } = await import('../scripts/lib/model-pricing.mjs');
const { costOf } = await import('../scripts/lib/telemetry/llm-call-log.mjs');
const { runMapReducePass } = await import('../scripts/lib/audit/map-reduce-scheduler.mjs');

const TIERED_MODEL = 'gpt-6.1-sol';

test('negative control: for the tiered audit model, pricing a summed total differs from summing per-request prices', () => {
  const call = { input_tokens: 200_000, output_tokens: 1_000 };
  const perRequest = 5 * costFromUsage(call, TIERED_MODEL).totalUsd;
  const aggregate = costFromUsage({ input_tokens: 1_000_000, output_tokens: 5_000 }, TIERED_MODEL).totalUsd;
  assert.ok(Number.isFinite(perRequest) && Number.isFinite(aggregate), 'the model must be priced, or this control checks nothing');
  assert.ok(aggregate > perRequest * 1.5, `aggregate ${aggregate} vs per-request ${perRequest}: the tier jump this fix exists for`);
});

test('usageCostUsd: a carried price is used; no tokens costs a real 0; tokens without a price are UNKNOWN, never free', () => {
  assert.equal(usageCostUsd({ input_tokens: 10, cost_usd: 0.25 }), 0.25);
  assert.equal(usageCostUsd(null), 0);
  assert.equal(usageCostUsd({ input_tokens: 0, output_tokens: 0 }), 0);
  assert.equal(usageCostUsd({ input_tokens: 10, output_tokens: 1 }), null);
  assert.equal(usageCostUsd({ input_tokens: 10, cost_usd: null }), null);
});

test('addUsage sums cost_usd, and one unknown component makes the whole sum unknown', () => {
  const a = addUsage(null, { input_tokens: 10, output_tokens: 1, cost_usd: 0.5 });
  const b = addUsage(a, { input_tokens: 20, output_tokens: 2, cost_usd: 0.25 });
  assert.equal(b.cost_usd, 0.75);
  assert.equal(b.input_tokens, 30);
  assert.equal(addUsage(b, { input_tokens: 5, output_tokens: 1 }).cost_usd, null);
  assert.equal(sumUsageCost({ cost_usd: 1 }, { input_tokens: 0 }), 1);
});

test('a map-reduce pass carries the SUM of its calls\' own prices, not a re-pricing of its token total', async () => {
  const BIG = { input_tokens: 200_000, output_tokens: 1_000, prompt_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
  const stub = {
    responses: {
      parse: async (params) => {
        const name = params?.text?.format?.name;
        if (name.startsWith('map_')) return { status: 'completed', output: [], usage: BIG, output_parsed: { pass_name: 'cost', quick_fix_warnings: [], summary: 'ok', findings: [] } };
        throw new Error(`unexpected schemaName: ${name}`);
      },
    },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'per-request-cost-'));
  const files = [0, 1, 2].map((i) => { const p = path.join(dir, `u${i}.mjs`); fs.writeFileSync(p, `export const u${i} = ${i};\n`); return p; });
  try {
    const out = await runMapReducePass(stub, files, 'cost', (unit, i, total, label) => ({ system: 's', messages: [{ role: 'user', content: label }] }), 1);
    const each = costOf({ input_tokens: 200_000, output_tokens: 1_000, cached_tokens: 0, reasoning_tokens: 0 }, out.model);
    const units = out.unitsAttempted;
    assert.ok(units >= 2, `expected a multi-unit map, got ${units}`);
    assert.equal(out.usage.input_tokens, units * 200_000);
    if (each == null) {
      assert.equal(out.usage.cost_usd, null, 'an unpriced model stays an honest unknown');
    } else {
      assert.ok(Math.abs(out.usage.cost_usd - units * each) < 1e-9, `pass cost ${out.usage.cost_usd} != ${units} x ${each}`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});

test('runCostUsd: a run total is per-request; one unpriceable pass is an honest null, never repriced at the audit model', async () => {
  const { runCostUsd } = await import('../scripts/lib/robustness.mjs');
  assert.equal(runCostUsd([{ usage: { cost_usd: 1.5, input_tokens: 10 } }, { usage: { cost_usd: 2, input_tokens: 10 } }]), 3.5);
  // One pass priced, another with tokens but no price (an unpriced model) -> null, not a fallback figure.
  assert.equal(runCostUsd([{ usage: { cost_usd: 1.5, input_tokens: 10 } }, { usage: { cost_usd: null, input_tokens: 10 } }]), null);
  // No pass carries the field at all (older tooling) -> undefined, so the caller may use the legacy aggregate price.
  assert.equal(runCostUsd([{ usage: { input_tokens: 10 } }]), undefined);
  assert.equal(runCostUsd([]), undefined);
});
