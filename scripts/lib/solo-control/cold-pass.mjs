/**
 * @fileoverview The cold-diff generation pass: its output contract, prompt, retries and per-provider calls.
 *
 * @module scripts/lib/solo-control/cold-pass
 */
import { ShadowPassSchema } from '../audit-shadow.mjs';
import { z } from 'zod';
import { ProducerFindingSchema } from '../schemas.mjs';
import { PASS_PROMPTS } from '../prompt-seeds.mjs';
import { REASONING_TIERS, clampToSchema, parseJsonLoose } from './cold-pass-support.mjs';
import { budgetStopMiss, isClientTimeout, retryOn429, timedOutCeiling, usageComplete } from './cell-guards.mjs';
import { coldPassOutcome } from './hardening-guards.mjs';
import { log } from '../cli-io.mjs';
import { assertEgressSafe } from '../sensitive-egress-gate.mjs';

// ── Sonnet cold-diff pass ────────────────────────────────────────────────────

/** JSON-output contract — placed LAST in the USER turn (not the system prompt), so
 * `system` stays byte-identical to what the arms' passes receive (PASS_PROMPTS[pass])
 * for fairness. The agentic `claude -p` CLI defaults to conversational markdown, so
 * the directive must be forceful and final to force raw JSON (empirically Sonnet-5
 * emits a table otherwise). Validated against ColdPassSchema (below) — the arms'
 * ShadowPassSchema with the round-2-only `is_reopened` defaulted, since a cold
 * arm is round 1 by construction. Every key the model MUST supply is named here;
 * the test derives that set from the emitted schema and checks it. */
export const JSON_CONTRACT = [
  'CRITICAL OUTPUT REQUIREMENT: Respond with a SINGLE raw JSON object and NOTHING else —',
  'no markdown, no tables, no code fences, no prose before or after. Your entire response',
  'must be valid JSON parseable by JSON.parse. Begin your response with { immediately.',
  'Schema: {"findings":[{"id":string,"severity":"HIGH"|"MEDIUM"|"LOW","category":string,',
  '"section":"file or code section","detail":"what is wrong and why","risk":"what breaks if unfixed",',
  '"recommendation":"a sustainable fix, not a band-aid","is_quick_fix":boolean,"is_mechanical":boolean,',
  '"importance":"important"|"nit","pre_existing":boolean,"newly_reachable":boolean,',
  '"principle":"which engineering principle","classification":{"sonarType":"BUG"|"VULNERABILITY"|"CODE_SMELL"|"SECURITY_HOTSPOT",',
  '"effort":"TRIVIAL"|"EASY"|"MEDIUM"|"MAJOR"|"CRITICAL","sourceKind":"MODEL","sourceName":"solo-control"}}],"summary":string}',
  'Return {"findings":[],"summary":"..."} if the diff is clean for this concern. Max 50 findings.',
  // Field budgets MATCH the A/B/C arms\' schema (they conform natively via enforced structured',
  // output). State each point COMPLETELY but CONCISELY within budget — do not pad, and do not',
  // run past it and get cut off: detail ≤600 chars, risk ≤500, recommendation ≤600, category ≤80,',
  // section ≤120, principle ≤150, summary ≤1000. Put the WHAT + WHERE first so the point is whole.',
  'Field limits (write a complete point within each — the arms use the same budget): detail ≤600 chars, '
    + 'risk ≤500, recommendation ≤600, category ≤80, section ≤120, principle ≤150, summary ≤1000. '
    + 'Lead each field with the essential point (what is wrong + where) so it is self-contained.',
].join('\n');

/**
 * The schema a COLD pass's free-JSON reply is validated against. It is
 * ShadowPassSchema with ONE difference: `is_reopened` defaults to `false`
 * instead of being required. That field's own contract says "ROUND 2+ ONLY …
 * FALSE on round 1", and a cold arm is round 1 by construction — the value is
 * a structural fact of the arm, not something to ask the model for. The
 * apparatus arms get it filled by enforced structured output (GPT
 * zodTextFormat / Gemini responseSchema / Claude tool-use) and always write
 * `false` there too, so the two paths agree on the value; they differ only in
 * WHO writes it.
 *
 * Why this exists (measured 2026-09-21, exp-5 Phase 3 launch): `is_reopened`
 * became required on ProducerFindingSchema on 2026-08-14 (ffbfdaa5), AFTER the
 * cold path and its prose JSON_CONTRACT were written. Nothing type-checks a
 * prose contract against a Zod schema, so from that day every cold finding
 * failed `expected boolean, received undefined` and every cold cell landed as
 * `conformance-miss` with 0 findings — a state completion.mjs deliberately
 * counts as COMPLETE ("a real, countable outcome of the model"). Arms C and E
 * would have scored as "found nothing" and cost as "unknown" (usage was also
 * dropped on a miss). The AGENTS.md prose↔code seam rule, verbatim: "a prompt
 * that names a field is a claim about a contract you have not checked."
 * `tests/solo-control-dispatch.test.mjs` now derives the model-supplied key
 * set from the EMITTED schema (`z.toJSONSchema(…, {io:'input'}).required`)
 * and asserts JSON_CONTRACT names each one, so the next required field added
 * to ProducerFindingSchema fails a test instead of silently zeroing an arm.
 */
