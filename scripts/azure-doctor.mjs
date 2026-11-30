#!/usr/bin/env node
/**
 * @fileoverview Azure deployment doctor — probe → select → confirm → persist,
 * for the three deployment-shaped env slots (`--target embed|gpt|claude`,
 * `embed` default for back-compat). The interactive, config-mutating
 * counterpart to the read-only `azure-limits` diagnostic (plan §2; separate
 * command by design — #3).
 *
 * Core logic is `runAzureDoctor(options, deps)` — a pure-ish application service
 * with every side effect injected (client, file IO, snapshot read, TTY, prompt,
 * writers), so the whole §2 CLI state matrix is unit-testable without a network
 * or a real `.env`. `main()` is a thin process adapter that wires the real deps.
 * Per-target discovery logic (candidate ladder, probe shape, error
 * classification) lives in `lib/azure/{embed,gpt,claude}-discovery.mjs`; this
 * file owns only the shared state machine and per-target wiring (`TARGETS`).
 *
 * Safety invariants:
 *   - **`--json` / non-TTY NEVER writes** (H7) — "does it write?" is a function of
 *     TTY alone; no flag overrides it.
 *   - A terminal `unverified` probe preserves the configured value and offers no
 *     replacement (H5).
 *   - The provenance-invalidation warning is embed-only (it warns about the
 *     architectural-memory vector space) and best-effort; a failed snapshot read
 *     never blocks a valid config fix (M7).
 *
 * Usage: node scripts/azure-doctor.mjs [--target embed|gpt|claude] [--fix] [--json] [--candidate <name>]... [--env-file <path>]
 *        node scripts/azure-doctor.mjs --routes [--json]   # read-only route table + probes
 *
 * @module scripts/azure-doctor
 */

import './lib/help-guard-run.mjs'; import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, dirname, sep } from 'node:path';
import readline from 'node:readline';
import { azureConfig } from './lib/config.mjs';
import { atomicWriteFileSync } from './lib/file-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { applyEnvSetting, resolveEnvValue } from './lib/env-setting.mjs';
import { selectEmbedDeployment as realSelectEmbed } from './lib/azure/embed-discovery.mjs';
import { selectGptDeployment as realSelectGpt } from './lib/azure/gpt-discovery.mjs';
import { selectClaudeDeployment as realSelectClaude } from './lib/azure/claude-discovery.mjs';
import { finishAndExit, armExitWatchdog } from './lib/cli-io.mjs';
import { readEnvLayers } from './lib/load-shared-env.mjs';
import { formatShadow, resolveVariable, LAYER_LABELS, SHADOW_REMEDY } from './lib/env-provenance.mjs';

/**
 * Per-target wiring: the env key it writes, the comment stamped above it, how
 * to read the currently-configured value off an `azureConfig` snapshot, and
 * the default `select*Deployment` used when a test hasn't injected `deps.select`.
 */
const TARGETS = Object.freeze({
  embed: {
    envKey: 'AZURE_OPENAI_EMBED_DEPLOYMENT',
    comment: '# Azure embedding deployment — verified + locked in by `npm run azure:doctor`.',
    configured: (azure) => azure.embedDeployment,
    defaultSelect: realSelectEmbed,
  },
  gpt: {
    envKey: 'AZURE_OPENAI_GPT_DEPLOYMENT',
    comment: '# Azure GPT deployment — verified + locked in by `npm run azure:doctor -- --target gpt`.',
    configured: (azure) => azure.gptDeployment,
    defaultSelect: realSelectGpt,
  },
  claude: {
    envKey: 'AZURE_FOUNDRY_CLAUDE_DEPLOYMENT',
    comment: '# Azure Claude deployment — verified + locked in by `npm run azure:doctor -- --target claude`.',
    configured: (azure) => azure.claudeDeployment,
    defaultSelect: realSelectClaude,
  },
});

/**
 * A well-formed Azure deployment name (audit H2): alphanumerics plus `.`, `-`, `_`,
 * up to 64 chars. `--candidate` is user CLI input forwarded to the provider as the
 * `model`; validating the charset keeps a malformed/oversized string from being
 * sent to Azure and rejects an obvious typo loudly instead of probing garbage.
 */
