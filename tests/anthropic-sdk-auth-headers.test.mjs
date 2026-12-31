/**
 * What each Claude route really puts on the wire (SDK 1.x, API 2026-10-21).
 *
 * SDK 1.x moved `apiKey` from `x-api-key` to `Authorization: Bearer`. The public
 * API takes either; APIM and a custom gateway do not necessarily, so both keep
 * the headers they had. Asserted on the emitted request, not on client config.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createAnthropicClient, _resetClientCache } from '../scripts/lib/anthropic-client.mjs';
import { refreshModelCatalog, _resetCatalogCache } from '../scripts/lib/model-resolver.mjs';

const VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS',
  'AZURE_OPENAI_ENDPOINT', 'AZURE_OPENAI_API_KEY', 'AUDIT_ROUTE', 'AUDIT_BUDGET_LEDGER'];
let saved;
beforeEach(() => {
  saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
  for (const k of VARS) delete process.env[k];
  _resetClientCache();
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

async function emitted(options) {
  let headers;
  const client = await createAnthropicClient({
    backend: 'sdk', redactor: null, ...options,
    fetch: async (_url, init) => {
      headers = new Headers(init.headers);
      return new Response(
        JSON.stringify({ id: 'msg_stub', type: 'message', role: 'assistant', model: 'stub', content: [], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  await client.messages.create({ model: 'claude-opus-4-7', max_tokens: 8, messages: [{ role: 'user', content: 'x' }] });
  return {
    version: headers.get('anthropic-version'),
    authorization: headers.get('authorization'),
    xApiKey: headers.get('x-api-key'),
    apiKey: headers.get('api-key'),
  };
}

const route = (authMode) => ({ baseUrl: 'https://tenant.example/anthropic', apiKey: 'route-key', authMode, credentialVar: 'X' });
const sent = (parts) => ({ version: '2026-10-21', authorization: null, xApiKey: null, apiKey: null, ...parts });

describe('emitted auth headers per route', () => {
  it('public API: the key goes as a Bearer token', async () => {
    assert.deepEqual(await emitted({ apiKey: 'sk-pub', azureRoute: null }), sent({ authorization: 'Bearer sk-pub' }));
  });

  it('APIM: api-key (and x-api-key, as before), never Authorization', async () => {
    process.env.ANTHROPIC_AUTH_TOKEN = 'personal-token';
    assert.deepEqual(await emitted({ azureRoute: route('api-key') }), sent({ apiKey: 'route-key', xApiKey: 'route-key' }));
  });

  it('Foundry: Bearer only, with no personal credential beside it', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-personal';
    process.env.ANTHROPIC_AUTH_TOKEN = 'personal-token';
    assert.deepEqual(await emitted({ azureRoute: route('bearer') }), sent({ authorization: 'Bearer route-key' }));
  });

  it('custom gateway: the key stays in x-api-key', async () => {
    assert.deepEqual(await emitted({ apiKey: 'sk-gw', baseURL: 'https://gateway.example' }), sent({ xApiKey: 'sk-gw' }));
  });

  it('custom gateway with ANTHROPIC_AUTH_TOKEN: token and key both go, as before', async () => {
    process.env.ANTHROPIC_AUTH_TOKEN = 'gateway-token';
    assert.deepEqual(await emitted({ apiKey: 'sk-gw', baseURL: 'https://gateway.example' }),
      sent({ authorization: 'Bearer gateway-token', xApiKey: 'sk-gw' }));
  });
});

describe('the raw model-list request', () => {
  it('sends API version 2026-10-21', async () => {
    const realFetch = globalThis.fetch;
    let headers;
    globalThis.fetch = async (_url, init) => {
      headers = init.headers;
      return new Response(JSON.stringify({ data: [{ id: 'claude-opus-4-7' }] }), { status: 200 });
    };
    try {
      await refreshModelCatalog({ openai: '', google: '', anthropic: 'k' });
    } finally {
      globalThis.fetch = realFetch;
      _resetCatalogCache();
    }
    assert.equal(headers['anthropic-version'], '2026-10-21');
  });
});
