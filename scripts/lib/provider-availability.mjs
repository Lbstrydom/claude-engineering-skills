import { azureConfig, buildAzureConfig } from './config.mjs';
import { parseAuditRoute, routePurpose, AUDIT_ROUTE_VAR } from './audit-route.mjs';

/** The inactive Azure snapshot — what an audit sees under `AUDIT_ROUTE=direct`. */
const INERT_AZURE = buildAzureConfig({});

/**
 * The Azure config an AUDIT-purpose request may use — the one statement of what
 * `AUDIT_ROUTE` does to routing (scripts/lib/audit-route.mjs). `direct` → the
 * inert snapshot, so every Azure branch downstream reads "profile off" and the
 * public route (or no route) is what remains; `azure` / default → `azure`
 * unchanged. A non-audit purpose (the arch index, the drift task, every
 * undeclared process) always gets `azure` unchanged.
 *
 * NOT for `purpose:'embed'` clients: an audit that queries architectural memory
 * must embed into the vector space the index was built in, so embeddings keep
 * `azureConfig` in every process.
 *
 * @param {{azure?: object, env?: Record<string,string|undefined>, purpose?: string|null}} [options]
 *   `purpose` defaults to the declared process purpose.
 * @returns {object} an azureConfig-shaped snapshot
 */
export function auditAzureConfig(options = {}) {
  const azure = options.azure || azureConfig;
  const purpose = options.purpose !== undefined ? options.purpose : routePurpose();
  if (purpose !== 'audit') return azure;
  return parseAuditRoute(options.env || process.env) === 'direct' ? INERT_AZURE : azure;
}

/**
 * The endpoint-qualified vector-space identity for the ACTIVE Azure resource.
 *
 * A bare deployment name is NOT a unique vector space: the same alias (e.g.
 * `text-embedding-3-large`) on a different `AZURE_OPENAI_ENDPOINT` can map to a
 * different underlying model / dimension. Qualifying with the endpoint origin
 * makes the identity actually identify the space, so the refresh promotion
 * check and the query guard can detect a resource switch that keeps the alias.
 * The origin is normalized (lower-cased, path/query stripped) so trailing-slash
 * or case noise doesn't spuriously invalidate an index. `arch:refresh` stores
 * exactly this string as the snapshot's `activeEmbeddingModel`.
 *
 * Lives here (pure, no SDK imports) so `resolveEmbedRoute` can use it; re-exported
 * unchanged from embed-text.mjs.
 *
 * @param {typeof azureConfig} azure - an active Azure config snapshot
 * @returns {string} e.g. `https://contoso-ai-dev.openai.azure.com::text-embedding-3-large`
 */
export function azureProvenanceId(azure) {
  return `${new URL(azure.openaiEndpoint).origin.toLowerCase()}::${azure.embedDeployment}`;
}

/** The shape `azureProvenanceId` produces: an http(s) origin, `::`, a deployment name. */
const AZURE_PROVENANCE_RE = /^https?:\/\/[^/\s:]+(?::\d+)?::\S+$/i;

/**
 * Single oracle for "is there an embedding route INTO the vector space this index was built in?".
 *
 * The question is never "is a key set": a set `GEMINI_API_KEY` is a route, but to the WRONG space for an
 * index built on Azure, and a query embedded there returns garbage similarity even at equal dim. The
 * duplication wave asks this BEFORE it extracts or embeds anything, so a missing route reports the wave
 * SKIPPED with this reason instead of surfacing mid-loop as an internal failure (or not at all);
 * `generateIntentEmbedding` asks it too and throws on a mismatch, so the rule has one statement.
 *
 * Embeddings keep the raw `azureConfig` in every process — never `auditAzureConfig` — because an audit must
 * embed into the space the index was built in, `AUDIT_ROUTE=direct` or not (see auditAzureConfig above).
 *
 * @typedef {object} EmbedRoute
 * @property {boolean} available
 * @property {'azure'|'public'|null} route
 * @property {null|'NO_ROUTE'|'EMBEDDING_MISMATCH'} code
 * @property {string|null} reason operator-facing; names what to set or re-run
 *
 * @param {string} activeModel the snapshot's `activeEmbeddingModel` — for an Azure index the provenance id
 * @param {{azure?: object, env?: Record<string,string|undefined>}} [options] injected for tests
 * @returns {EmbedRoute}
 */