const DEPLOYMENT_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Hard deadline for the whole `--routes` probe sweep. Generous — each probe is a
 * real call and the SDKs retry 429/5xx with backoff on Azure's small quotas — but
 * FINITE, because a diagnostic that never returns blocks the script or CI step
 * that invoked it until a human intervenes.
 */
/** A syntactically valid api-version no Azure surface serves: the negative control. */
export const CONTROL_API_VERSION = '1999-01-01';

const ROUTE_PROBE_DEADLINE_MS = Number(process.env.AZURE_ROUTES_DEADLINE_MS || 180_000);

/** Exit codes — stable + distinct so a caller can tell the states apart (§2). */
export const EXIT = Object.freeze({
  OK: 0,          // verified & already configured, or written successfully
  BAD_INPUT: 2,   // invalid CLI input (e.g. a malformed --candidate)
  FIXABLE: 3,     // report-only: a better candidate verified; run --fix to lock it in
  UNVERIFIED: 4,  // transient/auth/transport — not a config problem
  NONE_FOUND: 5,  // every tried candidate was unsupported; supply --candidate
  REFUSED_CI: 6,  // --fix without a TTY: refuse to auto-write
  DECLINED: 130,  // user answered 'n' at the confirm prompt
  // The effective deployment answers, but it is NOT the configured one: a
  // higher-precedence layer (the launch environment) overrides .env with a
  // different name. 7 is taken by `--routes` (a failed probe).
  SHADOWED: 8,
});

/**
 * Is the effective value of `envKey` the CONFIGURED one — the value the env
 * FILES name (`.env`, else `~/.audit-loop.env`)? `provenance` is
 * `resolveVariable(envKey, layers)` (lib/env-provenance.mjs). Only a launch-
 * environment value that differs from the files is a mismatch: `.env` winning
 * over the shared file IS the configuration. Absent ⇒ not asked (`null`).
 * @returns {{matches: boolean|null, line: string|null, effectiveSource: string|null, configuredSource: string|null}}
 */
export function configuredMatch(provenance) {
  if (!provenance || provenance.source === 'unset') return { matches: null, line: null, effectiveSource: null, configuredSource: null };
  // The highest-precedence FILE layer's value: equal layers carry the effective value, shadowed ones their own.
  const fileLayers = [
    ...(provenance.equalTo ?? []).map((source) => ({ source, value: provenance.value })),
    ...provenance.shadowed,
  ];
  const file = provenance.source === 'inherited'
    ? ['local', 'shared'].map((s) => fileLayers.find((l) => l.source === s)).find(Boolean)
    : { source: provenance.source, value: provenance.value };
  const matches = file ? file.value === provenance.value : null;
  return {
    matches,
    line: matches === false ? formatShadow(provenance) : null,
    effectiveSource: LAYER_LABELS[provenance.source],
    configuredSource: file ? LAYER_LABELS[file.source] : null,
  };
}

function renderProbeTable(result, configured) {
  const rows = result.probed.map((p) => {
    const mark = p.outcome === 'verified' ? '✓' : p.outcome === 'unsupported' ? '·' : '✗';
    const tag = p.name === configured ? ' (configured)' : '';
    return `    ${mark} ${p.name}${tag} — ${p.outcome}${p.detail ? ` (${p.detail})` : ''}`;
  });
  return `  Probed candidates (catalog source: ${result.catalogSource}):\n${rows.join('\n')}`;
}

/**
 * Name the failure that stopped the ladder. A 401/403 is a CREDENTIAL verdict
 * (the wrong key for this endpoint, or the wrong auth header) and is said so,
 * never folded into "auth/throttle/transport": it is refused before the
 * api-version or the deployment is read, so neither is to blame.
 * @param {{status?: number|null}|undefined} reason - the probe row that stopped the walk
 */
