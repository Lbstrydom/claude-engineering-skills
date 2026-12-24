/**
 * The CES benchmark gateway and price list (docs/plans/ces-benchmark.md §2.5, §9), against local stub providers.
 * No real key, no model call, no network beyond loopback.
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createGateway, keyVerdict, main, readCalls, summarise } from '../scripts/lib/ces-benchmark/gateway.mjs';
import { PRICES, priceFor, runEstimateUsd, strictBoundUsd, costOf } from '../scripts/lib/ces-benchmark/prices.mjs';
import { spawnSync } from '../scripts/lib/child-process.mjs';

const KEYS = { anthropic: 'sk-ant-FAKE-0123456789', openai: 'sk-oai-FAKE-9876543210', google: 'goog-FAKE-abcdefgh' };
const OPUS = 'claude-opus-5-6';
const TERRA = 'gpt-6.1-terra';
const GEM = 'gemini-3.1-pro-preview';
const GATEWAY_FILE = fileURLToPath(new URL('../scripts/lib/ces-benchmark/gateway.mjs', import.meta.url));

const cleanups = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-gw-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
};

const listening = (server) => new Promise((r) => server.listen(0, '127.0.0.1', r));

// ── stub provider ──

const sseText = (events) => events.map((e) => `event: ${e.type ?? 'message'}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const usageA = (input = 100, output = 50) => ({ input_tokens: input, output_tokens: output });
const okMessage = (model = OPUS, usage = usageA()) => ({ type: 'message', model, content: [], usage });
const reply = (status, body) => (req, res) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const streamReply = (chunks, { cut = false } = {}) => async (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) {
    res.write(c);
    await new Promise((r) => setTimeout(r, 5));
  }
  if (cut) res.destroy();
  else res.end();
};

async function stubProvider() {
  const stub = { seen: [], handler: reply(200, okMessage()) };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      stub.seen.push({ url: req.url, method: req.method, headers: req.headers, body: text ? JSON.parse(text) : null });
      stub.handler(req, res);
    });
  });
  await listening(server);
  stub.url = `http://127.0.0.1:${server.address().port}`;
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  return stub;
}

// ── gateway under test ──

function request(port, { method = 'POST', path: target, body, headers = {}, signal }) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port, method, path: target, agent: false, signal,
      headers: { ...headers, ...(data && { 'content-type': 'application/json', 'content-length': data.length }) },
    }, (res) => {
      const chunks = [];
      const done = (cut) => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* a stream */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json, cut });
      };
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => done(!res.complete));
      res.on('error', () => done(true));
    });
    req.on('error', reject);
    req.end(data ?? undefined);
  });
}

async function setup(options = {}) {
  const stub = options.stub ?? await stubProvider();
  const logFile = options.logFile ?? path.join(tempDir(), 'calls.jsonl');
  const gw = createGateway({
    keys: KEYS, providers: { anthropic: stub.url, openai: stub.url, google: stub.url }, logFile, ...options.gateway,
  });
  await gw.listen();
  cleanups.push(() => gw.close());
  const h = {
    gw, stub, logFile,
    call: (target, body, extra = {}) => request(gw.callPort, { path: target, body, ...extra }),
    control: (target, body, method = 'POST') => request(gw.controlPort, { path: target, body, method }),
    messages: (body = {}, extra) => h.call('/anthropic/v1/messages', { model: OPUS, max_tokens: 1000, messages: [], ...body }, extra),
    log: () => readCalls(logFile),
    events: (name) => h.log().filter((l) => l.event === name),
    last: (name) => h.events(name).at(-1),
  };
  h.start = async (fields = {}) => h.control('/run/start', {
    runId: 'r1', stage: 's1', problem: 'file_backup', side: 'bare', attempt: 1,
    runCapUsd: 12, stageCapUsd: 50, stepLimitSeconds: 7200, ...fields,
  });
  h.begin = (retry = false) => h.call('/bench/begin-step', { retry });
  h.end = () => h.call('/bench/end-step', { exitCode: 0, timeLimit: false, editedFiles: [] });
  h.open = async (fields) => {
    assert.equal((await h.start(fields)).status, 200);
    assert.equal((await h.begin()).status, 200);
    return h;
  };
  return h;
}