export function resolveEmbedRoute(activeModel, options = {}) {
  const azure = options.azure || azureConfig;
  const env = options.env || process.env;
  const model = String(activeModel ?? '');
  // No recorded model = nothing to match a route against. Fail closed, as a mismatch: that is what the query guard
  // this replaced threw for it, and it keeps `generateIntentEmbedding` from embedding into an unverified space.
  if (!model.trim()) {
    return { available: false, route: null, code: 'EMBEDDING_MISMATCH', reason: 'the index records no embedding model, so no route can be matched to its vector space — run `npm run arch:refresh`' };
  }
  // An endpoint-qualified provenance (`https://<host>::<deployment>`, what arch:refresh stores for Azure) is Azure by its
  // SHAPE, whatever its host or deployment is called — `https://gemini-prod.openai.azure.com::…` is an Azure index.
  // Only a bare id is classified by name: Gemini's ids are fixed-shape (`gemini…` / `models/…`), anything else (a
  // legacy bare Azure deployment name) is Azure. Inferring "is Gemini" is robust; inferring "is Azure" from a name is not.
  const storedIsGemini = !AZURE_PROVENANCE_RE.test(model) && /gemini|^models\//i.test(model);
  if (storedIsGemini === Boolean(azure.active)) {
    const hint = storedIsGemini
      ? ''
      : ' (an index built on Azure needs the Azure work profile: set AZURE_OPENAI_ENDPOINT + AZURE_OPENAI_API_KEY + '
        + `AZURE_OPENAI_EMBED_DEPLOYMENT — ${AUDIT_ROUTE_VAR}=direct keeps embeddings on Azure, so it is not the cause)`;
    return {
      available: false,
      route: null,
      code: 'EMBEDDING_MISMATCH',
      reason: `Embedding provider mismatch: index built with "${model}" but the active profile is `
        + `${azure.active ? 'Azure OpenAI' : 'Gemini'}. Re-run \`npm run arch:refresh\` under the `
        + `current profile to rebuild the index in the matching vector space.${hint}`,
    };
  }
  if (azure.active) {
    // Two Azure deployments — OR the same alias on another endpoint — can share a dim yet differ in space.
    const activeProvenance = azureProvenanceId(azure);
    if (model !== activeProvenance) {
      return {
        available: false,
        route: null,
        code: 'EMBEDDING_MISMATCH',
        reason: `Embedding provenance mismatch: index built with "${model}" but the active Azure embed `
          + `provenance is "${activeProvenance}". Re-run \`npm run arch:refresh -- --full\` to rebuild the `
          + 'index in the current vector space.',
      };
    }
    return { available: true, route: 'azure', code: null, reason: null };
  }
  if ((env.GEMINI_API_KEY || '').trim()) return { available: true, route: 'public', code: null, reason: null };
  return {
    available: false,
    route: null,
    code: 'NO_ROUTE',
    reason: `index built with "${model}" (Gemini) but GEMINI_API_KEY is not set — no route into its vector space`,
  };
}

/**
 * Single oracle for "can this brainstorm provider actually be called?".
 *
 * **The question is not "is the public API key set?" — it is "does a route to
 * this provider exist from the active profile?"** The two answers diverged the
 * moment the Azure work profile landed. `openai-adapter.mjs` was moved onto the
 * Azure-aware `createOpenAIClient()` seam on 2026-07-14 *precisely* so
 * /brainstorm's OpenAI voice would work on an Azure-only install — but both
 * dispatch sites in `brainstorm-round.mjs` still short-circuited on
 * `process.env.OPENAI_API_KEY` before the adapter was ever reached, so that
 * branch was unreachable: dead code on exactly the installs it was written for.
 * A consumer reported the symptom on 2026-08-13 — "both providers were
 * unavailable because OPENAI_API_KEY and GEMINI_API_KEY are not configured" —
 * on a repo where every other Azure-routed skill ran fine. The tell in the
 * envelope is `latencyMs: 0`: no call was attempted.
 *
 * Round 1 and the debate round each carried their own copy of the
 * `provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'` ternary, which
 * is why fixing one would silently have left the other wrong. One exported
 * function now owns the read.
 *
 * @typedef {object} ProviderAvailability
 * @property {boolean} available    Whether a call may be attempted at all.
 * @property {'azure'|'public'|null} route  Which profile supplies the credential.
 * @property {string|null} reason   Operator-facing explanation when unavailable;
 *   surfaced verbatim as the provider's `errorMessage` (SKILL.md renders it as
 *   "⚠ Not called: <reason>"), so it names the variable AND the alternative.
 */

/**
 * @param {'openai'|'gemini'} provider
 * @param {object} [options]
 * @param {object} [options.azure] Injected azureConfig snapshot (tests).
 * @param {Record<string,string|undefined>} [options.env] Injected env (tests).
 * @param {string|null} [options.purpose] `'audit'` applies `AUDIT_ROUTE`; defaults
 *   to the declared process purpose. Throws `AuditRouteError` on an invalid value.
 * @returns {ProviderAvailability}
 */