export function describeUnverified(reason) {
  const status = reason?.status ?? null;
  if (status === 401) {
    return 'the credential was rejected (HTTP 401): the key does not belong to this endpoint, ' +
      'or the auth header is wrong. Not a version or deployment problem; check which key this endpoint expects.';
  }
  if (status === 403) {
    return 'access was denied (HTTP 403): the wrong key, a missing permission, or a network rule ' +
      '(firewall, private endpoint) refused the call. Not a version or deployment problem.';
  }
  if (status === 429) return 'throttled (HTTP 429), not a missing deployment.';
  if (status == null) return 'the endpoint was not reached (network/DNS/TLS/timeout), not a missing deployment.';
  if (status >= 500) return `the service failed (HTTP ${status}), not a missing deployment.`;
  if (status === 404) {
    return 'HTTP 404 with no deployment named in it: the route is not served, or the api-version is ' +
      'unsupported there. Run `npm run azure:doctor -- --routes`, which sends a made-up api-version as a control.';
  }
  if (status === 400) {
    const detail = String(reason?.detail || '').slice(0, 160);
    return /api[- ]?version[^.;]*\b(?:not supported|unsupported|is invalid|is not valid|not recognized)|(?:unsupported|invalid|unknown) api[- ]?version/i.test(detail)
      ? `the api-version was refused (HTTP 400): ${detail}`
      : `the request was rejected (HTTP 400)${detail ? `: ${detail}` : ''}. Not a missing deployment.`;
  }
  return `HTTP ${status}, not a missing deployment.`;
}

/** Map a select() result to the --json / report-only exit code (no write states). */
function reportExitCode(result, configured) {
  if (result.status === 'verified') return result.selected === configured ? EXIT.OK : EXIT.FIXABLE;
  if (result.status === 'unverified') return EXIT.UNVERIFIED;
  return EXIT.NONE_FOUND; // none-found
}

/**
 * The doctor state machine. All effects injected via `deps`.
 *
 * @param {{target?:'embed'|'gpt'|'claude', fix?:boolean, json?:boolean, candidates?:string[]}} options
 * @param {{
 *   azure: typeof azureConfig,
 *   client: object,
 *   clientFor?: (name:string)=>Promise<object>|object,
 *   select?: Function,
 *   throttle?: Function,
 *   isTTY: boolean,
 *   prompt: (q:string)=>Promise<string>,
 *   readEnvFile: (path:string)=>string,
 *   writeEnvFile: (path:string, text:string)=>void,
 *   envPath: string,
 *   getActiveSnapshot?: (repoId:string)=>Promise<{activeEmbeddingModel?:string}|null>,
 *   repoId?: string,
 *   out: (s:string)=>void,
 * }} deps
 * @returns {Promise<{exitCode:number, wrote:boolean, json?:object}>}
 */
