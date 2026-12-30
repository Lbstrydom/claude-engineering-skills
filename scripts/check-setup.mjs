#!/usr/bin/env node
/**
 * @fileoverview Comprehensive setup health check for any repo using the audit-loop skills.
 *
 * Validates env vars and Postgres tables for every active feature. Post-M4 all
 * features share one Postgres store via AUDIT_DB_URL (no supabase-js / separate
 * persona project):
 *   - audit-loop (AUDIT_DB_URL + tables)
 *   - persona-test (AUDIT_DB_URL + persona tables)
 *
 * Usage:
 *   node scripts/check-setup.mjs                     # check current repo
 *   node scripts/check-setup.mjs --repo-path <dir>   # check another repo
 *   node scripts/check-setup.mjs --json              # machine-readable output
 *   node scripts/check-setup.mjs --fix               # show fix commands for each failure
 *
 * Exit codes:
 *   0 — all checks pass (warnings allowed)
 *   1 — one or more failures
 */

// Load env FIRST. This is the setup doctor: every `process.env.X` check below
// is a claim about the user's configuration, and a doctor that reads an unloaded
// environment reports "not configured" for a repo that is configured correctly —
// the exact false negative it exists to prevent. `resolveCloudConfig`'s
// differ-check already assumes the loader has run (see its comment on why a
// naive "process.env first" read would always report source: 'process-env').
import './lib/help-guard-run.mjs'; import './lib/load-env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveCloudConfig, sharedEnvPath, localEnvPathsFor,
} from './lib/shared-cloud-config.mjs';
import { Report } from './lib/doctor/report.mjs';
import { parseOriginRepo } from './lib/branch-protection.mjs';
import {
  EXPECTED_SOURCE_VAR, READ_PROBES, TOKEN_SOURCE_KINDS, WRITE_REQUIREMENTS,
  evaluateExpectedSource, formatPermissionGroups, identifyToken,
  probeGitHubPermissions, readGhKeyringToken, resolveDefaultBranch,
  resolveTokenSources, tokenFingerprint, tokenKind, tokenSourceKind,
} from './lib/doctor/github-permissions.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { readEnvLayers } from './lib/load-shared-env.mjs';
import { reportEnvProvenance } from './lib/env-provenance.mjs';

// ── Arg parsing ───────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const JSON_MODE  = args.includes('--json');
const SHOW_FIXES = args.includes('--fix');
const repoPathArg = (() => {
  const i = args.indexOf('--repo-path');
  return i === -1 ? null : args[i + 1];
})();

const REPO_PATH = path.resolve(repoPathArg || '.');
const REPO_NAME = path.basename(REPO_PATH);

// ── Env loading ───────────────────────────────────────────────────────────────

/**
 * The environment the RUNTIME will see in `repoPath` — launch environment >
 * `.env` (worktree-safe discovery) > `~/.audit-loop.env` — composed by the
 * runtime loader's own `readEnvLayers`, never applied to `process.env`, so
 * multiple repos can be checked in sequence.
 *
 * This used to parse `<repoPath>/.env` alone, a second parser with a narrower
 * chain than the runtime's: a key living in the launch environment or the
 * shared file read as "missing" here while every audit authenticated with it
 * (Azure work-profile mirror, 2026-11-02: GPT probe 200, check-setup
 * "AZURE_OPENAI_API_KEY missing").
 *
 * Exported (consumer-friction-doctor plan §2.3a) — the doctor's probe adapters
 * call it as `loadEnv(ctx.subjectRoot)`.
 */
export function loadEnv(repoPath, opts = {}) {
  return readEnvLayers(repoPath, opts).env;
}

// ── Postgres helpers (M4 — migrated off supabase-js) ──────────────────────────

/**
 * Probe each table+view via information_schema. Returns
 * `{name, exists}[]`.  Pure Postgres reads through the new pg seam.
 */
async function checkTables(_unused, tableNames) {
  const { many } = await import('./lib/db/query.mjs');
  const present = await many(
    `SELECT table_name AS name
       FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ANY($1)`,
    [tableNames]
  );
  const presentSet = new Set(present.map((r) => r.name));
  return tableNames.map((name) => ({ name, exists: presentSet.has(name) }));
}

// ── SQL fix templates ─────────────────────────────────────────────────────────

const PERSONA_TEST_SQL = `
CREATE TABLE IF NOT EXISTS personas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL, description TEXT NOT NULL, app_url TEXT NOT NULL,
  app_name TEXT, notes TEXT, repo_name TEXT,
  last_tested_at TIMESTAMPTZ, last_verdict TEXT, last_focus TEXT,
  test_count INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (name, app_url)
);
CREATE TABLE IF NOT EXISTS persona_test_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id TEXT NOT NULL UNIQUE, persona_id UUID REFERENCES personas(id),
  persona TEXT NOT NULL, url TEXT NOT NULL, focus TEXT, browser_tool TEXT,
  steps_taken INTEGER, verdict TEXT,
  p0_count INTEGER NOT NULL DEFAULT 0, p1_count INTEGER NOT NULL DEFAULT 0,
  p2_count INTEGER NOT NULL DEFAULT 0, p3_count INTEGER NOT NULL DEFAULT 0,
  avg_confidence NUMERIC(4,3), findings JSONB, report_md TEXT, debrief_md TEXT,
  repo_name TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE OR REPLACE VIEW persona_dashboard AS
  SELECT p.* FROM personas p
  ORDER BY CASE WHEN p.last_tested_at IS NULL THEN 0 ELSE 1 END, p.last_tested_at ASC;
`.trim();

const DEBT_SUMMARY_SQL = `
CREATE OR REPLACE VIEW debt_summary AS
SELECT repo_id, severity, deferred_reason, COUNT(*) AS count,
  MIN(deferred_at) AS oldest, MAX(deferred_at) AS newest,
  array_agg(DISTINCT category) AS categories
FROM debt_entries
GROUP BY repo_id, severity, deferred_reason
ORDER BY CASE severity WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END, count DESC;
`.trim();

