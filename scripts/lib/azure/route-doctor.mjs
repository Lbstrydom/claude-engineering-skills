/**
 * @fileoverview Azure **route** doctor — "what does each surface actually send,
 * where, and with which credential?"
 *
 * The sibling embedding doctor answers a narrower question (which embedding
 * deployment name exists). This one answers the question the 2026-08-13 consumer
 * incident could not: a Claude 401 and a GPT 404 that named no endpoint, no
 * credential variable and no auth header, and so were diagnosed only by writing
 * a throwaway probe script by hand.
 *
 * Read-only and non-mutating by construction — it has no writer dep at all,
 * unlike `azure-doctor`'s `--fix` path. Every probe is a minimal request against
 * the real route, because a route table derived from config alone would restate
 * our own assumptions; the incident's whole lesson is that the emitted request
 * is the only thing worth believing.
 *
 * **Never prints credential values** — only the SOURCE VARIABLE NAME and length.
 *
 * Where a route carries an api-version, a second probe with a made-up version is
 * its negative control (`readVersionControl`): without it a 404 cannot tell an
 * unsupported version from an unserved route, and a 200 cannot tell an accepted
 * version from an ignored one. A 401 is a credential verdict before the version
 * is ever read.
 *
 * @module scripts/lib/azure/route-doctor
 */

import { claudeRouteReport, openAiRouteReport, classifyAzureTransportFailure } from '../azure-route-report.mjs';
import { redactSecrets } from '../secret-patterns.mjs';

const G = '\x1b[32m', R = '\x1b[31m', Y = '\x1b[33m', D = '\x1b[2m', X = '\x1b[0m';

/**
 * Run one probe and normalise its outcome. A probe never throws out of here —
 * an unreachable surface is a RESULT, not a crash.
 * @param {() => Promise<any>} probe
 * @returns {Promise<{outcome:'verified'|'failed', status:number|null, code:string|null, detail:string|null}>}
 */
export async function runProbe(probe) {
  if (!probe) return { outcome: 'skipped', status: null, code: null, detail: 'no probe wired' };
  try {
    await probe();
    return { outcome: 'verified', status: 200, code: null, detail: null };
  } catch (err) {
    const status = err?.status ?? err?.response?.status ?? null;
    return {
      outcome: 'failed',
      status,
      code: classifyAzureTransportFailure(err),
      // Provider message only — never the request body, never a header value.
      // Redact BEFORE truncating, so a cut can never leave half a key the patterns no longer match.
      detail: redactSecrets(String(err?.error?.error?.message || err?.error?.message || err?.message || '')).text
        .replace(/\s+/g, ' ').slice(0, 160) || null,
    };
  }
}

/**
 * Read a route's probe against its made-up-api-version control (the negative
 * control a version claim needs). A supported version with a missing deployment
 * answers DEPLOYMENT_NOT_FOUND; an unsupported version answers exactly what the
 * made-up one does; and a route that also answers the made-up version ignores the
 * parameter, so its 200 says nothing about the version.
 * @returns {{verdict:'enforced'|'ignored'|'unserved'|'inconclusive', line:string}|null}
 */
/** A 400 that REJECTS the api-version, not one that merely mentions it beside another error. */
const VERSION_REJECTION_RE = /api[- ]?version[^.;]*\b(?:not supported|unsupported|is invalid|is not valid|not recognized|not found)|(?:unsupported|invalid|unknown) api[- ]?version/i;

export function readVersionControl(probe, control) {
  if (!control || control.outcome === 'skipped') return null;
  if (control.outcome === 'timeout') {
    return { verdict: 'inconclusive', line: 'made-up api-version control: not answered in its time budget' };
  }
  // A refusal of the VERSION, and nothing else: a signal-less 404 (what a gateway
  // gives an unknown version), or a 400 whose message names the api-version. A
  // DeploymentNotFound 404 means the version was ACCEPTED; a 401, 429, 5xx, an
  // unrelated 400 or a network failure says nothing about the version.
  const refused = control.outcome === 'failed' && (
    (control.status === 404 && control.code === 'DEPLOYMENT_ROUTE_NOT_FOUND')
    || (control.status === 400 && VERSION_REJECTION_RE.test(control.detail || '')));
  if (probe.outcome === 'verified') {
    if (control.outcome === 'verified') {
      return { verdict: 'ignored', line: 'a made-up api-version ALSO answered: this route ignores api-version, so the 200 proves nothing about the version' };
    }
    if (refused) {
      return { verdict: 'enforced', line: `a made-up api-version was refused (HTTP ${control.status}): the configured version is genuinely read and accepted` };
    }
  }
  if (probe.outcome === 'failed' && control.outcome === 'failed'
      && probe.status === control.status && probe.code === control.code
      && probe.code === 'DEPLOYMENT_ROUTE_NOT_FOUND') {
    return { verdict: 'unserved', line: 'the same 404 as a made-up api-version: the route is not served here, or not at this api-version; the deployment was never looked up' };
  }
  return { verdict: 'inconclusive', line: `made-up api-version control: ${control.outcome}${control.status ? ` ${control.status}` : ''}` };
}

