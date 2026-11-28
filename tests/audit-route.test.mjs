// AUDIT_ROUTE=direct|azure — the audits' own route, decided by the route oracle
// (scripts/lib/provider-availability.mjs) and enforced at the two client seams.
//
// The report (2026-11-28, a work consumer on the Azure profile): there was no way
// to keep the audits off Azure while the arch index and the drift task stayed on
// it; the only workaround was blanking AZURE_OPENAI_ENDPOINT per command.
//
// Every routing assertion is on the EMITTED request (an injected fetch), never on
// client config, and each carries its negative control: the same setup with
// AUDIT_ROUTE unset reaches the Azure host. No live provider is ever called.

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { providerEnvHooks } from './helpers/provider-env.mjs';
import { buildAzureConfig } from '../scripts/lib/config.mjs';
import {
  parseAuditRoute, declareRoutePurpose, auditAvoidsAzure, routePurpose, _resetRoutePurposeForTest,
} from '../scripts/lib/audit-route.mjs';
import { auditAzureConfig, resolveProviderAvailability, defaultProviders } from '../scripts/lib/provider-availability.mjs';
import { createOpenAIClient, _resetClientCache } from '../scripts/lib/openai-client.mjs';
import { createAnthropicClient } from '../scripts/lib/anthropic-client.mjs';
import { selectProvider } from '../scripts/lib/final-review/providers.mjs';
import { resolveAuditRoute } from '../scripts/lib/install/audit-readiness.mjs';

const AZURE_HOST = 'route-test.openai.azure.com';
const AZURE_ENV = {
  AZURE_OPENAI_ENDPOINT: `https://${AZURE_HOST}`,
  AZURE_OPENAI_API_KEY: 'fake-azure-key',
  AZURE_OPENAI_GPT_DEPLOYMENT: 'gpt-dep',
  AZURE_OPENAI_EMBED_DEPLOYMENT: 'embed-dep',
  AZURE_FOUNDRY_CLAUDE_DEPLOYMENT: 'claude-dep',
};
const ACTIVE = buildAzureConfig(AZURE_ENV);

function captureTransport(body) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), headers: new Headers(init.headers || {}) });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetchImpl };
}

const providerEnv = providerEnvHooks();
function setEnv(vars) { for (const [k, v] of Object.entries(vars)) process.env[k] = v; }

describe('parseAuditRoute', () => {
  it('accepts direct / azure (any case) and reads blank as default', () => {
    assert.equal(parseAuditRoute({ AUDIT_ROUTE: 'direct' }), 'direct');
    assert.equal(parseAuditRoute({ AUDIT_ROUTE: ' Azure ' }), 'azure');
    assert.equal(parseAuditRoute({ AUDIT_ROUTE: '' }), 'default');
    assert.equal(parseAuditRoute({}), 'default');
  });
  it('an invalid value fails loudly and names the variable and the legal values', () => {
    assert.throws(() => parseAuditRoute({ AUDIT_ROUTE: 'public' }), (e) => e.auditRoute && /AUDIT_ROUTE is set to an invalid value — use direct or azure/.test(e.message));
  });
  it('the invalid value is NEVER echoed — not even an identifier-shaped one (a pasted hex key)', () => {
    const hexKey = '0123456789abcdef0123456789abcdef';
    assert.throws(() => parseAuditRoute({ AUDIT_ROUTE: hexKey }), (e) => e.auditRoute && !e.message.includes(hexKey));
    assert.throws(() => parseAuditRoute({ AUDIT_ROUTE: 'public' }), (e) => !e.message.includes('public'));
  });
});

