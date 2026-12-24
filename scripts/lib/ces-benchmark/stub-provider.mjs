/**
 * @fileoverview Stand-in for the three model providers, used only by the free checks (Stage 0) of
 * docs/plans/ces-benchmark.md. It costs nothing and thinks nothing: the "model" plays back a script of shell commands,
 * and the two reviewers return the smallest answer their requested schema allows. Dependency free, because it is copied
 * alone into a container.
 *
 * Script file (CES_BENCH_STUB_SCRIPT), read again on every request:
 *   { "steps": [ ["shell command", {"status":503,"stay":true}, {"hang":true}, ...], ... ], "outputTokens": 100 }
 * One entry of `steps` per conversation, in the order the conversations first appear. Each command is sent as one Bash
 * tool call; when a step's list is used up the model says "done". `stay` keeps failing, `hang` never answers.
 *
 * @module scripts/lib/ces-benchmark/stub-provider
 */
import fs from 'node:fs';
import http from 'node:http';

const MAX_DEPTH = 12;
const JSON_TYPE = { 'content-type': 'application/json' };

/** The smallest value a JSON schema accepts: empty lists, first enum member, short strings. */
export function smallest(schema, root = schema, depth = 0) {
  if (!schema || depth > MAX_DEPTH) return null;
  if (schema.$ref) {
    const target = schema.$ref.replace(/^#\//, '').split('/').reduce((s, k) => s?.[k], root);
    return smallest(target, root, depth + 1);
  }
  if ('const' in schema) return schema.const;
  if (schema.enum) return schema.enum[0];
  const any = schema.anyOf ?? schema.oneOf;
  if (any) return any.some((s) => s.type === 'null') ? null : smallest(any[0], root, depth + 1);
  const type = String(Array.isArray(schema.type) ? schema.type[0] : schema.type ?? 'object').toLowerCase();
  if (type === 'object') {
    const out = {};
    for (const k of schema.required ?? Object.keys(schema.properties ?? {})) out[k] = smallest(schema.properties?.[k], root, depth + 1);
    return out;
  }
  if (type === 'array') return Array.from({ length: schema.minItems ?? 0 }, () => smallest(schema.items, root, depth + 1));
  if (type === 'string') return 'stub'.padEnd(schema.minLength ?? 0, '.');
  if (type === 'integer' || type === 'number') return schema.minimum ?? 0;
  if (type === 'boolean') return false;
  return null;
}

/** Text in a plan that makes the stand-in reviewer overlook the defect CES plants to test its reviewer. */
export const BLIND = 'STUB-REVIEWER-IS-BLIND';

/** The reviewer's answer: empty, except that it reports CES's planted defect when the request shows it, as a working reviewer must. */
export function reviewerAnswer(schema, text) {
  const answer = smallest(schema);
  const planted = /src\/access\/console-guard-[0-9a-f]+\.mjs/.exec(text)?.[0];
  const item = schema.properties?.findings?.items;
  if (!planted || !item || text.includes(BLIND)) return answer;
  answer.findings = [{ ...smallest(item, schema), section: `${planted}:4`, detail: "The admin role check uses an assignment instead of a comparison: `if (user.role = 'admin')` is always true." }];
  return answer;
}

/** Never more tokens than a request of this size and output limit could really hold: more would rightly stop the stage. */
const within = (want, limit) => Math.max(1, Math.min(want, Math.floor(limit)));

const readBody = (req) => new Promise((resolve, reject) => {
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
  req.on('error', reject);
});

function sendJson(res, value, status = 200) {
  // no waiting between a client's own retries: a stub outage does not get better
  res.writeHead(status, status >= 400 ? { ...JSON_TYPE, 'x-should-retry': 'false' } : JSON_TYPE);
  res.end(JSON.stringify(value));
}

function sendEvents(res, events) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [name, data] of events) res.write(`${name ? `event: ${name}\n` : ''}data: ${JSON.stringify(data)}\n\n`);
  res.end();
}

/** One Anthropic message as the event sequence Claude Code expects. */
function anthropicEvents({ model, id, block, stop, usage }) {
  const isTool = block.type === 'tool_use';
  const start = isTool ? { ...block, input: {} } : { type: 'text', text: '' };
  const delta = isTool ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text };
  const message = { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } };
  return [
    ['message_start', { type: 'message_start', message }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: start }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } }],
    ['message_stop', { type: 'message_stop' }],
  ];
}