// ── Report builder ────────────────────────────────────────────────────────────
// `Report` moved to `lib/doctor/report.mjs` (consumer-friction-doctor plan §6)
// so this CLI and the doctor's probe adapters render findings through one
// class. Imported above; unchanged shape.

// ── Doctor adapter result shape ────────────────────────────────────────────

/**
 * Flatten a `Report` into the plain `{items, failures, warnings}` shape the
 * doctor's probe adapters return (§2.3a) — never the class instance itself,
 * so a caller needs no `Report` import to consume the result.
 * @param {Report} report
 */
function toAdapterResult(report) {
  return {
    items: report.sections.flatMap((s) => s.items.map((it) => ({ ...it, section: s.title }))),
    failures: report.failures,
    warnings: report.warnings,
  };
}

// ── Feature: Audit-Loop ───────────────────────────────────────────────────────

function apiKeySourceSuffix(source) {
  if (source === 'shared') return '  (inherited from ~/.audit-loop.env)';
  if (source === 'process-env') return '  (set via shell export — not in any .env file)';
  return '';
}

function checkAuditApiKeys(env, report, repoPath = REPO_PATH, cloudConfigOverrides = {}) {
  // Azure work profile (docs/runbooks/azure-work-profile.md): AZURE_OPENAI_ENDPOINT
  // active means the GPT auditor authenticates via AZURE_OPENAI_API_KEY —
  // OPENAI_API_KEY is not used at all, so failing on its absence here told
  // a correctly-configured corporate install its setup was broken
  // (2026-07-14 fresh-installer audit). Azure vars are per-repo, not in
  // SHARED_VARS, so they still read the raw `env` object directly.
  //
  // OPENAI_API_KEY/GEMINI_API_KEY/ANTHROPIC_API_KEY ARE in SHARED_VARS —
  // resolve them the same way checkAuditSupabase resolves AUDIT_DB_URL below,
  // or a key genuinely available via ~/.audit-loop.env reads as "missing"
  // (the false negative this repo's own status.md flagged as unfixed).
  const cloud = resolveCloudConfig({
    processEnv: env,
    localEnvPaths: localEnvPathsFor(repoPath),
    ...cloudConfigOverrides,
  });

  const azureActive = !!(env.AZURE_OPENAI_ENDPOINT || '').trim();
  if (azureActive) {
    if (env.AZURE_OPENAI_API_KEY) {
      report.pass('Azure work profile', `GPT via ${env.AZURE_OPENAI_ENDPOINT}`);
    } else {
      report.fail('AZURE_OPENAI_API_KEY missing',
        'AZURE_OPENAI_ENDPOINT is set but the key is not — the Azure profile is half-configured',
        'Add AZURE_OPENAI_API_KEY=... to .env (or unset AZURE_OPENAI_ENDPOINT for the public profile)');
    }
    // Read-only, LOCAL check (audit M1) — no network. The embed deployment default
    // (`text-embedding-3-large`) is a guess that often isn't the deployment a
    // resource actually has (→ opaque 400 on every embedding call). Flag the
    // guess-path with the SAME absent/empty/whitespace predicate config uses
    // (audit M6), and point at the doctor, which probes + locks in the real one.
    if ((env.AZURE_OPENAI_EMBED_DEPLOYMENT || '').trim() === '') {
      report.warn('AZURE_OPENAI_EMBED_DEPLOYMENT not set',
        'Azure embeddings will use the default guess "text-embedding-3-large", which may not be deployed',
        'Run `npm run azure:doctor -- --fix` to probe your resource and lock in the real deployment name');
    }
  } else if (cloud.OPENAI_API_KEY.value) {
    report.pass(`OPENAI_API_KEY${apiKeySourceSuffix(cloud.OPENAI_API_KEY.source)}`, 'GPT-5.4 audit');
  } else {
    report.fail('OPENAI_API_KEY missing', 'required for all audits',
      'Add OPENAI_API_KEY=sk-... to .env');
  }

  if (cloud.GEMINI_API_KEY.value) {
    report.pass(`GEMINI_API_KEY${apiKeySourceSuffix(cloud.GEMINI_API_KEY.source)}`, 'Step 7 final review');
  } else if (azureActive && (env.AZURE_AI_ENDPOINT || '').trim()) {
    report.pass('Step 7 reviewer', 'Foundry Claude (Azure profile) — Gemini not needed');
  } else if (cloud.ANTHROPIC_API_KEY.value) {
    report.warn('GEMINI_API_KEY not set', 'ANTHROPIC_API_KEY present — Claude Opus used as Step 7 fallback');
  } else {
    report.warn('GEMINI_API_KEY not set',
      'optional — Step 7 skipped without it or ANTHROPIC_API_KEY',
      'Add GEMINI_API_KEY=... to .env (or ANTHROPIC_API_KEY for Claude Opus fallback)');
  }
}