export function resolveProviderAvailability(provider, options = {}) {
  const env = options.env || process.env;
  const purpose = options.purpose !== undefined ? options.purpose : routePurpose();
  const auditRoute = purpose === 'audit' ? parseAuditRoute(env) : 'default';
  const azure = auditAzureConfig({ azure: options.azure, env, purpose });
  const has = (name) => Boolean((env[name] || '').trim());

  // AUDIT_ROUTE=azure asks for Azure and nothing else: with the profile off there
  // is NO route, rather than a quiet move to a public provider.
  if (auditRoute === 'azure' && !azure.active) {
    return {
      available: false,
      route: null,
      reason: `${AUDIT_ROUTE_VAR}=azure but the Azure work profile is not active (AZURE_OPENAI_ENDPOINT unset) — `
        + `set the profile, or set ${AUDIT_ROUTE_VAR}=direct / unset it`,
    };
  }

  if (provider === 'openai') {
    // Azure first: when the work profile is active the GPT auditor
    // authenticates via AZURE_OPENAI_API_KEY against a deployment, and
    // OPENAI_API_KEY is not read at all. `buildAzureConfig` refuses to report
    // `active` without both a key and a GPT deployment, so `active` alone is a
    // sufficient test — the same reasoning `openai-audit.mjs` uses at its own
    // key gate.
    if (azure.active) return { available: true, route: 'azure', reason: null };
    if (has('OPENAI_API_KEY')) return { available: true, route: 'public', reason: null };
    if (auditRoute === 'direct') {
      return {
        available: false,
        route: null,
        reason: `${AUDIT_ROUTE_VAR}=direct but OPENAI_API_KEY is not set — no direct GPT route `
          + '(Azure is deliberately not used for audits; set OPENAI_API_KEY, or unset AUDIT_ROUTE)',
      };
    }
    return {
      available: false,
      route: null,
      reason: 'OPENAI_API_KEY not set (and no Azure work profile active — set '
        + 'AZURE_OPENAI_ENDPOINT + AZURE_OPENAI_API_KEY + AZURE_OPENAI_GPT_DEPLOYMENT '
        + 'to route this voice through Azure OpenAI instead)',
    };
  }

  if (provider === 'gemini') {
    // AUDIT_ROUTE=azure is Azure ONLY: a public voice is refused even when its key is set.
    if (auditRoute === 'azure') {
      return { available: false, route: null, reason: `${AUDIT_ROUTE_VAR}=azure — Gemini has no Azure route, and audits are set to Azure only` };
    }
    if (has('GEMINI_API_KEY')) return { available: true, route: 'public', reason: null };
    // Distinguish the two reasons a Gemini leg is dark. On a public install a
    // key is simply missing; under an active Azure profile there is no Gemini
    // in the tenant at all, so telling the operator to "set GEMINI_API_KEY" is
    // advice they cannot act on. Point them at the substitute instead — which
    // `defaultProviders()` below already picks for them unless they named
    // providers explicitly.
    return {
      available: false,
      route: null,
      reason: azure.active
        ? 'GEMINI_API_KEY not set — the Azure work profile has no Gemini equivalent; '
          + 'use --models openai,azure-claude for the Foundry Claude voice instead'
        : 'GEMINI_API_KEY not set',
    };
  }

  if (provider === 'azure-claude') {
    // Three independent things must hold, and they are separately absent in
    // practice: the profile itself, a resolved route (endpoint + credential +
    // auth mode as ONE unit — never a bare baseURL), and a deployment name.
    if (auditRoute === 'direct') {
      return {
        available: false,
        route: null,
        reason: `${AUDIT_ROUTE_VAR}=direct — this voice exists only on Azure, which audits are set not to use`,
      };
    }
    if (!azure.active) {
      return {
        available: false,
        route: null,
        reason: 'the Azure work profile is not active — this voice exists only on Azure '
          + '(set AZURE_OPENAI_ENDPOINT, or drop it from --models)',
      };
    }
    if (!azure.claudeRoute?.baseUrl || !azure.claudeRoute?.apiKey) {
      return {
        available: false,
        route: null,
        reason: 'the Azure Claude route did not resolve — check AZURE_CLAUDE_ROUTE '
          + `(apim|foundry) and its credential; run \`npm run azure:routes\` to see which `
          + 'variable each route reads',
      };
    }
    if (!azure.claudeDeployment) {
      return {
        available: false,
        route: null,
        reason: 'AZURE_FOUNDRY_CLAUDE_DEPLOYMENT not set — no Claude deployment to call',
      };
    }
    return { available: true, route: 'azure', reason: null };
  }

  // Unknown providers are an argv-validation failure upstream (`--models`
  // rejects them with exit 1); reaching here is a wiring bug, so throw rather
  // than default to "unavailable" and report a config problem that isn't one.
  throw new Error(`[brainstorm] resolveProviderAvailability: unknown provider "${provider}"`);
}

/**
 * The two voices to call when the user did NOT name providers.
 *
 * The default is "two independent views" — WHICH two is a property of the
 * profile, not a constant. On Azure the Gemini slot is structurally empty, so
 * it is filled by the Foundry Claude voice; that is the same substitution the
 * final reviewer makes, and it is why an Azure user does not have to know a
 * flag exists to get a second opinion.
 *
 * **The public profile is byte-identical to before this substitution existed** —
 * no public install can be moved onto an Azure-only voice, and no default can
 * start spending on a provider the user never configured. An explicit `--models`
 * bypasses this entirely: named providers are called exactly as named.
 *
 * @param {object} [options]
 * @param {object} [options.azure] Injected azureConfig snapshot (tests).
 * @param {Record<string,string|undefined>} [options.env]
 * @param {string|null} [options.purpose] defaults to the declared process purpose
 * @returns {string[]}
 */
export function defaultProviders(options = {}) {
  const azure = auditAzureConfig(options);
  return azure.active ? ['openai', 'azure-claude'] : ['openai', 'gemini'];
}
