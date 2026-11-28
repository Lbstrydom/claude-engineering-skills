/**
 * @fileoverview The one stderr line an audit or final review prints before it
 * spends: which ROUTE each provider takes, which credential VARIABLE that route
 * reads, and the FILE that supplied it. Never a value.
 *
 * **Why (2026-11-28, a work consumer on the Azure profile).** A plan audit's GPT
 * rounds ran on Azure and nobody noticed; the only route line lived in
 * `check-setup` (`lib/install/audit-readiness.mjs`). The same day a worktree
 * `.env` hid the main checkout's keys and the GPT key came from a stale
 * `~/.audit-loop.env` — a 401 that read as "bad key", when the question was
 * "which file". Both are answered by one line at the start of the run.
 *
 * Attribution is `resolveVariable` (lib/env-provenance.mjs) over `readEnvLayers`
 * (lib/load-shared-env.mjs) — the runtime's own composition — taken to the
 * FILE: the `.env` in the local stack that holds the key (worktree before main),
 * or the shared file. A launch-environment value is named as a file
 * `(via parent process)` only when a parent loader's injection record
 * (`_AUDIT_LOOP_ENV_INJECTED`: name, digest, file) says it put that value there —
 * equal-to-a-file is not an origin, since a launcher may set the same value on
 * purpose. Anything else is `launch environment`. Values are compared in-process
 * (as digests) and never reach the line.
 *
 * @module scripts/lib/audit-route-line
 */
import { resolveVariable } from './env-provenance.mjs';
import { readEnvLayers, injectionDigest, localEnvLayerErrors } from './load-shared-env.mjs';
import { azureConfig } from './config.mjs';
import { auditAzureConfig, resolveProviderAvailability } from './provider-availability.mjs';
import { parseAuditRoute, declareRoutePurpose, AUDIT_ROUTE_VAR } from './audit-route.mjs';

/**
 * Where one credential came from, as a path or a layer name — never its value.
 * @param {string} name
 * @param {{layers: {inherited: object, local: object, shared: object}, localFiles?: Array<{path: string, parsed: object}>, sharedPath?: string|null}} envLayers
 * @returns {string}
 */
export function credentialOrigin(name, envLayers) {
  const sharedActive = envLayers.sharedPath != null;
  const v = resolveVariable(name, envLayers.layers, { sharedActive });
  if (v.source === 'unset' || v.value === '') return 'not set';
  const localFileWith = (value) => (envLayers.localFiles || []).find((f) => f.parsed?.[name] === value)?.path ?? '.env';
  if (v.source === 'local') return localFileWith(v.value);
  if (v.source === 'shared') return envLayers.sharedPath ?? '~/.audit-loop.env';
  // inherited: a PARENT's loader recorded what it injected (name, digest, file).
  // Only that record makes it a file value; equal-to-a-file is not an origin —
  // a launcher can set the same value on purpose.
  const rec = envLayers.injected?.[name];
  if (rec?.f && rec.d === injectionDigest(v.value)) return `${rec.f} (via parent process)`;
  return 'launch environment';
}

/**
 * PURE. `[route] <label>: <name>=<route> via <VAR> from <origin> · … · AUDIT_ROUTE=<value>`.
 * @param {{label: string, providers: Array<{name: string, route: string, credentialVar: string|null}>, envLayers: object, auditRoute: string}} a
 * @returns {string} one line, newline-terminated
 */
export function formatRouteLine({ label, providers, envLayers, auditRoute }) {
  const parts = providers.map((p) => (p.credentialVar
    ? `${p.name}=${p.route} via ${p.credentialVar} from ${credentialOrigin(p.credentialVar, envLayers)}`
    : `${p.name}=${p.route}`));
  return `  [route] ${label}: ${parts.join(' · ')} · ${AUDIT_ROUTE_VAR}=${auditRoute}\n`;
}

/** The GPT auditor's route under the audit view of the Azure config. */
export function gptAuditProvider(azure = auditAzureConfig(), env = process.env) {
  if (azure.active) return { name: 'gpt', route: 'azure', credentialVar: 'AZURE_OPENAI_API_KEY' };
  // The public client honours OPENAI_BASE_URL; a custom endpoint is not "public OpenAI" and must not read as it.
  const custom = (env.OPENAI_BASE_URL || '').trim();
  return { name: 'gpt', route: custom ? 'custom endpoint (OPENAI_BASE_URL)' : 'public', credentialVar: 'OPENAI_API_KEY' };
}

