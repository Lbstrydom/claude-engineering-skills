/**
 * @fileoverview The OpenAI brainstorm leg resends without `reasoning_effort` only when the 400 names that parameter.
 * Any other 4xx is final (AGENTS.md: never retry a 4xx except 429).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const bodies = [];
let reply;
let server;
let callOpenAI;

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      bodies.push(body);
      const out = reply(body);
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  for (const k of Object.keys(process.env)) if (/^AZURE_/.test(k)) delete process.env[k];
  process.env.OPENAI_API_KEY = 'test-key';
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  ({ callOpenAI } = await import('../scripts/lib/brainstorm/openai-adapter.mjs'));
});
after(() => server.close());

const ok = { status: 200, json: { choices: [{ message: { content: 'idea' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } } };
const bad = (message, param) => ({ status: 400, json: { error: { message, type: 'invalid_request_error', param } } });
const call = () => callOpenAI({ topic: 't', model: 'gpt-x', maxTokens: 50, reasoningEffort: 'low' });

test('a 400 naming reasoning_effort is resent once without it', async () => {
  bodies.length = 0;
  reply = (body) => (body.reasoning_effort ? bad('Unrecognized request argument supplied: reasoning_effort') : ok);
  await call();
  assert.deepEqual(bodies.map((b) => b.reasoning_effort ?? null), ['low', null]);
});

test('an unrelated "unsupported" 400 is not resent', async () => {
  bodies.length = 0;
  reply = () => bad("Unsupported value: 'messages' is too long", 'messages');
  const result = await call();
  assert.equal(bodies.length, 1);
  assert.match(JSON.stringify(result), /messages' is too long/, 'the 400 is the leg\'s final answer');
});

test('a rejected VALUE is final: the model takes the parameter', async () => {
  bodies.length = 0;
  reply = () => ({ status: 400, json: { error: { message: "Unsupported value: 'reasoning_effort' does not support 'xhigh'", code: 'unsupported_value', param: 'reasoning_effort' } } });
  await call();
  assert.equal(bodies.length, 1);
});

test('a structured param naming something else wins over a message that quotes reasoning_effort', async () => {
  bodies.length = 0;
  reply = () => bad("Invalid content: 'please set reasoning_effort'", 'messages');
  await call();
  assert.equal(bodies.length, 1);
});
