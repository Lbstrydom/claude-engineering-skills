/**
 * @fileoverview Normalization layer between a resolved route and an actual
 * provider call, for genuinely single-call structured tasks — adjudicator
 * Tier-C T/F extraction, auditor Tier-C defect-localization extraction, and
 * blind-judge grading calls. NOT used for auditor Tier A/B generation (see
 * arm-generation.mjs, Phase 3 — a single structured call cannot match the
 * production baseline's 5-pass ensemble).
 *
 * Azure routing (implementation H6 fix, CRITICAL): an `azure-deployment`
 * candidate's traffic must reach the SPECIFIC deployment named by
 * `route.deploymentId`, via the Azure-hosted endpoint — never the public
 * provider API, and never the repo's own PRODUCTION deployment (which is a
 * different deployment than the model-eval candidate being evaluated). Both
 * `createOpenAIClient`'s `options.azure` snapshot-injection seam and
 * `createAnthropicClient`'s explicit `baseURL` are used to target the
 * candidate's own deployment, never the ambient production one.
 *
 * Plan: docs/plans/model-swap-eval-harness.md — File-Level Plan Phase 1.
 *
 * @module scripts/lib/model-eval/provider-adapter
 */

import { geminiClientOptions, geminiRequestConfig } from '../gemini-client.mjs';
import { z } from 'zod';
import { createOpenAIClient } from '../openai-client.mjs';
import { createAnthropicClient } from '../anthropic-client.mjs';
import { azureConfig, auditShadowConfig } from '../config.mjs';
import { assertEgressSafe } from '../sensitive-egress-gate.mjs';
import { findSensitivePathMentions, EgressGateError } from './egress-path-scan.mjs';
import { zodToGeminiSchema } from '../schemas.mjs';
import { normalizeGeminiUsage } from '../gemini-usage.mjs';
import { TIER_C_MAX_OUTPUT_TOKENS } from '../comparison/controls.mjs';

export class MalformedProviderOutputError extends Error {
  constructor(message) { super(message); this.name = 'MalformedProviderOutputError'; }
}

// ── Dial application — pure, exported for direct testing (no network) ──────
// Each mutates the given request-body/config object in place per §2.5's
// capability matrix and returns the honoredDials booleans for THIS transport.
// Extracted from the invoke* functions below so "assert the emitted request"
// tests don't need a real (or mocked) SDK client — this repo's own lesson
// (AGENTS.md: "assert the emitted request, not the client config").

function applyOpenAIDials(requestBody, dials) {
  const honoredDials = {};
  if (dials?.reasoningEffort !== undefined) { requestBody.reasoning = { effort: dials.reasoningEffort }; honoredDials.reasoningEffort = true; }
  if (dials?.temperature !== undefined) { requestBody.temperature = dials.temperature; honoredDials.temperature = true; }
  if (dials?.maxOutputTokens !== undefined) { requestBody.max_output_tokens = dials.maxOutputTokens; honoredDials.maxOutputTokens = true; }
  return honoredDials;
}

/**
 * Gemini-gate round-2 H2/M2 fix — OpenRouter routes a bare model id across
 * ~26 unpinned backends with differing capabilities (AGENTS.md's own
 * documented gotcha: "always send provider:{require_parameters,sort} +
 * reasoning:{effort}" — unpinned runs fail at random, reading as model
 * flakiness). Before dial-forwarding existed, no dial ever reached this
 * branch, so the missing pin was inert; forwarding `reasoning`/`temperature`
 * now makes it a real risk. Mutates `requestBody.provider` ONLY when
 * `route.provider === 'oss'` AND at least one dial was actually forwarded —
 * matches `oss-structured-output.mjs`'s own established convention
 * (`providerPreferences`, sent "only when explicitly given, so every
 * existing caller's request body stays byte-identical"). `sort` is
 * deliberately omitted — a cost/quality preference this plan has no stated
 * opinion on.
 */
function applyOssProviderPin(requestBody, route, honoredDials) {
  if (route.provider === 'oss' && Object.keys(honoredDials).length > 0) {
    requestBody.provider = { require_parameters: true };
  }
}