/**
 * The credential variable a final-review provider reads — one table.
 * @param {string} provider - a selectProvider() id
 * @param {Record<string,string|undefined>} [env]
 */
export function finalReviewProvider(provider, env = process.env, azure = azureConfig) {
  const set = (k) => Boolean((env[k] || '').trim());
  switch (provider) {
    case 'gemini': return { name: 'final-review', route: 'gemini (public)', credentialVar: 'GEMINI_API_KEY' };
    case 'claude-opus': return { name: 'final-review', route: 'claude-opus (public)', credentialVar: 'ANTHROPIC_API_KEY' };
    case 'azure-claude': return { name: 'final-review', route: 'azure-claude (azure)', credentialVar: azure.claudeRoute?.credentialVar || 'AZURE_OPENAI_API_KEY' };
    case 'openrouter': return { name: 'final-review', route: 'openrouter (public)', credentialVar: set('FINAL_REVIEW_API_KEY') ? 'FINAL_REVIEW_API_KEY' : 'OPENROUTER_API_KEY' };
    case 'openai-compatible': return { name: 'final-review', route: 'openai-compatible', credentialVar: 'FINAL_REVIEW_API_KEY' };
    default: return { name: 'final-review', route: String(provider), credentialVar: null };
  }
}

/**
 * The line for this process, or a degraded line — a diagnostic must never fail
 * the run it describes.
 * @param {string} label
 * @param {Array<{name: string, route: string, credentialVar: string|null}>} providers
 * @param {{cwd?: string, env?: Record<string,string|undefined>}} [opts]
 */
export function routeLineFor(label, providers, { cwd = process.cwd(), env = process.env } = {}) {
  try {
    return formatRouteLine({ label, providers, envLayers: readEnvLayers(cwd), auditRoute: parseAuditRoute(env) });
  } catch (err) {
    return `  [route] ${label}: ${providers.map((p) => `${p.name}=${p.route}`).join(' · ')} (key origin not measured: ${err?.code || err?.name || 'error'})\n`;
  }
}

/**
 * First thing in an audit-family CLI's `main()`: declare the process an audit
 * (scripts/lib/audit-route.mjs) and validate `AUDIT_ROUTE` before any spend.
 * Prints the refusal and sets exit 1 on an invalid value.
 * @param {Record<string,string|undefined>} [env]
 * @returns {boolean} false when the CLI must stop
 */
export function declareAuditProcessOrExit(env = process.env) {
  try {
    declareRoutePurpose('audit', env);
    // Fail CLOSED on a partial environment: a discovered .env that could not be
    // read may hold the very route or key this audit was meant to use, and
    // proceeding would silently use a lower layer's instead.
    const unread = localEnvLayerErrors();
    if (unread.length > 0) {
      process.stderr.write(`Error: a discovered .env layer could not be read (${unread.map((e) => `${e.code}: ${e.path}`).join('; ')}) — `
        + 'an audit will not run on a partial environment. Fix the file, or remove it.\n');
      process.exitCode = 1;
      return false;
    }
    return true;
  } catch (err) {
    if (!err?.auditRoute) throw err;
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
    return false;
  }
}

/**
 * The audit's GPT route gate: ask the route oracle; refuse with its reason when
 * there is no route, else print the route line. Before any spend.
 * @returns {boolean} false when the audit must stop (the refusal is already printed)
 */
export function announceGptAuditRouteOrRefuse() {
  const gpt = resolveProviderAvailability('openai');
  if (!gpt.available) {
    // The plain no-key case keeps its long-standing first line, which readers match on.
    const head = /^OPENAI_API_KEY not set/.test(gpt.reason || '') ? 'OPENAI_API_KEY environment variable required' : 'no GPT route';
    process.stderr.write(`Error: ${head} — ${gpt.reason}\n`
      + 'Set the key in .env or ~/.audit-loop.env (Azure: see docs/runbooks/azure-work-profile.md).\n');
    return false;
  }
  process.stderr.write(routeLineFor('audit', [gptAuditProvider()]));
  return true;
}
