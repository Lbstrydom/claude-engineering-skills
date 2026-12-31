/**
 * @fileoverview "Can an audit run HERE?" — answered before anything is spent.
 *
 * **The report (work consumer on the Azure profile, 2026-11-15).** A fresh
 * worktree had no auditor route: `skills:hydrate` copies the tooling, never the
 * keys. Nothing said so up front, so the flow reached the prerequisite ladder
 * mid-run and offered the `AUDIT_DEGRADED` substitute as a choice — which the
 * user had ruled must never be offered. What fixed it was the per-user
 * `~/.audit-loop.env`, which the runtime loader already reads in every checkout
 * and worktree, but which no flow named.
 *
 * Three lines, each from an oracle rather than a variable name:
 *   - `audit route:` — the ROUTE oracle (`resolveProviderAvailability('openai')`
 *     over the Azure config built from the SAME layered env the runtime sees),
 *     never `env.OPENAI_API_KEY`. MISSING is a FAIL and names `~/.audit-loop.env`.
 *   - `degraded audits:` — the repo policy flag `AUDIT_FORBID_DEGRADED=1`. When
 *     set, the prerequisite ladder stops at `AUDIT_NOT_RUN` and never offers the
 *     adversarial-agent substitute (`references/prerequisite-ladder.md` Rung 1).
 *   - `line endings:` — `probeEolHazard`, the autocrlf + no-`eol=lf` pair that
 *     breaks byte-identity tests in fresh worktrees.
 *
 * **What an editor agent may see.** VS Code can start an agent without variables that only the launch
 * environment carries, so a check run in a terminal can pass for a process that has no key, or that would
 * pick a different provider (docs/plans/skills-on-vscode.md §2.2). `reportEditorView` recomputes the same
 * answers from the files alone and warns where they differ: a cautious scenario, not an observation of any
 * host. A warning, never a failure — the terminal route really works.
 *
 * It never reads, copies or prints a `.env` value: the env object is the
 * runtime loader's own composition, and only presence/route names are reported.
 *
 * Lives here, not in `check-setup.mjs`, because that file is at its size ceiling.
 *
 * @module scripts/lib/install/audit-readiness
 */
import { buildAzureConfig } from '../config.mjs';
import { resolveProviderAvailability } from '../provider-availability.mjs';
import { probeEolHazard, EOL_FIX } from '../eol-hazard.mjs';
import { composeEnvLayers } from '../load-shared-env.mjs';
import { parseAuditRoute, auditRouteValue, AUDIT_ROUTE_VAR } from '../audit-route.mjs';

/** The repo policy flag: `1` forbids offering a degraded (substitute) audit. */
export const FORBID_DEGRADED_VAR = 'AUDIT_FORBID_DEGRADED';

/** Where a key belongs so EVERY checkout and worktree of every repo sees it. */
export const SHARED_ENV_HINT = '~/.audit-loop.env';

/** @param {Record<string,string|undefined>} env */
export function degradedAuditsForbidden(env) {
  return String(env?.[FORBID_DEGRADED_VAR] ?? '').trim() === '1';
}

/**
 * The GPT auditor route for this env. A half-configured Azure profile throws in
 * `buildAzureConfig`; that is a route that does not resolve, reported with the
 * builder's own (redacted) message rather than a stack.
 * @param {Record<string,string|undefined>} env - the runtime loader's composed env
 * @returns {{available: boolean, route: 'azure'|'public'|null, reason: string|null}}
 */
export function resolveAuditRoute(env) {
  let azure;
  try { azure = buildAzureConfig(env); } catch (err) {
    return { available: false, route: null, reason: `Azure profile half-configured: ${err?.message || err}` };
  }
  // purpose 'audit' EXPLICITLY: check-setup is not an audit process, but this line must agree with what an audit
  // will do under AUDIT_ROUTE (direct / azure / default), so it asks the oracle the audit's question.
  try { return resolveProviderAvailability('openai', { env, azure, purpose: 'audit' }); } catch (err) {
    if (!err?.auditRoute) throw err;
    return { available: false, route: null, reason: err.message };
  }
}

