/**
 * AIO-3: under tool_choice:'auto' the anthropic final-review transport sometimes got an end_turn answer in prose with no submit_review
 * call. That threw (correct) but nothing retried it, and the message blamed CLAUDE_BACKEND=cli although every client is pinned to sdk.
 * Now: the error is marked `noToolCall`, the message no longer asserts a cli cause, and runReviewWithRetry retries ONCE with the tool call forced.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { REVIEW_TRANSPORTS, forcedToolOptions } from '../scripts/lib/final-review/transport.mjs';
import { ANTHROPIC_REVIEW_TOOL_NAME } from '../scripts/lib/final-review/output-schemas.mjs';

const prose = { content: [{ type: 'text', text: 'Here is my review in prose.' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 7 } };
const called = (input) => ({ content: [{ type: 'tool_use', name: ANTHROPIC_REVIEW_TOOL_NAME, input }], stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 7 } });
const mkClient = (responses) => { const seen = []; return { seen, messages: { create: async (req) => { seen.push(req); return responses.shift(); } } }; };
const args = (extra = {}) => ({ model: 'm', maxTokens: 100, systemPrompt: 's', userPrompt: 'u', toolSchema: { type: 'object', properties: {} }, signal: undefined, ...extra });

describe('anthropic transport: a prose-only answer under tool_choice:auto', () => {
  it('throws an error marked noToolCall, billed, and does not blame the cli backend', async () => {
    const client = mkClient([prose]);
    await assert.rejects(REVIEW_TRANSPORTS.anthropic(client, args()), (err) => {
      assert.equal(err.noToolCall, true);
      assert.equal(err.usage.output_tokens, 7);
      assert.match(err.message, /stop_reason: end_turn/);
      assert.doesNotMatch(err.message, /Under CLAUDE_BACKEND=cli/);
      return true;
    });
    assert.deepEqual(client.seen[0].tool_choice, { type: 'auto' });
  });

  it('with forceToolChoice the request forces the named tool, and a tool call is accepted', async () => {
    const client = mkClient([called({ verdict: 'APPROVE' })]);
    const r = await REVIEW_TRANSPORTS.anthropic(client, args({ model: 'claude-opus-4-1', forceToolChoice: true }));
    assert.deepEqual(client.seen[0].tool_choice, { type: 'tool', name: ANTHROPIC_REVIEW_TOOL_NAME });
    assert.match(r.text, /APPROVE/);
  });
});

describe('forced retry is model-aware (report 28ec4e27: Opus 5.5 400s on a forced tool_choice)', () => {
  it('a model that cannot be forced never gets tool_choice tool/any; it gets auto + strict tool + instruction', async () => {
    for (const model of ['claude-opus-5-5', 'claude-fable-5-1', 'unknown-azure-deployment']) {
      const client = mkClient([called({ verdict: 'APPROVE' })]);
      const r = await REVIEW_TRANSPORTS.anthropic(client, args({ model, forceToolChoice: true }));
      const req = client.seen[0];
      assert.deepEqual(req.tool_choice, { type: 'auto' }, model);
      assert.equal(req.tools[0].strict, true, model);
      assert.match(req.system, /calling the submit_review tool exactly once/, model);
      assert.match(r.text, /APPROVE/);
    }
  });

  it('a forcible model still gets the forced named tool on the retry', async () => {
    const client = mkClient([called({ verdict: 'APPROVE' })]);
    await REVIEW_TRANSPORTS.anthropic(client, args({ model: 'claude-opus-4-1', forceToolChoice: true }));
    assert.deepEqual(client.seen[0].tool_choice, { type: 'tool', name: ANTHROPIC_REVIEW_TOOL_NAME });
    assert.equal(client.seen[0].tools[0].strict, undefined);
  });
});

describe('only a completed prose answer is marked retryable', () => {
  for (const stop of ['refusal', 'max_tokens']) {
    it(`stop_reason ${stop} is not noToolCall, and the full retry path makes a single call`, async () => {
      const resp = { ...prose, stop_reason: stop };
      await assert.rejects(REVIEW_TRANSPORTS.anthropic(mkClient([resp]), args()), (err) => err.noToolCall === false && /no submit_review tool call/.test(err.message));
      assert.equal(forcedToolOptions({ noToolCall: false }, {}), null);
    });
  }
});

describe('forcedToolOptions', () => {
  it('forces once, for a noToolCall error only', () => {
    assert.deepEqual(forcedToolOptions({ noToolCall: true }, { envelopeScope: 'full' }), { envelopeScope: 'full', forceToolChoice: true });
    assert.equal(forcedToolOptions({ noToolCall: true }, { forceToolChoice: true }), null, 'already forced: no further retry');
    assert.equal(forcedToolOptions(new Error('Unterminated string'), {}), null);
    assert.equal(forcedToolOptions(null, {}), null);
  });
});

describe('runReviewWithRetry wiring (injected client, no network)', () => {
  const review = { verdict: 'APPROVE', deliberation_quality: { claude_bias_detected: false, gpt_false_positive_count: 0, deliberation_was_fair: true, quality_summary: 'fine' }, new_findings: [], wrongly_dismissed: [], over_engineering_flags: [], architectural_coherence: 'Strong', overall_reasoning: 'fine' };
  const run = async (client) => {
    const { runReviewWithRetry } = await import('../scripts/gemini-review.mjs');
    const t = JSON.stringify({ mode: 'code', rounds: [], changed_files: [], code_files: [], resolutions: [] });
    return runReviewWithRetry('claude-opus', client, '# plan\n', t, '', 'code', 'claude-opus-4-1');
  };

  it('a prose-only first answer is retried ONCE with the tool call forced, and the retry result is returned', async () => {
    const client = mkClient([prose, called(review)]);
    const r = await run(client);
    assert.equal(client.seen.length, 2);
    assert.deepEqual(client.seen[0].tool_choice, { type: 'auto' });
    assert.deepEqual(client.seen[1].tool_choice, { type: 'tool', name: ANTHROPIC_REVIEW_TOOL_NAME });
    assert.equal(r.result.verdict, 'APPROVE');
    assert.equal(r.usage.input_tokens, 10, 'both attempts billed, summed exactly');
    assert.equal(r.usage.output_tokens, 14);
  });

  it('two prose-only answers stop after the forced attempt: the error surfaces, no third call', async () => {
    const client = mkClient([prose, prose, prose]);
    await assert.rejects(run(client), (e) => e.noToolCall === true);
    assert.equal(client.seen.length, 2);
  });
});