describe('the route oracle under AUDIT_ROUTE', () => {
  beforeEach(() => { providerEnv.beforeEach(); _resetRoutePurposeForTest(); _resetClientCache(); });
  afterEach(() => { providerEnv.afterEach(); _resetRoutePurposeForTest(); _resetClientCache(); });

  it('direct + audit purpose → the inert snapshot; unset → Azure unchanged (negative control)', () => {
    assert.equal(auditAzureConfig({ azure: ACTIVE, env: { AUDIT_ROUTE: 'direct' }, purpose: 'audit' }).active, false);
    assert.equal(auditAzureConfig({ azure: ACTIVE, env: {}, purpose: 'audit' }).active, true);
  });

  it('an UNDECLARED process never consults AUDIT_ROUTE (the arch index stays on Azure)', () => {
    assert.equal(routePurpose(), null);
    assert.equal(auditAzureConfig({ azure: ACTIVE, env: { AUDIT_ROUTE: 'direct' } }).active, true);
    assert.equal(auditAvoidsAzure({ env: { AUDIT_ROUTE: 'direct' } }), false);
    // Not even a bad value fails an undeclared process.
    assert.equal(auditAzureConfig({ azure: ACTIVE, env: { AUDIT_ROUTE: 'bogus' } }).active, true);
  });

  it('direct with a direct key → public; never route azure', () => {
    const r = resolveProviderAvailability('openai', { azure: ACTIVE, env: { AUDIT_ROUTE: 'direct', OPENAI_API_KEY: 'sk-x' }, purpose: 'audit' });
    assert.deepEqual([r.available, r.route], [true, 'public']);
  });

  it('direct with NO direct key → "no route", never a silent Azure fallback', () => {
    const r = resolveProviderAvailability('openai', { azure: ACTIVE, env: { AUDIT_ROUTE: 'direct' }, purpose: 'audit' });
    assert.equal(r.available, false);
    assert.equal(r.route, null);
    assert.match(r.reason, /AUDIT_ROUTE=direct but OPENAI_API_KEY is not set — no direct GPT route/);
    // Negative control: unset → today's Azure route.
    assert.equal(resolveProviderAvailability('openai', { azure: ACTIVE, env: {}, purpose: 'audit' }).route, 'azure');
  });

  it('azure with the profile OFF → no route (no quiet move to a public provider)', () => {
    const r = resolveProviderAvailability('openai', { azure: buildAzureConfig({}), env: { AUDIT_ROUTE: 'azure', OPENAI_API_KEY: 'sk-x' }, purpose: 'audit' });
    assert.equal(r.available, false);
    assert.match(r.reason, /AUDIT_ROUTE=azure but the Azure work profile is not active/);
  });

  it('azure-claude is unavailable under direct, and the brainstorm default pair leaves Azure', () => {
    const r = resolveProviderAvailability('azure-claude', { azure: ACTIVE, env: { AUDIT_ROUTE: 'direct' }, purpose: 'audit' });
    assert.equal(r.available, false);
    assert.deepEqual(defaultProviders({ azure: ACTIVE, env: { AUDIT_ROUTE: 'direct' }, purpose: 'audit' }), ['openai', 'gemini']);
    assert.deepEqual(defaultProviders({ azure: ACTIVE, env: {}, purpose: 'audit' }), ['openai', 'azure-claude']);
  });

  it('check-setup readiness agrees with the audit under direct, azure and default', () => {
    for (const [route, want] of [['direct', 'public'], ['azure', 'azure'], ['', 'azure']]) {
      const env = { ...AZURE_ENV, OPENAI_API_KEY: 'sk-x', AUDIT_ROUTE: route };
      const readiness = resolveAuditRoute(env);
      const audit = resolveProviderAvailability('openai', { azure: buildAzureConfig(env), env, purpose: 'audit' });
      assert.equal(readiness.route, want, `readiness under AUDIT_ROUTE=${route || '(unset)'}`);
      assert.equal(readiness.route, audit.route);
    }
    assert.equal(resolveAuditRoute({ ...AZURE_ENV, AUDIT_ROUTE: 'direct' }).available, false, 'direct with no key: no route');
  });

  it('EMITTED REQUEST: an audit GPT client under direct goes to api.openai.com, not Azure', async () => {
    setEnv({ AUDIT_ROUTE: 'direct' });
    declareRoutePurpose('audit');
    const t = captureTransport({ id: 'x', choices: [] });
    const client = await createOpenAIClient({ purpose: 'gpt', azure: auditAzureConfig({ azure: ACTIVE }), apiKey: 'sk-test', fetch: t.fetchImpl });
    await client.chat.completions.create({ model: 'gpt-x', messages: [{ role: 'user', content: 'ping' }] });
    assert.equal(new URL(t.calls[0].url).host, 'api.openai.com');
  });

  it('EMITTED REQUEST, negative control: AUDIT_ROUTE unset → the same call reaches the Azure host', async () => {
    declareRoutePurpose('audit');
    const t = captureTransport({ id: 'x', choices: [] });
    const client = await createOpenAIClient({ purpose: 'gpt', azure: auditAzureConfig({ azure: ACTIVE }), fetch: t.fetchImpl });
    await client.chat.completions.create({ model: 'gpt-dep', messages: [{ role: 'user', content: 'ping' }] });
    assert.equal(new URL(t.calls[0].url).host, AZURE_HOST);
  });

  it('EMITTED REQUEST: embeddings keep the Azure route under direct (one vector space)', async () => {
    setEnv({ AUDIT_ROUTE: 'direct' });
    declareRoutePurpose('audit');
    const t = captureTransport({ data: [{ embedding: [0, 0] }] });
    const client = await createOpenAIClient({ purpose: 'embed', azure: ACTIVE, fetch: t.fetchImpl });
    await client.embeddings.create({ model: 'embed-dep', input: 'ping' });
    assert.equal(new URL(t.calls[0].url).host, AZURE_HOST);
  });

  it('client seam: an ACTIVE snapshot handed to a gpt client under direct throws before any request', async () => {
    setEnv({ AUDIT_ROUTE: 'direct' });
    declareRoutePurpose('audit');
    const t = captureTransport({});
    await assert.rejects(createOpenAIClient({ purpose: 'gpt', azure: ACTIVE, fetch: t.fetchImpl }), (e) => e.auditRoute === true);
    assert.equal(t.calls.length, 0);
  });

  it('EMITTED REQUEST: a bare Anthropic client does not adopt the Azure Claude route under direct', async () => {
    setEnv({ ...AZURE_ENV, AUDIT_ROUTE: 'direct', ANTHROPIC_API_KEY: 'sk-ant-test' });
    declareRoutePurpose('audit');
    const t = captureTransport({ id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
    const client = await createAnthropicClient({ backend: 'sdk', fresh: true, fetch: t.fetchImpl });
    await client.messages.create({ model: 'claude-x', max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] });
    assert.equal(new URL(t.calls[0].url).host, 'api.anthropic.com');
  });

  it('EMITTED REQUEST, negative control: unset → the bare Anthropic client adopts the Azure route', async () => {
    setEnv({ ...AZURE_ENV, ANTHROPIC_API_KEY: 'sk-ant-test' });
    declareRoutePurpose('audit');
    const t = captureTransport({ id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
    const client = await createAnthropicClient({ backend: 'sdk', fresh: true, fetch: t.fetchImpl });
    await client.messages.create({ model: 'claude-x', max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] });
    assert.equal(new URL(t.calls[0].url).host, AZURE_HOST);
  });

  it('client seam: an EXPLICIT Azure Claude route under direct throws', async () => {
    setEnv({ AUDIT_ROUTE: 'direct' });
    declareRoutePurpose('audit');
    await assert.rejects(
      createAnthropicClient({ backend: 'sdk', fresh: true, azureRoute: ACTIVE.claudeRoute }),
      (e) => e.auditRoute === true,
    );
  });

  it('final review: auto-detect leaves Azure under direct; an explicit azure-claude choice is refused', () => {
    const env = { ...AZURE_ENV, GEMINI_API_KEY: 'g', AUDIT_ROUTE: 'direct' };
    assert.equal(selectProvider(null, { env, purpose: 'audit', assertAzure: () => {} }), 'gemini');
    assert.throws(() => selectProvider('azure-claude', { env, purpose: 'audit', assertAzure: () => {} }), /contradicts AUDIT_ROUTE=direct/);
    // Negative control: unset → today's work-profile rule (azure-claude).
    assert.equal(selectProvider(null, { env: { ...env, AUDIT_ROUTE: '' }, purpose: 'audit', azureActive: true, assertAzure: () => {} }), 'azure-claude');
  });
});

describe('AUDIT_ROUTE=azure is Azure ONLY, at every seam', () => {
  beforeEach(() => { providerEnv.beforeEach(); _resetRoutePurposeForTest(); _resetClientCache(); });
  afterEach(() => { providerEnv.afterEach(); _resetRoutePurposeForTest(); _resetClientCache(); });

  it('Gemini is unavailable under azure even with an active profile and a key', () => {
    const r = resolveProviderAvailability('gemini', { azure: ACTIVE, env: { AUDIT_ROUTE: 'azure', GEMINI_API_KEY: 'g' }, purpose: 'audit' });
    assert.equal(r.available, false);
    assert.match(r.reason, /AUDIT_ROUTE=azure — Gemini has no Azure route/);
    // Negative control: default keeps today's behaviour (a named Gemini voice is callable).
    assert.equal(resolveProviderAvailability('gemini', { azure: ACTIVE, env: { GEMINI_API_KEY: 'g' }, purpose: 'audit' }).available, true);
  });

  it('final review: any non-Azure choice, or an inactive profile, is refused under azure', () => {
    const env = { ...AZURE_ENV, GEMINI_API_KEY: 'g', ANTHROPIC_API_KEY: 'a', AUDIT_ROUTE: 'azure' };
    assert.throws(() => selectProvider('gemini', { env, purpose: 'audit', azureActive: true, assertAzure: () => {} }), /AUDIT_ROUTE=azure requires the azure-claude/);
    assert.throws(() => selectProvider(null, { env, purpose: 'audit', azureActive: false, assertAzure: () => {} }), /AZURE_OPENAI_ENDPOINT is not set/);
    assert.equal(selectProvider(null, { env, purpose: 'audit', azureActive: true, assertAzure: () => {} }), 'azure-claude');
  });

  it('Anthropic seam: with the profile OFF a bare client is refused before any request', async () => {
    setEnv({ AUDIT_ROUTE: 'azure', ANTHROPIC_API_KEY: 'sk-ant-test' });
    declareRoutePurpose('audit');
    const t = captureTransport({});
    await assert.rejects(createAnthropicClient({ backend: 'sdk', fresh: true, fetch: t.fetchImpl }), (e) => e.auditRoute === true);
    assert.equal(t.calls.length, 0);
  });

  it('Anthropic seam: an explicit public route (azureRoute: null) is refused under azure', async () => {
    setEnv({ ...AZURE_ENV, AUDIT_ROUTE: 'azure', ANTHROPIC_API_KEY: 'sk-ant-test' });
    declareRoutePurpose('audit');
    await assert.rejects(createAnthropicClient({ backend: 'sdk', fresh: true, azureRoute: null }), (e) => e.auditRoute === true);
  });

  it('negative control: with the profile ON a bare client adopts the Azure route under azure', async () => {
    setEnv({ ...AZURE_ENV, AUDIT_ROUTE: 'azure', ANTHROPIC_API_KEY: 'sk-ant-test' });
    declareRoutePurpose('audit');
    const t = captureTransport({ id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
    const client = await createAnthropicClient({ backend: 'sdk', fresh: true, fetch: t.fetchImpl });
    await client.messages.create({ model: 'claude-x', max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] });
    assert.equal(new URL(t.calls[0].url).host, AZURE_HOST);
  });
});