async function checkAuditSupabase(env, report, repoPath = REPO_PATH) {
  // M4 — AUDIT_DB_URL is the new runtime persistence env. The legacy
  // SUPABASE_AUDIT_URL + ANON_KEY pair is sunset for runtime; we still
  // surface them as informational (other tooling may read them during
  // the transition).
  // Plan: docs/plans/shared-cloud-config.md — evaluate EFFECTIVE merged
  // config so the warn correctly reflects whether ~/.audit-loop.env is
  // providing the value. process.env first (genuine externals), then local
  // .env via worktree-safe discovery, then ~/.audit-loop.env.
  //
  // `repoPath` defaults to this CLI's own module-level REPO_PATH (derived
  // from `--repo-path`/cwd) so main()'s call site is unchanged — but it is a
  // real parameter, not a closure over that constant, because the doctor's
  // adapter (`evaluateAuditSupabase`) must resolve local `.env` discovery
  // against an arbitrary `subjectRoot`, never this CLI's own argv-derived
  // path (closes the R3-H1 class: the subjectRoot must actually reach
  // EVERY environment-loading call, not just `loadEnv` itself).
  const cloud = resolveCloudConfig({
    processEnv: env,                                     // env from loadEnv() — the target repo's local .env contents
    localEnvPaths: localEnvPathsFor(repoPath),
  });
  if (cloud.AUDIT_DB_URL.source === 'unset') {
    if (fs.existsSync(sharedEnvPath())) {
      report.warn('AUDIT_DB_URL not set anywhere',
        '~/.audit-loop.env exists but does not contain AUDIT_DB_URL — check the shared file');
    } else {
      report.warn('AUDIT_DB_URL not set',
        'run `npm run setup:cloud` from your claude-engineering-skills install to inherit it');
    }
    return;
  }
  if (cloud.AUDIT_DB_URL.source === 'shared') {
    report.pass('AUDIT_DB_URL  (inherited from ~/.audit-loop.env)');
  } else if (cloud.AUDIT_DB_URL.source === 'process-env') {
    report.pass('AUDIT_DB_URL  (set via shell export — not in any .env file)');
  } else {
    report.pass('AUDIT_DB_URL');
  }

  const REQUIRED = ['audit_repos', 'audit_runs', 'audit_findings', 'audit_pass_stats',
    'bandit_arms', 'false_positive_patterns', 'debt_entries'];
  const VIEWS = ['debt_summary'];

  let tableResults;
  try {
    tableResults = await checkTables(null, [...REQUIRED, ...VIEWS]);
  } catch (err) {
    report.fail('Postgres connection / table query failed', err.message.slice(0, 80));
    return;
  }

  const missingTables = [];
  for (const { name, exists } of tableResults) {
    const label = VIEWS.includes(name) ? `View: ${name}` : `Table: ${name}`;
    if (exists) {
      report.pass(label);
    } else if (VIEWS.includes(name)) {
      report.fail(`${label} missing`, '',
        `Apply the migrations via: AUDIT_DB_URL=… node scripts/setup-postgres.mjs --migrate`);
      report.info('SQL (if you need to add this view by hand):', DEBT_SUMMARY_SQL);
    } else {
      report.fail(`${label} missing`);
      missingTables.push(name);
    }
  }

  if (missingTables.length > 0) {
    report.info(`${missingTables.length} missing table(s) — run \`node scripts/setup-postgres.mjs --migrate\` to apply the migrations`);
  }
}

/** Which layer each credential (presence only) and selector comes from; WARN on a shadowed selector. */
function checkEnvProvenance(report, repoPath = REPO_PATH, layerOpts = {}) {
  report.section('Environment provenance');
  reportEnvProvenance(report, readEnvLayers(repoPath, layerOpts));
}

async function checkAuditLoop(env, report, repoPath = REPO_PATH) {
  report.section('Audit-Loop');
  checkAuditApiKeys(env, report, repoPath);
  await checkAuditSupabase(env, report, repoPath);
}

// ── Feature: Persona-Test ─────────────────────────────────────────────────────

async function checkPersonaTest(env, report, repoPath = REPO_PATH) {
  report.section('Persona-Test');

  // M4: persona session memory lives in the SAME Postgres store as the audit
  // loop (AUDIT_DB_URL), reached through the shared `getPool()` — see
  // scripts/lib/store/persona.mjs ("no special client"). There is no separate
  // Supabase project or supabase-js client anymore; the legacy
  // PERSONA_TEST_SUPABASE_URL / _ANON_KEY vars are read by NO runtime code.
  // Probe the persona tables through the same pg seam the audit tables use.
  if (env.PERSONA_TEST_REPO_NAME) {
    report.pass('PERSONA_TEST_REPO_NAME', env.PERSONA_TEST_REPO_NAME);
  } else {
    // Cross-skill/scope.mjs's resolveRequestedRepoScope matches this value
    // against `audit_repos.name`, which is an owner/repo slug — the same
    // convention AGENTS.md documents for LEARNING_REPO_NAME. A bare
    // `path.basename(repoPath)` (this suggestion's value until 2026-09-09)
    // never matches that row: it PASSES this check once set, so the fix
    // read as applied while every cross-reference silently stayed unresolved.
    const { slug, reason } = resolveGitHubSlug(repoPath);
    if (slug) {
      report.warn('PERSONA_TEST_REPO_NAME not set', 'audit-loop cross-references will not work',
        `Add PERSONA_TEST_REPO_NAME=${slug} to .env`);
    } else {
      report.warn('PERSONA_TEST_REPO_NAME not set', 'audit-loop cross-references will not work',
        `Could not derive an owner/repo slug (${reason}) — set PERSONA_TEST_REPO_NAME ` +
        'by hand to the value matching this repo\'s audit_repos.name row');
    }
  }

  // DSN is injected by injectResolvedDbEnv() in main(). Absent → cloud is off;
  // persona memory degrades to local-only just like the audit loop.
  if (!process.env.AUDIT_DB_URL) {
    report.warn('AUDIT_DB_URL not set — persona tables not checked',
      'persona session memory shares the audit-loop Postgres store; configure AUDIT_DB_URL (see Audit-Loop section)');
    return;
  }

  const TABLES = ['personas', 'persona_test_sessions'];
  const VIEWS  = ['persona_dashboard'];

  let tableResults;
  try {
    tableResults = await checkTables(null, [...TABLES, ...VIEWS]);
  } catch (err) {
    report.fail('Postgres connection / table query failed', err.message.slice(0, 80));
    return;
  }

  const missing = tableResults.filter(r => !r.exists).map(r => r.name);
  for (const { name, exists } of tableResults) {
    const label = VIEWS.includes(name) ? `View: ${name}` : `Table: ${name}`;
    if (exists) report.pass(label);
    else report.fail(`${label} missing`);
  }

  if (missing.length > 0) {
    report.fix(
      'Create missing persona tables — apply the migrations to your Postgres store:',
      `node scripts/setup-postgres.mjs --migrate\n\n(or apply the SQL below directly)\n\n${PERSONA_TEST_SQL}`
    );
  }
}

