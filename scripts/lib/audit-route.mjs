/**
 * @fileoverview `AUDIT_ROUTE` — keep the audit skills off (or on) Azure while the
 * work profile stays on for everything else.
 *
 * **Why a per-PURPOSE switch (2026-11-28, Louis).** `azureConfig.active` is set by
 * `AZURE_OPENAI_ENDPOINT` alone, so the audits, the architectural index and the
 * drift task moved together. The index and the drift task must stay on Azure —
 * they share one embedding space, and summaries ride the Azure GPT route since
 * #535 — while the audits should go to the direct providers. All of them read
 * the SAME `.env`, so the switch cannot be "an env var every site checks": it
 * binds to what the process IS. An audit-family CLI (`openai-audit.mjs`,
 * `gemini-review.mjs`, `brainstorm-round.mjs`) declares itself at the top of
 * `main()`; an undeclared process never consults `AUDIT_ROUTE` and keeps
 * today's routing by construction. The pre-push audit is the hook running
 * `openai-audit.mjs`, which declares itself.
 *
 * Side-effect-free and free of `config.mjs` on purpose: `anthropic-client.mjs`
 * must ask it without importing a module whose load injects env layers.
 * `provider-availability.mjs` is the ORACLE every call site asks; this module is
 * only the parse and the process purpose it decides from.
 *
 * Values: `direct` (audits never use Azure; no direct key = no route, never a
 * silent Azure fallback), `azure` (audits use Azure; profile off = no route),
 * unset/blank = `default` (today's behaviour: Azure when the profile is active).
 *
 * @module scripts/lib/audit-route
 */

export const AUDIT_ROUTE_VAR = 'AUDIT_ROUTE';
export const AUDIT_ROUTE_VALUES = Object.freeze(['direct', 'azure']);

/**
 * The `AUDIT_ROUTE` value that binds an audit to a resolved provider route, so a printed route can be used as printed.
 * `public` is the availability oracle's name for the direct providers.
 * @param {'azure'|'public'|null} route @returns {string}
 */
export function auditRouteValue(route) {
  return route === 'public' ? 'direct' : (route ?? 'none');
}

/** An invalid `AUDIT_ROUTE`, or a call that contradicts it. Carries `auditRoute: true`. */
export class AuditRouteError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuditRouteError';
    this.auditRoute = true;
  }
}

/**
 * @param {Record<string,string|undefined>} [env]
 * @returns {'direct'|'azure'|'default'}
 * @throws {AuditRouteError} on any value other than the two legal ones (or blank)
 */
export function parseAuditRoute(env = process.env) {
  const raw = String(env?.[AUDIT_ROUTE_VAR] ?? '').trim();
  if (raw === '') return 'default';
  const v = raw.toLowerCase();
  if (AUDIT_ROUTE_VALUES.includes(v)) return v;
  // The value is NEVER echoed: an identifier-shaped filter still passes a pasted
  // hex key, so the message names only the variable and the legal values.
  throw new AuditRouteError(
    `${AUDIT_ROUTE_VAR} is set to an invalid value — use ${AUDIT_ROUTE_VALUES.join(' or ')} (or unset it for the default).`,
  );
}

let _purpose = null;

/**
 * Declare what this PROCESS is. Called once, first thing in an audit-family
 * CLI's `main()`; validates `AUDIT_ROUTE` there so a typo fails before any
 * spend. Never call it from a library.
 * @param {'audit'} purpose
 * @param {Record<string,string|undefined>} [env]
 * @returns {'direct'|'azure'|'default'} the parsed route
 */
export function declareRoutePurpose(purpose, env = process.env) {
  if (purpose !== 'audit') throw new Error(`[audit-route] unknown purpose "${purpose}"`);
  const route = parseAuditRoute(env);
  _purpose = purpose;
  return route;
}

/** The declared process purpose, or null for an undeclared process. */
export function routePurpose() {
  return _purpose;
}

/**
 * Does an audit-purpose request avoid Azure? `purpose` is explicit when the
 * caller knows it (check-setup's readiness line); omitted, it is the declared
 * process purpose — the default for shared libraries that cannot know who
 * called them. Throws on an invalid `AUDIT_ROUTE` (an audit must not guess).
 * @param {{env?: Record<string,string|undefined>, purpose?: string|null}} [opts]
 */
export function auditAvoidsAzure({ env = process.env, purpose = routePurpose() } = {}) {
  return purpose === 'audit' && parseAuditRoute(env) === 'direct';
}

/**
 * Does an audit-purpose request REQUIRE Azure (`AUDIT_ROUTE=azure`)? Then every
 * non-Azure provider and client route is refused, profile active or not.
 * @param {{env?: Record<string,string|undefined>, purpose?: string|null}} [opts]
 */
export function auditRequiresAzure({ env = process.env, purpose = routePurpose() } = {}) {
  return purpose === 'audit' && parseAuditRoute(env) === 'azure';
}

/** For tests only. */
export function _resetRoutePurposeForTest() {
  _purpose = null;
}
