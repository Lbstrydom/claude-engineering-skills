import './no-network-preload.mjs';
import fs from 'node:fs';

const blockedFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
  if (url !== 'https://audit-test.invalid/v1/responses') return blockedFetch(input, init);
  if (!process.env.AUDIT_TEST_AUTH_LOG) throw new Error('AUDIT_TEST_AUTH_LOG is required');
  fs.appendFileSync(process.env.AUDIT_TEST_AUTH_LOG, 'responses\n');
  return new Response(JSON.stringify({ error: { message: 'Incorrect API key: test fixture', type: 'invalid_request_error', code: 'invalid_api_key' } }), {
    status: 401, headers: { 'content-type': 'application/json' },
  });
};