// ── Feature: GitHub ───────────────────────────────────────────────────────────

/**
 * Resolve `owner/repo` from the target repo's `origin` remote.
 *
 * `execFileSync` with an explicit `cwd`: this CLI supports `--repo-path`, so
 * reading the remote of whatever repo the process happens to sit in would
 * report on the wrong repository.
 *
 * @returns {{slug:string, reason?:undefined}|{slug:null, reason:string}}
 */
function resolveGitHubSlug(repoPath) {
  let url;
  try {
    url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: repoPath, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return { slug: null, reason: 'no `origin` remote (or not a git repo)' };
  }
  const parsed = parseOriginRepo(url);
  if (!parsed) return { slug: null, reason: 'the `origin` remote is not a github.com URL' };
  return { slug: parsed.slug };
}

/**
 * GitHub token + permission health.
 *
 * NEVER blocking — every finding here is PASS/WARN/INFO and the exit code is
 * untouched. A repo that never talks to GitHub is correctly configured with no
 * token at all, and a repo whose token lacks `administration=read` is fine
 * until someone runs `ensure-branch-protection`. The point is to make the wall
 * legible BEFORE it is hit, not to add a new one.
 *
 * The permission names printed here are read out of GitHub's own
 * `X-Accepted-Github-Permissions` response header, never hardcoded — see
 * `lib/doctor/github-permissions.mjs` for why that distinction is load-bearing.
 */
