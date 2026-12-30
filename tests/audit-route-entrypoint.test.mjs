// AUDIT_ROUTE at the real entry point: `openai-audit.mjs` (also what the pre-push
// hook runs, with the inherited env) against TWO local HTTP servers — one posing
// as the public OpenAI API (OPENAI_BASE_URL), one as the Azure endpoint. Each
// records the requests it receives and answers 400, so no run gets past its
// first call. The assertion is on WHICH server the audit's requests reached.
//
// Hermetic: every provider/routing var is scrubbed (AZURE_* included), the
// store and learning are off, the shared layer is disabled, HOME is a temp dir,
// and DOTENV_CONFIG_PATH is an operator pin to a file that does not exist, so
// no real `.env` can be read. No request leaves 127.0.0.1.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp } from './helpers/fixtures.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(REPO_ROOT, 'scripts', 'openai-audit.mjs');

function recordingServer() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    req.resume();
    req.on('end', () => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'route-test server: refused', type: 'invalid_request_error' } }));
    });
  });
  return { hits, server };
}

let pub; let az; let tmp; let planFile;
before(async () => {
  pub = recordingServer(); az = recordingServer();
  await new Promise((r) => pub.server.listen(0, '127.0.0.1', r));
  await new Promise((r) => az.server.listen(0, '127.0.0.1', r));
  tmp = mkdtemp('audit-route-entry-');
  planFile = path.join(tmp, 'tiny-plan.md');
  fs.writeFileSync(planFile, '# Plan: route probe\n\nTouch `scripts/lib/audit-route.mjs` only.\n');
});
after(() => {
  pub.server.close(); az.server.close();
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
});

const SCRUB = /^(AZURE_|OPENAI_|ANTHROPIC_|GEMINI_|OPENROUTER_|FINAL_REVIEW_|CLAUDE_|AUDIT_|LEARNING_|DOTENV_CONFIG_PATH$|_AUDIT_LOOP)/;

function runAudit(extra) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!SCRUB.test(k)) env[k] = v;
  Object.assign(env, {
    HOME: tmp, USERPROFILE: tmp,
    AUDIT_LOOP_DISABLE_SHARED: '1', AUDIT_DB_URL: '', AUDIT_POSTGRES_URL: '', LEARNING_DISABLE: '1',
    DOTENV_CONFIG_PATH: path.join(tmp, 'no-such.env'),
    MODEL_CATALOG_REFRESH: 'skip', CLAUDE_BACKEND: 'sdk', NODE_ENV: 'test',
    OPENAI_BASE_URL: `http://127.0.0.1:${pub.server.address().port}/v1`,
    AZURE_OPENAI_ENDPOINT: `http://127.0.0.1:${az.server.address().port}`,
    AZURE_OPENAI_API_KEY: 'fake-azure-key', AZURE_OPENAI_GPT_DEPLOYMENT: 'gpt-dep',
    ...extra,
  });
  for (const [k, v] of Object.entries(extra)) if (v === undefined) delete env[k];
  pub.hits.length = 0; az.hits.length = 0;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, 'plan', planFile, '--mode', 'plan', '--out', path.join(tmp, 'out.json')], { cwd: REPO_ROOT, env });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdout.on('data', () => {});
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 120000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, timedOut, stderr, pubHits: [...pub.hits], azHits: [...az.hits] }); });
  });
}