function renderRow(r, out) {
  const mark = r.probe.outcome === 'verified' ? `${G}✓${X}` : r.probe.outcome === 'skipped' ? `${D}·${X}` : `${R}✗${X}`;
  out(`  ${mark} ${r.surface.padEnd(7)} ${D}${r.route}${X}`);
  out(`      endpoint   : ${r.endpointOrigin}${r.finalPath}`);
  out(`      model      : ${r.requestedModel}${r.wireDeployment && r.wireDeployment !== r.requestedModel ? ` ${D}(wire deployment: ${r.wireDeployment})${X}` : ''}`);
  if (r.apiVersion) out(`      api-version: ${r.apiVersion}`);
  const shared = r.credentialShared ? ` ${Y}[SHARED across services]${X}` : '';
  out(`      credential : ${r.credentialSource}${r.credentialPresent ? '' : ` ${R}(UNSET)${X}`} via ${r.authMode} header${shared}`);
  if (r.probe.outcome === 'failed') {
    out(`      ${R}${r.probe.code}${X} ${r.probe.status ?? ''} ${D}${r.probe.detail || ''}${X}`);
  }
  if (r.versionControl) {
    const c = r.versionControl.verdict === 'enforced' ? D : Y;
    out(`      ${c}version control: ${r.versionControl.line}${X}`);
  }
}

/** Per-control ceiling: a control is evidence about a version, never worth the sweep. */
const CONTROL_TIMEOUT_MS = 20_000;

/**
 * Run a control inside its time budget. A control that cannot finish is a
 * `timeout` (read as inconclusive), never a stalled sweep.
 * @param {() => Promise<any>} control
 * @param {number} budgetMs
 */
async function runControl(control, budgetMs) {
  if (!(budgetMs > 0)) return { outcome: 'timeout', status: null, code: null, detail: 'no time left' };
  // The control receives this signal and hands it to its SDK request, so a
  // control cut off at its budget is CANCELLED, not left holding a socket.
  const abort = new AbortController();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve({ outcome: 'timeout', status: null, code: null, detail: `over ${budgetMs}ms` });
    }, budgetMs);
  });
  try { return await Promise.race([runProbe(() => control({ signal: abort.signal })), timeout]); } finally { clearTimeout(timer); }
}

/**
 * Build + probe the route table.
 *
 * @param {{json?: boolean}} options
 * @param {{azure: object, probes: Record<string, (() => Promise<any>)|null>, out: (s:string)=>void,
 *          shadows?: Record<string, string>, shadowRemedy?: string, shadowedExit?: number}} deps
 *   `shadows` maps a surface to the line saying its effective deployment is not the
 *   configured one (azure-doctor's `routeShadows`). Only a PROBED surface carries it:
 *   a route that answered on a shadowed deployment exits `shadowedExit`, not 0.
 * @returns {Promise<{exitCode: number, rows: object[]}>}
 */
export async function runRouteDoctor(options, deps) {
  const {
    azure, probes = {}, controls = {}, out, shadows = {}, shadowRemedy = '', shadowedExit = 8,
    // Absolute time by which every control must be done, so they can never use up
    // the time the real probes and the report need. Absent = no outer deadline.
    controlDeadline = Infinity, now = Date.now,
  } = deps;
  if (!azure?.active) {
    const payload = { active: false, routes: [] };
    out(options.json ? JSON.stringify(payload, null, 2)
      : `${Y}Azure work profile inactive${X} (AZURE_OPENAI_ENDPOINT not set) — no Azure routes to report.`);
    return { exitCode: 0, rows: [] };
  }

  const reports = [
    openAiRouteReport('gpt', azure),
    openAiRouteReport('embed', azure),
    claudeRouteReport(azure),
  ].filter(Boolean);

  const rows = [];
  for (const report of reports) {
    rows.push({ ...report, probe: await runProbe(probes[report.surface]), versionControl: null, shadow: shadows[report.surface] ?? null });
  }
  // Controls run only after EVERY real probe has its result, and only where the
  // route carries an api-version and its probe ran.
  for (const row of rows) {
    const control = controls[row.surface];
    if (!control || !row.apiVersion || row.probe.outcome === 'skipped') continue;
    const budget = Math.min(CONTROL_TIMEOUT_MS, controlDeadline - now());
    row.versionControl = readVersionControl(row.probe, await runControl(control, budget));
  }
  // Only a probe that RAN can have "answered on a shadowed deployment".
  const ran = (r) => r.probe.outcome !== 'skipped';
  const shadowed = rows.filter((r) => r.shadow && ran(r));

  if (options.json) {
    out(JSON.stringify({ active: true, routes: rows }, null, 2));
  } else {
    out(`${G}Azure routes${X} ${D}(credential values are never printed — only their source variable)${X}\n`);
    for (const r of rows) {
      renderRow(r, out);
      if (r.shadow) {
        out(`  ${Y}⚠ ${r.shadow}.${ran(r) ? ' The probe tested this effective value, not the configured one.' : ' (not probed)'}${X} ${shadowRemedy}`);
      }
      out('');
    }
    const failed = rows.filter((r) => r.probe.outcome === 'failed');
    out(failed.length === 0
      ? `  ${G}All probed routes authenticated.${X}`
      : `  ${R}${failed.length} route(s) failed${X}: ${failed.map((r) => `${r.surface} (${r.probe.code})`).join(', ')}`);
  }

  if (rows.some((r) => r.probe.outcome === 'failed')) return { exitCode: 7, rows };
  return { exitCode: shadowed.length ? shadowedExit : 0, rows };
}