async function checkGitHub(env, report, repoPath = REPO_PATH) {
  report.section('GitHub');

  const { slug, reason: slugReason } = resolveGitHubSlug(repoPath);
  if (!slug) {
    report.info('GitHub checks skipped', slugReason);
    return;
  }

  // Which `.env` — worktree-safe discovery, the same resolution every other
  // env-reading check in this file uses. A linked worktree has no `.env` of its
  // own and must be credited with the main worktree's, or this reports "no
  // token in .env" for a repo whose .env has one.
  // processEnv = THIS repo's composed env (it holds .env keys too — deliberately: a "shell"
  // token is reported only when it DIFFERS from .env, and without .env a shared token would
  // outrank it), never this CLI's own process.env. Pinned in tests/env-provenance.test.mjs.
  // readEnvLayers picks the file as the runtime does (an inherited DOTENV_CONFIG_PATH first).
  const layered = readEnvLayers(repoPath);
  const envFilePath = layered.localEnvPath;
  const fileEnv = layered.layers.local;

  const { sources, winner, ghReason } = resolveTokenSources({
    processEnv: layered.env,
    fileEnv,
    envFilePath,
    gh: readGhKeyringToken(),
  });

  if (!winner) {
    // Absence is not a failure — INFO, not WARN. A consumer with no GitHub
    // token has not misconfigured anything; there is simply nothing to check.
    report.info(
      'GitHub token not configured — permission checks skipped',
      'no GH_TOKEN/GITHUB_TOKEN in the environment or .env, and '
        + (ghReason || '`gh` is not authenticated'),
    );
    return;
  }

  // A repo may DECLARE which source should win here (`GH_TOKEN_SOURCE_EXPECTED`
  // in its .env) — see evaluateExpectedSource for why this is a falsifiable
  // declaration rather than a suppression flag.
  const expected = evaluateExpectedSource(
    fileEnv[EXPECTED_SOURCE_VAR] ?? layered.env[EXPECTED_SOURCE_VAR],
    winner.id,
  );

  // Report the declaration ON the source line when it holds. A marker that is
  // live must look different from one that was silently ignored — a typo in the
  // variable NAME is otherwise indistinguishable from a working opt-out, and
  // the repo would believe it had declared something it had not.
  report.pass('Token source', `${winner.label} — ${tokenKind(winner.token)}`
    + (expected.state === 'match' ? `  [declared: ${EXPECTED_SOURCE_VAR}=${expected.declared}]` : ''));

  if (expected.state === 'invalid') {
    report.warn(
      `${EXPECTED_SOURCE_VAR} is not a recognised value`,
      `got "${expected.declared}" — the declaration is being ignored, so it is suppressing nothing`,
      `Set it to one of: ${TOKEN_SOURCE_KINDS.join(' | ')}`,
    );
  } else if (expected.state === 'mismatch') {
    report.warn(
      `${EXPECTED_SOURCE_VAR}=${expected.declared}, but the ${expected.actual ?? 'unknown'} source is winning`,
      `this repo declared that its ${expected.declared} token should be used, and it is not — ${winner.label} took precedence`,
      expected.declared === 'dotenv'
        ? 'Unset GH_TOKEN/GITHUB_TOKEN in your shell so the repo .env wins, or update the declaration'
        : 'Remove the higher-precedence token, or update the declaration to match reality',
    );
  }

  // ── Source comparison ──
  // The reason this half exists: `gh` silently prefers its keyring token, so a
  // repo `.env` holding a DIFFERENT token with different permissions produces a
  // `gh` failure that no amount of staring at `.env` explains. Compare the
  // sources by IDENTITY (who each token authenticates as) rather than by value —
  // the values must never be printed, and two different strings can legitimately
  // be the same account.
  const byFingerprint = new Map();
  for (const s of sources) {
    const fp = tokenFingerprint(s.token);
    if (!byFingerprint.has(fp)) byFingerprint.set(fp, { token: s.token, labels: [] });
    byFingerprint.get(fp).labels.push(s.label);
  }

  const identities = new Map();
  for (const [fp, entry] of byFingerprint) {
    identities.set(fp, { ...entry, identity: await identifyToken(entry.token) });
  }

  const winnerIdentity = identities.get(tokenFingerprint(winner.token)).identity;
  if (winnerIdentity.error) {
    report.warn('Could not reach api.github.com', `${winnerIdentity.error} — permission checks skipped`);
    return;
  }
  if (winnerIdentity.status === 401) {
    report.warn(
      'Token rejected by GitHub (401)',
      `${winner.label} is expired or revoked — permission checks skipped`,
      'Refresh it: `gh auth login` for the keyring, or replace the token in your .env',
    );
    return;
  }
  if (winnerIdentity.login) {
    report.pass(
      'Authenticated as',
      winnerIdentity.login + (winnerIdentity.scopes ? `  (OAuth scopes: ${winnerIdentity.scopes})` : ''),
    );
  }

  if (identities.size > 1) {
    const described = [...identities.values()].map((e) => {
      const who = e.identity.login || (e.identity.status === 401 ? 'rejected (401)' : 'unidentified');
      return `${e.labels.join(' = ')} -> ${who}`;
    });
    const logins = new Set([...identities.values()].map((e) => e.identity.login || `?${e.identity.status}`));
    if (logins.size > 1 && expected.state === 'match') {
      // Declared intentional AND holding — the split is this repo's design, so
      // it is INFO. The consequence is still stated in full: the declaration
      // governs which token THIS tooling uses, and cannot change what a bare
      // `gh` command does, so the trap it names is still live.
      report.info(
        'Multiple GitHub tokens configured, and they are different accounts — declared intentional',
        `${described.join('; ')} — ${EXPECTED_SOURCE_VAR}=${expected.declared} says this is expected. Note it does NOT change \`gh\`'s own precedence (GH_TOKEN > GITHUB_TOKEN > keyring): a bare \`gh\` command here still runs as the keyring account unless the .env token is exported into the environment`,
      );
    } else if (logins.size > 1) {
      report.warn(
        'Multiple GitHub tokens configured, and they are DIFFERENT accounts',
        `${described.join('; ')} — this check used ${winner.label}, but bare \`gh\` commands follow \`gh\`'s own precedence (GH_TOKEN > GITHUB_TOKEN > keyring), so they may run as a different account with different permissions`,
        `Remove the token you did not mean to use, run \`gh auth switch\` so the keyring matches your .env, or declare the split as intentional with ${EXPECTED_SOURCE_VAR}=${tokenSourceKind(winner.id) ?? 'dotenv'} in this repo's .env`,
      );
    } else {
      report.info(
        'Multiple GitHub tokens configured',
        `${described.join('; ')} — same account, so precedence does not change behaviour`,
      );
    }
  }

  // ── Permission probes ──
  const branch = await resolveDefaultBranch({ slug, token: winner.token });
  const results = await probeGitHubPermissions({ slug, branch, token: winner.token });

  // Which credential model GitHub actually described. A fine-grained token gets
  // `X-Accepted-Github-Permissions` (`checks=read`); a classic PAT / `gh auth
  // login` OAuth token gets `X-Accepted-Oauth-Scopes` (`repo`) instead. Naming
  // it makes the requirement strings below legible — `repo` and `checks=read`
  // are not the same vocabulary and would otherwise look like a bug.
  const models = new Set(results.filter((r) => r.headerPresent).map((r) => r.model));
  if (models.has('oauth')) {
    report.info('Access model',
      'classic OAuth scopes (X-Accepted-Oauth-Scopes) — this token is scoped, not fine-grained; the scopes it HOLDS are on the "Authenticated as" line above');
  } else if (models.has('fine-grained')) {
    report.info('Access model', 'fine-grained permissions (X-Accepted-Github-Permissions)');
  }

  const grantHint = models.has('oauth')
    ? 'Add the scope: `gh auth refresh -s <scope>` for the `gh` keyring, or regenerate the classic PAT with it ticked'
    : `Grant it to ${winner.label.replace(/\s*\(.*\)$/, '')}: fine-grained PAT -> Repository permissions -> set the named permission to Read`;

  // Aggregate by permission requirement — two endpoints can require the same
  // permission, and one line per permission is what the operator acts on.
  const RANK = { granted: 0, unknown: 1, missing: 2, unauthorized: 3, error: 3 };
  const perPermission = new Map();
  for (const r of results) {
    if (r.error) {
      report.warn(`Probe failed: ${r.id}`, r.error);
      continue;
    }
    if (!r.headerPresent) {
      // The whole mechanism IS the header. If GitHub sends NEITHER of the two
      // it uses, say so rather than silently reporting nothing — a check that
      // quietly measures nothing is worse than one that admits it could not.
      report.info(
        `Access requirement not declared for ${r.id}`,
        `HTTP ${r.status} — neither X-Accepted-Github-Permissions nor X-Accepted-Oauth-Scopes was returned`,
      );
      continue;
    }
    if (r.permissions.length === 0) {
      // GitHub declared that this endpoint needs NOTHING (an empty
      // `X-Accepted-Oauth-Scopes` — measured on a classic token against
      // `.../check-runs`, `.../pulls`, `.../actions/runs` and
      // `.../branches/{b}/protection`). These must NOT be aggregated: they
      // share no permission, only the absence of one, so a single 404 among
      // them would drag the others' 200s down to UNKNOWN under
      // worst-verdict-wins. There is no permission to report, so report the
      // ENDPOINT — and only when it did not simply succeed, since "an endpoint
      // requiring no permission worked" is not news.
      if (r.verdict !== 'granted') {
        report.info(
          `${r.id}  HTTP ${r.status}`,
          `no permission is required for this endpoint, so this is not a permission problem — ${r.reason}`,
        );
      }
      continue;
    }
    const key = formatPermissionGroups(r.permissions);
    if (!perPermission.has(key)) {
      perPermission.set(key, {
        verdict: r.verdict, status: r.status, reasons: [], alternatives: r.permissions.length > 1,
      });
    }
    const agg = perPermission.get(key);
    agg.reasons.push(r.reason);
    // Worst verdict wins: two endpoints behind one permission disagreeing means
    // it is granted only partially, and the restrictive read is the honest one.
    if (RANK[r.verdict] > RANK[agg.verdict]) { agg.verdict = r.verdict; agg.status = r.status; }
  }

  for (const [permission, agg] of perPermission) {
    const why = agg.reasons.join('; ');
    if (agg.verdict === 'granted') {
      // With alternatives GitHub only tells us at least one was accepted — say
      // exactly that rather than claiming every listed permission is granted.
      report.pass(`${permission}  GRANTED${agg.alternatives ? ' (at least one alternative)' : ''}`, why);
    } else if (agg.verdict === 'missing') {
      report.warn(`${permission}  MISSING`, `HTTP 403 — ${why}`, grantHint);
    } else if (agg.verdict === 'unknown') {
      report.info(
        `${permission}  UNKNOWN`,
        `HTTP 404 — either the permission is missing or the resource does not exist; ${why}`,
      );
    } else {
      report.warn(`${permission}  ${agg.verdict.toUpperCase()}`, `HTTP ${agg.status} — ${why}`);
    }
  }

  // Write requirements are DOCUMENTED, never probed: every endpoint that would
  // prove one mutates the repo (dispatch a workflow, open a PR, file an issue).
  // A setup doctor must not change what it inspects.
  report.info(
    'Write access (documented, never probed — those endpoints have side effects)',
    WRITE_REQUIREMENTS
      .map((w) => `${models.has('oauth') ? `scope ${w.scope}` : w.permission} — ${w.reason}`)
      .join('\n         '),
  );
}