export const ColdPassSchema = ShadowPassSchema.extend({
  findings: z.array(ProducerFindingSchema.extend({ is_reopened: z.boolean().default(false) })).max(50),
});

/** Sum two usage records (either may be null) — one cell's cost is the cost of
 * EVERY attempt it took, including a first attempt whose reply did not parse.
 * The provider billed that attempt; dropping it under-reports $/diff, the
 * experiment's primary axis. Returns null only when neither attempt produced a
 * response (nothing was billed, nothing is fabricated). */
export function sumUsage(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return { input_tokens: (a.input_tokens || 0) + (b.input_tokens || 0), output_tokens: (a.output_tokens || 0) + (b.output_tokens || 0) };
}

/**
 * The ONE cold-pass prompt builder — exp-5's fairness axis for Arms B/C/D
 * (anthropic, via runPass) vs Arm E (deepseek, via runDeepseekPass) rests on
 * these two functions sending IDENTICAL text for the same (passName, diff),
 * so this is factored out rather than duplicated: a structural guarantee, not
 * a copy-paste hope. Mirrors audit-shadow.mjs::runStage's per-pass prompt
 * shape (system = PASS_PROMPTS[pass], user = task + code + JSON contract).
 * @returns {{system: string, user: string}}
 */
export function buildColdPassPrompt(passName, diff) {
  const system = PASS_PROMPTS[passName] || `Audit the code for ${passName} issues.`;
  const user = [
    `## Task\nAudit the code CHANGE below for the "${passName}" concern.`,
    `## Diff\n${diff}`,
    JSON_CONTRACT,
  ].join('\n\n');
  return { system, user };
}

/** A 4xx other than 429/408 will fail identically on the second attempt — retrying it only repeats a doomed (and, for 402, billed-or-refused) call. */
export const isPermanentClientError = (err) => { const s = Number(err?.status ?? err?.statusCode ?? err?.error?.status); return s >= 400 && s < 500 && s !== 429; }; // the project rule (classifyLlmError): no 4xx retry except 429

export const JSON_RETRY_SUFFIX = '\n\nYour previous reply was not valid JSON. Reply with ONLY the JSON object.';

/** Run one audit pass with the author model over the cold diff, minus the
 * reservation/cost machinery (offline, uncapped — this is a bounded 20-call
 * batch, not the live spend path). See buildColdPassPrompt for the shared
 * prompt shape. `reasoningEffort` null ⇒ omit `output_config` entirely (the
 * API default, `high`) so the pre-exp-5 solo-control:catchup request body
 * stays byte-identical. */
