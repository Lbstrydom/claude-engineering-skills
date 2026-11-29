import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

// The Azure config is a module-level snapshot taken at import, so the Azure branch of
// effectiveRequestFor's route is only reachable in a process started with the profile set.
const HELPERS = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'lib', 'audit', 'llm-helpers.mjs')).href;

function routeApiVersions(extraEnv) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('AZURE_') || k === 'AUDIT_ROUTE') delete env[k];
  Object.assign(env, {
    AZURE_OPENAI_ENDPOINT: 'https://r.openai.azure.com',
    AZURE_OPENAI_API_KEY: 'fake-key',
    AZURE_OPENAI_GPT_DEPLOYMENT: 'gpt-dep',
    LEARNING_DISABLE: '1',
    ...extraEnv,
  });
  const script = `
    const { effectiveRequestFor } = await import(${JSON.stringify(HELPERS)});
    const { z } = await import('zod');
    const o = { system: 's', messages: [{ role: 'user', content: 'u' }], schema: z.object({ a: z.string() }), schemaName: 'x' };
    const none = effectiveRequestFor(o).route;
    const own = effectiveRequestFor(o, { baseURL: 'https://r.openai.azure.com/openai', apiVersion: '2024-06-01' }).route;
    process.stdout.write(JSON.stringify({ transport: none.transport, none: none.apiVersion, own: own.apiVersion }));
  `;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' }));
}

describe('effectiveRequestFor — Azure route api-version', () => {
  it('reports the deployment api-version the GPT call sends, never the v1 Foundry one', () => {
    const r = routeApiVersions({ AZURE_OPENAI_API_VERSION: '2024-10-21', AZURE_FOUNDRY_API_VERSION: 'latest' });
    assert.equal(r.transport, 'azure');
    assert.equal(r.none, '2024-10-21');
  });

  it('a supplied client reports its OWN api-version, not the configured one', () => {
    const r = routeApiVersions({ AZURE_OPENAI_API_VERSION: '2024-10-21' });
    assert.equal(r.own, '2024-06-01');
  });
});