export async function runAzureDoctor(options, deps) {
  const { azure, out } = deps;
  if (!azure.active) {
    if (options.json) { out(JSON.stringify({ active: false })); }
    else { out('Azure work profile inactive (AZURE_OPENAI_ENDPOINT not set) — nothing to check.'); }
    return { exitCode: EXIT.OK, wrote: false };
  }

  const targetName = options.target && TARGETS[options.target] ? options.target : (options.target ? null : 'embed');
  if (!targetName) {
    const m = `Invalid --target "${options.target}". Valid: ${Object.keys(TARGETS).join(', ')}.`;
    if (options.json) out(JSON.stringify({ active: true, error: 'bad_target', target: options.target }));
    else out(m);
    return { exitCode: EXIT.BAD_INPUT, wrote: false };
  }
  const { envKey: ENV_KEY, comment: DOCTOR_COMMENT, configured: getConfigured, defaultSelect } = TARGETS[targetName];

  // Validate user-supplied --candidate names before any provider call (H2).
  const badCandidates = (options.candidates || []).filter((c) => !DEPLOYMENT_NAME_RE.test(c));
  if (badCandidates.length) {
    const m = `Invalid --candidate value(s): ${badCandidates.join(', ')}. Deployment names are ` +
      `alphanumerics plus '.', '-', '_', up to 64 chars.`;
    if (options.json) out(JSON.stringify({ active: true, error: 'bad_candidate', invalid: badCandidates }));
    else out(m);
    return { exitCode: EXIT.BAD_INPUT, wrote: false };
  }

  const select = deps.select || defaultSelect;
  const result = await select({
    configured: getConfigured(azure),
    userCandidates: options.candidates || [],
    client: deps.client,
    clientFor: deps.clientFor,
    throttle: deps.throttle,
  });
  const configured = getConfigured(azure);
  // Two questions a single "verified" used to answer as one (2026-11-02): does the
  // EFFECTIVE deployment answer, and is it the CONFIGURED one? A stale name
  // exported in the terminal beats .env (dotenv override:false) and can answer.
  const answers = result.probed.some((p) => p.name === configured && p.outcome === 'verified');
  const match = configuredMatch(deps.provenance);
  const shadowedExit = (code) => (code === EXIT.OK && match.matches === false ? EXIT.SHADOWED : code);

  // --json: machine object, NEVER prompts, NEVER writes (H7). Exit mirrors the matrix.
  if (options.json) {
    const obj = {
      active: true, configured, status: result.status,
      selected: result.selected, catalogSource: result.catalogSource, probed: result.probed,
      answers, effectiveSource: match.effectiveSource, configuredSource: match.configuredSource,
      matchesConfigured: match.matches, shadow: match.line,
    };
    out(JSON.stringify(obj));
    return { exitCode: shadowedExit(reportExitCode(result, configured)), wrote: false, json: obj };
  }

  out(renderProbeTable(result, configured));
  if (match.matches === false) {
    out(`⚠ ${ENV_KEY} is shadowed — ${match.line}. The probe above tested the effective value, ` +
        `not the one .env configures. ${SHADOW_REMEDY}`);
  }

  if (result.status === 'unverified') {
    out(`✗ Could not verify any candidate — ${describeUnverified(result.reason)} ` +
        'Configured value preserved; nothing written. Re-run once resolved.');
    return { exitCode: EXIT.UNVERIFIED, wrote: false };
  }
  if (result.status === 'none-found') {
    out(`✗ None of the tried candidates is a working deployment. If your deployment has a custom ` +
        `name the catalog can't see, pass it explicitly: --candidate <your-deployment-name>.`);
    return { exitCode: EXIT.NONE_FOUND, wrote: false };
  }

  // verified
  if (result.selected === configured) {
    if (match.matches === false) {
      out(`✓ Effective deployment "${configured}" answers.`);
      out(`✗ It is not the configured deployment (${match.line}). Not healthy until the override is cleared.`);
      return { exitCode: EXIT.SHADOWED, wrote: false };
    }
    out(`✓ Configured deployment "${configured}" is verified. Nothing to fix.`);
    return { exitCode: EXIT.OK, wrote: false };
  }

  // A better candidate verified while the configured one did not.
  if (!options.fix) {
    out(`→ "${configured}" did not verify, but "${result.selected}" did. ` +
        `Run \`npm run azure:doctor -- --fix\` to lock it in.`);
    return { exitCode: EXIT.FIXABLE, wrote: false };
  }
  if (!deps.isTTY) {
    // --fix without a TTY: refuse to auto-write (H7/R3). Print the actionable suggestion.
    out(`Refusing to auto-write without a TTY. Set ${ENV_KEY}=${result.selected} yourself, ` +
        `or run \`--fix\` interactively.`);
    return { exitCode: EXIT.REFUSED_CI, wrote: false };
  }

  // TTY + --fix: provenance-invalidation warning (best-effort, M7) + confirm + write.
  // Embed-only: it warns about the architectural-memory VECTOR SPACE, which only
  // the embedding deployment identity affects. A GPT/Claude deployment swap has
  // no analogous derived-index-invalidation concern.
  if (targetName === 'embed') {
    let priorModel = null;
    if (deps.getActiveSnapshot && deps.repoId) {
      try { priorModel = (await deps.getActiveSnapshot(deps.repoId))?.activeEmbeddingModel || null; }
      catch { /* advisory only — never blocks the fix (M7) */ }
    }
    out(priorModel
      ? `⚠ This changes the embedding vector-space identity. It invalidates the index built with ` +
        `"${priorModel}" — rebuild after this change: npm run arch:refresh -- --full`
      : `⚠ If an architectural-memory index already exists for this repo, this change invalidates it ` +
        `— rebuild after: npm run arch:refresh -- --full`);
  }

  const answer = (await deps.prompt(`Lock in ${ENV_KEY}=${result.selected} in ${deps.envPath}? [y/N] `)).trim();
  if (!/^y(es)?$/i.test(answer)) {
    out('Aborted — no changes written.');
    return { exitCode: EXIT.DECLINED, wrote: false };
  }

  const existing = deps.readEnvFile(deps.envPath);
  const { text } = applyEnvSetting(existing, ENV_KEY, result.selected, { comment: DOCTOR_COMMENT });
  deps.writeEnvFile(deps.envPath, text);
  out(`✓ Wrote ${ENV_KEY}=${result.selected} to ${deps.envPath}.`);

  // H10: gate on the OBSERVABLE difference (live value vs what we just wrote), not
  // on an unrecoverable claim about origin. dotenv is override:false, so a shell
  // export would keep winning over the file.
  const { liveValue } = resolveEnvValue(ENV_KEY, { envFileText: text });
  if (liveValue != null && liveValue !== result.selected) {
    out(`⚠ A value "${liveValue}" is active in this environment and differs from what was written. ` +
        `If it comes from a shell export it will keep overriding ${deps.envPath} (dotenv is ` +
        `override:false) — unset the export to use the written value.`);
  }
  out(targetName === 'embed'
    ? `Next: npm run arch:refresh -- --full`
    : `Next: npm run azure:doctor -- --routes   # confirm the new deployment on the live route`);
  return { exitCode: EXIT.OK, wrote: true };
}

