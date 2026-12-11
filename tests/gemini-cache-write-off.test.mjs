/**
 * Every Gemini generate call opts out of paid cache writes via
 * geminiRequestConfig() (lib/gemini-client.mjs says why). From 2027-01-12 a
 * Gemini 4 cache write bills at 1.25x input, and these calls are single-shot,
 * so a call that skips the helper silently pays 25% more on its input and
 * nothing fails. The census below is the only thing that would notice.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { geminiRequestConfig, GEMINI_CACHE_CONTROL } from '../scripts/lib/gemini-client.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPTS = path.join(ROOT, 'scripts');
const CALL = /\bmodels\s*\.\s*generateContent(?:Stream)?\s*\(/g;
const WRAP_ONE = /\bgeminiRequestConfig\s*\(/;

/** From an initializer's start to the end of its statement (bracket-balanced). */
function statementFrom(c, start) {
  let depth = 0;
  for (let i = start; i < c.length; i++) {
    const ch = c[i];
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) { if (--depth < 0) return c.slice(start, i); }
    else if (ch === ';' && depth === 0) return c.slice(start, i);
  }
  return c.slice(start);
}

/**
 * Blank string and template literal bodies, then strip comments, so neither a
 * docstring naming the call nor a quoted paren or comment delimiter is read as
 * syntax. A lexer, not a parser: it is enough for a census over this repo.
 */
function code(src) {
  let out = '', i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (ch === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; out += ' '; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      out += ch; i++;
      while (i < src.length && src[i] !== ch) { if (src[i] === '\\') i++; else if (src[i] === '\n' && ch !== '`') break; i++; }
      out += ch; i++; continue;
    }
    out += ch; i++;
  }
  return out;
}

/** The text of a call's argument list, from the opening paren to its match. */
function argSpan(c, open) {
  let depth = 0;
  for (let i = open; i < c.length; i++) {
    if (c[i] === '(') depth++;
    else if (c[i] === ')' && --depth === 0) return c.slice(open + 1, i);
  }
  return c.slice(open + 1);
}

/**
 * An inline request object must carry geminiRequestConfig( inside its own
 * argument list, so a second unwrapped call cannot hide behind another call's
 * wrap. A request passed by name (step-back's `req`, llm-wrappers' `request`,
 * cross-grade's `buildRequest(...)`) is built elsewhere in the file: those
 * are counted against the wraps NOT already used by inline calls.
 * @param {string} src
 * @returns {{calls:number, unwrapped:number}}
 */
export function censusOf(src) {
  const c = code(src);
  let calls = 0, unwrapped = 0;
  for (const m of c.matchAll(CALL)) {
    calls++;
    const arg = argSpan(c, m.index + m[0].length - 1).trim();
    if (arg.startsWith('{')) { if (!WRAP_ONE.test(arg)) unwrapped++; continue; }
    const name = (arg.match(/^[A-Za-z_$][\w$]*/) || [])[0];
    // The nearest definition BEFORE the call: a file may reuse the name.
    const defs = name ? [...c.slice(0, m.index).matchAll(new RegExp(`\\b${name}\\s*=(?!=)\\s*`, 'g'))] : [];
    const def = defs.at(-1);
    const body = def ? statementFrom(c, def.index + def[0].length) : '';
    if (!WRAP_ONE.test(body)) unwrapped++;
  }
  return { calls, unwrapped };
}

function* scriptFiles() {
  for (const rel of fs.readdirSync(SCRIPTS, { recursive: true })) {
    if (!/\.(mjs|js|cjs)$/.test(rel)) continue;
    if (rel.split(path.sep).includes('.claude-skills')) continue;
    const abs = path.join(SCRIPTS, rel);
    if (fs.statSync(abs).isFile()) yield { rel: rel.split(path.sep).join('/'), src: fs.readFileSync(abs, 'utf-8') };
  }
}

describe('geminiRequestConfig', () => {
  it('adds cacheControl OFF to the raw request body', () => {
    assert.deepEqual(geminiRequestConfig().httpOptions.extraBody, { cacheControl: { mode: 'OFF' } });
  });

  it('keeps every other config key and any existing httpOptions/extraBody', () => {
    const signal = new AbortController().signal;
    const input = { systemInstruction: 's', maxOutputTokens: 9, abortSignal: signal, httpOptions: { timeout: 5, extraBody: { keep: 1 } } };
    const out = geminiRequestConfig(input);
    assert.equal(out.systemInstruction, 's');
    assert.equal(out.maxOutputTokens, 9);
    assert.equal(out.abortSignal, signal);
    assert.equal(out.httpOptions.timeout, 5);
    assert.deepEqual(out.httpOptions.extraBody, { keep: 1, cacheControl: { mode: 'OFF' } });
    assert.deepEqual(input.httpOptions.extraBody, { keep: 1 }, 'input not mutated');
  });

  it('never sets apiVersion, so the client pin is not overridden per request', () => {
    assert.equal('apiVersion' in geminiRequestConfig({}).httpOptions, false);
  });

  it('cannot be weakened through the shared constant', () => {
    assert.throws(() => { GEMINI_CACHE_CONTROL.mode = 'ON'; });
  });
});

