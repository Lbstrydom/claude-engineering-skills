/**
 * @fileoverview The only way out of the sealed CES benchmark rig (docs/plans/ces-benchmark.md §2.5): adds the real keys,
 * allows named hosts and paths only, reserves every paid call against a run cap and a stage cap before forwarding it,
 * and keeps the append-only call log that all cost figures come from.
 *
 * Dependency free (Node built-ins and prices.mjs): the two files are copied alone into a small container.
 * The control port listens on 127.0.0.1 only, so nothing outside the container can start a run or raise a cap.
 *
 * @module scripts/lib/ces-benchmark/gateway
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { priceFor, runEstimateUsd, strictBoundUsd, costOf } from './prices.mjs';

const PROVIDERS = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
  google: 'https://generativelanguage.googleapis.com',
};
const PACKAGE_HOSTS = ['pypi.org', 'files.pythonhosted.org'];
const MAX_BODY = 32 * 1024 * 1024;
const MAX_REPLY_PARSE = 64 * 1024 * 1024;
const MAX_OPEN = 64;
const DEFAULT_MAX_OUTPUT = 32000;
const EXTRA_TOKENS = { image: 5000, document: 100000 };
/** A packed document can hold far more text than its bytes show; no request can hold more than the largest context window. */
const STRICT_DOCUMENT_TOKENS = 1000000;
const EPSILON = 1e-9;
/** Statuses a provider does not bill when no usage comes back; so is a complete 5xx reply sent before any stream. */
const UNBILLED = new Set([400, 401, 403, 404, 413, 422, 429]);

// ── what is allowed ─────────────────────────────────────────────────────────

const ID = '[A-Za-z0-9_-][A-Za-z0-9._:-]*';
const ROUTES = {
  anthropic: [
    ['POST', /^\/v1\/messages$/, 'money'],
    ['POST', /^\/v1\/messages\/count_tokens$/, 'free'],
    ['GET', new RegExp(`^/v1/models(/${ID})?$`), 'free'],
  ],
  openai: [
    ['POST', /^\/v1\/responses$/, 'money'],
    ['GET', new RegExp(`^/v1/models(/${ID})?$`), 'free'],
  ],
  google: [
    ['POST', /^\/v1beta\/models\/([A-Za-z0-9_-][A-Za-z0-9._-]*):(?:generateContent|streamGenerateContent)$/, 'money'],
    ['POST', /^\/v1beta\/models\/([A-Za-z0-9_-][A-Za-z0-9._-]*):countTokens$/, 'free'],
    ['GET', new RegExp(`^/v1beta/models(/${ID})?$`), 'free'],
  ],
};

const set = (v) => v !== undefined && v !== null;
/** Request options refused per provider: each changes the price, or makes input or work the gateway cannot see. */
const DENIED = {
  anthropic: {
    speed: set, inference_geo: set, mcp_servers: set, container: set, fallbacks: set,
    service_tier: (v) => set(v) && v !== 'standard_only',
  },
  openai: {
    previous_response_id: set, conversation: set, prompt: set,
    background: (v) => set(v) && v !== false,
    service_tier: (v) => set(v) && v !== 'default' && v !== 'auto',
  },
  google: {
    cachedContent: set,
    serviceTier: (v) => set(v) && !/^(standard|service_tier_unspecified)$/i.test(String(v)),
  },
};

class Refusal extends Error {
  constructor(kind, detail) { super(detail); this.kind = kind; }
}
const refuse = (kind, detail) => { throw new Refusal(kind, detail); };
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);

// ── request shape (only typed content blocks are walked, never plain strings or tool-input JSON) ──

function addMedia(extra, kind) {
  extra.tokens += EXTRA_TOKENS[kind];
  if (kind === 'document') extra.strict = STRICT_DOCUMENT_TOKENS;
}

function walkAnthropic(content, extra) {
  for (const block of list(content)) {
    if (!isObject(block)) continue;
    if (set(block.file_id)) refuse('shape', 'a file given by id');
    const source = block.source;
    if (isObject(source)) {
      if (set(source.url) || set(source.file_id) || !['base64', 'text', 'content'].includes(source.type)) {
        refuse('shape', 'an image or document given by url or file id');
      }
      if (source.type === 'base64') addMedia(extra, block.type === 'document' ? 'document' : 'image');
      walkAnthropic(source.content, extra);
    }
    walkAnthropic(block.content, extra);
  }
}

function walkOpenAI(part, extra) {
  if (Array.isArray(part)) { for (const p of part) walkOpenAI(p, extra); return; }
  if (!isObject(part)) return;
  if (set(part.file_id) || set(part.file_url)) refuse('shape', 'a file or image given by id or url');
  if (set(part.image_url)) {
    const url = isObject(part.image_url) ? part.image_url.url : part.image_url;
    if (typeof url !== 'string' || !url.startsWith('data:')) refuse('shape', 'an image given by url');
    addMedia(extra, 'image');
  }
  if (set(part.file_data)) addMedia(extra, 'document');
  walkOpenAI(part.content, extra);
  walkOpenAI(part.output, extra);
}

