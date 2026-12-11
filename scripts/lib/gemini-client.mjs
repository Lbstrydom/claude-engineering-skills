/**
 * @fileoverview The ONE set of constructor options for every Gemini
 * (`@google/genai`) client in this repo — above all, the API version.
 *
 * WHY THE VERSION IS PINNED HERE, not left to the SDK: synced tooling runs on
 * the CONSUMER's installed `@google/genai`, not ours. `@google/genai` 2.x
 * defaults to `v1beta`; 3.x defaults to `v1`, which 404s the `gemini-*-latest`
 * aliases and rejects `systemInstruction`. Measured 2026-11-27 in a consumer on
 * 3.6.1: the identical `generateContent` call failed on the default (`404 …
 * not found for API version v1`) and succeeded with `apiVersion: 'v1beta'` —
 * `/brainstorm`'s Gemini voice was dead there while this repo (2.24.0) stayed
 * green. Every call site in this repo was written against v1beta semantics, so
 * that is what every client asks for, whatever SDK major the consumer has.
 *
 * `tests/gemini-client-pinned.test.mjs` fails on any GoogleGenAI construction
 * that does not take its options from here.
 */
export const GEMINI_API_VERSION = 'v1beta';

/**
 * @param {object} [extra] extra GoogleGenAI options (an explicit `apiKey`
 *   overrides the env; `httpOptions` merge, but the API version stays pinned)
 * @returns {object}
 */
export function geminiClientOptions(extra = {}) {
  const { httpOptions, ...rest } = extra;
  return {
    apiKey: process.env.GEMINI_API_KEY,
    ...rest,
    httpOptions: { ...(httpOptions || {}), apiVersion: GEMINI_API_VERSION },
  };
}

/**
 * The request-body field that opts a call out of Gemini's paid cache writes.
 *
 * WHY OFF: from 2027-01-12 Gemini 4 bills every cache write at 1.25x the input
 * rate, and a write only pays back if the same prefix is read again within the
 * 5-minute TTL. Every Gemini call in this tooling is single-shot (a final
 * review, a brainstorm voice, a brief, an eval grade): a new prompt each time,
 * so a write is almost never read. OFF bills those tokens at 1.0x. Gemini 3 and
 * earlier ignore it (their caching is unchanged), and the API accepts it on both:
 * measured 2026-12-11 on gemini-4-neon, gemini-4-argon and gemini-3.8-flash, with
 * a misspelt field rejected 400 as the control that the field reaches the API.
 *
 * WHY extraBody, not the SDK's typed `config.cacheControl`: @google/genai 3.9
 * types that field as "not supported in Gemini platform" (Vertex only), and the
 * consumer's installed SDK may predate it. `httpOptions.extraBody` is merged into
 * the raw request body on every 3.x SDK, and per-request httpOptions are layered
 * over the client's, so the pinned API version survives.
 *
 * WHY per request, not on the client: a client-wide extraBody would also reach
 * embedContent and countTokens, which have no such field.
 */
export const GEMINI_CACHE_CONTROL = Object.freeze({ mode: 'OFF' });

/**
 * Wrap a generateContent / generateContentStream `config` so the call writes no
 * cache. Every such call in scripts/ goes through this
 * (tests/gemini-cache-write-off.test.mjs is the census).
 * @param {object} [config]
 * @returns {object} a new config; the input is not mutated
 */
export function geminiRequestConfig(config = {}) {
  const { httpOptions, ...rest } = config || {};
  return {
    ...rest,
    httpOptions: {
      ...(httpOptions || {}),
      extraBody: { ...(httpOptions?.extraBody || {}), cacheControl: { ...GEMINI_CACHE_CONTROL } },
    },
  };
}