describe('every Gemini generate call opts out of cache writes', () => {
  it('no script calls generateContent / generateContentStream without geminiRequestConfig()', () => {
    const offenders = [];
    let calls = 0;
    for (const { rel, src } of scriptFiles()) {
      const n = censusOf(src);
      calls += n.calls;
      if (n.unwrapped > 0) offenders.push(`${rel}: ${n.unwrapped} of ${n.calls} generate call(s) without geminiRequestConfig()`);
    }
    // Vacuous-pass guard: 14 call sites when this was written (2026-12-11).
    assert.ok(calls >= 10, `census found only ${calls} generate calls; the walk is broken`);
    assert.deepEqual(offenders, []);
  });

  it('the census flags an unwrapped call (negative control)', () => {
    assert.deepEqual(censusOf("await ai.models.generateContent({ model, contents: 'x', config: {} });"), { calls: 1, unwrapped: 1 });
    assert.deepEqual(censusOf("// ai.models.generateContent(x) in a comment\n"), { calls: 0, unwrapped: 0 });
    assert.deepEqual(censusOf("ai.models.generateContentStream({ config: geminiRequestConfig({}) })"), { calls: 1, unwrapped: 0 });
    // Balanced totals, one call unwrapped: per-file counting would pass this.
    assert.deepEqual(censusOf("const x = geminiRequestConfig({});\nai.models.generateContent({ config: geminiRequestConfig({}) });\nai.models.generateContent({ config: {} });"), { calls: 2, unwrapped: 1 });
    // An unrelated wrap does not cover a named request built without one.
    assert.deepEqual(censusOf("const unused = geminiRequestConfig({});\nconst req = { config: {} };\nai.models.generateContent(req);"), { calls: 1, unwrapped: 1 });
    // Quoted parens and comment delimiters are not syntax.
    assert.deepEqual(censusOf("ai.models.generateContent({ contents: 'closing )', config: geminiRequestConfig({}) });"), { calls: 1, unwrapped: 0 });
    assert.deepEqual(censusOf("const a = '/*';\nai.models.generateContent({ config: {} });\nconst b = '*/';"), { calls: 1, unwrapped: 1 });
    // A builder function is traced to its body.
    assert.deepEqual(censusOf("const buildRequest = (p) => ({ config: geminiRequestConfig({}) });\nai.models.generateContent(buildRequest(p));"), { calls: 1, unwrapped: 0 });
    // A request passed by name is covered by a wrap where it is built.
    assert.deepEqual(censusOf("const req = { config: geminiRequestConfig({}) };\nai.models.generateContent(req);"), { calls: 1, unwrapped: 0 });
    assert.deepEqual(censusOf("const req = { config: {} };\nai.models.generateContent(req);"), { calls: 1, unwrapped: 1 });
  });
});

// What reaches the wire, not what the helper returns: the policy rides on the
// SDK merging per-request httpOptions.extraBody into the top-level body while
// keeping the client's pinned API version. Stub fetch, real SDK.
describe('the SDK sends cacheControl OFF on the wire', async () => {
  const { GoogleGenAI } = await import('@google/genai');
  const { geminiClientOptions } = await import('../scripts/lib/gemini-client.mjs');
  function capture(responseBody, contentType) {
    const seen = [];
    const fetch = async (url, init) => {
      seen.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(responseBody, { headers: { 'content-type': contentType } });
    };
    return { seen, ai: new GoogleGenAI(geminiClientOptions({ apiKey: 'test-key', httpOptions: { fetch } })) };
  }
  const reply = { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] };

  it('generateContent', async () => {
    const { seen, ai } = capture(JSON.stringify(reply), 'application/json');
    await ai.models.generateContent({ model: 'gemini-4-argon', contents: 'hi', config: geminiRequestConfig({ systemInstruction: 's', maxOutputTokens: 5 }) });
    assert.equal(seen.length, 1);
    assert.match(seen[0].url, /\/v1beta\/models\/gemini-4-argon:generateContent/);
    assert.deepEqual(seen[0].body.cacheControl, { mode: 'OFF' });
    assert.equal(seen[0].body.generationConfig.maxOutputTokens, 5);
    assert.ok(seen[0].body.systemInstruction, 'systemInstruction kept');
  });

  it('generateContentStream', async () => {
    const { seen, ai } = capture(`data: ${JSON.stringify(reply)}\n\n`, 'text/event-stream');
    const stream = await ai.models.generateContentStream({ model: 'gemini-4-argon', contents: 'hi', config: geminiRequestConfig({ maxOutputTokens: 5 }) });
    for await (const _ of stream) { /* drain */ }
    assert.equal(seen.length, 1);
    assert.match(seen[0].url, /\/v1beta\/models\/gemini-4-argon:streamGenerateContent/);
    assert.deepEqual(seen[0].body.cacheControl, { mode: 'OFF' });
  });

  it('negative control: without the helper no cacheControl is sent', async () => {
    const { seen, ai } = capture(JSON.stringify(reply), 'application/json');
    await ai.models.generateContent({ model: 'gemini-4-argon', contents: 'hi', config: { maxOutputTokens: 5 } });
    assert.equal('cacheControl' in seen[0].body, false);
  });
});