function parseArgs(argv) {
  const options = { target: 'embed', fix: false, json: false, routes: false, candidates: [], envFile: '.env' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fix') options.fix = true;
    else if (a === '--json') options.json = true;
    // `--routes` is a read-only REPORT mode, never a writer: it reports every
    // Azure wire route (endpoint, final path, deployment, api-version,
    // credential SOURCE VARIABLE, auth header) and probes each one.
    else if (a === '--routes') options.routes = true;
    else if (a === '--candidate') options.candidates.push(argv[++i]);
    else if (a === '--env-file') options.envFile = argv[++i];
    else if (a === '--target') options.target = argv[++i];
  }
  return options;
}

/** `{surface: line}` for each deployment slot whose effective value is not the configured one. */
export function routeShadows(layers) {
  const out = {};
  for (const [surface, t] of Object.entries(TARGETS)) {
    const m = configuredMatch(resolveVariable(t.envKey, layers));
    if (m.matches === false) out[surface] = m.line;
  }
  return out;
}

/**
 * `--routes`: build + probe the route table. Deliberately short-circuits before
 * any of the embedding doctor's discovery/write machinery — it shares only the
 * process adapter, and it can never mutate `.env`.
 */
async function runRoutesMode(options, out) {
  const { runRouteDoctor } = await import('./lib/azure/route-doctor.mjs');
  if (!azureConfig.active) {
    const r = await runRouteDoctor(options, { azure: azureConfig, probes: {}, out });
    return r.exitCode;
  }
  // Hard deadline. Every probe is a network call against a corporate endpoint,
  // and a doctor that hangs is worse than one that reports a failure: it blocks
  // whatever script or CI step invoked it until a human notices. A bounded wrong
  // answer beats an unbounded wait. Disarmed on the normal path below.
  const watchdog = armExitWatchdog(ROUTE_PROBE_DEADLINE_MS, { label: 'azure-routes', code: 124 });
  // Controls must finish with time to spare for the report itself; the reserve
  // scales with the configured deadline, so a short one still leaves controls room.
  const controlDeadline = Date.now() + ROUTE_PROBE_DEADLINE_MS - Math.min(15_000, ROUTE_PROBE_DEADLINE_MS * 0.1);
  const { createOpenAIClient } = await import('./lib/openai-client.mjs');
  const { createAnthropicClient } = await import('./lib/anthropic-client.mjs');
  // Each probe is the smallest request that exercises the REAL route for that
  // surface — same client factory, same purpose, same route the audit uses.
  const probes = {
    gpt: async () => {
      const c = await createOpenAIClient({ purpose: 'gpt' });
      // The GPT auditor calls `responses.*`; probe that surface, not chat, so a
      // resource that serves only one of them is reported honestly.
      return c.responses.create({ model: azureConfig.gptDeployment, input: 'ping', max_output_tokens: 16 });
    },
    embed: async () => {
      const c = await createOpenAIClient({ purpose: 'embed' });
      return c.embeddings.create({ model: azureConfig.embedDeployment, input: 'ping', dimensions: 768 });
    },
    claude: async () => {
      // `backend:'sdk'` explicitly — the cli backend cannot target a custom
      // endpoint, so it would prove nothing about this route.
      const c = await createAnthropicClient({ backend: 'sdk', azureRoute: azureConfig.claudeRoute, redactor: null });
      return c.messages.create({
        model: azureConfig.claudeDeployment, max_tokens: 16,
        messages: [{ role: 'user', content: 'ping' }],
      });
    },
  };
  // Negative control: the same request at a made-up api-version, on a fresh
  // (uncached) client. Only the deployment-qualified surfaces carry a version.
  // Never the configured version itself, or the control would compare a version with itself.
  const controlVersion = azureConfig.deploymentApiVersion === CONTROL_API_VERSION ? '1998-01-01' : CONTROL_API_VERSION;
  const controlCfg = { ...azureConfig, deploymentApiVersion: controlVersion };
  const controls = {
    gpt: async ({ signal }) => {
      const c = await createOpenAIClient({ purpose: 'gpt', azure: controlCfg, fresh: true });
      return c.responses.create({ model: azureConfig.gptDeployment, input: 'ping', max_output_tokens: 16 }, { signal, maxRetries: 0 });
    },
    embed: async ({ signal }) => {
      const c = await createOpenAIClient({ purpose: 'embed', azure: controlCfg, fresh: true });
      return c.embeddings.create({ model: azureConfig.embedDeployment, input: 'ping', dimensions: 768 }, { signal, maxRetries: 0 });
    },
  };
  try {
    // A route that answers on a SHADOWED deployment is not the configured route;
    // route-doctor attaches each line to the surface it probes (and to --json).
    const shadows = routeShadows(readEnvLayers(process.cwd()).layers);
    const r = await runRouteDoctor(options, { azure: azureConfig, probes, controls, controlDeadline, out, shadows, shadowRemedy: SHADOW_REMEDY, shadowedExit: EXIT.SHADOWED });
    return r.exitCode;
  } finally {
    watchdog.disarm();
  }
}