describe('openai-audit.mjs honours AUDIT_ROUTE (emitted requests, two local servers)', () => {
  it('AUDIT_ROUTE=direct: the GPT requests reach the public server and NEVER the Azure one', async () => {
    const r = await runAudit({ AUDIT_ROUTE: 'direct', OPENAI_API_KEY: 'sk-route-test' });
    assert.ok(r.pubHits.length > 0, `no request reached the public server\n${r.stderr.slice(-2000)}`);
    assert.deepEqual(r.azHits, [], 'an audit under AUDIT_ROUTE=direct reached Azure');
    assert.match(r.stderr, /\[route\] audit: gpt=custom endpoint \(OPENAI_BASE_URL\) via OPENAI_API_KEY from launch environment · AUDIT_ROUTE=direct/);
    assert.equal(r.timedOut, false, 'the audit hung after its first request');
    assert.notEqual(r.code, 0, 'every request was refused with a 400, so the audit cannot have succeeded');
  });

  it('negative control — AUDIT_ROUTE unset: the same audit reaches the Azure server and not the public one', async () => {
    const r = await runAudit({ OPENAI_API_KEY: 'sk-route-test' });
    assert.ok(r.azHits.length > 0, `no request reached the Azure server\n${r.stderr.slice(-2000)}`);
    assert.deepEqual(r.pubHits, []);
    assert.match(r.stderr, /\[route\] audit: gpt=azure via AZURE_OPENAI_API_KEY/);
    assert.equal(r.timedOut, false, 'the audit hung after its first request');
  });

  it('an invalid AUDIT_ROUTE stops before ANY request', async () => {
    const r = await runAudit({ AUDIT_ROUTE: 'bogus', OPENAI_API_KEY: 'sk-route-test' });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /AUDIT_ROUTE is set to an invalid value/);
    assert.ok(!r.stderr.includes('bogus'), 'the invalid value must not be echoed');
    assert.deepEqual([r.pubHits, r.azHits], [[], []]);
  });

  it('direct with no direct key: exit 1 "no route", no request anywhere (never a silent Azure fallback)', async () => {
    const r = await runAudit({ AUDIT_ROUTE: 'direct', OPENAI_API_KEY: undefined });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /no GPT route — AUDIT_ROUTE=direct but OPENAI_API_KEY is not set/);
    assert.deepEqual([r.pubHits, r.azHits], [[], []]);
  });

  it('AUDIT_ROUTE=azure with no Azure settings and a public key present: exit 1, zero requests to either server', async () => {
    const r = await runAudit({ AUDIT_ROUTE: 'azure', OPENAI_API_KEY: 'sk-route-test', AZURE_OPENAI_ENDPOINT: undefined, AZURE_OPENAI_API_KEY: undefined, AZURE_OPENAI_GPT_DEPLOYMENT: undefined });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /no GPT route — AUDIT_ROUTE=azure/);
    assert.deepEqual([r.pubHits, r.azHits], [[], []]);
  });

  it('AUDIT_ROUTE=azure read from the SHARED file, no Azure settings, a public key beside it: exit 1, zero requests', async () => {
    const shared = path.join(tmp, '.audit-loop.env');
    fs.writeFileSync(shared, 'AUDIT_ROUTE=azure\nOPENAI_API_KEY=sk-route-test\n');
    try {
      const none = undefined;
      const r = await runAudit({ AUDIT_LOOP_DISABLE_SHARED: none, AUDIT_ROUTE: none, OPENAI_API_KEY: none, AZURE_OPENAI_ENDPOINT: none, AZURE_OPENAI_API_KEY: none, AZURE_OPENAI_GPT_DEPLOYMENT: none });
      assert.equal(r.code, 1);
      assert.match(r.stderr, /no GPT route — AUDIT_ROUTE=azure/);
      assert.deepEqual([r.pubHits, r.azHits], [[], []]);
    } finally { fs.rmSync(shared, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });

  it('the route line never carries the key value', async () => {
    const key = 'sk-route-test-SECRETVALUE-7f3a9c';
    const r = await runAudit({ AUDIT_ROUTE: 'direct', OPENAI_API_KEY: key });
    assert.match(r.stderr, /\[route\] audit: gpt=custom endpoint \(OPENAI_BASE_URL\) via OPENAI_API_KEY/, 'vacuous-pass guard: the route line was printed');
    assert.ok(!r.stderr.includes(key) && !r.stderr.includes('SECRETVALUE'), 'a key value reached stderr');
  });
});

describe('openai-audit.mjs fails CLOSED on a discovered .env it cannot read', () => {
  it('an unreadable local layer stops the audit before any request', async () => {
    const dirAsEnv = path.join(tmp, 'unreadable.env');
    fs.mkdirSync(dirAsEnv, { recursive: true }); // EISDIR on read
    const r = await runAudit({ OPENAI_API_KEY: 'sk-route-test', DOTENV_CONFIG_PATH: dirAsEnv });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /a discovered \.env layer could not be read/);
    assert.deepEqual([r.pubHits, r.azHits], [[], []]);
  });
});
