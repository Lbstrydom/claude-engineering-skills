import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { buildAzureConfig } from '../scripts/lib/config.mjs';

const FULL = {
  AZURE_OPENAI_ENDPOINT: 'https://r.openai.azure.com',
  AZURE_OPENAI_API_KEY: 'k',
  AZURE_OPENAI_GPT_DEPLOYMENT: 'gpt-5.3-chat',
};

describe('buildAzureConfig — opt-in gate', () => {
  it('is inert (active=false) when AZURE_OPENAI_ENDPOINT is absent', () => {
    const c = buildAzureConfig({});
    assert.equal(c.active, false);
    assert.equal(c.openaiEndpoint, null);
    assert.equal(c.apiVersion, 'preview'); // v1-surface literal
    // Pinned literal, deliberately not read back from config: a change to the
    // default embedding deployment is a VECTOR-SPACE change (a repo indexed on
    // the old one gets auto-promoted to a full re-index), so it must never
    // happen silently. If this line needs editing, that is the point.
    assert.equal(c.embedDeployment, 'text-embedding-3-large');
    assert.equal(c.claudeApiShape, 'anthropic');
  });

  it('activates and defaults correctly with the minimal valid set', () => {
    const c = buildAzureConfig(FULL);
    assert.equal(c.active, true);
    assert.equal(c.gptDeployment, 'gpt-5.3-chat');
    assert.equal(c.apiVersion, 'preview');
    assert.equal(c.foundryApiPath, '/openai/v1');
  });
});

describe('buildAzureConfig — one api-version variable per surface', () => {
  it('AZURE_OPENAI_API_VERSION pins the deployment surface only, never the v1 route', () => {
    // The dated value every work repo sets used to pin the v1 route too.
    // A NON-default value, so an implementation ignoring the override fails.
    const c = buildAzureConfig({ ...FULL, AZURE_OPENAI_API_VERSION: '2024-10-21' });
    assert.equal(c.deploymentApiVersion, '2024-10-21');
    assert.equal(c.apiVersion, 'preview');
  });

  it('both overrides set together each reach only their own surface', () => {
    const c = buildAzureConfig({ ...FULL, AZURE_OPENAI_API_VERSION: '2024-10-21', AZURE_FOUNDRY_API_VERSION: 'latest' });
    assert.equal(c.deploymentApiVersion, '2024-10-21');
    assert.equal(c.apiVersion, 'latest');
  });

  it('AZURE_FOUNDRY_API_VERSION pins the v1 route only, never the deployment surface', () => {
    const c = buildAzureConfig({ ...FULL, AZURE_FOUNDRY_API_VERSION: 'latest' });
    assert.equal(c.apiVersion, 'latest');
    assert.equal(c.deploymentApiVersion, '2025-03-01-preview');
  });

  it('a whitespace-only value falls back to each surface default', () => {
    const c = buildAzureConfig({ ...FULL, AZURE_OPENAI_API_VERSION: '  ', AZURE_FOUNDRY_API_VERSION: ' ' });
    assert.equal(c.apiVersion, 'preview');
    assert.equal(c.deploymentApiVersion, '2025-03-01-preview');
  });
});