const until = async (test) => {
  for (let i = 0; i < 300; i++) {
    if (test()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail('condition not reached');
};

// ── prices ──

describe('prices', () => {
  it('matches an exact id or a date suffix, and nothing looser', () => {
    assert.equal(priceFor('anthropic', 'claude-opus-5-6-20261201'), PRICES.anthropic[OPUS]);
    assert.equal(priceFor('openai', 'gpt-6.1-terra-2026-11-01'), PRICES.openai[TERRA]);
    for (const id of ['claude-opus-5', 'claude-opus-5-6-fast', 'toString', undefined]) {
      assert.equal(priceFor('anthropic', id), null);
    }
    assert.equal(priceFor('toString', OPUS), null);
    assert.equal(runEstimateUsd({ provider: 'anthropic', model: 'x', bodyBytes: 1, maxOutput: 1 }), null);
  });

  it('estimates at one token per two bytes and bounds at one per byte, at the right write price', () => {
    const args = { provider: 'anthropic', model: OPUS, bodyBytes: 150_000, maxOutput: 32000 };
    assert.ok(Math.abs(runEstimateUsd(args) - (75000 * 5 + 32000 * 20) / 1e6) < 1e-9);
    assert.ok(Math.abs(runEstimateUsd({ ...args, longCache: true }) - (75000 * 8 + 32000 * 20) / 1e6) < 1e-9);
    assert.ok(Math.abs(strictBoundUsd(args) - (152000 * 8 + 32000 * 20) / 1e6) < 1e-9);
  });

  it('uses the long-prompt tier only when the token count can reach it', () => {
    const at = (bytes) => strictBoundUsd({ provider: 'google', model: GEM, bodyBytes: bytes, maxOutput: 1000 });
    assert.ok(Math.abs(at(198_000) - (200000 * 2 + 1000 * 12) / 1e6) < 1e-9);
    assert.ok(Math.abs(at(198_001) - (200001 * 4 + 1000 * 18) / 1e6) < 1e-9);
    const tokens = { input: 100_000, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0 };
    const haiku = (input) => costOf({ provider: 'anthropic', model: 'claude-haiku-5-5', tokens: { ...tokens, input } });
    assert.ok(Math.abs(haiku(100_000) - 0.01) < 1e-9);
    assert.ok(Math.abs(haiku(100_001) - 0.0500005) < 1e-9);
  });

  it('gives no cost for a missing count', () => {
    assert.equal(costOf({ provider: 'anthropic', model: OPUS, tokens: { input: 1, output: 1 } }), null);
    assert.equal(costOf({ provider: 'anthropic', model: OPUS, tokens: null }), null);
  });
});

// ── keys, headers, routes ──

describe('forwarding', () => {
  it('adds the real key, strips the client credentials and never writes or returns it', async () => {
    const h = await (await setup()).open();
    const client = { authorization: 'Bearer client-secret', cookie: 'a=b', 'x-goog-api-key': 'client', 'x-forwarded-for': '1.2.3.4' };
    h.stub.handler = (req, res) => {
      res.writeHead(400, { 'content-type': 'application/json', 'x-echo': KEYS.anthropic });
      res.end(JSON.stringify({ type: 'error', error: { message: `bad key ${KEYS.anthropic}` } }));
    };
    const res = await h.messages({}, { headers: { ...client, 'x-api-key': 'placeholder' } });
    const sent = h.stub.seen[0].headers;
    assert.equal(sent['x-api-key'], KEYS.anthropic);
    assert.equal(sent['accept-encoding'], 'identity');
    for (const name of ['authorization', 'cookie', 'x-goog-api-key', 'x-forwarded-for']) assert.equal(sent[name], undefined);
    assert.equal(res.status, 400);
    assert.match(res.text, /bad key \[key\]/);
    const everything = res.text + JSON.stringify(res.headers) + fs.readFileSync(h.logFile, 'utf8');
    const found = (text) => Object.values(KEYS).some((k) => text.includes(k));
    assert.equal(found(everything), false);
    // The search itself must be able to find a key.
    assert.equal(found(`${everything}\n{"detail":"${KEYS.openai}"}`), true);
  });

  it('scrubs a key split over two chunks of a stream, and keeps the other bytes', async () => {
    const h = await (await setup()).open();
    const key = KEYS.anthropic;
    h.stub.handler = streamReply(['data: {"type":"ping","t":"é ', key.slice(0, 7), `${key.slice(7)}"}\n\n`]);
    const res = await h.messages();
    assert.equal(res.text, 'data: {"type":"ping","t":"é [key]"}\n\n');
  });

  it('sends each provider its own key, at the fixed host, with only the allowed query', async () => {
    const h = await (await setup()).open();
    await h.call('/openai/v1/responses?key=abc&x=1', { model: TERRA, input: 'hi' });
    await h.call(`/google/v1beta/models/${GEM}:streamGenerateContent?alt=sse&key=abc&beta=true`, { contents: [] });
    await h.call('/anthropic/v1/messages?beta=true&alt=sse', { model: OPUS, max_tokens: 1000, messages: [] });
    await h.call('/anthropic/v1/models/claude-opus-5-6', undefined, { method: 'GET' });
    const [oai, goog, ant, models] = h.stub.seen;
    assert.equal(oai.url, '/v1/responses');
    assert.equal(oai.headers.authorization, `Bearer ${KEYS.openai}`);
    assert.equal(goog.url, `/v1beta/models/${GEM}:streamGenerateContent?alt=sse`);
    assert.equal(goog.headers['x-goog-api-key'], KEYS.google);
    assert.equal(ant.url, '/v1/messages?beta=true');
    assert.equal(models.url, '/v1/models/claude-opus-5-6');
  });

  it('refuses other paths, path tricks and plain proxy requests', async () => {
    const h = await (await setup()).open();
    const bad = [
      '/anthropic/v1/files', '/anthropic/v1/messages/batches', '/anthropic/v1/models/../messages/batches',
      '/anthropic/v1/models/%2e%2e', '/anthropic//v1/messages', '/openai/v1/files', `/google/v1beta/models/${GEM}:batchGenerateContent`,
      '/google/v1beta/models/x/../y:countTokens', '/nothing',
    ];
    for (const target of bad) assert.ok((await h.call(target, { model: OPUS })).status >= 400, target);
    const proxied = await h.call('http://example.com/x', {});
    assert.equal(proxied.status, 403);
    assert.equal(h.last('refused').host, 'example.com');
    assert.equal(h.stub.seen.length, 0);
    assert.equal(h.events('refused').length, bad.length + 1);
  });

  it('keeps the control routes off the call port', async () => {
    const h = await setup();
    assert.equal((await h.call('/run/start', {})).status, 404);
    assert.equal((await h.control('/status', undefined, 'GET')).status, 200);
  });
});

// ── CONNECT ──

describe('CONNECT', () => {
  const connect = (port, target) => new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: x\r\n\r\n`));
    let text = '';
    socket.on('data', (c) => {
      text += c;
      if (text.includes('200 Connection') && !text.includes('echo:')) socket.write('hello');
      if (text.includes('echo:hello')) socket.end();
    });
    socket.on('close', () => resolve(text));
    socket.on('error', () => resolve(text));
  });

  it('tunnels to the two package hosts only, with no run or step', async () => {
    const echo = net.createServer((s) => s.on('data', (d) => s.write(`echo:${d}`)));
    await new Promise((r) => echo.listen(0, '127.0.0.1', r));
    cleanups.push(() => echo.close());
    const dialled = [];
    const h = await setup({
      gateway: { connectDial: (host, port) => { dialled.push(`${host}:${port}`); return net.connect(echo.address().port, '127.0.0.1'); } },
    });
    assert.match(await connect(h.gw.callPort, 'PyPI.org:443'), /200 Connection[\s\S]*echo:hello/);
    assert.match(await connect(h.gw.callPort, 'files.pythonhosted.org:443'), /200 Connection/);
    assert.deepEqual(dialled, ['pypi.org:443', 'files.pythonhosted.org:443']);
    await until(() => h.events('proxy').length === 2);
    assert.ok(h.events('proxy')[0].bytes > 0);
    const bad = ['github.com:443', 'pypi.org:80', 'pypi.org.:443', 'a@pypi.org:443', 'evil-pypi.org:443', 'api.anthropic.com:443'];
    for (const target of bad) assert.match(await connect(h.gw.callPort, target), /403/, target);
    assert.equal(h.events('refused').filter((l) => l.kind === 'host').length, bad.length);
    assert.equal(dialled.length, 2);
  });
});

// ── shapes ──

describe('request shapes', () => {
  const refusedAll = async (h, target, cases) => {
    for (const [name, body] of cases) {
      const before = h.stub.seen.length;
      const res = await h.call(target, body);
      assert.equal(res.status, 400, name);
      assert.match(res.json.error.message, /^ces-bench:/, name);
      assert.equal(h.stub.seen.length, before, `${name} was forwarded`);
    }
    assert.equal(h.events('reserve').length, 0);
  };
  const user = (block) => ({ messages: [{ role: 'user', content: [block] }] });

  it('Anthropic: refuses unsized and provider-side shapes', async () => {
    const h = await (await setup()).open();
    const base = { model: OPUS, max_tokens: 10, messages: [] };
    const url = { type: 'image', source: { type: 'url', url: 'https://x/y.png' } };
    await refusedAll(h, '/anthropic/v1/messages', [
      ['unpriced model', { ...base, model: 'claude-fable-5-2' }],
      ['web search', { ...base, tools: [{ type: 'web_search_20260209', name: 'web_search' }] }],
      ['code execution', { ...base, tools: [{ type: 'code_execution_20260120', name: 'code_execution' }] }],
      ['speed', { ...base, speed: 'fast' }],
      ['priority', { ...base, service_tier: 'auto' }],
      ['region', { ...base, inference_geo: 'us' }],
      ['mcp', { ...base, mcp_servers: [] }],
      ['container', { ...base, container: 'c1' }],
      ['fallbacks', { ...base, fallbacks: [{ model: OPUS }] }],
      ['image url', { ...base, ...user(url) }],
      ['image url in a tool result', { ...base, ...user({ type: 'tool_result', tool_use_id: 't', content: [url] }) }],
      ['file id', { ...base, ...user({ type: 'document', source: { type: 'file', file_id: 'f' } }) }],
      ['bad limit', { ...base, max_tokens: 0 }],
      ['not json', 'nope'],
    ]);
  });

  it('Anthropic: passes caller-side tools and text that merely mentions a url', async () => {
    const h = await (await setup()).open();
    const res = await h.messages({
      max_tokens: undefined,
      tools: [{ name: 'Read', input_schema: {} }, { type: 'custom', name: 'a', input_schema: {} }, { type: 'bash_20250124', name: 'bash' }],
      messages: [
        { role: 'user', content: 'see https://x/y.png and {"source":{"type":"url"}}' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'a', input: { source: { type: 'url' }, file_id: 'f' } }] },
      ],
    });
    assert.equal(res.status, 200);
    assert.equal(h.stub.seen[0].body.max_tokens, 32000);
    assert.equal(h.stub.seen[0].body.service_tier, 'standard_only');
  });

  it('OpenAI: refuses hosted tools and stored state, and sets store and service tier on what it passes', async () => {
    const h = await (await setup()).open();
    const base = { model: TERRA, input: 'hi' };
    const item = (part) => ({ input: [{ role: 'user', content: [part] }] });
    await refusedAll(h, '/openai/v1/responses', [
      ['unpriced', { ...base, model: 'latest-gpt' }],
      ['web search', { ...base, tools: [{ type: 'web_search_preview' }] }],
      ['nested tool', { ...base, tools: [{ type: 'custom', tools: [{ type: 'file_search' }] }] }],
      ['additional tools item', { ...base, input: [{ type: 'additional_tools', tools: [{ type: 'code_interpreter' }] }] }],
      ['allowed tools choice', { ...base, tool_choice: { type: 'allowed_tools', tools: [{ type: 'web_search' }] } }],
      ['priority', { ...base, service_tier: 'priority' }],
      ['background', { ...base, background: true }],
      ['previous response', { ...base, previous_response_id: 'resp_1' }],
      ['conversation', { ...base, conversation: 'c' }],
      ['stored prompt', { ...base, prompt: { id: 'p' } }],
      ['item reference', { ...base, input: [{ type: 'item_reference', id: 'i' }] }],
      ['bare reference', { ...base, input: [{ id: 'msg_1' }] }],
      ['image url', { ...base, ...item({ type: 'input_image', image_url: 'https://x/y.png' }) }],
      ['file url', { ...base, ...item({ type: 'input_file', file_url: 'https://x/y.pdf' }) }],
      ['file id in output', {
        ...base, input: [{ type: 'function_call_output', call_id: 'c', output: [{ type: 'input_file', file_id: 'f' }] }],
      }],
      ['bad limit', { ...base, max_output_tokens: 1.5 }],
    ]);
    h.stub.handler = reply(200, { object: 'response', model: TERRA, usage: { input_tokens: 10, output_tokens: 5 } });
    const res = await h.call('/openai/v1/responses', {
      ...base, service_tier: 'auto', tools: [{ type: 'function', name: 'f' }, { type: 'custom', name: 'c' }],
      input: [{ type: 'function_call', call_id: 'c', arguments: '{"file_url":"x"}' },
        { role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA' }] }],
    });
    assert.equal(res.status, 200);
    const sent = h.stub.seen[0].body;
    assert.deepEqual([sent.store, sent.service_tier, sent.max_output_tokens], [false, 'default', 32000]);
  });

  it('Google: refuses provider tools, caches, files and snake_case, and passes function declarations', async () => {
    const h = await (await setup()).open();
    const base = { contents: [{ role: 'user', parts: [{ text: 'gs://x https://y' }] }] };
    const target = `/google/v1beta/models/${GEM}:generateContent`;
    await refusedAll(h, target, [
      ['search', { ...base, tools: [{ googleSearch: {} }] }],
      ['code', { ...base, tools: [{ functionDeclarations: [], codeExecution: {} }] }],
      ['cache', { ...base, cachedContent: 'cachedContents/1' }],
      ['two answers', { ...base, generationConfig: { candidateCount: 2 } }],
      ['file uri', { contents: [{ parts: [{ fileData: { fileUri: 'https://x' } }] }] }],
      ['snake cache', { ...base, cached_content: 'c' }],
      ['snake file', { contents: [{ parts: [{ file_data: { file_uri: 'u' } }] }] }],
      ['snake limit', { ...base, generationConfig: { max_output_tokens: 9 } }],
      ['priority', { ...base, serviceTier: 'PRIORITY' }],
    ]);
    await refusedAll(h, '/google/v1beta/models/gemini-9:generateContent', [['unpriced', base]]);
    const res = await h.call(target, { ...base, tools: [{ functionDeclarations: [{ name: 'f' }] }] });
    assert.equal(res.status, 200);
    assert.equal(h.stub.seen[0].body.generationConfig.maxOutputTokens, 32000);
  });

  it('counts inline images and documents, and asks the one-hour price for a long cache', async () => {
    const h = await (await setup()).open();
    const usage = (block) => ({ messages: [{ role: 'user', content: [block] }] });
    const source = { type: 'base64', media_type: 'x', data: 'AAAA' };
    await h.messages(usage({ type: 'image', source }));
    await h.messages(usage({ type: 'document', source }));
    await h.messages(usage({ type: 'text', text: 'a', cache_control: { type: 'ephemeral', ttl: '1h' } }));
    const [image, doc, long] = h.events('reserve').map((l) => l.reservedUsd);
    assert.ok(image > (5000 * 5) / 1e6 + 0.02 && image < 0.06);
    assert.ok(doc > (100000 * 5) / 1e6);
    // the stage bound assumes a packed document fills the largest context window
    assert.ok(h.events('reserve')[1].strictUsd >= 8);
    const bytes = Buffer.byteLength(JSON.stringify(h.stub.seen[2].body));
    assert.ok(Math.abs(long - (Math.ceil(bytes / 2) * 8 + 1000 * 20) / 1e6) < 1e-9);
  });

  it('refuses a call whose body arrives after its step ended, even with a new step open', async () => {
    const h = await (await setup()).open();
    const body = JSON.stringify({ model: OPUS, max_tokens: 10, messages: [] });
    const answer = new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: h.gw.callPort, method: 'POST', path: '/anthropic/v1/messages', agent: false,
        headers: { 'content-type': 'application/json', 'content-length': body.length } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.write(body.slice(0, 5));
      (async () => {
        try {
          let admitted = 0;
          for (let i = 0; i < 400 && admitted !== 1; i++) {
            ({ admittedCalls: admitted } = (await h.control('/status', undefined, 'GET')).json);
            await new Promise((r) => setTimeout(r, 5));
          }
          assert.equal(admitted, 1, 'the gateway has seen the half-sent call');
          assert.equal((await h.end()).status, 200);
          assert.equal((await h.begin()).status, 200);
          req.end(body.slice(5));
        } catch (error) { req.destroy(); reject(error); }
      })();
    });
    assert.equal(await answer, 400);
    assert.equal(h.last('refused').kind, 'late');
    assert.deepEqual([h.stub.seen.length, h.events('reserve').length], [0, 0]);
  });

  it('free calls need a run but no step and no money', async () => {
    const h = await setup();
    const body = { model: OPUS, messages: [] };
    assert.equal((await h.call('/anthropic/v1/messages/count_tokens', body)).status, 400);
    await h.start({ runCapUsd: 0.000001 });
    assert.equal((await h.call('/anthropic/v1/messages/count_tokens', body)).status, 200);
    assert.equal(h.events('reserve').length, 0);
    assert.equal(h.stub.seen[0].body.max_tokens, undefined);
  });
});

// ── money ──

describe('caps', () => {
  it('allows a 150 KB conversation in a fresh $12 run', async () => {
    const h = await (await setup()).open();
    const res = await h.messages({ max_tokens: 32000, messages: [{ role: 'user', content: 'a'.repeat(150_000) }] });
    assert.equal(res.status, 200);
    assert.ok(h.last('reserve').reservedUsd < 1.1);
  });

  it('refuses text at one token per byte that could pass the stage cap, though the run estimate fits', async () => {
    const h = await (await setup()).open({ stageCapUsd: 1 });
    const res = await h.messages({ max_tokens: 100, messages: [{ role: 'user', content: 'a'.repeat(150_000) }] });
    assert.equal(res.status, 400);
    assert.match(res.json.error.message, /spending limit reached/);
    assert.equal(h.stub.seen.length, 0);
    assert.equal(h.last('refused').detail, 'stage cap');
  });

  it('starts nothing when the stage cap is below one reservation, and stops a run at its cap', async () => {
    const h = await (await setup()).open({ stageCapUsd: 0.001 });
    assert.equal((await h.messages()).status, 400);
    await h.control('/run/end');
    await h.open({ runId: 'r2', stage: 's2', runCapUsd: 0.03 });
    assert.equal((await h.messages()).status, 200);
    h.stub.handler = reply(200, okMessage(OPUS, usageA(10, 1000)));
    assert.equal((await h.messages()).status, 200);
    assert.equal((await h.messages()).status, 400);
    assert.equal(h.last('refused').detail, 'run cap');
  });

  it('never passes a cap with ten calls at once', async () => {
    const h = await (await setup()).open({ runCapUsd: 0.07 });
    const held = [];
    h.stub.handler = (req, res) => held.push(res);
    const calls = Array.from({ length: 10 }, () => h.messages());
    await until(() => h.events('refused').length + held.length === 10);
    const reserved = h.events('reserve').reduce((s, l) => s + l.reservedUsd, 0);
    assert.ok(held.length === 3 && reserved <= 0.07, `${held.length} forwarded, $${reserved}`);
    for (const res of held) reply(200, okMessage())(null, res);
    const results = await Promise.all(calls);
    assert.equal(results.filter((r) => r.status === 200).length, 3);
  });

  it('charges real usage, and the strict bound when usage is missing', async () => {
    const h = await (await setup()).open();
    await h.messages();
    const good = h.last('settle');
    assert.ok(Math.abs(good.measuredUsd - (100 * 4 + 50 * 20) / 1e6) < 1e-12);
    assert.equal(good.chargedUsd, good.measuredUsd);
    h.stub.handler = reply(200, { type: 'message', model: OPUS });
    await h.messages();
    const blind = h.last('settle');
    assert.equal(blind.measuredUsd, null);
    assert.equal(blind.tokens, null);
    assert.equal(blind.chargedUsd, blind.strictUsd ?? h.last('reserve').strictUsd);
    const { json } = await h.control('/run/end');
    assert.ok(Math.abs(json.unreadableChargedUsd - blind.chargedUsd) < 1e-12);
    assert.ok(Math.abs(json.chargedUsd - good.chargedUsd - blind.chargedUsd) < 1e-12);
  });

  it('stops the run and the stage when real usage exceeds the estimate, and remembers it', async () => {
    const h = await (await setup()).open();
    h.stub.handler = reply(200, okMessage(OPUS, usageA(1_000_000, 10)));
    assert.equal((await h.messages()).status, 200);
    assert.equal((await h.messages()).status, 400);
    assert.equal(h.last('refused').kind, 'stopped');
    assert.deepEqual((await h.control('/run/end')).json.faults, ['over-estimate']);
    assert.equal((await h.start({ runId: 'r2' })).status, 409);
    const again = await setup({ logFile: h.logFile });
    assert.equal((await again.start({ runId: 'r3' })).status, 409);
    assert.equal((await again.start({ runId: 'r4', stage: 's2' })).status, 200);
  });

  it('fails closed when the log cannot be written', async () => {
    let fail = false;
    const h = await (await setup({
      gateway: { writeLine: (fd, line) => { if (fail) throw new Error('disk full'); fs.writeSync(fd, line); } },
    })).open();
    assert.equal((await h.messages()).status, 200);
    fail = true;
    assert.equal((await h.messages()).status, 400);
    fail = false;
    assert.equal((await h.messages()).status, 400);
    assert.equal(h.stub.seen.length, 1);
  });
});

// ── outcomes and usage ──

describe('call outcomes', () => {
  const settleAfter = async (handler, options) => {
    const h = await (await setup(options)).open();
    h.stub.handler = handler;
    const res = await h.messages();
    await until(() => h.events('settle').length === 1);
    return { res, settle: h.last('settle'), strict: h.last('reserve').strictUsd, h };
  };
  const full = (r, outcome) => {
    assert.equal(r.settle.outcome, outcome);
    assert.equal(r.settle.measuredUsd, null);
    assert.equal(r.settle.chargedUsd, r.strict);
  };
  const free = (r, outcome) => {
    assert.equal(r.settle.outcome, outcome);
    assert.equal(r.settle.measuredUsd, 0);
    assert.equal(r.settle.chargedUsd, 0);
  };

  it('429 and 503 are provider failures, 400 is rejected, none is billed', async () => {
    free(await settleAfter(reply(429, { type: 'error' })), 'provider-failure');
    free(await settleAfter(reply(503, 'busy')), 'provider-failure');
    free(await settleAfter(reply(400, { type: 'error' })), 'rejected');
    full(await settleAfter(reply(409, { type: 'error' })), 'rejected');
  });

  it('a refused connection is not billed', async () => {
    const closed = net.createServer();
    await new Promise((r) => closed.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${closed.address().port}`;
    await new Promise((r) => closed.close(r));
    const r = await settleAfter(reply(200, {}), { gateway: { providers: { anthropic: url } } });
    free(r, 'provider-failure');
    assert.equal(r.res.status, 502);
  });

  it('no answer and a cut stream are billed in full', async () => {
    full(await settleAfter(() => {}, { gateway: { idleTimeoutMs: 100 } }), 'provider-failure');
    const start = sseText([{ type: 'message_start', message: { model: OPUS, usage: usageA() } }]);
    const cut = await settleAfter(streamReply([start], { cut: true }));
    full(cut, 'provider-failure');
    assert.equal(cut.res.cut, true);
    full(await settleAfter(streamReply([start])), 'provider-failure');
  });

  it('an overloaded event in a 200 stream is a provider failure; an invalid request is rejected', async () => {
    const event = (type) => streamReply([sseText([{ type: 'error', error: { type } }])]);
    full(await settleAfter(event('overloaded_error')), 'provider-failure');
    full(await settleAfter(event('rate_limit_error')), 'provider-failure');
    full(await settleAfter(event('invalid_request_error')), 'rejected');
  });

  it('a caller that hangs up is client-closed', async () => {
    const h = await (await setup()).open();
    h.stub.handler = () => {};
    const abort = new AbortController();
    const pending = h.messages({}, { signal: abort.signal }).catch(() => 'aborted');
    await until(() => h.stub.seen.length === 1);
    abort.abort();
    assert.equal(await pending, 'aborted');
    await until(() => h.events('settle').length === 1);
    assert.equal(h.last('settle').outcome, 'client-closed');
    assert.equal(h.last('settle').chargedUsd, h.last('reserve').strictUsd);
  });

  it('a cap refusal writes a refused line and no settle', async () => {
    const h = await (await setup()).open({ runCapUsd: 0.000001 });
    await h.messages();
    assert.equal(h.last('refused').kind, 'money');
    assert.equal(h.events('settle').length, 0);
  });

  it('a model other than the one asked for stops the run; a date suffix does not', async () => {
    const h = await (await setup()).open();
    h.stub.handler = reply(200, okMessage(`${OPUS}-20261201`));
    await h.messages();
    assert.equal(h.events('fault').length, 0);
    h.stub.handler = reply(200, okMessage('claude-sonnet-5-6'));
    await h.messages();
    assert.equal(h.last('fault').reason, 'served-model');
    assert.equal(h.last('settle').servedModel, 'claude-sonnet-5-6');
    assert.equal((await h.messages()).status, 400);
  });
});

