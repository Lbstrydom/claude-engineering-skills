/** Shared fixtures for the solo-control-audit CLI suites. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

/** Write a recipient policy under `dir` that does not list this repo; returns the env that selects it. */
export const refusingPolicy = (dir) => {
  const p = path.join(dir, 'policy.json');
  fs.writeFileSync(p, JSON.stringify({ version: 2, repos: { 'github.com/nobody/else': ['openai', 'gemini', 'openrouter', 'anthropic'] } }));
  return { SOLO_CONTROL_RECIPIENT_POLICY_PATH: p };
};

/** Run the CLI in `cwd` with inert placeholder keys (a regressed guard turns into a fast 401, never spend); the
 * repo is found via SOLO_CONTROL_REPO_ROOTS while OUT_DIR resolves under the temp cwd, so no real artifact is touched. */
export function soloControlCli(cwd, args, extraEnv = {}) {
  const env = {
    ...process.env, OPENAI_API_KEY: 'scrubbed', ANTHROPIC_API_KEY: 'scrubbed', GEMINI_API_KEY: 'scrubbed', DEEPSEEK_API_KEY: 'scrubbed',
    OPENROUTER_API_KEY: 'scrubbed', CLAUDE_BACKEND: 'sdk', SOLO_CONTROL_REPO_ROOTS: REPO_ROOT, MODEL_CATALOG_REFRESH: 'skip', ...extraEnv,
  };
  const r = spawnSync('node', [path.join(REPO_ROOT, 'scripts/solo-control-audit.mjs'), ...args], { cwd, encoding: 'utf8', env });
  return { out: `${r.stdout || ''}${r.stderr || ''}`, stdout: r.stdout || '', status: r.status };
}