function checkOpenAITools(tools) {
  for (const tool of list(tools)) {
    if (!isObject(tool) || !['function', 'custom'].includes(tool.type)) refuse('tool', `tool type ${tool?.type}`);
    checkOpenAITools(tool.tools);
  }
}

function walkGoogleParts(parts, extra) {
  for (const part of list(parts)) {
    if (!isObject(part)) continue;
    if (set(part.fileData) || set(part.file_data)) refuse('shape', 'a file given by uri');
    const inline = part.inlineData ?? part.inline_data;
    if (isObject(inline)) {
      const mime = String(inline.mimeType ?? inline.mime_type ?? '');
      addMedia(extra, mime.startsWith('image/') ? 'image' : 'document');
    }
    walkGoogleParts((part.functionResponse ?? part.function_response)?.parts, extra);
  }
}

function hasHourCache(value) {
  if (!value || typeof value !== 'object') return false;
  if (value.cache_control?.ttl === '1h') return true;
  return Object.values(value).some(hasHourCache);
}

function asksLongRetention(value) {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([k, v]) => (
    (['ttl', 'retention', 'prompt_cache_retention'].includes(k) && (v === '12h' || v === '24h')) || asksLongRetention(v)));
}

function outputLimit(holder, key) {
  if (!set(holder[key])) holder[key] = DEFAULT_MAX_OUTPUT;
  if (!Number.isInteger(holder[key]) || holder[key] <= 0) refuse('shape', `${key} is not a positive integer`);
  return holder[key];
}

function denied(provider, body) {
  for (const [key, bad] of Object.entries(DENIED[provider])) {
    if (Object.hasOwn(body, key) && bad(body[key])) refuse('shape', `${key} is not allowed`);
  }
}

/** Check one request and complete it in place. Returns what the money figures need. */
const SHAPERS = {
  anthropic(body, money, extra) {
    denied('anthropic', body);
    for (const tool of list(body.tools)) {
      const type = tool?.type;
      if (set(type) && type !== 'custom' && !/^(bash|text_editor|memory)_/.test(type)) refuse('tool', `tool type ${type}`);
    }
    walkAnthropic(body.system, extra);
    for (const message of list(body.messages)) walkAnthropic(message?.content, extra);
    if (!money) return {};
    body.service_tier = 'standard_only';
    const maxOutput = outputLimit(body, 'max_tokens');
    return { maxOutput, longCache: hasHourCache(body) || JSON.stringify(body).includes('"ttl":"1h"') };
  },
  openai(body, money, extra) {
    denied('openai', body);
    checkOpenAITools(body.tools);
    checkOpenAITools(body.tool_choice?.tools);
    for (const item of list(body.input)) {
      if (!isObject(item)) continue;
      const bareReference = !set(item.type) && set(item.id) && !set(item.role) && !set(item.content);
      if (item.type === 'item_reference' || bareReference) refuse('shape', 'an item given by reference');
      checkOpenAITools(item.tools);
      walkOpenAI(item, extra);
    }
    if (!money) return {};
    body.store = false;
    body.service_tier = 'default';
    // The provider may pick the 12-hour cache by itself, so the reservation always assumes that price.
    return { maxOutput: outputLimit(body, 'max_output_tokens'), longCache: asksLongRetention(body), dearCache: true };
  },
  google(body, money, extra) {
    // The Google API also accepts snake_case names, which would slip past every check below.
    const camelOnly = (obj) => {
      const odd = Object.keys(obj ?? {}).find((k) => k.includes('_'));
      if (odd) refuse('shape', `${odd}: use camelCase field names`);
    };
    for (const request of [body, body.generateContentRequest].filter(isObject)) {
      camelOnly(request);
      camelOnly(request.generationConfig);
      denied('google', request);
      for (const tool of list(request.tools).flat()) {
        const other = Object.keys(tool ?? {}).find((k) => k !== 'functionDeclarations');
        if (other) refuse('tool', `tool ${other}`);
      }
      const config = request.generationConfig;
      if (set(config?.candidateCount) && config.candidateCount !== 1) refuse('shape', 'more than one answer per call');
      for (const content of [request.contents, request.systemInstruction].flat()) walkGoogleParts(content?.parts, extra);
    }
    if (!money) return {};
    if (set(body.generationConfig) && !isObject(body.generationConfig)) refuse('shape', 'generationConfig is not an object');
    body.generationConfig ??= {};
    return { maxOutput: outputLimit(body.generationConfig, 'maxOutputTokens'), longCache: false };
  },
};

// ── reading usage out of replies ────────────────────────────────────────────

const count = (v) => (Number.isFinite(v) && v >= 0 ? v : null);

function errorOutcome(error) {
  const code = Number(error?.code);
  if (code === 429 || code >= 500) return 'provider-failure';
  const text = `${error?.type ?? ''} ${error?.code ?? ''} ${error?.status ?? ''}`.trim();
  const theirs = /overloaded|rate_limit|api_error|server|timeout|unavailable|internal|exhausted|deadline/i;
  return !text || theirs.test(text) ? 'provider-failure' : 'rejected';
}