/** The variables that decide WHERE a request goes, per route. Compared in memory; only names are reported. */
const DESTINATION_VARS = Object.freeze({
  azure: ['AZURE_OPENAI_ENDPOINT', 'AZURE_OPENAI_GPT_DEPLOYMENT', 'AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_API_VERSION',
    'AZURE_FOUNDRY_CLAUDE_DEPLOYMENT', 'OPENAI_AUDIT_MODEL'],
  public: ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_AUDIT_MODEL'],
});

const ROUTE_VARS = Object.freeze([AUDIT_ROUTE_VAR, ...new Set([...DESTINATION_VARS.azure, ...DESTINATION_VARS.public])]);

const EDITOR_FIX = `Put these settings in ${SHARED_ENV_HINT} (per-user, read by every checkout). `
  + 'A repo .env outranks it, so change or remove the same names there. '
  + `On a company Azure set-up, add ${AUDIT_ROUTE_VAR}=azure there too: audits then refuse any other provider.`;

/** `AUDIT_ROUTE` as parsed, or `invalid` — never a throw, and never the raw value. */
function parsedRoute(env) {
  try { return parseAuditRoute(env); } catch { return 'invalid'; }
}

/**
 * The env an agent would compose without the launch layer. A launch-only `DOTENV_CONFIG_PATH` chose which `.env`
 * this process read, so then the layers are read again without it (`unpinned`); no way to do that is `null`.
 */
function filesView(layered, unpinned) {
  let layers = layered;
  if (layered.layers.inherited?.DOTENV_CONFIG_PATH !== undefined) {
    if (!unpinned) return null;
    layers = unpinned();
  }
  if (layers.errors?.length || layers.sharedPath === null) return null;
  const { local = {}, shared = {} } = layers.layers;
  return composeEnvLayers({ local, shared }).env;
}

/** Each difference between this process's answer and the files-only one, most serious first. */
function editorDifferences(env, route, layered, files) {
  const { inherited = {}, shared = {} } = layered.layers;
  const differs = (names) => {
    const list = names.filter((n) => (env[n] ?? '') !== (files[n] ?? ''));
    return list.length ? `Differs: ${list.join(', ')}.` : '';
  };
  // The pin is named only as the cause of a real difference, never as a difference of its own.
  const allVars = inherited.DOTENV_CONFIG_PATH === undefined ? ROUTE_VARS : ['DOTENV_CONFIG_PATH', ...ROUTE_VARS];
  const found = [];
  const other = resolveAuditRoute(files);
  if (route.available && !other.available) {
    found.push(['may have no audit route (VS Code can drop launch-only variables)', differs(allVars)]);
  } else if (other.route === 'public' && (route.route === 'azure' || (!route.available && env.AZURE_OPENAI_ENDPOINT))) {
    const where = (files.OPENAI_BASE_URL || '').trim() ? 'a custom OpenAI endpoint' : 'public OpenAI';
    found.push([`could send audits to ${where} instead of Azure`, differs(allVars)]);
  } else if (other.available && route.route !== other.route) {
    found.push([`route may be ${auditRouteValue(other.route)}, not ${auditRouteValue(route.route)}`, differs(allVars)]);
  } else if (route.available) {
    const destination = DESTINATION_VARS[route.route] ?? [];
    const names = differs(destination) && differs([...allVars.filter((n) => n === 'DOTENV_CONFIG_PATH'), ...destination]);
    if (names) found.push([`same route (${auditRouteValue(route.route)}), but may use a different destination`, names]);
  }
  if (parsedRoute(shared) === 'azure' && parsedRoute(env) !== 'azure') {
    const layer = inherited[AUDIT_ROUTE_VAR] !== undefined ? 'launch environment' : '.env';
    found.push([`${AUDIT_ROUTE_VAR}=azure in ${SHARED_ENV_HINT} is overridden by the ${layer}`,
      'The higher layer wins on purpose; remove it there if the company rule should apply.']);
  }
  if (degradedAuditsForbidden(env) && !degradedAuditsForbidden(files)) {
    found.push([`${FORBID_DEGRADED_VAR}=1 may be lost`, 'It is set only in the launch environment.']);
  } else if (!degradedAuditsForbidden(env) && degradedAuditsForbidden(files)) {
    found.push([`${FORBID_DEGRADED_VAR}=1 may apply in VS Code only`, 'The launch environment overrides it here.']);
  }
  return found;
}