describe('usage from streams', () => {
  const run = async (target, body, chunks) => {
    const h = await (await setup()).open();
    h.stub.handler = streamReply(chunks);
    const res = await h.call(target, body);
    await until(() => h.events('settle').length === 1);
    return { res, settle: h.last('settle') };
  };
  /** CRLF, a data field over two lines, and cuts inside a line and inside a multibyte character. */
  const awkward = (events) => {
    const bytes = Buffer.from(events.map((e) => `data: ${JSON.stringify(e).replace(',', ',\r\ndata: ')}\r\n\r\n`).join(''));
    const at = bytes.indexOf(Buffer.from('é')) + 1;
    return [bytes.subarray(0, 9), bytes.subarray(9, at), bytes.subarray(at, at + 30), bytes.subarray(at + 30)];
  };

  it('Anthropic: start usage then cumulative delta, with the cache split', async () => {
    const chunks = awkward([
      {
        type: 'message_start',
        message: {
          model: OPUS,
          usage: {
            input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 30,
            cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 },
          },
        },
      },
      { type: 'content_block_delta', delta: { text: 'café' } },
      { type: 'message_delta', usage: { output_tokens: 40 } },
      { type: 'message_delta', usage: { output_tokens: 77 } },
      { type: 'message_stop' },
    ]);
    const { res, settle } = await run('/anthropic/v1/messages', { model: OPUS, messages: [] }, chunks);
    assert.equal(res.text, Buffer.concat(chunks).toString('utf8'));
    assert.equal(settle.outcome, 'ok');
    assert.deepEqual(settle.tokens, { input: 10, cacheRead: 100, cacheWrite5m: 10, cacheWrite1h: 20, output: 77 });
  });

  it('OpenAI: cached and written tokens come out of input', async () => {
    const usage = {
      input_tokens: 1000, output_tokens: 9,
      input_tokens_details: {
        cached_tokens: 600, cache_write_tokens: 100, cache_write_tokens_details: { ttl_30m_tokens: 70, ttl_12h_tokens: 30 },
      },
    };
    const { settle } = await run('/openai/v1/responses', { model: TERRA, input: 'é' },
      awkward([{ type: 'response.created', response: { model: TERRA, note: 'é' } },
        { type: 'response.completed', response: { model: TERRA, usage } }]));
    assert.deepEqual(settle.tokens, { input: 300, cacheRead: 600, cacheWrite5m: 70, cacheWrite1h: 30, output: 9 });
  });

  it('OpenAI: a failed response with usage is measured and counted as a provider failure', async () => {
    const response = { model: TERRA, status: 'failed', error: { code: 'server_error' }, usage: { input_tokens: 5, output_tokens: 1 } };
    const { settle } = await run('/openai/v1/responses', { model: TERRA, input: 'x' }, [sseText([{ type: 'response.failed', response }])]);
    assert.equal(settle.outcome, 'provider-failure');
    assert.ok(settle.measuredUsd > 0);
  });

  it('Google: the last usage wins, thoughts count as output, and a stream with no finish is a failure', async () => {
    const usage = {
      promptTokenCount: 100, cachedContentTokenCount: 40, candidatesTokenCount: 7, thoughtsTokenCount: 3, toolUsePromptTokenCount: 2,
    };
    const first = { modelVersion: GEM, note: 'é', usageMetadata: { promptTokenCount: 100 } };
    const last = { modelVersion: GEM, candidates: [{ finishReason: 'STOP' }], usageMetadata: usage };
    const target = `/google/v1beta/models/${GEM}:streamGenerateContent?alt=sse`;
    const done = await run(target, { contents: [] }, awkward([first, last]));
    assert.deepEqual(done.settle.tokens, { input: 62, cacheRead: 40, cacheWrite5m: 0, cacheWrite1h: 0, output: 10 });
    const cut = await run(target, { contents: [] }, [sseText([first])]);
    assert.equal(cut.settle.outcome, 'provider-failure');
    assert.equal(cut.settle.measuredUsd, null);
    const noOutput = { ...last, usageMetadata: { promptTokenCount: 100 } };
    const unread = await run(target, { contents: [] }, [sseText([noOutput])]);
    assert.equal(unread.settle.outcome, 'ok');
    assert.equal(unread.settle.measuredUsd, null, 'a reply with no output count is not priced as zero output');
    assert.ok(unread.settle.chargedUsd > 0);
  });
});