function applyAnthropicDials(requestBody, dials) {
  const honoredDials = {};
  if (dials?.reasoningEffort !== undefined) honoredDials.reasoningEffort = false; // no native equivalent
  if (dials?.maxOutputTokens !== undefined) { requestBody.max_tokens = dials.maxOutputTokens; honoredDials.maxOutputTokens = true; }
  // Never forwarded: Claude 4.7+ models reject any non-default sampling value
  // with a 400, and API version 2026-10-21 removes `temperature`/`top_p`/`top_k`
  // from Messages requests on every model (checked 2026-11-01). Reported as an
  // unhonored dial, the same shape as reasoningEffort above. Supersedes the
  // round-5 H3 check, which forwarded values in Anthropic's then-range [0, 1]
  // (narrower than OpenAI/Gemini's) and refused > 1 rather than risk a live 4xx.
  if (dials?.temperature !== undefined) honoredDials.temperature = false;
  return honoredDials;
}

function applyGeminiDials(config, dials) {
  const honoredDials = {};
  if (dials?.reasoningEffort !== undefined) honoredDials.reasoningEffort = false; // no native equivalent
  if (dials?.temperature !== undefined) { config.temperature = dials.temperature; honoredDials.temperature = true; }
  if (dials?.maxOutputTokens !== undefined) { config.maxOutputTokens = dials.maxOutputTokens; honoredDials.maxOutputTokens = true; }
  return honoredDials;
}

/**
 * @param {{route: object, messages: Array<{role:string, content:string}>,
 *   schema: import('zod').ZodType, signal?: AbortSignal,
 *   dials?: {reasoningEffort?: string, temperature?: number, maxOutputTokens?: number}}} args
 * @returns {Promise<{data: object, raw: object, usage: object, honoredDials: object}>}
 */
export async function invokeStructured({ route, messages, schema, signal, dials }) {
  // Implementation H7 fix — final defense-in-depth egress check at the
  // actual provider-call boundary. structured-extractor.mjs already gates
  // upstream via prepareModelEvalPayloadForEgress, but provider-adapter.mjs
  // is a standalone module a FUTURE caller (e.g. Cluster B's blind-judge.mjs)
  // could call directly — this boundary must not trust that every caller
  // remembered to gate upstream.
  // Round-12 audit H6 fix — assertEgressSafe only scans for secret-SHAPED
  // CONTENT; it never classified sensitive PATHS the way
  // prepareModelEvalPayloadForEgress does upstream. A caller reaching this
  // function directly (bypassing that upstream gate) got only half the
  // protection. Apply the same path-token scan here too — the true final
  // boundary, not just "part of the pipeline."
  for (const m of messages) {
    assertEgressSafe(m.content, { label: `model-eval-provider:${route.provider}` });
    const sensitivePaths = findSensitivePathMentions(m.content);
    if (sensitivePaths.length > 0) {
      // Round-14 audit M11 fix — EgressGateError (not a plain Error) so this
      // failure is classified consistently with structured-extractor.mjs's
      // upstream egress-gate failures.
      throw new EgressGateError(`invokeStructured: refusing to send message containing sensitive path mention(s): ${sensitivePaths.join(', ')}`);
    }
  }

  const transport = route.transport;
  if (transport === 'openai-compatible') {
    return invokeOpenAICompatible({ route, messages, schema, signal, dials });
  }
  if (transport === 'native-anthropic') {
    return invokeNativeAnthropic({ route, messages, schema, signal, dials });
  }
  if (transport === 'native-gemini') {
    return invokeNativeGemini({ route, messages, schema, signal, dials });
  }
  throw new Error(`invokeStructured: unsupported transport "${transport}"`);
}