/**
 * Warn, on ONE line, where the files alone would give an agent a different answer from this process.
 * @param {Record<string,string|undefined>} env - what this process sees
 * @param {ReturnType<typeof resolveAuditRoute>} route - the answer for `env`
 * @param {{layers: {inherited: object, local: object, shared: object}, errors?: Array<{layer: string, path: string, error: string}>, sharedPath?: string|null}|undefined} layered - `readEnvLayers` output
 * @param {(() => object)|undefined} unpinned - `readEnvLayers` again with an empty launch layer
 * @param {import('../doctor/report.mjs').Report} report
 */
function reportEditorView(env, route, layered, unpinned, report) {
  const unmeasured = (why) => report.info('editor agent: not measured', why);
  if (!layered?.layers) return unmeasured('the env layers were not supplied');
  if (layered.errors?.length) {
    return unmeasured(`could not read ${layered.errors.map((e) => `${e.path} (${e.error})`).join(', ')}`);
  }
  if (layered.sharedPath === null) return unmeasured('the shared layer is switched off for this process');
  const files = filesView(layered, unpinned);
  if (!files) return unmeasured('the files could not be read without the DOTENV_CONFIG_PATH pin');
  const [first, ...rest] = editorDifferences(env, route, layered, files);
  if (first) {
    report.warn(`editor agent: ${first[0]}`, [first[1], ...rest.map(([label, detail]) => `Also: ${label}. ${detail}`)].filter(Boolean).join(' '), EDITOR_FIX);
  }
  return undefined;
}

/**
 * Append the readiness section to a check-setup / doctor report.
 * @param {Record<string,string|undefined>} env
 * @param {import('../doctor/report.mjs').Report} report
 * @param {string} repoPath
 * @param {{probeEol?: typeof probeEolHazard, layers?: object, unpinned?: () => object}} [io]
 */
export function checkAuditReadiness(env, report, repoPath, io = {}) {
  report.section('Audit readiness (before any spend)');
  const route = resolveAuditRoute(env);
  if (route.available) {
    const pinned = String(env?.AUDIT_ROUTE ?? '').trim() ? ` (AUDIT_ROUTE=${String(env.AUDIT_ROUTE).trim().toLowerCase()})` : '';
    report.pass(`audit route: ${auditRouteValue(route.route)}${pinned}`, route.route === 'azure' ? 'GPT via the Azure work profile' : 'public OpenAI, or the OPENAI_BASE_URL set, via OPENAI_API_KEY');
  } else {
    report.fail('audit route: MISSING', route.reason || 'no GPT route resolves',
      `Put the key (or the Azure profile) in ${SHARED_ENV_HINT} — per-user, read by every checkout and worktree. `
      + 'Do not copy a .env into the worktree.');
  }
  if (degradedAuditsForbidden(env)) {
    report.info('degraded audits: forbidden', `${FORBID_DEGRADED_VAR}=1 — no route means AUDIT_NOT_RUN; the substitute is never offered`);
  } else {
    report.info('degraded audits: allowed', `set ${FORBID_DEGRADED_VAR}=1 to stop at AUDIT_NOT_RUN instead of offering the substitute`);
  }
  reportEditorView(env, route, io.layers, io.unpinned, report);
  const eol = (io.probeEol ?? probeEolHazard)(repoPath);
  if (!eol.measured) report.info('line endings: not measured', eol.reason || '');
  else if (eol.hazard) report.warn('line endings: CRLF hazard', eol.reason, EOL_FIX);
  else report.pass('line endings: ok', 'no autocrlf rewrite of committed LF files');
  return route;
}