describe('buildAzureConfig — fail-fast (all-or-nothing), redacted', () => {
  it('throws naming AZURE_OPENAI_API_KEY when endpoint set but key missing', () => {
    assert.throws(
      () => buildAzureConfig({ AZURE_OPENAI_ENDPOINT: 'https://r.openai.azure.com', AZURE_OPENAI_GPT_DEPLOYMENT: 'd' }),
      /AZURE_OPENAI_API_KEY/,
    );
  });

  it('throws naming AZURE_OPENAI_GPT_DEPLOYMENT when missing', () => {
    assert.throws(
      () => buildAzureConfig({ AZURE_OPENAI_ENDPOINT: 'https://r.openai.azure.com', AZURE_OPENAI_API_KEY: 'k' }),
      /AZURE_OPENAI_GPT_DEPLOYMENT/,
    );
  });

  it('never echoes the key value in the error (and DOES throw)', () => {
    // Key present but GPT deployment missing → must throw on the deployment,
    // never including the key value. assert.throws fails if it does NOT throw.
    assert.throws(
      () => buildAzureConfig({ AZURE_OPENAI_ENDPOINT: 'https://r.openai.azure.com', AZURE_OPENAI_API_KEY: 'SECRETKEY' }),
      (e) => e.message.includes('AZURE_OPENAI_GPT_DEPLOYMENT') && !e.message.includes('SECRETKEY'),
    );
  });

  it('rejects an invalid AZURE_CLAUDE_API_SHAPE', () => {
    assert.throws(() => buildAzureConfig({ ...FULL, AZURE_CLAUDE_API_SHAPE: 'bedrock' }), /AZURE_CLAUDE_API_SHAPE/);
  });
});

describe('buildAzureConfig — sentinel vs deployment separation (H4)', () => {
  it('reads the wire deployment from AZURE_*_DEPLOYMENT, leaving sentinels untouched', () => {
    // OPENAI_AUDIT_MODEL stays a sentinel concern (config.openaiConfig); azure
    // config only carries the deployment name — no remap of gpt-5.3 here.
    const c = buildAzureConfig({ ...FULL, AZURE_FOUNDRY_CLAUDE_DEPLOYMENT: 'opus-4-6' });
    assert.equal(c.gptDeployment, 'gpt-5.3-chat');
    assert.equal(c.claudeDeployment, 'opus-4-6');
  });
});

// Upstream report (2026-09-01): AZURE_FOUNDRY_CLAUDE_DEPLOYMENT used to fall
// back to the hardcoded literal 'claude-opus-4-7' when unset — a guessed
// Azure deployment name with no reason to exist in an arbitrary tenant. A
// consumer repo (storyline) recorded four real final-review runs against
// that guess before a human noticed. Unlike gptDeployment (required — throws
// in the all-or-nothing gate above), claudeDeployment is legitimately absent
// on an Azure profile that never uses azure-claude (e.g. GPT auditor + Gemini
// final review), so buildAzureConfig itself must NOT throw here — it must
// resolve to `null` and let the per-call-site gates that already exist
// (gemini-review.mjs's assertAzureClaudeReady, provider-availability.mjs,
// azure-doctor.mjs's "configured" probe) fail loudly at the point azure-claude
// is actually selected.
describe('buildAzureConfig — no guessed Claude deployment (regression)', () => {
  it('claudeDeployment is null, never a guessed literal, when unset', () => {
    const c = buildAzureConfig(FULL);
    assert.equal(c.claudeDeployment, null);
    assert.notEqual(c.claudeDeployment, 'claude-opus-4-7');
  });

  it('a concrete CLAUDE_FINAL_REVIEW_MODEL still wins over null (existing forgiving-fallback path)', () => {
    const c = buildAzureConfig({ ...FULL, CLAUDE_FINAL_REVIEW_MODEL: 'claude-opus-4-8' });
    assert.equal(c.claudeDeployment, 'claude-opus-4-8');
  });

  it('a sentinel CLAUDE_FINAL_REVIEW_MODEL (e.g. latest-opus) does not leak onto the wire — still null', () => {
    const c = buildAzureConfig({ ...FULL, CLAUDE_FINAL_REVIEW_MODEL: 'latest-opus' });
    assert.equal(c.claudeDeployment, null);
  });
});