export async function runPass(client, model, passName, diff, { reasoningEffort = null, beforeRetry = null } = {}) {
  const { system, user } = buildColdPassPrompt(passName, diff);
  const maxTokens = reasoningEffort ? REASONING_TIERS.anthropic[reasoningEffort] : 8000;
  let lastErr = null;
  let gotReply = false; // did ANY attempt return a reply? none ⇒ a provider error, not a conformance miss
  let usageMissing = false; // a reply that reported no usage: the summed usage would be PARTIAL — null (unmeasured) beats a low price
  let usage = null; // accumulated over BOTH attempts — see sumUsage
  let timedOut = null; // worst case of the attempts that timed out: sent, maybe billed, never measured
  const late = () => (timedOut ? { timedOutUsage: timedOut, ...(usageMissing ? { replyWithoutUsage: true } : {}) } : {});
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt === 2 && beforeRetry?.(usageMissing ? null : usage, gotReply && usageMissing, timedOut)) return budgetStopMiss(usageMissing ? null : usage, { replyWithoutUsage: usageMissing, ...late() }); // the retry is a SECOND paid call: re-check the budget with the first attempt's cost
    let resp;
    try {
      const params = {
        model, max_tokens: maxTokens, system,
        messages: [{ role: 'user', content: attempt === 1 ? user : user + JSON_RETRY_SUFFIX }],
      };
      // No `temperature`: Claude 4.7+ 400s on any non-default value, API 2026-10-21 removes it
      // everywhere (checked 2026-11-01); --repeats relies on stochastic decoding (samplingDegenerate).
      if (reasoningEffort) params.output_config = { effort: reasoningEffort };
      resp = await retryOn429(() => client.messages.create(params, { timeoutMs: 300000, maxRetries: 0 })); // an SDK retry would hide a billed timeout
    } catch (err) {
      // A provider/backend failure on ONE pass must NOT crash the whole run —
      // degrade to a conformance miss (0 findings) and move on.
      lastErr = (err?.message || String(err)).slice(0, 160);
      if (isClientTimeout(err)) timedOut = sumUsage(timedOut, timedOutCeiling(system + user + JSON_RETRY_SUFFIX, maxTokens));
      if (isPermanentClientError(err)) break;
      continue;
    }
    gotReply = true;
    if (!usageComplete(resp.usage, 'input_tokens', 'output_tokens')) usageMissing = true;
    usage = sumUsage(usage, resp.usage || null);
    const text = Array.isArray(resp.content) ? resp.content.map((c) => c.text || '').join('') : '';
    const parsed = clampToSchema(parseJsonLoose(text));
    const check = ColdPassSchema.safeParse(parsed);
    if (check.success) {
      return { findings: check.data.findings, usage: usageMissing ? null : usage, rawText: text, ...late() };
    }
    lastErr = check.error?.issues?.map((i) => i.message).join('; ') || 'unparseable';
  }
  // usage is kept: a miss still billed every attempt that returned a reply.
  return coldPassMiss(passName, lastErr, gotReply, usageMissing ? null : usage, late());
}

/** The terminal return of a cold pass that never produced conformant JSON — a REPLY that did not conform is a
 * conformance miss (counted, scored as the model's outcome); NO reply is a provider error (the cell is unmeasured). */
export function coldPassMiss(passName, lastErr, gotReply, usage, extra) {
  const outcome = coldPassOutcome({ gotReply, conformant: false });
  log(`      ! pass ${passName} ${outcome === 'provider-error' ? `got no reply (${lastErr}) — cell UNMEASURED` : `produced no conformant JSON (${lastErr}) — recorded 0 findings`}`);
  return { findings: [], usage, rawText: null, ...extra, ...(outcome === 'provider-error' ? { providerError: true } : { conformanceMiss: true }) };
}

/**
 * DeepSeek's exp-5 Arm-E counterpart to runPass — deliberately mirrors it
 * (buildColdPassPrompt, loose JSON parse, 2-attempt retry, no schema-forcing)
 * rather than the OSS-structured-output shape runOssPass/runGeminiPass use,
 * so a comparison against cold Sonnet/Opus (Arms B/C/D) isolates the MODEL as
 * the only variable — neither arm gets provider-enforced structured output as
 * an assist the other lacks. Captures `system_fingerprint` (DeepSeek-only;
 * absent from Anthropic's response) for the alias-drift pin (plan §2/§8):
 * `deepseek-flash` is an unversioned alias and could silently start serving a
 * different snapshot mid-run.
 *
 * No `temperature` parameter, deliberately: `deepseek-flash` runs in thinking
 * mode (on by default), and DeepSeek documents that thinking mode ignores
 * `temperature` without error. Sending it would put a value in the manifest
 * the provider never honoured. The ×3 union's sample variance comes from the
 * model's own stochastic decoding, and cmdRun's existing samplingDegenerate
 * guard is what verifies the repeats actually differed.
 * @param {import('openai').OpenAI} client - createOpenAIClient({oss:{baseURL,apiKey}}) pointed at DeepSeek
 */
export async function runDeepseekPass(client, model, passName, diff, { reasoningEffort = null, beforeRetry = null } = {}) {
  // Thinking is on by default at `high`; a null tier leaves the provider default
  // in place but still sets the documented 64K ceiling (max_tokens spans
  // reasoning + answer — an 8K cap would truncate the chain of thought).
  return runChatCompletionsPass(client, model, passName, diff, {
    label: 'deepseek', beforeRetry, maxTokens: REASONING_TIERS.deepseek[reasoningEffort ?? 'high'],
    extraParams: reasoningEffort ? { thinking: { type: 'enabled', reasoning_effort: reasoningEffort } } : {},
    textOf: (resp) => resp.choices?.[0]?.message?.content || '', fingerprinted: true,
  });
}

