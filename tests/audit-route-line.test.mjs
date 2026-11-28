// The route line: route per provider, the credential VARIABLE, and the FILE that
// supplied it — never a value. Pure over readEnvLayers-shaped input, plus one
// end-to-end read of real files through readEnvLayers.
//
// Negative controls: the same key in the launch environment (differing from the
// files) is named `launch environment`, not a file; a launch value is named as a
// file `(via parent process)` only when the parent loader's injection record says
// so — an EQUAL value with no record is still `launch environment`.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { formatRouteLine, credentialOrigin, finalReviewProvider } from '../scripts/lib/audit-route-line.mjs';
import { readEnvLayers, injectionDigest } from '../scripts/lib/load-shared-env.mjs';
import { mkdtemp } from './helpers/fixtures.mjs';

const SECRET = 'sk-test-SECRETVALUE-0123456789';
const WT = path.join('C:', 'repo', '.claude', 'worktrees', 'wt', '.env');
const MAIN = path.join('C:', 'repo', '.env');
const SHARED = path.join('C:', 'home', '.audit-loop.env');

function layersWith({ inherited = {}, wt = {}, main = {}, shared = {}, injected = {} }) {
  const localFiles = [{ path: WT, parsed: wt }, { path: MAIN, parsed: main }];
  const local = { ...main, ...wt };
  return { layers: { inherited, local, shared }, localFiles, sharedPath: SHARED, injected };
}

const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

describe('route line', () => {
  it('names the FILE that supplied the key and never the value', () => {
    const envLayers = layersWith({ main: { OPENAI_API_KEY: SECRET } });
    const line = formatRouteLine({ label: 'audit', providers: [{ name: 'gpt', route: 'public', credentialVar: 'OPENAI_API_KEY' }], envLayers, auditRoute: 'direct' });
    assert.equal(line, `  [route] audit: gpt=public via OPENAI_API_KEY from ${MAIN} · AUDIT_ROUTE=direct\n`);
    assert.ok(!line.includes(SECRET) && !line.includes('SECRETVALUE'));
  });

  it('the worktree file wins over the main file, matching the runtime composition', () => {
    const envLayers = layersWith({ wt: { OPENAI_API_KEY: 'sk-wt' }, main: { OPENAI_API_KEY: 'sk-main' } });
    assert.equal(credentialOrigin('OPENAI_API_KEY', envLayers), WT);
  });

  it('falls to the shared file only when no local file sets it', () => {
    assert.equal(credentialOrigin('OPENAI_API_KEY', layersWith({ shared: { OPENAI_API_KEY: SECRET } })), SHARED);
  });

  it('negative control: a launch-environment value that differs from every file is named launch environment', () => {
    const envLayers = layersWith({ inherited: { OPENAI_API_KEY: 'sk-shell' }, main: { OPENAI_API_KEY: SECRET } });
    assert.equal(credentialOrigin('OPENAI_API_KEY', envLayers), 'launch environment');
  });

  it('a launch value a parent loader RECORDED injecting is that file, via a parent process', () => {
    const injected = { OPENAI_API_KEY: { d: injectionDigest(SECRET), o: 'local', f: MAIN } };
    const envLayers = layersWith({ inherited: { OPENAI_API_KEY: SECRET }, main: { OPENAI_API_KEY: SECRET }, injected });
    assert.equal(credentialOrigin('OPENAI_API_KEY', envLayers), `${MAIN} (via parent process)`);
  });

  it('negative control: an EQUAL launch value with no injection record is the launch environment', () => {
    const envLayers = layersWith({ inherited: { OPENAI_API_KEY: SECRET }, main: { OPENAI_API_KEY: SECRET } });
    assert.equal(credentialOrigin('OPENAI_API_KEY', envLayers), 'launch environment');
  });

  it('a record whose digest no longer matches (the launcher re-set the key) is the launch environment', () => {
    const injected = { OPENAI_API_KEY: { d: injectionDigest('sk-old'), o: 'local', f: MAIN } };
    const envLayers = layersWith({ inherited: { OPENAI_API_KEY: SECRET }, injected });
    assert.equal(credentialOrigin('OPENAI_API_KEY', envLayers), 'launch environment');
  });

  it('unset and empty read as "not set"', () => {
    assert.equal(credentialOrigin('OPENAI_API_KEY', layersWith({})), 'not set');
    assert.equal(credentialOrigin('OPENAI_API_KEY', layersWith({ main: { OPENAI_API_KEY: '' } })), 'not set');
  });

  it('final-review providers name the variable their route reads', () => {
    assert.equal(finalReviewProvider('gemini').credentialVar, 'GEMINI_API_KEY');
    assert.equal(finalReviewProvider('claude-opus').credentialVar, 'ANTHROPIC_API_KEY');
    assert.equal(finalReviewProvider('azure-claude', {}, { claudeRoute: { credentialVar: 'AZURE_AI_API_KEY' } }).credentialVar, 'AZURE_AI_API_KEY');
    assert.equal(finalReviewProvider('openrouter', { OPENROUTER_API_KEY: 'x' }).credentialVar, 'OPENROUTER_API_KEY');
  });

  it('end to end through readEnvLayers: a real .env file is named by its path', () => {
    const dir = mkdtemp('route-line-'); dirs.push(dir);
    const envFile = path.join(dir, 'pinned.env');
    fs.writeFileSync(envFile, `OPENAI_API_KEY=${SECRET}\n`);
    const envLayers = readEnvLayers(dir, { inherited: {}, localEnvPath: envFile, sharedPath: path.join(dir, 'none.env') });
    const line = formatRouteLine({ label: 'audit', providers: [{ name: 'gpt', route: 'public', credentialVar: 'OPENAI_API_KEY' }], envLayers, auditRoute: 'default' });
    assert.ok(line.includes(envFile), line);
    assert.ok(!line.includes(SECRET) && !line.includes('SECRETVALUE'), line);
  });
});
