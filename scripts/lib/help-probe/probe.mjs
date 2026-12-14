/**
 * @fileoverview Run one CLI with `--help` under the instrumented preload and
 * report whether it stayed read-only. Library for `check-help-readonly.mjs`.
 *
 * `--help` must be a pure read: AGENTS.md's unknown-flag rule exists because a
 * CLI that does not recognise `--help` simply RUNS (`arch-intent-bootstrap.mjs
 * --help` ran the bootstrap, 2026-11-21). The probe therefore treats "ignored
 * `--help`" and "handled it" alike — it only asks what the process TRIED to do.
 *
 * @module scripts/lib/help-probe/probe
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from '../child-process.mjs';
import { pathToFileURL } from 'node:url';

const PRELOAD = path.join(import.meta.dirname, 'preload.mjs');

/** Captured stdout cap; ANY byte beyond it sets `stdoutTruncated` (a usage block that large is itself a finding). */
export const STDOUT_CAP = 65536;

/** Seconds a `--help` may take before it counts as having started real work. */
export const HELP_TIMEOUT_MS = 60000;

/** A fake value for every Azure setting the `azure` profile turns on: plainly not a real resource or secret. */
const FAKE = 'help-probe';

/**
 * The provider profiles every CLI is probed under. **Why (2026-11-30).** A probe sees
 * only the code its environment reaches: `azure-doctor --help` made a live call on an
 * Azure consumer but read clean here, because this machine has no Azure settings, so
 * the gate never ran any Azure-only path. `public` scrubs every `AZURE_*` the CLI
 * could see (an empty value is "unset" to the config AND stops `.env` refilling it),
 * so its verdict no longer depends on the machine; `azure` sets a fake, unreachable
 * profile. `ambient` must therefore be what the CLI will SEE: the process env AND the
 * env files it loads (the gate passes `readEnvLayers(root).env`), never `process.env`
 * alone, or a key that lives only in `~/.audit-loop.env` escapes the scrub.
 * `AZURE_OPENAI_ENDPOINT`, the key that switches Azure on, is scrubbed even when absent.
 *
 * @param {NodeJS.ProcessEnv} [ambient]
 * @returns {Record<string, Record<string, string>>} profile name → env overrides
 */
export function probeProfiles(ambient = process.env) {
  const scrub = Object.fromEntries([...new Set(['AZURE_OPENAI_ENDPOINT', ...Object.keys(ambient)])].filter((k) => k.startsWith('AZURE_')).map((k) => [k, '']));
  return {
    public: scrub,
    azure: {
      ...scrub,
      AZURE_OPENAI_ENDPOINT: `https://${FAKE}.invalid`, AZURE_OPENAI_API_KEY: FAKE,
      AZURE_OPENAI_EMBED_DEPLOYMENT: FAKE, AZURE_OPENAI_GPT_DEPLOYMENT: FAKE, AZURE_FOUNDRY_CLAUDE_DEPLOYMENT: FAKE,
    },
  };
}

/**
 * @param {string} scriptAbs absolute path of the CLI
 * @param {{cwd: string, timeoutMs?: number, args?: string[], label?: string, captureStdout?: boolean, envOverrides?: Record<string, string>}} opts
 *   `envOverrides` (a {@link probeProfiles} entry) is applied BEFORE the poisoning, so no profile can unpoison a store or proxy.
 * @returns {Promise<{file: string, kinds: string[], violations: Array<{kind:string, detail:string}>, exitCode: number|null, timedOut: boolean}>}
 */
export function probeHelp(scriptAbs, { cwd, timeoutMs = HELP_TIMEOUT_MS, args = ['--help'], label = path.basename(scriptAbs), captureStdout = false, envOverrides = {} }) {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'help-probe-'));
  const log = path.join(logDir, 'log.jsonl');
  fs.writeFileSync(log, '');
  // Poisoned env: nothing the CLI reads can point it at a real store or service.
  const env = {
    ...process.env,
    ...envOverrides,
    HELP_PROBE_LOG: log,
    // APPENDED to any ambient NODE_OPTIONS (--no-warnings, memory limits, loaders), never replacing it.
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(PRELOAD).href}`].filter(Boolean).join(' '),
    AUDIT_DB_URL: '', AUDIT_DB_TEST_URL: '', DATABASE_URL: '',
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
  };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptAbs, ...args], { cwd, env, stdio: ['ignore', captureStdout ? 'pipe' : 'ignore', 'ignore'] });
    let stdout = '';
    let stdoutTruncated = false;
    if (captureStdout) { child.stdout.setEncoding('utf8'); child.stdout.on('data', (d) => {
      const room = STDOUT_CAP - stdout.length;
      if (d.length > room) stdoutTruncated = true; // ANY discarded output, even past an exactly-full buffer
      if (room > 0) stdout += d.slice(0, room);
    }); }
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); child.stdout?.destroy(); }, timeoutMs);
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      const violations = [];
      // An unobservable probe is NOT a clean one: an unreadable log or a torn line
      // means this run cannot vouch for the CLI, so it is itself a finding.
      try {
        for (const line of fs.readFileSync(log, 'utf-8').split('\n')) {
          if (!line.trim()) continue;
          try { violations.push(JSON.parse(line)); } catch { violations.push({ kind: 'probe-error', detail: 'torn log line' }); }
        }
      } catch (err) { violations.push({ kind: 'probe-error', detail: `log unreadable: ${err.message}` }); }
      fs.rmSync(logDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      if (timedOut) violations.push({ kind: 'hang', detail: `no exit within ${timeoutMs}ms` });
      const kinds = [...new Set(violations.map((v) => v.kind))].sort();
      resolve({ file: label, kinds, violations, exitCode, timedOut, stdout, stdoutTruncated });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      fs.rmSync(logDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      // A CLI that could not even be spawned was not shown read-only.
      resolve({ file: label, kinds: ['probe-error'], violations: [{ kind: 'probe-error', detail: `spawn failed: ${err.message}` }], exitCode: null, timedOut: false });
    });
  });
}

/** Run `fn` over `items` with bounded concurrency, preserving order. */
export async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}