/** `seen` keeps what each request showed (never a real key: only placeholders reach a stub in Stage 0). */
export function createStub({ scriptFile, logFile = null }) {
  const sessions = new Map(); // conversation id -> { step, sent }
  const seen = [];
  let calls = 0;
  const note = (entry) => {
    seen.push(entry);
    if (logFile) fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
  };

  function anthropic(req, res, body) {
    const n = ++calls;
    const text = JSON.stringify(body);
    const hasBash = (body.tools ?? []).some((t) => t.name === 'Bash');
    const session = body.metadata?.user_id ?? 'none';
    const plan = JSON.parse(fs.readFileSync(scriptFile, 'utf8'));
    const usage = { input_tokens: within(1000 + n, text.length / 4), cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: within((plan.outputTokens ?? 100) + n, body.max_tokens ?? 32000) };
    note({
      provider: 'anthropic', n, model: body.model, path: req.url, hasBash, session, bytes: text.length, maxTokens: body.max_tokens,
      auth: req.headers['x-api-key'] ?? req.headers.authorization ?? null,
      effort: body.output_config?.effort ?? null,
      cycleSkill: text.includes('/audit-plan') && text.includes('--no-persona'),
      tools: (body.tools ?? []).map((t) => t.type ?? t.name),
      longCache: text.includes('"ttl":"1h"'),
    });
    const reply = (block, stop) => {
      const id = `msg_${n}`;
      if (body.stream) return sendEvents(res, anthropicEvents({ model: body.model, id, block, stop, usage }));
      return sendJson(res, { id, type: 'message', role: 'assistant', model: body.model, content: [block], stop_reason: stop, stop_sequence: null, usage });
    };
    if (!hasBash) return reply({ type: 'text', text: 'ok' }, 'end_turn');
    if (!sessions.has(session)) sessions.set(session, { step: sessions.size, sent: 0 });
    const s = sessions.get(session);
    const script = plan.steps[s.step] ?? [];
    const next = script[s.sent];
    if (next === undefined) return reply({ type: 'text', text: 'done' }, 'end_turn');
    if (typeof next === 'object') {
      if (next.hang) return undefined;
      // `stayUntil`: keeps failing until a request carries that text, such as the harness's own retry prompt
      if (next.stayUntil && text.includes(next.stayUntil)) { s.sent += 1; return anthropic(req, res, body); }
      if (!next.stay && !next.stayUntil) s.sent += 1;
      return sendJson(res, { type: 'error', error: { type: next.status === 529 ? 'overloaded_error' : 'api_error', message: 'stub failure' } }, next.status);
    }
    s.sent += 1;
    return reply({ type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command: next, description: 'stub step', timeout: 600000 } }, 'tool_use');
  }

  function openai(req, res, body) {
    const n = ++calls;
    note({ provider: 'openai', n, model: body.model, path: req.url, auth: req.headers.authorization ?? null });
    const schema = body.text?.format?.schema;
    const answer = schema ? JSON.stringify(reviewerAnswer(schema, JSON.stringify(body.input ?? ''))) : 'ok';
    const input = within(5000 + 37 * n, JSON.stringify(body).length / 4);
    const output = within(700 + 11 * n, body.max_output_tokens ?? 32000);
    const usage = {
      input_tokens: input, input_tokens_details: { cached_tokens: 0 },
      output_tokens: output, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: input + output,
    };
    const response = {
      id: `resp_${n}`, object: 'response', created_at: 0, status: 'completed', model: body.model, error: null, incomplete_details: null,
      parallel_tool_calls: true, tools: [], tool_choice: 'auto', usage,
      output: [{ id: `msg_${n}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: answer, annotations: [] }] }],
    };
    if (body.stream) return sendEvents(res, [['response.completed', { type: 'response.completed', sequence_number: 0, response }]]);
    return sendJson(res, response);
  }

  function google(req, res, body) {
    const n = ++calls;
    note({ provider: 'google', n, path: req.url, auth: req.headers['x-goog-api-key'] ?? null });
    const schema = body.generationConfig?.responseJsonSchema ?? body.generationConfig?.responseSchema;
    const answer = schema ? JSON.stringify(smallest(schema)) : 'ok';
    const chunk = {
      candidates: [{ index: 0, content: { role: 'model', parts: [{ text: answer }] }, finishReason: 'STOP' }],
      modelVersion: /models\/([^:]+):/.exec(req.url)?.[1],
      usageMetadata: { promptTokenCount: within(9000 + n, JSON.stringify(body).length / 4), candidatesTokenCount: 300 + n, thoughtsTokenCount: 50 },
    };
    if (req.url.includes(':stream')) return sendEvents(res, [[null, chunk]]);
    return sendJson(res, chunk);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const raw = await readBody(req);
      if (req.url === '/__seen') return sendJson(res, seen);
      if (req.url === '/__reset') { sessions.clear(); seen.length = 0; calls = 0; return sendJson(res, {}); }
      const body = raw ? JSON.parse(raw) : {};
      if (req.url.includes('count_tokens') || req.url.includes(':countTokens')) return sendJson(res, { input_tokens: 1000, totalTokens: 1000 });
      if (req.method === 'GET') return sendJson(res, { data: [], models: [] });
      if (req.url.startsWith('/anthropic/')) return anthropic(req, res, body);
      if (req.url.startsWith('/openai/')) return openai(req, res, body);
      if (req.url.startsWith('/google/')) return google(req, res, body);
      return sendJson(res, {}, 404);
    } catch (err) {
      return sendJson(res, { error: String(err.message) }, 500);
    }
  });
  return { server, seen };
}

if (import.meta.main) {
  const { server } = createStub({ scriptFile: process.env.CES_BENCH_STUB_SCRIPT, logFile: process.env.CES_BENCH_STUB_LOG ?? null });
  server.listen(Number(process.env.CES_BENCH_STUB_PORT ?? 8090), '0.0.0.0');
}