/**
 * Resolve the `.env` write target safely (§2 / R4 / INC-001): canonicalize the
 * repo root (always exists), join the target within it, and if the target file
 * already exists, canonicalize it and fail closed when it escapes the repo root.
 * A not-yet-existing `.env` is fine (the no-`.env` case must work) — we only
 * realpath the parent.
 */
function resolveEnvPath(repoRoot, envFile) {
  const rootReal = realpathSync(repoRoot);
  // Path-COMPONENT containment (audit H1) — a plain `startsWith` prefix check
  // would treat a sibling like `/repo-evil` as inside `/repo`. Require an exact
  // match or a real path-separator boundary.
  const inside = (child) => child === rootReal || child.startsWith(rootReal + sep);
  const target = resolve(rootReal, envFile);
  if (existsSync(target)) {
    const real = realpathSync(target);
    if (!inside(real)) {
      throw new Error(`[azure-doctor] refusing to write ${envFile}: it resolves outside the repo root.`);
    }
    return real;
  }
  // Parent must exist + be inside the repo.
  const parentReal = realpathSync(dirname(target));
  if (!inside(parentReal)) {
    throw new Error(`[azure-doctor] refusing to write ${envFile}: its directory is outside the repo root.`);
  }
  return resolve(parentReal, target.slice(dirname(target).length + 1));
}