/** The text of a Mistral reply. `message.content` is an ARRAY of `{type:'thinking'}` and `{type:'text'}` blocks (a plain string is
 * accepted too): ONLY the text blocks are the answer — the thinking blocks are the chain of thought, never parsed as one. */
export function mistralText(resp) {
  const content = resp?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
}

/**
 * Experiment 12's arm M: Mistral 5 Flash reached directly, mirroring runDeepseekPass — the same prompt (buildColdPassPrompt),
 * loose JSON parse, 2-attempt retry, egress gate and usage accounting, and no provider-enforced structured output, so the model
 * is the only variable. Differences, each forced by the provider: the reply is a content-block array (see mistralText); reasoning
 * spends output tokens, so `max_tokens` is the generous REASONING_TIERS.mistral.default (4000 was measured to return nothing);
 * no `reasoning_effort` is sent (an effort the manifest names must be one the provider is known to honour), no `temperature`, and
 * no fingerprint pin (the reply carries no `system_fingerprint`; the id is an unversioned alias — a stated limit, not a pin).
 * A reply with thinking blocks but no text block is a conformance miss (the model answered nothing), never an empty success.
 * @param {import('openai').OpenAI} client - createOpenAIClient({oss:{baseURL,apiKey}}) pointed at Mistral
 */
export async function runMistralPass(client, model, passName, diff, { beforeRetry = null } = {}) {
  return runChatCompletionsPass(client, model, passName, diff, {
    label: 'mistral', beforeRetry, maxTokens: REASONING_TIERS.mistral.default, extraParams: {}, textOf: mistralText, fingerprinted: false,
  });
}

/** The OpenAI-compatible cold pass both direct-API arms share (one body, so the retry/usage/budget rules cannot drift apart). */
async function runChatCompletionsPass(client, model, passName, diff, { label, beforeRetry, maxTokens, extraParams, textOf, fingerprinted }) {
  const { system, user } = buildColdPassPrompt(passName, diff);
  let lastErr = null;
  let lastFingerprint = null;
  let gotReply = false; // see runPass
  let usageMissing = false;
  let usage = null; // accumulated over BOTH attempts — see sumUsage
  let timedOut = null; // see runPass
  const fp = () => (fingerprinted ? { systemFingerprint: lastFingerprint } : {});
  const late = () => (timedOut ? { timedOutUsage: timedOut, ...(usageMissing ? { replyWithoutUsage: true } : {}) } : {});
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt === 2 && beforeRetry?.(usageMissing ? null : usage, gotReply && usageMissing, timedOut)) return budgetStopMiss(usageMissing ? null : usage, { ...fp(), replyWithoutUsage: usageMissing, ...late() });
    let resp;
    const messages = [
      { role: 'system', content: system },
      { role: 'user', content: attempt === 1 ? user : user + JSON_RETRY_SUFFIX },
    ];
    assertEgressSafe(messages, { label: `${label}:${passName}` });
    try {
      resp = await retryOn429(() => client.chat.completions.create({ model, max_tokens: maxTokens, messages, ...extraParams }, { maxRetries: 0 })); // see runPass
    } catch (err) {
      lastErr = (err?.error?.message || err?.message || String(err)).slice(0, 160);
      if (isClientTimeout(err)) timedOut = sumUsage(timedOut, timedOutCeiling(system + user + JSON_RETRY_SUFFIX, maxTokens));
      if (isPermanentClientError(err)) break;
      continue;
    }
    gotReply = true;
    if (!usageComplete(resp.usage, 'prompt_tokens', 'completion_tokens')) usageMissing = true;
    if (fingerprinted) lastFingerprint = resp.system_fingerprint || null;
    const u = resp.usage || null;
    usage = sumUsage(usage, u ? { input_tokens: u.prompt_tokens ?? 0, output_tokens: u.completion_tokens ?? 0 } : null);
    const text = textOf(resp);
    const parsed = clampToSchema(parseJsonLoose(text));
    const check = ColdPassSchema.safeParse(parsed);
    if (check.success) {
      return { findings: check.data.findings, usage: usageMissing ? null : usage, rawText: text, ...fp(), ...late() };
    }
    lastErr = text ? (check.error?.issues?.map((i) => i.message).join('; ') || 'unparseable') : 'reply carried no answer text (thinking only, or empty)';
  }
  return coldPassMiss(passName, lastErr, gotReply, usageMissing ? null : usage, { ...fp(), ...late() });
}