// ── Output ────────────────────────────────────────────────────────────────────

const G = '\x1b[32m', Y = '\x1b[33m', R = '\x1b[31m', D = '\x1b[2m', B = '\x1b[1m', X = '\x1b[0m';
const C = '\x1b[36m';

function statusIcon(status) {
  switch (status) {
    case 'PASS': return `${G}PASS${X}`;
    case 'FAIL': return `${R}FAIL${X}`;
    case 'WARN': return `${Y}WARN${X}`;
    case 'INFO': return `${C}INFO${X}`;
    case 'FIX':  return `${C} FIX${X}`;
    default:     return status;
  }
}

function verdictLine(report) {
  if (report.failures > 0 && report.warnings > 0) {
    return `${R}${report.failures} failure(s)${X}, ${Y}${report.warnings} warning(s)${X}`;
  }
  if (report.failures > 0) {
    return `${R}${report.failures} failure(s)${X}`;
  }
  if (report.warnings > 0) {
    return `${Y}${report.warnings} warning(s) — non-blocking${X}`;
  }
  return `${G}All checks passed${X}`;
}

function printReport(report) {
  const hasEnv = fs.existsSync(path.join(REPO_PATH, '.env'));
  console.log('');
  console.log(`${B}═══════════════════════════════════════${X}`);
  console.log(`${B}  SETUP CHECK — ${REPO_NAME}${X}`);
  console.log(`${B}═══════════════════════════════════════${X}`);
  console.log(`  ${D}Path: ${REPO_PATH}${X}`);
  console.log(`  ${D}.env: ${hasEnv ? 'found' : 'not in this folder (keys can also come from ~/.audit-loop.env)'}${X}`);
  console.log('');

  for (const section of report.sections) {
    console.log(`  ${B}${section.title}${X}`);
    for (const item of section.items) {
      const icon = statusIcon(item.status);
      const detail = item.detail ? `  ${D}${item.detail}${X}` : '';
      console.log(`  [${icon}] ${item.label}${detail}`);
      if (SHOW_FIXES && item.fix) {
        console.log(`         ${C}Fix: ${item.fix}${X}`);
      }
    }
    console.log('');
  }

  console.log(`${B}═══════════════════════════════════════${X}`);
  console.log(`  Verdict: ${verdictLine(report)}`);
  if (report.failures > 0 && !SHOW_FIXES) {
    console.log(`  ${D}Re-run with --fix to see fix commands${X}`);
  }
  console.log(`${B}═══════════════════════════════════════${X}`);
  console.log('');
}