// ── runs, steps and recovery ──

describe('runs and steps', () => {
  it('counts steps, keeps the first clock on a retry, and refuses the wrong order', async () => {
    let time = 1_000_000;
    const h = await setup({ gateway: { now: () => time } });
    assert.equal((await h.begin()).status, 409);
    await h.start({ stepLimitSeconds: 100 });
    assert.equal((await h.begin(true)).status, 409);
    assert.deepEqual((await h.begin()).json, { step: 1, remainingSeconds: 100 });
    assert.equal((await h.begin()).status, 409);
    assert.equal((await h.end()).status, 200);
    assert.equal((await h.end()).status, 409);
    time += 30_000;
    assert.deepEqual((await h.begin(true)).json, { step: 1, remainingSeconds: 70 });
    await h.end();
    assert.deepEqual((await h.begin()).json, { step: 2, remainingSeconds: 100 });
    assert.equal((await h.control('/run/end')).json.steps, 2);
    assert.equal((await h.begin()).status, 409);
  });

  it('a paid call outside a step is refused and faults the run', async () => {
    const h = await setup();
    await h.start();
    assert.equal((await h.messages()).status, 400);
    assert.equal(h.last('fault').reason, 'call-outside-step');
    assert.equal((await h.begin()).status, 409);
    assert.equal(h.stub.seen.length, 0);
  });

  it('a wrapper fault stops the run but not the stage', async () => {
    const h = await (await setup()).open();
    assert.equal((await h.call('/bench/fault', { reason: 'over-estimate' })).status, 200);
    assert.equal((await h.messages()).status, 400);
    await h.control('/run/end');
    assert.equal((await h.start({ runId: 'r2' })).status, 200);
  });

  it('ending a step or a run aborts and settles open calls first', async () => {
    for (const end of [(h) => h.end(), (h) => h.control('/run/end')]) {
      const h = await (await setup()).open();
      h.stub.handler = () => {};
      const pending = h.messages().catch(() => 'cut');
      await until(() => h.stub.seen.length === 1);
      assert.equal((await end(h)).status, 200);
      assert.equal(await pending, 'cut');
      const events = h.log().map((l) => l.event);
      assert.ok(events.indexOf('settle') < events.indexOf('step-end'));
      assert.equal(h.last('settle').outcome, 'client-closed');
    }
  });

  it('refuses a repeated attempt and a changed stage cap', async () => {
    const h = await setup();
    await h.start();
    assert.equal((await h.start({ runId: 'r2' })).status, 409);
    await h.control('/run/end');
    assert.equal((await h.start()).status, 409);
    assert.equal((await h.start({ runId: 'r2', stageCapUsd: 60 })).status, 409);
    assert.equal((await h.start({ runId: 'r2', stageCapUsd: 40 })).status, 409);
    assert.equal((await h.start({ runId: 'r2', runCapUsd: 0 })).status, 400);
    assert.equal((await h.start({ runId: 'r2' })).status, 200);
  });

  it('rebuilds totals after a crash with calls in flight, and closes the run as crashed', async () => {
    const h = await (await setup()).open({ stageCapUsd: 1.5 });
    await h.messages();
    h.stub.handler = () => {};
    const big = { max_tokens: 100, messages: [{ role: 'user', content: 'a'.repeat(100_000) }] };
    h.messages(big).catch(() => {});
    await until(() => h.stub.seen.length === 2);
    const copy = path.join(tempDir(), 'calls.jsonl');
    fs.copyFileSync(h.logFile, copy);
    const spent = h.events('settle')[0].chargedUsd;
    const flight = h.last('reserve');

    const again = await setup({ logFile: copy });
    const end = again.last('run-end');
    assert.equal(end.crashed, true);
    assert.equal(end.runId, 'r1');
    const figures = summarise(again.log(), { runId: 'r1', attempt: 1 });
    assert.ok(Math.abs(figures.chargedUsd - spent - flight.reservedUsd) < 1e-12);
    const { json } = await again.control('/status', undefined, 'GET');
    assert.ok(Math.abs(json.stages.s1.totalUsd - spent - flight.strictUsd) < 1e-12);
    await again.open({ runId: 'r2', stageCapUsd: 1.5 });
    assert.equal((await again.messages(big)).status, 400);
    assert.equal(again.last('refused').detail, 'stage cap');
  });

  it('stops the stage after a half-written last line, and will not start on a damaged one', async () => {
    const h = await (await setup()).open();
    await h.messages();
    const whole = fs.readFileSync(h.logFile, 'utf8');
    const torn = path.join(tempDir(), 'calls.jsonl');
    fs.writeFileSync(torn, `${whole}{"event":"reserve","id":"é`);
    assert.match(readCalls(torn).torn, /reserve/);
    const again = await setup({ logFile: torn });
    assert.equal((await again.start({ runId: 'r2' })).status, 409);
    assert.equal(again.log().torn, null);
    const third = await setup({ logFile: torn });
    assert.equal((await third.start({ runId: 'r3' })).status, 409);
    const damaged = path.join(tempDir(), 'calls.jsonl');
    fs.writeFileSync(damaged, `${whole}not json\n`);
    assert.throws(() => createGateway({ keys: KEYS, logFile: damaged }), /cannot be read/);
  });
});