async function invokeOpenAICompatible({ route, messages, schema, signal, dials }) {
  const { zodTextFormat } = await import('openai/helpers/zod');
  let client, model;
  if (route.provider === 'azure') {
    if (!azureConfig.active) throw new Error('invokeStructured: route.provider is "azure" but the Azure work profile is not active (AZURE_OPENAI_ENDPOINT unset)');
    // Target THIS candidate's deployment, never the ambient production
    // AZURE_OPENAI_GPT_DEPLOYMENT — options.azure fully overrides the
    // snapshot createOpenAIClient reads.
    client = await createOpenAIClient({ purpose: 'gpt', azure: { ...azureConfig, gptDeployment: route.deploymentId } });
    model = route.deploymentId;
  } else if (route.provider === 'oss') {
    client = await createOpenAIClient({ oss: resolveOssClientConfig() });
    model = route.resolvedModel;
  } else {
    // Round-7 audit H3 fix (CRITICAL) — createOpenAIClient falls back to the
    // AMBIENT azureConfig singleton whenever options.azure is omitted
    // (`const cfg = options.azure || azureConfig`). route.provider==='openai'
    // means resolveCandidateRoute already decided this candidate is a PUBLIC
    // route; when this harness runs from the Azure work-profile repo (the
    // plan's own "must run identically in both repos" requirement), the
    // ambient Azure profile being active would otherwise silently redirect
    // this "public baseline" candidate's traffic to the repo's OWN
    // production Azure GPT deployment — the exact class of bug the round-1
    // H6 CRITICAL fix closed for azure-deployment routes, reopened here for
    // the plain-openai branch. Explicitly force the public path so
    // route.provider is the sole authority, never ambient env state.
    client = await createOpenAIClient({ purpose: 'gpt', azure: { active: false } });
    model = route.resolvedModel;
  }
  // Dial forwarding (auditor-controls-execution-wiring.md §2.5) — OpenAI's
  // Responses API accepts all three natively. `reasoningEffort`'s exact
  // param shape (`reasoning: {effort}` vs a flat `reasoning_effort`) is
  // flagged uncertain by the plan itself (Gemini-gate round-1 G3) — this
  // implementation uses the nested Responses-API form; verify against the
  // installed `openai` package's types if a live run rejects it.
  const requestBody = { model, input: messages, text: { format: zodTextFormat(schema, 'result') } };
  const honoredDials = applyOpenAIDials(requestBody, dials);
  applyOssProviderPin(requestBody, route, honoredDials);

  // Implementation M8/M12 fix — `signal` is SDK request OPTIONS, not a body
  // field; the OpenAI SDK's second .parse() argument is where it belongs.
  const resp = await client.responses.parse(requestBody, { signal });
  // Implementation H5 fix — an incomplete/refused response or an absent
  // parsed payload must not masquerade as success; other transports already
  // validate (schema.parse() throws on malformed JSON), this path must too.
  if (resp.status === 'incomplete' || !resp.output_parsed) {
    throw new MalformedProviderOutputError(`invokeOpenAICompatible: no parsed output (status=${resp.status || 'unknown'}, refusal=${resp.output?.[0]?.content?.[0]?.type === 'refusal'})`);
  }
  return { data: schema.parse(resp.output_parsed), raw: resp, usage: resp.usage || null, honoredDials };
}

async function invokeNativeAnthropic({ route, messages, schema, signal, dials }) {
  let client, model;
  if (route.provider === 'azure') {
    if (!azureConfig.active || !azureConfig.claudeRoute) {
      throw new Error('invokeStructured: route.provider is "azure" but Azure Anthropic routing is not configured (AZURE_OPENAI_ENDPOINT unset)');
    }
    // The route (not a bare baseURL) is what pairs the endpoint with its own
    // credential and auth header.
    client = await createAnthropicClient({ backend: 'sdk', azureRoute: azureConfig.claudeRoute });
    model = route.deploymentId;
  } else {
    // `azureRoute: null` is the EXPLICIT public opt-out. Since 2026-08-30 an
    // OMITTED route adopts the environment's own Azure route when the work
    // profile is active; here the caller has already chosen a non-azure route,
    // so a bare call on an Azure machine would silently redirect a public-provider
    // arm onto the tenant's Claude and mis-attribute the comparison.
    client = await createAnthropicClient({ backend: 'sdk', azureRoute: null });
    model = route.resolvedModel;
  }
  // `backend: 'sdk'` on BOTH routes, never the ambient CLAUDE_BACKEND. The cli
  // backend sends only {model, max_tokens, system, messages} through `claude -p`
  // and cannot enforce max_tokens, so the dials below would be dropped while
  // `honoredDials` still reported them applied, and the request measured would
  // not be the API request being evaluated. (The Azure route was already
  // coerced to sdk by its baseURL; the public route was not.)
  const jsonSchema = JSON.stringify(z.toJSONSchema(schema));
  const system = [
    messages.find((m) => m.role === 'system')?.content,
    `Respond with ONLY a single JSON object matching this schema, no prose: ${jsonSchema}`,
  ].filter(Boolean).join('\n\n');
  const userMessages = messages.filter((m) => m.role !== 'system');

  // Dial forwarding (§2.5) — no native reasoningEffort equivalent, and
  // `temperature` is never sent (see applyAnthropicDials: current Claude
  // models 400 on it). Both report honoredDials false. `maxOutputTokens` defaults to the shared ceiling when absent, or is
  // overridden by applyAnthropicDials when present.
  const requestBody = { model, max_tokens: TIER_C_MAX_OUTPUT_TOKENS, system, messages: userMessages };
  const honoredDials = applyAnthropicDials(requestBody, dials);

  // Implementation M8/M12 fix — signal is Anthropic SDK request OPTIONS
  // (second argument), not a body field.
  const resp = await client.messages.create(requestBody, { signal });
  const text = resp.content?.[0]?.text || '';
  const data = schema.parse(JSON.parse(text));
  return { data, raw: resp, usage: resp.usage || null, honoredDials };
}