// End-to-end: with the literal fallback gone, azureConfig.claudeDeployment is
// genuinely null on an Azure profile with no AZURE_FOUNDRY_CLAUDE_DEPLOYMENT,
// so gemini-review.mjs's assertAzureClaudeReady() — previously dead code,
// because the guess made claudeDeployment permanently truthy — now actually
// fires. Subprocess (not in-process) because azureConfig is a frozen
// module-level snapshot built at import time (same convention as the
// "openai-audit.mjs entry gate" probe above).
describe('gemini-review.mjs azure-claude selection — fails loudly, never guesses (regression)', () => {
  const runPingProbe = (extraEnv) => {
    try {
      execFileSync(process.execPath, ['scripts/gemini-review.mjs', 'ping', '--provider', 'azure-claude'], {
        encoding: 'utf8', timeout: 60000, stdio: 'pipe',
        env: {
          PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT,
          AUDIT_LOOP_DISABLE_SHARED: '1',
          DOTENV_CONFIG_PATH: 'nonexistent-dotenv-probe.env', // keep the repo .env out
          ...extraEnv,
        },
      });
      return { ok: true, output: '' };
    } catch (err) {
      return { ok: false, output: `${err.stdout || ''}${err.stderr || ''}` };
    }
  };

  it('Azure active, no AZURE_FOUNDRY_CLAUDE_DEPLOYMENT → exits non-zero naming the missing var', () => {
    const r = runPingProbe({
      AZURE_OPENAI_ENDPOINT: 'https://probe.openai.azure.com',
      AZURE_OPENAI_API_KEY: 'probe-key',
      AZURE_OPENAI_GPT_DEPLOYMENT: 'gpt-5-3',
      // AZURE_FOUNDRY_CLAUDE_DEPLOYMENT deliberately absent.
    });
    assert.equal(r.ok, false);
    assert.match(r.output, /AZURE_FOUNDRY_CLAUDE_DEPLOYMENT/,
      'must name the missing var, not silently resolve to a guessed deployment');
    assert.doesNotMatch(r.output, /claude-opus-4-7/,
      'must never fall back to the guessed literal on the wire');
  });
});

// 2026-07-14 fresh-installer audit P0: openai-audit.mjs's OPENAI_API_KEY
// gate fired unconditionally, blocking the primary audit entry point for an
// Azure-only corporate install (which authenticates via AZURE_OPENAI_API_KEY
// through createOpenAIClient — it has no OPENAI_API_KEY at all, per
// defaults/work-profile.env.example). Subprocess probes because the gate
// lives inside main() and config freezes at import (same convention as
// tests/tiered-pipeline-wiring.test.mjs).
describe('openai-audit.mjs entry gate — Azure-only installs must pass (P0 regression)', () => {
  const runProbe = (extraEnv) => {
    try {
      execFileSync(process.execPath, ['scripts/openai-audit.mjs', 'plan', 'nonexistent-plan-probe.md'], {
        encoding: 'utf8', timeout: 60000, stdio: 'pipe',
        env: {
          PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT,
          AUDIT_LOOP_DISABLE_SHARED: '1',
          DOTENV_CONFIG_PATH: 'nonexistent-dotenv-probe.env', // keep the repo .env out
          ...extraEnv,
        },
      });
      return { ok: true, output: '' };
    } catch (err) {
      return { ok: false, output: `${err.stdout || ''}${err.stderr || ''}` };
    }
  };

  it('no keys at all → still demands OPENAI_API_KEY (public-path behavior unchanged)', () => {
    const r = runProbe({});
    assert.equal(r.ok, false);
    assert.match(r.output, /OPENAI_API_KEY environment variable required/);
  });

  it('Azure-only (work-profile.env.example shape, no OPENAI_API_KEY) → passes the key gate', () => {
    const r = runProbe({
      AZURE_OPENAI_ENDPOINT: 'https://probe.openai.azure.com',
      AZURE_OPENAI_API_KEY: 'probe-key',
      AZURE_OPENAI_GPT_DEPLOYMENT: 'gpt-5-3',
    });
    assert.equal(r.ok, false, 'still exits non-zero — but on the missing plan file, not the key gate');
    assert.doesNotMatch(r.output, /OPENAI_API_KEY environment variable required/,
      'an Azure-only install must never be blocked by the public-key gate');
    assert.match(r.output, /File not found/, 'proves execution progressed past the gate to the plan read');
  });
});