// ── start-up ──

describe('key check', () => {
  const models = { anthropic: OPUS, openai: TERRA, google: GEM };

  it('looks each model up with its own key, for free, before any run', async () => {
    const h = await setup();
    const out = await h.control('/keys/check', { models });
    assert.deepEqual(Object.values(out.json).map((k) => [k.accepted, k.status]), [[true, 200], [true, 200], [true, 200]]);
    assert.deepEqual(h.stub.seen.map((s) => [s.method, s.url]), [
      ['GET', `/v1/models/${OPUS}`], ['GET', `/v1/models/${TERRA}`], ['GET', `/v1beta/models/${GEM}`]]);
    assert.deepEqual(h.stub.seen.map((s) => s.headers['x-api-key'] ?? s.headers.authorization ?? s.headers['x-goog-api-key']),
      [KEYS.anthropic, `Bearer ${KEYS.openai}`, KEYS.google]);
    assert.deepEqual(h.log().map((l) => l.event), ['key-check']);
  });

  it('reports a refused key and an absent provider, and never repeats the error text', async () => {
    const h = await setup();
    h.stub.handler = reply(401, { error: { message: `Incorrect API key provided: ${KEYS.openai.slice(0, 9)}***` } });
    const out = await h.control('/keys/check', { models });
    assert.ok(Object.values(out.json).every((k) => !k.accepted && k.verdict === 'rejected'));
    assert.ok(!out.text.includes('Incorrect') && !fs.readFileSync(h.logFile, 'utf8').includes('Incorrect'));
    const gone = await setup({ gateway: { providers: { anthropic: 'http://127.0.0.1:9', openai: 'http://127.0.0.1:9', google: 'http://127.0.0.1:9' } } });
    assert.ok(Object.values((await gone.control('/keys/check', { models })).json).every((k) => !k.accepted && k.verdict === 'not reached'));
    assert.equal((await gone.control('/keys/check', { models: {} })).status, 400);
  });

  it('is not reachable from the call port', async () => {
    const h = await setup();
    assert.equal((await h.call('/keys/check', { models })).status, 404);
    assert.equal(h.stub.seen.length, 0);
  });

  it('knows the ways a provider turns a key down, and a good key that may only call models', () => {
    assert.equal(keyVerdict(400, '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}').verdict, 'rejected');
    assert.equal(keyVerdict(403, 'You have insufficient permissions. Missing scopes: api.model.read').accepted, true);
    for (const status of [403, 404, 429, 500]) assert.deepEqual(keyVerdict(status, 'x'), { accepted: false, verdict: 'unclear' });
  });
});