/** Collects usage, the served model, the final event and any error from reply events (or one whole JSON reply). */
function usageReader(provider, stream, longCache) {
  const seen = { usage: null, served: null, final: false, error: null, broken: false, delta: false };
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
      if (isObject(e.usageMetadata)) seen.usage = e.usageMetadata;
      if (list(e.candidates).some((c) => c?.finishReason) || e.promptFeedback?.blockReason) seen.final = true;
    },
  };
  const tokens = () => {
    const u = seen.usage;
    if (!u || seen.broken || !seen.final) return null;
    if (provider === 'google') {
      const prompt = count(u.promptTokenCount);
      if (prompt === null) return null;
      const cached = count(u.cachedContentTokenCount) ?? 0;
      return {
        input: prompt - cached + (count(u.toolUsePromptTokenCount) ?? 0), cacheRead: cached, cacheWrite5m: 0, cacheWrite1h: 0,
        output: (count(u.candidatesTokenCount) ?? 0) + (count(u.thoughtsTokenCount) ?? 0),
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
function sseParser(onData) {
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
function scrubber(secrets) {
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

// ── the log ─────────────────────────────────────────────────────────────────

const CONTEXT = ['runId', 'stage', 'problem', 'side', 'attempt'];
const contextOf = (run) => Object.fromEntries(CONTEXT.map((k) => [k, run?.[k] ?? null]));

function parseLog(text) {
  const parts = text.split('\n');
  const tail = parts.pop();
  const lines = parts.filter((l) => l !== '').map((l, i) => {
    let value;
    try { value = JSON.parse(l); } catch { throw new Error(`call log: line ${i + 1} cannot be read`); }
    if (!isObject(value)) throw new Error(`call log: line ${i + 1} is not a record`);
    return value;
  });
  if (tail === '') return { lines, torn: null };
  try { return { lines: [...lines, JSON.parse(tail)], torn: null, unterminated: true }; } catch { return { lines, torn: tail }; }
}

/** Every record in the log. A half-written last line is left out and returned as `.torn` on the array. */
export function readCalls(logFile) {
  const { lines, torn } = parseLog(fs.readFileSync(logFile, 'utf8'));
  return Object.assign(lines, { torn });
}

/** One run's figures from log records. A reservation that was never settled counts in full. */
export function summarise(lines, { runId, attempt } = {}) {
  const mine = lines.filter((l) => l.runId === runId && (attempt === undefined || String(l.attempt) === String(attempt)));
  const open = new Map();
  const out = {
    runId, steps: 0, faults: [], stopped: false, chargedUsd: 0, measuredUsd: 0, unreadableChargedUsd: 0, refusedHosts: [],
  };
  let settled = 0;
  let measured = 0;
  for (const l of mine) {
    if (l.event === 'step-begin') out.steps = Math.max(out.steps, l.step);
    if (l.event === 'fault') out.faults.push(l.reason);
    if (l.event === 'refused' && l.kind === 'host' && !out.refusedHosts.includes(l.host)) out.refusedHosts.push(l.host);
    if (l.event === 'reserve') open.set(l.id, l.reservedUsd);
    if (l.event !== 'settle') continue;
    open.delete(l.id);
    settled++;
    out.chargedUsd += l.chargedUsd;
    if (l.measuredUsd === null) out.unreadableChargedUsd += l.chargedUsd;
    else { measured++; out.measuredUsd += l.measuredUsd; }
  }
  for (const reserved of open.values()) {
    out.chargedUsd += reserved;
    out.unreadableChargedUsd += reserved;
  }
  if (measured === 0 && settled + open.size > 0) out.measuredUsd = null;
  out.stopped = out.faults.length > 0;
  return out;
}

// ── the gateway ─────────────────────────────────────────────────────────────

const STRIPPED = new Set([
  'x-api-key', 'authorization', 'x-goog-api-key', 'cookie', 'host', 'connection', 'keep-alive', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'content-length', 'content-encoding', 'expect', 'forwarded', 'via', 'x-real-ip',
  'accept-encoding', 'openai-organization', 'openai-project',
]);
const forwardable = (name) => !STRIPPED.has(name) && !name.startsWith('x-forwarded-') && !name.startsWith('proxy-');
const AUTH = {
  anthropic: (key) => ({ 'x-api-key': key }),
  openai: (key) => ({ authorization: `Bearer ${key}` }),
  google: (key) => ({ 'x-goog-api-key': key }),
};

function errorBody(provider, status, message) {
  const text = `ces-bench: ${message}`;
  if (provider === 'anthropic') return { type: 'error', error: { type: 'invalid_request_error', message: text } };
  if (provider === 'google') return { error: { code: status, message: text, status: 'INVALID_ARGUMENT' } };
  return { error: { message: text, type: 'invalid_request_error', code: null, param: null } };
}

function sendJson(res, status, value) {
  if (res.headersSent || res.destroyed) return;
  const data = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': data.length });
  res.end(data);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
    });
    req.on('end', () => (size > limit ? reject(new Refusal('shape', 'request body too large')) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('caller hung up')));
  });
}

const appendDurably = (fd, line) => {
  const data = Buffer.from(line);
  for (let at = 0; at < data.length;) at += fs.writeSync(fd, data, at);
  fs.fsyncSync(fd);
};

/**
 * @param {object} opts keys `{anthropic,openai,google}`; providers: base URL overrides; logFile; listenHosts `{call}`;
 *   ports `{call,control}`; now, writeLine, connectDial are seams for tests.
 */
export function createGateway({
  keys, providers = {}, allowedProxyHosts = PACKAGE_HOSTS, logFile, now = Date.now,
  connectTimeoutMs = 15000, idleTimeoutMs = 600000, listenHosts = {}, ports = {},
  writeLine = appendDurably, connectDial = (host, port) => net.connect(port, host),
}) {
  const bases = { ...PROVIDERS, ...providers };
  const secrets = Object.values(keys).filter(Boolean);
  const hosts = new Set(allowedProxyHosts.map((h) => h.toLowerCase()));
  const clean = (text) => secrets.reduce((t, s) => t.replaceAll(s, '[key]'), String(text));
  const short = (text) => clean(text).slice(0, 200);

  // Totals are only ever built by `apply`, so a restart rebuilds exactly what a live gateway holds.
  const stages = new Map();
  const attempts = new Set();
  const runSpend = new Map();
  const reservations = new Map();
  const attemptKey = (l) => `${l.runId}\u0000${l.attempt}`;
  const stageOf = (name) => {
    if (!stages.has(name)) stages.set(name, { capUsd: null, chargedUsd: 0, stopped: null });
    return stages.get(name);
  };
  function apply(l) {
    if (l.event === 'run-start') {
      attempts.add(attemptKey(l));
      stageOf(l.stage).capUsd ??= l.stageCapUsd;
    } else if (l.event === 'reserve') {
      reservations.set(l.id, { stage: l.stage, key: attemptKey(l), reservedUsd: l.reservedUsd, strictUsd: l.strictUsd });
    } else if (l.event === 'settle') {
      reservations.delete(l.id);
      stageOf(l.stage).chargedUsd += l.chargedUsd;
      runSpend.set(attemptKey(l), (runSpend.get(attemptKey(l)) ?? 0) + l.chargedUsd);
    } else if (l.event === 'fault' && l.stageStop) stageOf(l.stage).stopped = l.reason;
  }
  const openSum = (pick, match) => [...reservations.values()].filter(match).reduce((sum, r) => sum + r[pick], 0);
  const runTotal = (r) => (runSpend.get(attemptKey(r)) ?? 0) + openSum('reservedUsd', (o) => o.key === attemptKey(r));
  const stageTotal = (name) => stageOf(name).chargedUsd + openSum('strictUsd', (o) => o.stage === name);

  // ── start: rebuild from the log ──
  let history = { lines: [], torn: null };
  if (fs.existsSync(logFile)) history = parseLog(fs.readFileSync(logFile, 'utf8'));
  history.lines.forEach(apply);
  const fd = fs.openSync(logFile, 'a');
  let broken = false;
  let run = null;

  /** Append one record durably. A failed write stops every later paid call (fail closed). */
  function write(event, context, fields = {}) {
    const record = { event, at: new Date(now()).toISOString(), ...contextOf(context), ...fields };
    const text = clean(JSON.stringify(record));
    try { writeLine(fd, `${text}\n`); } catch (error) {
      broken = true;
      process.stderr.write(`ces-bench gateway: log write failed (${error.code ?? 'error'})\n`);
      throw new Refusal('money', 'the call log cannot be written');
    }
    apply(JSON.parse(text));
    return record;
  }

  if (history.torn !== null) {
    // Cut the fragment off (kept beside the log) and persist the stop, so the next record starts on its own line.
    const bytes = fs.readFileSync(logFile);
    const whole = bytes.lastIndexOf('\n') + 1;
    fs.appendFileSync(`${logFile}.torn`, Buffer.concat([bytes.subarray(whole), Buffer.from('\n')]));
    fs.truncateSync(logFile, whole);
    const last = history.lines.findLast((l) => l.stage);
    write('fault', { stage: last?.stage ?? null }, { reason: 'torn-write', stageStop: true });
  } else if (history.unterminated) fs.appendFileSync(logFile, '\n');
  const stageStopped = (name) => stageOf(name).stopped ?? stages.get(null)?.stopped ?? null;
  const ended = new Set(history.lines.filter((l) => l.event === 'run-end').map(attemptKey));
  for (const start of history.lines.filter((l) => l.event === 'run-start' && !ended.has(attemptKey(l)))) {
    write('run-end', start, { crashed: true });
  }

  const open = new Set();
  let admitted = 0;
  const tunnels = new Set();

  function fault(target, reason, { stageStop = false } = {}) {
    target.stopped ??= reason;
    target.faults.push(reason);
    write('fault', target, { reason, ...(stageStop && { stageStop }) });
  }

  // ── forwarding ──

  /** Send one admitted call upstream, relay the reply, and settle its reservation exactly once. */
  function forward({ provider, req, res, path, body, money }) {
    let finished;
    const call = { done: new Promise((r) => { finished = r; }) };
    const base = new URL(bases[provider]);
    const secure = base.protocol === 'https:';
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => forwardable(name)));
    Object.assign(headers, AUTH[provider](keys[provider]), { 'accept-encoding': 'identity' });
    if (body) headers['content-length'] = body.length;
    const upstream = (secure ? https : http).request({
      protocol: base.protocol, hostname: base.hostname, port: base.port || (secure ? 443 : 80),
      method: req.method, path: base.pathname.replace(/\/$/, '') + path, headers, agent: false,
    });

    let connected = false;
    let over = false;
    let status = null;
    let reader = null;
    const connectTimer = setTimeout(() => upstream.destroy(new Error('connect timeout')), connectTimeoutMs);
    const onConnect = () => { connected = true; clearTimeout(connectTimer); upstream.setTimeout(idleTimeoutMs); };
    upstream.on('socket', (s) => {
      if (s.connecting) s.once(secure ? 'secureConnect' : 'connect', onConnect);
      else onConnect();
    });
    upstream.on('timeout', () => upstream.destroy(new Error('no answer')));

    function settle({ outcome, tokens = null, unbilled = false, reason }) {
      if (over) return;
      over = true;
      clearTimeout(connectTimer);
      open.delete(call);
      try {
        if (money) record({ outcome, tokens, unbilled, reason });
      } catch { /* the failed write has already marked the gateway broken */ } finally { finished(); }
    }

    function record({ outcome, tokens, unbilled, reason }) {
      const served = reader?.seen.served ?? null;
      const asked = money.model;
      const wrongModel = served !== null && served !== asked && served.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '') !== asked;
      const priced = wrongModel ? served : asked;
      const measuredUsd = unbilled ? 0 : costOf({ provider, model: priced, tokens });
      write('settle', money.run, {
        id: money.id, provider, requestedModel: asked, servedModel: served, step: money.step, tokens,
        reservedUsd: money.reservedUsd, chargedUsd: measuredUsd ?? money.strictUsd, measuredUsd, httpStatus: status,
        outcome, ...(reason && { reason }),
      });
      if (wrongModel) fault(money.run, 'served-model');
      if (measuredUsd !== null && measuredUsd > money.reservedUsd + EPSILON) {
        fault(money.run, 'over-estimate', { stageStop: true });
      }
    }

    /** The caller hung up, or the step or run is ending. */
    call.abort = (reason) => {
      if (over) return;
      if (reader?.seen.final && !reader.seen.error) settle({ outcome: 'ok', tokens: reader.tokens() });
      else settle({ outcome: 'client-closed', unbilled: !connected, reason });
      upstream.destroy();
      res.destroy();
    };
    res.on('close', () => { if (!res.writableFinished) call.abort('the caller hung up'); });

    function failed(reason) {
      if (over) return;
      settle({ outcome: 'provider-failure', unbilled: !connected, reason });
      if (res.headersSent) res.destroy();
      else sendJson(res, 502, errorBody(provider, 502, 'the provider could not be reached'));
    }
    upstream.on('error', (error) => failed(short(error.code ?? error.message)));

    upstream.on('response', (reply) => {
      status = reply.statusCode;
      const success = status >= 200 && status < 300;
      const stream = success && String(reply.headers['content-type']).includes('text/event-stream');
      reader = usageReader(provider, stream, money?.longCache ?? false);
      const feed = (text) => {
        if (text === '[DONE]') return;
        try { reader.event(JSON.parse(text)); } catch { reader.seen.broken = true; }
      };
      const sse = stream ? sseParser(feed) : null;
      const scrub = scrubber(secrets);
      let buffered = [];
      let size = 0;
      const out = {};
      for (const [name, value] of Object.entries(reply.headers)) {
        if (forwardable(name) && name !== 'set-cookie') out[name] = Array.isArray(value) ? value.map(clean) : clean(value);
      }
      res.writeHead(status, out);
      res.flushHeaders();
      reply.on('data', (chunk) => {
        if (sse) sse.push(chunk);
        else {
          size += chunk.length;
          if (size <= MAX_REPLY_PARSE) buffered.push(chunk);
        }
        if (!res.write(scrub.push(chunk))) { reply.pause(); res.once('drain', () => reply.resume()); }
      });
      const cut = () => { if (!reply.complete) failed('reply cut off'); };
      reply.on('aborted', cut);
      reply.on('error', cut);
      reply.on('close', cut);
      reply.on('end', () => {
        if (over) return;
        if (!reply.complete) { failed('reply cut off'); return; }
        if (sse) sse.end();
        else if (size <= MAX_REPLY_PARSE) {
          let value = null;
          try { value = JSON.parse(Buffer.concat(buffered).toString('utf8')); } catch { reader.seen.broken = true; }
          if (Array.isArray(value)) value.forEach((v) => reader.event(v));
          else if (value) reader.event(value);
        }
        buffered = [];
        settle(verdict(status, success, stream, reader));
        res.end(scrub.rest());
      });
    });

    open.add(call);
    upstream.end(body ?? undefined);
  }

  function verdict(status, success, stream, reader) {
    if (!success) {
      const theirs = status === 429 || status === 408 || status >= 500;
      const unbilled = !reader.seen.usage && (UNBILLED.has(status) || status >= 500);
      return { outcome: theirs ? 'provider-failure' : 'rejected', unbilled };
    }
    if (reader.seen.error) return { outcome: reader.seen.error, tokens: reader.tokens(), reason: 'error event' };
    if (reader.seen.broken && !stream) return { outcome: 'provider-failure', reason: 'reply cannot be read' };
    if (stream && !reader.seen.final) return { outcome: 'provider-failure', reason: 'stream ended before its final event' };
    return { outcome: 'ok', tokens: reader.tokens() };
  }

  // ── call port ──

  function refused(res, provider, refusal, fields = {}, status = 400) {
    try {
      write('refused', run, { kind: refusal.kind, provider, ...fields, detail: short(refusal.message) });
    } catch { /* already refusing */ }
    const message = refusal.kind === 'money' && !refusal.message.includes('log') ? 'spending limit reached' : refusal.message;
    sendJson(res, status, errorBody(provider, status, clean(message)));
  }

  async function providerCall(provider, rest, req, res) {
    const [rawPath, ...query] = rest.split('?');
    const fields = {};
    try {
      const odd = /[%\\;#]|\/\/|\/\.\.?(\/|$)/.test(rawPath);
      const route = !odd && ROUTES[provider].find(([method, re]) => method === req.method && re.test(rawPath));
      if (!route) refuse('path', `${req.method} ${rawPath} is not allowed`);
      const [, pattern, price] = route;
      const params = new URLSearchParams(query.join('?'));
      const kept = [['alt', 'sse'], ['beta', 'true']]
        .filter(([k, v]) => params.get(k) === v && provider === (k === 'alt' ? 'google' : 'anthropic'))
        .map(([k, v]) => `${k}=${v}`);
      const path = rawPath + (kept.length ? `?${kept.join('&')}` : '');
      if (admitted >= MAX_OPEN) return refused(res, provider, new Refusal('shape', 'too many open calls'), {}, 429);
      admitted++;
      res.on('close', () => { admitted--; });
      const [startedIn, startedAt] = [run, run?.stepSerial];
      const raw = req.method === 'POST' ? await readBody(req, MAX_BODY) : (req.resume(), null);

      // From here to the reservation nothing is awaited, so parallel calls cannot slip past a cap.
      if (!run) refuse('step', 'no run is active');
      if (run !== startedIn || run.stepSerial !== startedAt) refuse('late', 'the step this call began in has ended');
      const paid = price === 'money';
      if (paid && broken) refuse('money', 'the call log cannot be written');
      if (run.stopped || stageStopped(run.stage)) refuse('stopped', 'the run is stopped');
      if (paid && (!run.open || run.closing)) {
        fault(run, 'call-outside-step');
        refuse('step', 'no step is open');
      }
      if (!raw) return forward({ provider, req, res, path, body: null, money: null });
      const encoding = req.headers['content-encoding'];
      if (encoding && encoding !== 'identity') refuse('shape', 'compressed request bodies are not allowed');
      let body;
      try { body = JSON.parse(raw.toString('utf8')); } catch { refuse('shape', 'the body is not valid JSON'); }
      if (!isObject(body)) refuse('shape', 'the body is not a JSON object');
      const model = provider === 'google' ? pattern.exec(rawPath)[1] : body.model;
      fields.model = typeof model === 'string' ? short(model) : null;
      const extra = { tokens: 0 };
      const { maxOutput, longCache, dearCache = longCache } = SHAPERS[provider](body, paid, extra);
      const data = Buffer.from(JSON.stringify(body));
      if (!paid) return forward({ provider, req, res, path, body: data, money: null });

      if (!priceFor(provider, model)) refuse('model', `no price for model ${fields.model}`);
      if (provider === 'google' && set(body.model) && String(body.model).replace(/^models\//, '') !== model) {
        refuse('model', 'the body names another model than the path');
      }
      const size = { provider, model, bodyBytes: data.length, maxOutput, longCache: dearCache, extraTokens: extra.tokens };
      const reservedUsd = runEstimateUsd(size);
      const strictUsd = strictBoundUsd({ ...size, extraTokens: Math.max(extra.tokens, extra.strict ?? 0) });
      if (runTotal(run) + reservedUsd > run.runCapUsd + EPSILON) refuse('money', 'run cap');
      if (stageTotal(run.stage) + strictUsd > run.stageCapUsd + EPSILON) refuse('money', 'stage cap');
      const id = randomUUID();
      write('reserve', run, { id, provider, model, step: run.step, reservedUsd, strictUsd });
      const money = { id, run, step: run.step, model, longCache, reservedUsd, strictUsd };
      return forward({ provider, req, res, path, body: data, money });
    } catch (error) {
      if (error instanceof Refusal) return refused(res, provider, error, fields);
      process.stderr.write(`ces-bench gateway: ${short(error.message)}\n`);
      return res.destroy();
    }
  }

  async function closeStep(target, result) {
    target.closing = true;
    const waiting = [...open];
    waiting.forEach((c) => c.abort('the step ended'));
    await Promise.all(waiting.map((c) => c.done));
    if (target.open) {
      write('step-end', target, {
        step: target.step, exitCode: result.exitCode ?? null, timeLimit: result.timeLimit ?? null,
        editedFiles: result.editedFiles ?? null,
      });
    }
    target.open = false;
    target.closing = false;
  }

  async function benchCall(action, req, res) {
    const answer = (status, message) => sendJson(res, status, { error: `ces-bench: ${message}` });
    let body;
    try { body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8') || '{}'); } catch { return answer(400, 'bad body'); }
    if (!isObject(body)) return answer(400, 'bad body');
    if (!run) return answer(409, 'no run is active');
    if (action === 'fault') {
      if (typeof body.reason !== 'string' || !body.reason) return answer(400, 'a reason is needed');
      fault(run, short(body.reason));
      return sendJson(res, 200, { stopped: true });
    }
    if (action === 'begin-step') {
      if (run.stopped) return answer(409, 'the run is stopped');
      if (run.open || run.closing || run.ending) return answer(409, 'a step is already open');
      if (body.retry === true && run.step === 0) return answer(409, 'there is no step to retry');
      const step = body.retry === true ? run.step : run.step + 1;
      write('step-begin', run, { step, retry: body.retry === true });
      Object.assign(run, { step, open: true, stepSerial: run.stepSerial + 1 });
      if (!run.started.has(step)) run.started.set(step, now());
      const remainingSeconds = Math.max(0, run.stepLimitSeconds - (now() - run.started.get(step)) / 1000);
      return sendJson(res, 200, { step, remainingSeconds });
    }
    if (!run.open || run.closing) return answer(409, 'no step is open');
    await closeStep(run, body);
    return sendJson(res, 200, { step: run?.step ?? null });
  }

  const callServer = http.createServer((req, res) => {
    const url = req.url;
    if (!url.startsWith('/')) {
      let host = null;
      try { host = new URL(url).hostname; } catch { /* logged without a host */ }
      return refused(res, 'openai', new Refusal('host', 'plain proxy requests are not allowed'), { host }, 403);
    }
    const [, name, rest = ''] = /^\/([^/?]*)(.*)$/.exec(url);
    const failed = (error) => {
      process.stderr.write(`ces-bench gateway: ${short(error.message)}\n`);
      sendJson(res, 500, { error: 'ces-bench: internal error' });
    };
    if (Object.hasOwn(ROUTES, name)) return providerCall(name, rest, req, res).catch(failed);
    const bench = req.method === 'POST' && name === 'bench' && /^\/(begin-step|end-step|fault)$/.exec(rest);
    if (bench) return benchCall(bench[1], req, res).catch(failed);
    return refused(res, 'openai', new Refusal('path', 'unknown path'), {}, 404);
  });

  callServer.on('connect', (req, client, head) => {
    client.on('error', () => client.destroy());
    const match = /^([A-Za-z0-9.-]+):443$/.exec(req.url);
    const host = match?.[1].toLowerCase();
    const deny = (status) => client.end(
      `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => client.destroy(),
    );
    if (!hosts.has(host) || tunnels.size >= MAX_OPEN) {
      try {
        write('refused', run, { kind: 'host', host: host ?? short(req.url), detail: 'CONNECT not allowed' });
      } catch { /* still refused */ }
      return deny('403 Forbidden');
    }
    const context = run;
    let bytes = 0;
    let up = false;
    const remote = connectDial(host, 443);
    tunnels.add(client);
    const timer = setTimeout(() => remote.destroy(new Error('connect timeout')), connectTimeoutMs);
    remote.once('connect', () => {
      up = true;
      clearTimeout(timer);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) remote.write(head);
      for (const s of [client, remote]) {
        s.setTimeout(idleTimeoutMs, () => s.destroy());
        s.on('data', (c) => { bytes += c.length; });
      }
      client.pipe(remote);
      remote.pipe(client);
    });
    remote.on('error', () => { if (up) client.destroy(); else deny('502 Bad Gateway'); });
    remote.on('close', () => { if (up) client.end(); });
    client.on('close', () => {
      clearTimeout(timer);
      remote.destroy();
      tunnels.delete(client);
      try { write('proxy', context, { host, bytes }); } catch { /* marked broken */ }
    });
  });

  // ── control port ──

  function startRun(body) {
    const text = ['runId', 'stage', 'problem', 'side'].every((k) => typeof body[k] === 'string' && body[k]);
    const amounts = ['runCapUsd', 'stageCapUsd', 'stepLimitSeconds'].every((k) => Number.isFinite(body[k]) && body[k] > 0);
    const attempt = Number.isInteger(body.attempt) || (typeof body.attempt === 'string' && body.attempt !== '');
    if (!text || !amounts || !attempt) return [400, { error: 'ces-bench: missing or bad run fields' }];
    const conflict = (message) => [409, { error: `ces-bench: ${message}` }];
    if (run) return conflict('a run is already active');
    if (broken) return conflict('the call log cannot be written');
    const stopped = stageStopped(body.stage);
    if (stopped) return conflict(`the stage is stopped (${stopped})`);
    if (attempts.has(attemptKey(body))) return conflict('this attempt is already in the log');
    const logged = stages.get(body.stage)?.capUsd;
    if (set(logged) && logged !== body.stageCapUsd) return conflict('the stage cap differs from the one logged');
    const next = {
      ...contextOf(body), runCapUsd: body.runCapUsd, stageCapUsd: body.stageCapUsd, stepLimitSeconds: body.stepLimitSeconds,
      step: 0, stepSerial: 0, open: false, closing: false, stopped: null, faults: [], started: new Map(),
    };
    write('run-start', next, {
      runCapUsd: next.runCapUsd, stageCapUsd: next.stageCapUsd, stepLimitSeconds: next.stepLimitSeconds,
    });
    run = next;
    return [200, { runId: run.runId }];
  }

  async function endRun() {
    const target = run;
    if (!target || target.ending) return [409, { error: 'ces-bench: no run is active' }];
    target.ending = true;
    await closeStep(target, {});
    target.closing = true;
    write('run-end', target, {});
    run = null;
    return [200, summarise(readCalls(logFile), target)];
  }

  const status = () => ({
    run: run && {
      ...contextOf(run), step: run.step, stepOpen: run.open, stopped: run.stopped, faults: run.faults,
      runCapUsd: run.runCapUsd, chargedUsd: runTotal(run),
    },
    openCalls: open.size,
    admittedCalls: admitted,
    broken,
    stages: Object.fromEntries([...stages].map(([name, s]) => (
      [name, { capUsd: s.capUsd, totalUsd: stageTotal(name), stopped: s.stopped }]))),
  });

  const controlServer = http.createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/status') return sendJson(res, 200, status());
      if (req.method === 'POST' && req.url === '/run/start') {
        const body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8'));
        return sendJson(res, ...startRun(isObject(body) ? body : {}));
      }
      if (req.method === 'POST' && req.url === '/run/end') return sendJson(res, ...(await endRun()));
      return sendJson(res, 404, { error: 'ces-bench: unknown control path' });
    } catch (error) {
      return sendJson(res, 400, { error: `ces-bench: ${short(error.message)}` });
    }
  });

  for (const server of [callServer, controlServer]) {
    server.headersTimeout = 30000;
    server.requestTimeout = 300000;
  }
  const listenOn = (server, port, host) => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  return {
    get callPort() { return callServer.address()?.port ?? null; },
    get controlPort() { return controlServer.address()?.port ?? null; },
    async listen() {
      await listenOn(callServer, ports.call ?? 0, listenHosts.call ?? '127.0.0.1');
      await listenOn(controlServer, ports.control ?? 0, '127.0.0.1');
    },
    async close() {
      const waiting = [...open];
      waiting.forEach((c) => c.abort('the gateway is closing'));
      await Promise.all(waiting.map((c) => c.done));
      const closed = [...tunnels].map((s) => new Promise((r) => { s.once('close', r); s.destroy(); }));
      await Promise.all(closed);
      for (const server of [callServer, controlServer]) {
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
      }
      fs.closeSync(fd);
    },
  };
}

// ── entry point ─────────────────────────────────────────────────────────────

/** Read the key file. Errors never quote its content. */
function readKeys(file) {
  if (!file) throw new Error('CES_BENCH_KEYS_FILE is not set');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) { throw new Error(`cannot read the key file (${error.code})`); }
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('the key file is not valid JSON'); }
  const names = Object.keys(PROVIDERS);
  if (!isObject(value) || Object.keys(value).some((k) => !names.includes(k))) {
    throw new Error(`the key file may hold only: ${names.join(', ')}`);
  }
  const missing = names.filter((n) => typeof value[n] !== 'string' || !value[n].trim());
  if (missing.length) throw new Error(`the key file has no usable key for: ${missing.join(', ')}`);
  return value;
}

/** Start from the environment (the container's command). `overrides` lets tests pick ports. */
export async function main(env = process.env, overrides = {}) {
  const logFile = env.CES_BENCH_LOG || '/data/calls.jsonl';
  const keys = readKeys(env.CES_BENCH_KEYS_FILE);
  let providers = {};
  if (env.CES_BENCH_PROVIDER_URLS) {
    providers = JSON.parse(env.CES_BENCH_PROVIDER_URLS);
    if (!isObject(providers) || Object.keys(providers).some((k) => !Object.hasOwn(PROVIDERS, k))) {
      throw new Error('CES_BENCH_PROVIDER_URLS must be an object of provider base URLs');
    }
  }
  const gateway = createGateway({
    keys, providers, logFile, listenHosts: { call: '0.0.0.0' }, ports: { call: 8080, control: 9090 }, ...overrides,
  });
  await gateway.listen();
  if (env.CES_BENCH_PROVIDER_URLS) {
    const record = { event: 'stub-providers', at: new Date().toISOString(), ...contextOf(null), providers: Object.keys(providers) };
    fs.appendFileSync(logFile, `${JSON.stringify(record)}\n`);
    process.stderr.write(`ces-bench gateway: STUB providers in use for ${record.providers.join(', ')}\n`);
  }
  process.stderr.write(`ces-bench gateway: calls on ${gateway.callPort}, control on 127.0.0.1:${gateway.controlPort}\n`);
  return gateway;
}

// `import.meta.main` is Node's own entry test (22.18+): no path comparison, so links cannot fool it.
if (import.meta.main) {
  if (process.argv.includes('--help')) {
    process.stderr.write('CES benchmark gateway. Env: CES_BENCH_KEYS_FILE, CES_BENCH_LOG, CES_BENCH_PROVIDER_URLS (stubs).\n');
  } else {
    main().then(
      (gateway) => process.once('SIGTERM', () => { gateway.close(); }),
      (error) => { process.stderr.write(`ces-bench gateway: ${error.message}\n`); process.exitCode = 1; },
    );
  }
}
