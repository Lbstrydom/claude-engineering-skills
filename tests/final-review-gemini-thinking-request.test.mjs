/**
 * Exp 10 item 2: production `gemini-4-argon` at effort `medium` reported 0 thinking tokens. The request is the first suspect, so
 * this asserts the EMITTED request (not the config table): the Gemini transport sends `thinkingConfig.thinkingBudget` for the
 * configured effort, and `usageMetadata.thoughtsTokenCount` flows into `thinking_tokens` without being added to output twice.
 * That the budget reaches the API is established here; that Argon ignores budgets <= 8192 is the model's behaviour (experiment 10
 * section 1.3: the same raw call, same budget, 0 thoughts at 4096/8192 and 326-833 at >= 12000).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REVIEW_TRANSPORTS, GEMINI_THINKING_BUDGET_BY_EFFORT } from '../scripts/lib/final-review/transport.mjs';
import { finalReviewConfig } from '../scripts/lib/config.mjs';

function stubClient(usageMetadata) {
  const seen = [];
  return {
    seen,
    models: {
      async generateContentStream(params) {
        seen.push(params);
        return (async function* () { yield { text: '{}', usageMetadata, candidates: [{ finishReason: 'STOP' }] }; })();
      },
    },
  };
}

test('the Gemini request carries the effort-mapped thinkingBudget', async () => {
  const client = stubClient({ promptTokenCount: 100, candidatesTokenCount: 10, thoughtsTokenCount: 40 });
  const r = await REVIEW_TRANSPORTS.gemini(client, { model: 'gemini-4-argon', maxTokens: 1000, systemPrompt: 's', userPrompt: 'u', jsonSchema: {}, signal: undefined });
  const budget = client.seen[0].config.thinkingConfig.thinkingBudget;
  assert.equal(budget, GEMINI_THINKING_BUDGET_BY_EFFORT[finalReviewConfig.reasoningEffort]);
  assert.equal(GEMINI_THINKING_BUDGET_BY_EFFORT.medium, 8192, 'control: the medium mapping the production gate runs at');
  assert.equal(r.usage.output_tokens, 50, 'output is BILLED output: candidates + thoughts, once');
  assert.equal(r.usage.thinking_tokens, 40, 'thinking_tokens is the share within it');
});