describe('main', () => {
  const keyFile = (content) => {
    const file = path.join(tempDir(), 'keys.json');
    fs.writeFileSync(file, content);
    return file;
  };
  const ports = { ports: { call: 0, control: 0 } };

  it('refuses a bad key file without quoting it', async () => {
    const secret = 'sk-SECRET-VALUE';
    const bad = [
      `{"anthropic":"${secret}"`, JSON.stringify({ anthropic: secret, openai: secret }),
      JSON.stringify({ ...KEYS, google: '' }), JSON.stringify({ ...KEYS, extra: secret }),
      JSON.stringify({ ...KEYS, google: 'key' }), JSON.stringify({ ...KEYS, google: `${KEYS.google} ` }),
    ];
    for (const content of bad) {
      const env = { CES_BENCH_KEYS_FILE: keyFile(content), CES_BENCH_LOG: path.join(tempDir(), 'c.jsonl') };
      await assert.rejects(main(env, ports), (error) => !error.message.includes(secret));
    }
  });

  it('starts from a good key file and logs that stubs are in use', async () => {
    const log = path.join(tempDir(), 'c.jsonl');
    const gw = await main({
      CES_BENCH_KEYS_FILE: keyFile(JSON.stringify(KEYS)), CES_BENCH_LOG: log,
      CES_BENCH_PROVIDER_URLS: JSON.stringify({ openai: 'http://127.0.0.1:9' }),
    }, { ...ports, listenHosts: { call: '127.0.0.1' } });
    cleanups.push(() => gw.close());
    assert.deepEqual(readCalls(log).map((l) => [l.event, l.providers]), [['stub-providers', ['openai']]]);
    assert.ok(gw.callPort > 0 && gw.controlPort > 0);
  });

  it('runs as a script and fails loudly without keys', () => {
    const env = { ...process.env, CES_BENCH_KEYS_FILE: '' };
    const result = spawnSync(process.execPath, [GATEWAY_FILE], { env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /CES_BENCH_KEYS_FILE is not set/);
  });
});