async function invokeNativeGemini({ route, messages, schema, signal, dials }) {
  if (route.provider === 'azure') {
    // No Azure-hosted Gemini transport exists in this codebase today —
    // fail closed rather than silently falling through to the public API
    // with Azure-intended candidate traffic.
    throw new Error('invokeStructured: no Azure-hosted Gemini transport exists — a google-lineage azure-deployment profile is unsupported');
  }
  const { GoogleGenAI } = await import('@google/genai');
  const client = new GoogleGenAI(geminiClientOptions());
  const system = messages.find((m) => m.role === 'system')?.content;
  const userText = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n\n');
  // Implementation M8/M12 fix — `signal` is not a top-level generateContent
  // param (unlike `responses.parse`/`messages.create`'s SDKs); cancellation
  // support for the Gemini transport is deferred rather than guessed at.
  void signal;
  // Dial forwarding (§2.5, round-5 H2 fix) — `config` is a FLAT object in
  // this SDK's actual usage (verified directly against this function, not a
  // `generationConfig` wrapper); temperature/maxOutputTokens are siblings of
  // systemInstruction/responseMimeType/responseSchema. No native
  // reasoningEffort equivalent, never forwarded.
  const config = {
    systemInstruction: system,
    responseMimeType: 'application/json',
    // Implementation H7 fix — this repo's existing zodToGeminiSchema is
    // the single source of truth for Zod-to-Gemini conversion (Gemini has
    // provider-specific JSON Schema restrictions a raw z.toJSONSchema()
    // doesn't account for); never a second, ad-hoc conversion path.
    responseSchema: zodToGeminiSchema(schema),
  };
  const honoredDials = applyGeminiDials(config, dials);
  const resp = await client.models.generateContent({
    model: route.resolvedModel,
    contents: userText,
    config: geminiRequestConfig(config),
  });
  const data = schema.parse(JSON.parse(resp.text));
  // Round-12 audit H5/M1 fix — Gemini's SDK reports usage as
  // resp.usageMetadata.{promptTokenCount,candidatesTokenCount} (camelCase,
  // GenAI-specific field names), which buildUsageEvent()/costFromUsage()
  // never recognized (they read input_tokens/output_tokens etc., the
  // OpenAI/Anthropic convention) — every Gemini call has been silently
  // tagged usageStatus:'missing' since that field was introduced. Normalize
  // to the canonical snake_case shape HERE, at the provider boundary, so
  // the generic cost layer stays provider-agnostic rather than needing to
  // learn every SDK's field-naming quirks.
  // Billed output now comes from the shared oracle (gemini-usage.mjs): the
  // normalisation above was right about the FIELD NAMES but still read
  // candidates alone, so it kept under-reporting thinking tokens that Google
  // bills at the output rate. `null` is preserved for the no-metadata case so
  // the cost layer's `usageStatus:'missing'` path is unchanged.
  const g = normalizeGeminiUsage(resp.usageMetadata);
  const usage = g.usageMissing
    ? null
    : { input_tokens: g.input_tokens, output_tokens: g.output_tokens, thinking_tokens: g.thinking_tokens, usageMissing: false };
  return { data, raw: resp, usage, honoredDials };
}

// Round-8b audit M6/M7 fix — config.mjs::auditShadowConfig is ALREADY the
// centralized, validated home for OpenRouter credentials (used by the
// model-A/B/C shadow harness); this function used to re-read
// OSS_BASE_URL/OPENROUTER_BASE_URL/OPENROUTER_API_KEY from process.env
// directly, a second unvalidated config path for the same two values.
// `OSS_BASE_URL` was checked nowhere else in the repo (dead override), so
// dropping it is not a behavior loss — auditShadowConfig.openrouterBaseUrl
// already carries a sensible default (https://openrouter.ai/api/v1).
function resolveOssClientConfig() {
  const { openrouterBaseUrl: baseURL, openrouterApiKey: apiKey } = auditShadowConfig;
  if (!baseURL || !apiKey) {
    throw new Error('provider-adapter: OSS route requires OPENROUTER_BASE_URL + OPENROUTER_API_KEY (config.mjs::auditShadowConfig)');
  }
  return { baseURL, apiKey };
}

// Exported for direct testing (mirrors arm-generation.mjs's own `_internals`
// pattern) — the three dial-application functions are pure and need no
// network mock to assert the emitted request shape.
export const _internals = { applyOpenAIDials, applyAnthropicDials, applyGeminiDials, applyOssProviderPin };
