/**
 * @fileoverview Reading provider replies for the gateway (docs/plans/ces-benchmark.md §2.5): token usage, stream events,
 * and the removal of key values. Needs only the repo's one reader of Google token counts; both are copied into the container.
 *
 * @module scripts/lib/ces-benchmark/replies
 */
import { normalizeGeminiUsage } from '../gemini-usage.mjs';

export const set = (v) => v !== undefined && v !== null;
export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const list = (v) => (Array.isArray(v) ? v : []);
const count = (v) => (Number.isFinite(v) && v >= 0 ? v : null);

function errorOutcome(error) {
  const code = Number(error?.code);
  if (code === 429 || code >= 500) return 'provider-failure';
  const text = `${error?.type ?? ''} ${error?.code ?? ''} ${error?.status ?? ''}`.trim();
  const theirs = /overloaded|rate_limit|api_error|server|timeout|unavailable|internal|exhausted|deadline/i;
  return !text || theirs.test(text) ? 'provider-failure' : 'rejected';
}

/** Collects usage, the served model, the final event and any error from reply events (or one whole JSON reply). */
export function usageReader(provider, stream, longCache) {
  const seen = { usage: null, served: null, final: false, error: null, broken: false, delta: false };
  let googleUsage = null;
  const merge = (usage) => {
    if (!isObject(usage)) return;
    seen.usage = { ...seen.usage, ...Object.fromEntries(Object.entries(usage).filter(([, v]) => set(v))) };
  };
  const readers = {
    anthropic(e) {
      if (e.type === 'error') seen.error = errorOutcome(e.error);
      if (e.type === 'message_start') { seen.served = e.message?.model ?? null; merge(e.message?.usage); }
      if (e.type === 'message_delta') { seen.delta = true; merge(e.usage); }
      if (e.type === 'message_stop') seen.final = true;
      if (e.type === 'message') { seen.served = e.model ?? null; merge(e.usage); seen.final = true; seen.delta = true; }
    },
    openai(e) {
      if (e.type === 'error' || (!e.type && e.error)) seen.error = errorOutcome(e.error ?? { code: e.code });
      const whole = e.object === 'response' ? e : null;
      const done = ['response.completed', 'response.incomplete', 'response.failed'].includes(e.type);
      const response = whole ?? e.response;
      if (response?.model) seen.served = response.model;
      if (!whole && !done) return;
      seen.final = true;
      merge(response?.usage);
      if (e.type === 'response.failed' || response?.status === 'failed') seen.error = errorOutcome(response?.error);
    },
    google(e) {
      if (e.error) seen.error = errorOutcome(e.error);
      if (e.modelVersion) seen.served = e.modelVersion;
      // Every chunk carries a cumulative figure, so the last one wins whole.
      if (e.usageMetadata) googleUsage = e.usageMetadata;
      seen.usage = googleUsage;
      if (list(e.candidates).some((c) => c?.finishReason) || e.promptFeedback?.blockReason) seen.final = true;
    },
  };
  const tokens = () => {
    const u = seen.usage;
    if (!u || seen.broken || !seen.final) return null;
    if (provider === 'google') {
      const billed = normalizeGeminiUsage(googleUsage);
      if (billed.usageMissing) return null;   // charged as the full reservation
      const cached = count(u.cachedContentTokenCount) ?? 0;
      return {
        input: billed.input_tokens - cached + (count(u.toolUsePromptTokenCount) ?? 0), cacheRead: cached, cacheWrite5m: 0, cacheWrite1h: 0,
        output: billed.output_tokens,
      };
    }
    const input = count(u.input_tokens);
    const output = count(u.output_tokens);
    if (input === null || output === null) return null;
    if (provider === 'openai') {
      const details = u.input_tokens_details ?? {};
      const cached = count(details.cached_tokens) ?? 0;
      const split = details.cache_write_tokens_details;
      const written = count(details.cache_write_tokens) ?? 0;
      const short = split ? count(split.ttl_30m_tokens) ?? 0 : (longCache ? 0 : written);
      const long = split ? count(split.ttl_12h_tokens) ?? 0 : (longCache ? written : 0);
      const rest = Math.max(0, written - short - long);
      return {
        input: input - cached - short - long - rest, cacheRead: cached,
        cacheWrite5m: short + (longCache ? 0 : rest), cacheWrite1h: long + (longCache ? rest : 0), output,
      };
    }
    if (stream && !seen.delta) return null;
    const short = count(u.cache_creation?.ephemeral_5m_input_tokens) ?? 0;
    const long = count(u.cache_creation?.ephemeral_1h_input_tokens) ?? 0;
    const rest = Math.max(0, (count(u.cache_creation_input_tokens) ?? 0) - short - long);
    return {
      input, cacheRead: count(u.cache_read_input_tokens) ?? 0,
      cacheWrite5m: short + (longCache ? 0 : rest), cacheWrite1h: long + (longCache ? rest : 0), output,
    };
  };
  return { seen, tokens, event: (e) => { if (isObject(e)) readers[provider](e); } };
}

/** Server-sent events: chunks may split lines and multibyte characters; `data` may span several lines. */
export function sseParser(onData) {
  const decoder = new TextDecoder();
  let pending = '';
  let data = [];
  const line = (text) => {
    if (text === '') {
      if (data.length) onData(data.join('\n'));
      data = [];
    } else if (text.startsWith('data:')) data.push(text.slice(text[5] === ' ' ? 6 : 5));
  };
  const lines = () => {
    // A trailing CR is held back: its LF may be in the next chunk.
    const parts = pending.split(/\r\n|\n|\r(?!$)/);
    pending = parts.pop();
    parts.forEach(line);
  };
  return {
    push(chunk) { pending += decoder.decode(chunk, { stream: true }); lines(); },
    end() {
      pending += decoder.decode();
      lines();
      line(pending.replace(/\r$/, ''));
      line('');
    },
  };
}

/** Replace key values in a byte stream; bytes are held back only while they could be the start of a key. */
export function scrubber(secrets) {
  const needles = secrets.map((s) => Buffer.from(s));
  let held = Buffer.alloc(0);
  return {
    push(chunk) {
      let buf = held.length ? Buffer.concat([held, chunk]) : chunk;
      for (const needle of needles) {
        for (let at = buf.indexOf(needle); at >= 0; at = buf.indexOf(needle)) {
          buf = Buffer.concat([buf.subarray(0, at), Buffer.from('[key]'), buf.subarray(at + needle.length)]);
        }
      }
      let keep = 0;
      for (const needle of needles) {
        for (let n = Math.min(needle.length - 1, buf.length); n > keep; n--) {
          if (buf.subarray(buf.length - n).equals(needle.subarray(0, n))) keep = n;
        }
      }
      held = buf.subarray(buf.length - keep);
      return buf.subarray(0, buf.length - keep);
    },
    rest: () => held,
  };
}