async function main() {
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); process.exit(0); }

  const options = parseArgs(process.argv);
  const out = (s) => process.stdout.write(s + '\n');

  if (options.routes) return finishAndExit(await runRoutesMode(options, out));

  if (!azureConfig.active) {
    // Fast path — no client construction needed.
    const r = await runAzureDoctor(options, { azure: azureConfig, out, client: null, isTTY: false, prompt: async () => 'n', readEnvFile: () => '', writeEnvFile: () => {}, envPath: '' });
    return finishAndExit(r.exitCode);
  }

  if (!TARGETS[options.target]) {
    // Let runAzureDoctor emit the standard bad_target error — no client to build.
    const r = await runAzureDoctor(options, { azure: azureConfig, out, client: null, isTTY: false, prompt: async () => 'n', readEnvFile: () => '', writeEnvFile: () => {}, envPath: '' });
    return finishAndExit(r.exitCode);
  }
  const target = options.target;

  const { azureThrottle } = await import('./lib/azure-throttle.mjs');

  // Client construction is per-target: `embed`/`gpt` are deployment-qualified
  // Azure OpenAI surfaces (one client PER candidate — the deployment is
  // constructor-level route state, see gpt-discovery.mjs's header for why the
  // Responses API's own wire route doesn't actually need this but the client
  // constructor's truthy-deployment guard does); `claude` resolves its route
  // independently of any deployment name, so ONE shared client probes every
  // candidate via the `model` body field (see claude-discovery.mjs's header).
  let client = null, clientFor = null;
  if (target === 'embed' || target === 'gpt') {
    const { createOpenAIClient } = await import('./lib/openai-client.mjs');
    const purpose = target;
    const deploymentKey = target === 'embed' ? 'embedDeployment' : 'gptDeployment';
    if (target === 'embed') client = await createOpenAIClient({ purpose });
    clientFor = (name) => createOpenAIClient({
      purpose,
      azure: { ...azureConfig, [deploymentKey]: name },
    });
  } else {
    const { createAnthropicClient } = await import('./lib/anthropic-client.mjs');
    client = await createAnthropicClient({ backend: 'sdk', azureRoute: azureConfig.claudeRoute, redactor: null });
  }
  const repoRoot = process.cwd();
  const envPath = resolveEnvPath(repoRoot, options.envFile);
  const provenance = resolveVariable(TARGETS[target].envKey, readEnvLayers(repoRoot, { localEnvPath: envPath }).layers);

  // Snapshot reader (best-effort, M7) — resolve repo identity + active snapshot.
  // Embed-only: it feeds the architectural-memory vector-space warning, which
  // has no analogue for the GPT/Claude deployment slots.
  let getActiveSnapshot = null, repoId = null;
  if (target === 'embed') {
    try {
      const { resolveRepoIdentity } = await import('./lib/repo-identity.mjs');
      const { upsertRepoByUuid } = await import('./learning-store.mjs');
      const snapMod = await import('./lib/store/arch/snapshots.mjs');
      const id = resolveRepoIdentity(repoRoot);
      const repo = await upsertRepoByUuid({ repoUuid: id.repoUuid, name: id.name });
      repoId = repo?.id || null;
      getActiveSnapshot = snapMod.getActiveSnapshot;
    } catch { /* advisory only */ }
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const prompt = (q) => new Promise((res) => rl.question(q, res));

  try {
    const r = await runAzureDoctor(options, {
      azure: azureConfig, client, clientFor, throttle: azureThrottle,
      isTTY: Boolean(process.stdin.isTTY) && !options.json,
      prompt,
      readEnvFile: (p) => (existsSync(p) ? readFileSync(p, 'utf8') : ''),
      writeEnvFile: (p, t) => atomicWriteFileSync(p, t),
      envPath, getActiveSnapshot, repoId, out, provenance,
    });
    rl.close();
    return finishAndExit(r.exitCode);
  } catch (err) {
    rl.close();
    process.stderr.write(`azure-doctor: ${err.message}\n`);
    return finishAndExit(1);
  }
}

// Run as a CLI only — importing for tests must not execute main().
if (isInvokedAsScript(import.meta.url)) {
  main();
}

export const _internals = { parseArgs, resolveEnvPath, renderProbeTable, reportExitCode, TARGETS };