function printJsonReport(report) {
  const out = {
    repo: REPO_NAME,
    path: REPO_PATH,
    hasEnv: fs.existsSync(path.join(REPO_PATH, '.env')),
    failures: report.failures,
    warnings: report.warnings,
    sections: report.sections,
  };
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

// ── Consistency-mode (Phase 6.5 — Playwright bootstrap probe) ────────────────

import { execFile, execFileSync } from './lib/child-process.mjs';
import { promisify } from 'node:util';
import {
  detectPackageManager, packageManagerInvocation, execBinaryArgs,
  playwrightInstallHint, playwrightBootstrapHint,
} from './lib/package-manager.mjs';
import { checkBundleDependencies } from './lib/install/bundle-deps.mjs';
import { checkAuditReadiness } from './lib/install/audit-readiness.mjs';
const execFileAsync = promisify(execFile);

/**
 * ESM dynamic-import probe — repo is ESM-only, NO require() (resolves R4-M4).
 * Returns `{ available: boolean, version: string|null, browserBinary: boolean, reason?: string }`.
 *
 * Same helper is used by persona-consistency-run.mjs at startup so all three
 * code paths (setup-check, runner, sync-to-repos) share one resolution.
 */
export async function checkPlaywrightAvailable() {
  try {
    await import('playwright');
  } catch (err) {
    return { available: false, version: null, browserBinary: false, reason: `node_modules: ${err.message}` };
  }
  let version = null;
  try {
    // Package-manager-aware. This was `execFileAsync('npx', …, {shell: win32})`,
    // which assumed npm and reopened shell quoting on Windows for every caller;
    // `packageManagerInvocation` routes npm/pnpm/yarn through a bundled JS entry
    // (no shell at all) and reports `shell: true` ONLY for its bun/unusual-layout
    // fallback, where argv here is the two fixed literals below — never
    // caller-influenced — so opting in for exactly that case is safe.
    const pm = detectPackageManager(process.cwd()).name;
    const inv = packageManagerInvocation(pm);
    const { stdout } = await execFileAsync(
      inv.bin,
      [...inv.prefix, ...execBinaryArgs(pm, ['playwright', '--version'])],
      { timeout: 10_000, shell: inv.shell },
    );
    version = stdout.trim();
  } catch (err) {
    return { available: true, version: null, browserBinary: false, reason: `playwright --version failed: ${err.message}` };
  }
  // Probe for the chromium binary for real.
  //
  // This used to `return { browserBinary: true }` unconditionally, deferring to
  // "the runner emits exit 5 at first run". The runners DO fail loudly (verified
  // 2026-07-20: nav-audit exits 2, visual-audit exits 2 via NO_CHROMIUM,
  // persona-consistency reports BROKEN) — but that made this health check, whose
  // whole job is telling you whether your setup works, structurally unable to
  // report the one dependency four skills cannot run without. Measured with the
  // browsers hidden, check-setup printed NOTHING about Playwright and exited 0:
  // a clean bill of health for an install where /persona-test, /click-test,
  // /nav-audit --verify and /visual-audit are all dead.
  //
  // `chromium.executablePath()` resolves the path Playwright WOULD launch (it
  // honours PLAYWRIGHT_BROWSERS_PATH) without spawning anything, so this is an
  // offline existence check rather than a launch — no network, no subprocess,
  // no timeout to tune.
  try {
    const { chromium } = await import('playwright');
    const exe = chromium.executablePath();
    if (!exe || !fs.existsSync(exe)) {
      return {
        available: true, version, browserBinary: false,
        reason: 'playwright is installed but its chromium binary is not downloaded',
      };
    }
  } catch (err) {
    // Resolution itself failed — report it rather than assuming either way.
    return {
      available: true, version, browserBinary: false,
      reason: `could not resolve the chromium binary: ${err.message}`,
    };
  }
  return { available: true, version, browserBinary: true };
}

async function checkConsistencyMode(env, report) {
  report.section('Consistency-Mode (Phase 6.5)');

  // Manifest is optional — only report if the repo has adopted consistency mode.
  const manifestPaths = [
    path.join(REPO_PATH, '.persona-test', 'surfaces.json'),
    path.join(REPO_PATH, 'persona-test-manifest.json'),
    path.join(REPO_PATH, 'src', 'persona-test-surfaces.json'),
  ];
  const manifest = manifestPaths.find((p) => fs.existsSync(p));

  if (!manifest) {
    report.warn(
      'No surfaces.json detected',
      'consistency mode is opt-in; this repo has not adopted it',
      'See docs/reference/consistency-contract.md to bootstrap',
    );
    return;
  }
  report.pass('surfaces.json', path.relative(REPO_PATH, manifest));

  // Canaries directory — if present, count them.
  const canariesDir = path.join(REPO_PATH, '.persona-test', 'canaries');
  if (fs.existsSync(canariesDir)) {
    const canaries = fs.readdirSync(canariesDir).filter((f) => f.endsWith('.json'));
    report.pass(`Canaries (${canaries.length})`, canaries.join(', ') || '(none)');
  } else {
    report.warn('No .persona-test/canaries/ directory',
      'consistency mode needs at least one canary',
      'mkdir -p .persona-test/canaries && add <canary>.json — see docs/reference/consistency-contract.md');
  }

}

/**
 * Browser prerequisite — its OWN section, deliberately not nested.
 *
 * This probe used to live at the end of checkConsistencyMode(), which returns
 * early when no surfaces.json is found. Consistency mode is opt-in and most
 * repos (including this one) have not adopted it, so the browser check was
 * unreachable for exactly the repos most likely to need telling. Measured
 * 2026-07-20 with the browsers hidden: check-setup printed NOTHING about
 * Playwright and exited 0.
 *
 * Playwright is a prerequisite for FOUR skills — /persona-test, /click-test,
 * /nav-audit --verify, /visual-audit — none of which require consistency mode.
 * Scoping its health check to a fifth, opt-in feature was the wrong home.
 *
 * WARN, not FAIL: a backend-only consumer that never runs a UX lens is
 * correctly configured without a browser, and failing them would be the same
 * false-alarm class as the Azure/OPENAI_API_KEY fix above. The exit code stays
 * 0; the operator gets told.
 */
async function checkBrowser(report) {
  report.section('Browser (UX lenses)');
  const pw = await checkPlaywrightAvailable();
  if (!pw.available) {
    report.warn(
      'Playwright unavailable',
      `${pw.reason} — /persona-test, /click-test, /nav-audit --verify and /visual-audit cannot run`,
      // The package itself is absent, so this needs BOTH halves — telling the
      // user to run a binary they have not installed is not a fix.
      playwrightBootstrapHint(),
    );
    return;
  }
  report.pass('Playwright', pw.version || '(version unknown — first install)');
  if (!pw.browserBinary) {
    report.warn(
      'Chromium binary not detected',
      `${pw.reason} — the four browser-driven lenses will exit non-zero at first run`,
      playwrightInstallHint(),
    );
    return;
  }
  report.pass('Chromium binary', 'present');
}

// ── Main ──────────────────────────────────────────────────────────────────────

/**
 * Make the pg probes test what the report says PASS.
 *
 * `getPool()` / `db/client.mjs` read `AUDIT_DB_URL` + `AUDIT_DB_SSL_MODE`
 * straight from `process.env`. But `loadEnv()` deliberately keeps the target
 * repo's `.env` out of `process.env` (isolation), and this CLI never imports
 * `config.mjs` — whose import side-effect is what loads `~/.audit-loop.env`.
 * So `getPool()` would see an empty `process.env` and return null ("No DB
 * pool") even when `resolveCloudConfig` found a perfectly good DSN. Resolve the
 * EFFECTIVE config (target repo `.env` layered over `~/.audit-loop.env`) and
 * inject it. main() runs once for a single `--repo-path`, so there is no
 * cross-repo leak.
 *
 * `AUDIT_DB_SSL_MODE` is load-bearing, not optional: `client.mjs` defaults to
 * strict `require`, which fails TLS against Supabase session poolers (internal
 * CA). Personal/public profiles run on Supabase (`no-verify`); a work install
 * runs on its own Postgres. Injecting both makes the probe correct for either.
 * Never clobber a genuine shell export (`process.env[key] === undefined` guard).
 */
export function injectResolvedDbEnv(env, repoPath = REPO_PATH) {
  const cloud = resolveCloudConfig({
    processEnv: env,
    localEnvPaths: localEnvPathsFor(repoPath),
  });
  for (const key of ['AUDIT_DB_URL', 'AUDIT_DB_SSL_MODE']) {
    const v = cloud[key]?.value;
    if (v != null && v !== '' && process.env[key] === undefined) {
      process.env[key] = v;
    }
  }
}

// ── Doctor probe adapters (consumer-friction-doctor plan §2.3a) ────────────
//
// Each function is the pure-ish (process.env DSN injection aside — see
// injectResolvedDbEnv's own docstring on the "genuine shell export" guard,
// pre-existing behaviour this plan does not change) counterpart of the
// mutate-a-passed-Report checks above: it builds its OWN Report, runs the
// SAME check body `main()` uses, and returns `{items, failures, warnings}`
// instead of mutating a caller-supplied instance. `scripts/lib/doctor/probes.mjs`
// calls these with `ctx.subjectRoot` — never this CLI's own argv-derived
// REPO_PATH — which is why every check body above now takes `repoPath` as a
// real parameter rather than closing over the module constant.

/** `evaluateAuditSetup` — API-key configuration only; no I/O, no DB. */
export function evaluateAuditSetup(env, repoPath = REPO_PATH, cloudConfigOverrides = {}) {
  const report = new Report();
  report.section('Audit-Loop (API keys)');
  checkAuditApiKeys(env, report, repoPath, cloudConfigOverrides);
  return toAdapterResult(report);
}

/** `evaluateEnvProvenance` — layer of each credential (presence only) and selector; shadow WARNs. No I/O beyond the env files. */
export function evaluateEnvProvenance(_env, repoPath = REPO_PATH, layerOpts = {}) {
  const report = new Report();
  checkEnvProvenance(report, repoPath, layerOpts);
  return toAdapterResult(report);
}

/** `evaluateAuditSupabase` — DSN + table/view presence. Needs `process.env.AUDIT_DB_URL`. */
export async function evaluateAuditSupabase(env, repoPath = REPO_PATH) {
  const report = new Report();
  report.section('Audit-Loop (Supabase)');
  await checkAuditSupabase(env, report, repoPath);
  return toAdapterResult(report);
}

/** `evaluatePersonaTest` — persona tables. Needs `process.env.AUDIT_DB_URL`. */
export async function evaluatePersonaTest(env, repoPath = REPO_PATH) {
  const report = new Report();
  await checkPersonaTest(env, report, repoPath);
  return toAdapterResult(report);
}

/**
 * `evaluateGitHub` — token source + read-only permission probes. Network I/O
 * (api.github.com), no DB. Degrades to a single INFO item when the repo has no
 * GitHub remote or no token, so it is safe to run in any consumer.
 */
export async function evaluateGitHub(env, repoPath = REPO_PATH) {
  const report = new Report();
  await checkGitHub(env, report, repoPath);
  return toAdapterResult(report);
}

async function main() {
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); process.exit(0); }
  const layered = readEnvLayers(REPO_PATH); const env = layered.env;
  injectResolvedDbEnv(env);
  const report = new Report();
  checkAuditReadiness(env, report, REPO_PATH, { layers: layered, unpinned: () => readEnvLayers(REPO_PATH, { inherited: {} }) }); // route + policy + line endings, first: before any spend
  await checkAuditLoop(env, report);
  checkEnvProvenance(report);
  await checkPersonaTest(env, report);
  await checkConsistencyMode(env, report);
  // The section body lives in lib/install/bundle-deps.mjs: it has to run in a
  // consumer, and this file is already at its size ceiling.
  checkBundleDependencies(report, REPO_PATH, import.meta.dirname);
  await checkBrowser(report);
  await checkGitHub(env, report);

  if (JSON_MODE) printJsonReport(report);
  else printReport(report);

  process.exit(report.failures > 0 ? 1 : 0);
}

// Guarded (consumer-friction-doctor plan §2.3a) — this file is now also a
// LIBRARY (the doctor's probes.mjs imports `loadEnv`/`evaluateAuditSetup`/
// etc.), and an unguarded top-level `await main()` would call `process.exit()`
// the instant any importer loaded this module. Same invocation-detection
// pattern every other dual CLI/library entry point in this repo uses
// (skills-hydrate.mjs, sync-isolation-verify.mjs).
const invokedDirectly = isInvokedAsScript(import.meta.url);

if (invokedDirectly) {
  try {
    await main();
  } catch (err) {
    console.error(`check-setup failed: ${err.message}`);
    process.exit(1);
  }
}
